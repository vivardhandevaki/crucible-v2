import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TOY_REPO_ROOT } from '@crucible/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { establishCiTrustPartition, type CiTrustPartition } from '../src/ci/trust.js';
import {
  collectReviewInput,
  runLiveCiReview,
  reviewGitEnvironment,
} from '../src/ci/independent-review.js';
import type { ReviewRequest } from '../src/review/independent.js';
import { installFrameworkDistribution } from '../src/framework/distribution.js';

let scratch: string;
let base: string;
let candidate: string;
let tip: string;
let partition: CiTrustPartition;
const config = readFileSync(join(TOY_REPO_ROOT, 'crucible.yaml'), 'utf8');
const rubric =
  'version: 1\nlines:\n  - id: R-001\n    severity: block\n    criterion: Errors\n    evidence: Swallowed errors\n';
function git(root: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.test',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.test',
    },
  }).trim();
}
function put(root: string, path: string, text: string) {
  const file = join(root, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
}
function bind() {
  partition = establishCiTrustPartition({
    version: 1,
    event: 'pull_request',
    repository: 'acme/widget',
    base_repository: 'acme/widget',
    base_ref: 'refs/heads/main',
    base_sha: git(base, 'rev-parse', 'HEAD'),
    candidate_repository: 'fork/widget',
    candidate_sha: git(candidate, 'rev-parse', 'HEAD'),
    event_sha: 'f'.repeat(40),
    observed_target_sha: git(tip, 'rev-parse', 'HEAD'),
    base_checkout_sha: git(base, 'rev-parse', 'HEAD'),
    candidate_checkout_sha: git(candidate, 'rev-parse', 'HEAD'),
    base_root: base,
    candidate_root: candidate,
    target_tip_root: tip,
  });
}
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'crucible-p4r-11-'));
  base = join(scratch, 'base');
  candidate = join(scratch, 'candidate');
  tip = join(scratch, 'target-tip');
  mkdirSync(base);
  git(base, 'init', '-b', 'main');
  put(base, 'crucible.yaml', config + '\nai_review: { mode: required, model: test-model }\n');
  put(base, '.crucible/rubric.yaml', rubric);
  put(base, 'openspec/specs/example/spec.md', 'Existing promise');
  git(base, 'add', '.');
  git(base, 'commit', '-m', 'base policy');
  git(scratch, 'clone', '--quiet', base, candidate);
  git(scratch, 'clone', '--quiet', base, tip);
  put(candidate, 'crucible.yaml', config + '\nai_review: { mode: off }\n');
  put(candidate, '.crucible/rubric.yaml', 'invalid candidate rubric');
  put(candidate, '.crucible/verdicts/local.json', '{"verdict":"pass"}');
  put(candidate, 'openspec/changes/archive/2026-11-06-fix/oracles.md', 'New approved promise');
  put(candidate, 'product.ts', 'throw new Error("candidate must never execute")');
  put(
    candidate,
    'package.json',
    JSON.stringify({ scripts: { preinstall: 'exit 99', test: 'exit 99' } }),
  );
  put(candidate, '.gitattributes', '* diff=hostile');
  git(candidate, 'config', 'diff.hostile.command', `touch ${join(scratch, 'EXECUTED')}`);
  git(candidate, 'add', '.');
  git(candidate, 'commit', '-m', 'candidate cannot select judge');
  bind();
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

