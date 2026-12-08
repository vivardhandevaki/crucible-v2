import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOY_REPO_ROOT } from '@crucible/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { parseEnforcementConfig } from '../config/enforcement.js';
import { runIndependentReview, type ReviewInput, type ReviewRequest } from './independent.js';

const baseConfig = readFileSync(join(TOY_REPO_ROOT, 'crucible.yaml'), 'utf8');
const rubric =
  'version: 1\nlines:\n  - id: R-001\n    severity: block\n    criterion: Swallowed errors\n    evidence: Catch without handling\n';
const input: ReviewInput = {
  repository: 'acme/widget',
  base_sha: 'a'.repeat(40),
  candidate_sha: 'b'.repeat(40),
  rubric_text: rubric,
  diff: 'diff --git a/src/a.ts b/src/a.ts',
  artifacts: [{ path: 'openspec/changes/archive/2026-11-06-fix/oracles.md', text: 'oracle' }],
};
function policy(mode?: string, model = 'test-model') {
  return parseEnforcementConfig(
    baseConfig + (mode ? `\nai_review: { mode: ${mode}, model: ${model} }\n` : ''),
    'B/crucible.yaml',
  ).ai_review;
}
function verdict(request: ReviewRequest, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    base_sha: request.base_sha,
    change: request.repository,
    reviewed_sha: request.reviewed_sha,
    rubric_hash: request.rubric_hash,
    model: 'test-model',
    verdict: 'pass',
    findings: [],
    observations: [],
    ...extra,
  });
}

describe('P4R-11 independent review acceptance', () => {
  it('default and explicit off need no key, input, or transport, even with credentials present', async () => {
    for (const mode of [undefined, 'off']) {
      const loadInput = vi.fn(() => {
        throw new Error('must not read candidate input');
      });
      const transport = vi.fn();
      const result = await runIndependentReview({
        policy: policy(mode),
        credential: 'unused',
        loadInput,
        transport,
      });
      expect(result).toMatchObject({ mode: 'off', status: 'off', blocking: false });
      expect(loadInput).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    }
  });

  it.each(['advisory', 'required'])('%s performs no call without credentials', async (mode) => {
    const loadInput = vi.fn(() => input);
    const transport = vi.fn();
    const report = await runIndependentReview({
      policy: policy(mode),
      credential: '  ',
      loadInput,
      transport,
    });
    expect(report.blocking).toBe(mode === 'required');
    expect(report.code).toBe('NO_CREDENTIAL');
    expect(loadInput).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it.each(['advisory', 'required'])(
    '%s makes one independent request and validates a clean verdict',
    async (mode) => {
      const transport = vi.fn(async (request: ReviewRequest) => verdict(request));
      const result = await runIndependentReview({
        policy: policy(mode),
        credential: 'secret',
        loadInput: () => input,
        transport,
      });
      expect(result).toMatchObject({ status: 'pass', blocking: false });
      expect(transport).toHaveBeenCalledTimes(1);
      expect(transport.mock.calls[0]?.[0]).toMatchObject({
        base_sha: input.base_sha,
        reviewed_sha: input.candidate_sha,
        rubric: { lines: [{ id: 'R-001' }] },
      });
      expect(JSON.stringify(result)).not.toContain('secret');
    },
  );

  const block = {
    rubric: 'R-001',
    severity: 'block',
    evidence: { file: 'src/a.ts', line: 1, excerpt: 'catch {}' },
    explanation: 'Error swallowed',
    remediation: 'Handle the error',
  };
  const cases: [string, (r: ReviewRequest) => string | undefined][] = [
    ['missing', () => undefined],
    ['prose', () => 'Looks good to me'],
    ['malformed', () => '{'],
    ['schema extension', (r) => verdict(r, { invented: true })],
    ['stale head', (r) => verdict(r, { reviewed_sha: 'c'.repeat(40) })],
    ['stale base', (r) => verdict(r, { base_sha: 'c'.repeat(40) })],
    ['wrong change', (r) => verdict(r, { change: 'different' })],
    ['wrong rubric hash', (r) => verdict(r, { rubric_hash: 'c'.repeat(64) })],
    [
      'unknown rubric ID',
      (r) => verdict(r, { verdict: 'fail', findings: [{ ...block, rubric: 'R-999' }] }),
    ],
    ['inconsistent', (r) => verdict(r, { verdict: 'fail' })],
    ['valid block', (r) => verdict(r, { verdict: 'fail', findings: [block] })],
    [
      'invalid evidence line',
      (r) =>
        verdict(r, {
          verdict: 'pass',
          findings: [{ ...block, severity: 'advise', evidence: { ...block.evidence, line: -1 } }],
        }),
    ],
  ];
  it.each(cases)('required rejects %s; advisory never blocks', async (_name, response) => {
    for (const mode of ['required', 'advisory']) {
      const result = await runIndependentReview({
        policy: policy(mode),
        credential: 'secret',
        loadInput: () => input,
        transport: async (r) => response(r),
      });
      expect(result.status).toBe('fail');
      expect(result.blocking).toBe(mode === 'required');
    }
  });

  it.each(['advisory', 'required'])(
    '%s handles unavailable transport, malformed input/rubric, and absent model without leaking errors',
    async (mode) => {
      const throws = () => {
        throw new Error('secret must never be logged');
      };
      const options = { policy: policy(mode), credential: 'secret', loadInput: () => input };
      for (const overrides of [
        {},
        { transport: throws },
        { loadInput: throws },
        { loadInput: () => ({ ...input, rubric_text: 'broken' }) },
        { policy: { mode: mode as 'advisory' | 'required' } },
      ]) {
        const report = await runIndependentReview({ ...options, ...overrides });
        expect(report.blocking).toBe(mode === 'required');
        expect(report.status).toBe('fail');
        expect(JSON.stringify(report)).not.toContain('secret');
      }
    },
  );

  it.each(['sometimes', 'OFF', 'false'])('rejects malformed policy mode %s', (mode) => {
    expect(() => policy(mode)).toThrow();
  });
  it('rejects extra review config keys and invalid model types', () => {
    for (const value of [
      '{ mode: off, endpoint: https://evil.test }',
      '{ mode: required, model: 42 }',
    ]) {
      expect(() => parseEnforcementConfig(baseConfig + '\nai_review: ' + value, 'B')).toThrow();
    }
  });
});