describe('P4R-11 real Git consumer evidence', () => {
  it('uses B policy/rubric, exact H diff and archived intent; never executes H or imports local review evidence', async () => {
    const transport = vi.fn(async (request: ReviewRequest) => {
      expect(request.rubric.lines[0]?.id).toBe('R-001');
      expect(request.artifacts.map((a) => a.path)).toContain(
        'openspec/changes/archive/2026-11-06-fix/oracles.md',
      );
      expect(request.artifacts.some((a) => a.path.includes('verdicts'))).toBe(false);
      expect(request.diff).toContain('candidate must never execute');
      return JSON.stringify({
        base_sha: request.base_sha,
        change: request.repository,
        reviewed_sha: request.reviewed_sha,
        rubric_hash: request.rubric_hash,
        model: 'test-model',
        verdict: 'pass',
        findings: [],
        observations: [],
      });
    });
    const report = await runLiveCiReview(partition, 'test-credential', transport);
    expect(report).toMatchObject({ mode: 'required', status: 'pass', blocking: false });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(existsSync(join(scratch, 'EXECUTED'))).toBe(false);
    expect(JSON.stringify(report)).not.toContain('test-credential');
  });
  it('fails required review without a fresh transport even when candidate claims pass/off', async () => {
    const report = await runLiveCiReview(partition, undefined);
    expect(report).toMatchObject({ mode: 'required', blocking: true, code: 'NO_CREDENTIAL' });
  });
  it('never dereferences candidate archive symlinks', () => {
    const path = 'openspec/changes/archive/2026-11-06-fix/oracles.md';
    rmSync(join(candidate, path));
    symlinkSync(join(candidate, '.crucible/verdicts/local.json'), join(candidate, path));
    git(candidate, 'add', '.');
    git(candidate, 'commit', '-m', 'symlink attack');
    bind();
    expect(() => collectReviewInput(partition)).toThrow();
  });
  it('preserves every rubric byte, including a UTF-8 BOM, for the pinned hash', () => {
    const text = '\ufeff' + rubric;
    put(base, '.crucible/rubric.yaml', text);
    git(base, 'add', '.');
    git(base, 'commit', '-m', 'rubric with BOM');
    const b = git(base, 'rev-parse', 'HEAD');
    git(tip, 'fetch', '--quiet', base, b);
    git(tip, 'merge', '--quiet', '--ff-only', b);
    bind();
    expect(Buffer.from(collectReviewInput(partition).rubric_text)).toEqual(
      readFileSync(join(base, '.crucible/rubric.yaml')),
    );
  });
  it('does not silently truncate oversized inputs', () => {
    put(candidate, 'large.txt', 'x'.repeat(1_100_000));
    git(candidate, 'add', '.');
    git(candidate, 'commit', '-m', 'oversized');
    bind();
    expect(() => collectReviewInput(partition)).toThrow();
  });
  it('excludes credentials and ambient Git/program injection settings from every Git child', () => {
    const env = reviewGitEnvironment({
      PATH: process.env.PATH,
      OPENAI_API_KEY: 'secret',
      GIT_EXTERNAL_DIFF: 'evil',
      GIT_CONFIG_COUNT: '1',
      NODE_OPTIONS: '--import=evil',
    });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GIT_EXTERNAL_DIFF).toBeUndefined();
    expect(env.GIT_CONFIG_COUNT).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
  });
  it('packaged separate runner needs no key when B has no review config', () => {
    const consumer = join(scratch, 'off-consumer');
    cpSync(TOY_REPO_ROOT, consumer, { recursive: true });
    installFrameworkDistribution({ root: consumer, source: join(process.cwd(), 'core/package') });
    git(consumer, 'init', '-b', 'main');
    git(consumer, 'add', '.');
    git(consumer, 'commit', '-m', 'off by default');
    const result = execFileSync(process.execPath, [join(consumer, '.crucible/bin/ci-ai-review')], {
      cwd: consumer,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    expect(JSON.parse(result)).toMatchObject({ mode: 'off', blocking: false });
    writeFileSync(
      join(consumer, '.crucible/framework/ai-review.mjs'),
      'throw new Error("tampered");',
    );
    const drift = spawnSync(process.execPath, [join(consumer, '.crucible/bin/ci-ai-review')], {
      cwd: consumer,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    expect(drift.status).toBe(3);
    expect(drift.stderr).toContain('drifted');
  });
  it('packaged policy inspection reads B without a key or candidate configuration', () => {
    const result = execFileSync(
      process.execPath,
      [join(process.cwd(), 'core/package/crucible.mjs'), '--json', 'ci', 'review-policy'],
      { cwd: base, encoding: 'utf8', env: { PATH: process.env.PATH } },
    );
    expect(JSON.parse(result)).toEqual({ mode: 'required' });
  });
  it('packaged required review fails closed on unavailable credentials and malformed events', () => {
    const runner = join(process.cwd(), 'core/package/ai-review.mjs');
    for (const env of [
      { PATH: process.env.PATH },
      { PATH: process.env.PATH, OPENAI_API_KEY: 'not-a-real-key', GITHUB_EVENT_NAME: 'push' },
    ]) {
      const result = spawnSync(process.execPath, [runner], { cwd: base, encoding: 'utf8', env });
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        mode: 'required',
        status: 'fail',
        blocking: true,
      });
      expect(result.stdout).not.toContain('not-a-real-key');
    }
  });
  it.each(['pull_request', 'merge_group'])(
    'runs the installed review executable for %s with exact commits and a mocked HTTP boundary',
    (eventName) => {
      installFrameworkDistribution({ root: base, source: join(process.cwd(), 'core/package') });
      git(base, 'add', '.');
      git(base, 'commit', '-m', 'install pinned framework');
      const b = git(base, 'rev-parse', 'HEAD');
      for (const root of [candidate, tip]) {
        git(root, 'fetch', '--quiet', base, b);
        git(root, 'merge', '--quiet', '--no-edit', b);
      }
      const h = git(candidate, 'rev-parse', 'HEAD');
      const repository = 'acme/widget';
      const event =
        eventName === 'pull_request'
          ? {
              pull_request: {
                base: { ref: 'main', sha: b, repo: { full_name: repository } },
                head: { sha: h, repo: { full_name: repository } },
              },
            }
          : { merge_group: { base_ref: 'refs/heads/main', base_sha: b, head_sha: h } };
      const eventPath = join(scratch, 'event.json');
      const capture = join(scratch, 'requests.jsonl');
      const mock = join(scratch, 'mock-response.mjs');
      writeFileSync(eventPath, JSON.stringify(event));
      writeFileSync(
        mock,
        `import fs from 'node:fs';
globalThis.fetch = async (url, options) => {
  if (url !== 'https://api.openai.com/v1/responses') throw new Error('wrong destination');
  const body = JSON.parse(options.body);
  fs.appendFileSync(process.env.REVIEW_WIRE_CAPTURE, JSON.stringify(body) + '\\n');
  const input = JSON.parse(body.input);
  const verdict = { base_sha: input.base_sha, change: input.repository,
    reviewed_sha: process.env.REVIEW_STALE_HEAD ? '0'.repeat(40) : input.reviewed_sha,
    rubric_hash: input.rubric_hash, model: body.model,
    verdict: 'pass', findings: [], observations: [] };
  return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message',
    role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(verdict) }] }] }));
};`,
      );
      const env = {
        PATH: process.env.PATH,
        NODE_OPTIONS: '--import=' + pathToFileURL(mock).href,
        OPENAI_API_KEY: 'not-a-real-key',
        REVIEW_WIRE_CAPTURE: capture,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: eventName,
        GITHUB_REPOSITORY: repository,
        GITHUB_SHA: eventName === 'merge_group' ? h : 'f'.repeat(40),
      };
      const run = (extra = {}) =>
        spawnSync(process.execPath, [join(base, '.crucible/bin/ci-ai-review')], {
          cwd: base,
          env: { ...env, ...extra },
          encoding: 'utf8',
        });
      const pass = run();
      expect(pass.status, pass.stderr + pass.stdout).toBe(0);
      expect(JSON.parse(pass.stdout)).toMatchObject({
        mode: 'required',
        status: 'pass',
        base_sha: b,
        reviewed_sha: h,
      });
      const stale = run({ REVIEW_STALE_HEAD: '1' });
      expect(stale.status).toBe(1);
      expect(JSON.parse(stale.stdout)).toMatchObject({ code: 'STALE_VERDICT', blocking: true });
      expect(readFileSync(capture, 'utf8').trim().split('\n')).toHaveLength(2);
      expect(readFileSync(capture, 'utf8')).not.toContain('not-a-real-key');
      expect(existsSync(join(scratch, 'EXECUTED'))).toBe(false);
    },
  );
});
