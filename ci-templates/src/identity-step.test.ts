import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AI_REVIEW_CI_TEMPLATE_PATH,
  CI_TEMPLATE_PATH,
  REQUIRED_CI_TEMPLATE_PATH,
} from './index.js';

// P4R-14B: execute each template's "Derive exact B and H identities" step the way
// a GitHub runner does. The runner exports GITHUB_EVENT_PATH / GITHUB_OUTPUT as
// process environment; the `github.event_path` expression context does NOT exist
// (it substitutes to ''), so any env entry built from it is the U14 bug.

interface Step {
  id?: string;
  run?: string;
  env?: Record<string, string>;
}
interface Workflow {
  jobs: Record<string, { steps: Step[] }>;
}

const SHA_B = 'b'.repeat(40);
const SHA_H = 'a'.repeat(40);
const SHA_E = 'c'.repeat(40);
const REPO = 'acme/app';

const scratch = mkdtempSync(join(tmpdir(), 'crucible-identity-step-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function identityStep(path: string): Step {
  const workflow = parseYaml(readFileSync(path, 'utf8')) as Workflow;
  for (const job of Object.values(workflow.jobs)) {
    const found = job.steps.find((step) => step.id === 'identities');
    if (found) return found;
  }
  throw new Error(`no identities step in ${path}`);
}

/** Substitute only the expression contexts a real runner provides; anything else is ''. */
function expand(value: string, contexts: Record<string, string>): string {
  return value.replace(/\$\{\{\s*([^}]*?)\s*\}\}/g, (_m, expr: string) => contexts[expr] ?? '');
}

interface Outcome {
  status: number | null;
  stderr: string;
  outputs: Record<string, string>;
}

function runStep(
  path: string,
  eventName: string,
  payload: string | undefined,
  options: { omitEventPath?: boolean } = {},
): Outcome {
  const dir = mkdtempSync(join(scratch, 'run-'));
  const eventFile = join(dir, 'event.json');
  const outputFile = join(dir, 'output');
  writeFileSync(outputFile, '');
  if (payload !== undefined) writeFileSync(eventFile, payload);
  const step = identityStep(path);
  const contexts = {
    'github.event_name': eventName,
    'github.sha': SHA_E,
    'github.repository': REPO,
  };
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: outputFile };
  for (const [key, value] of Object.entries(step.env ?? {}))
    env[key] = expand(String(value), contexts);
  if (!options.omitEventPath) env.GITHUB_EVENT_PATH = eventFile;
  const script = join(dir, 'step.sh');
  writeFileSync(script, step.run ?? '');
  const run = spawnSync('bash', ['-e', script], { env, encoding: 'utf8', cwd: dir });
  const outputs: Record<string, string> = {};
  for (const line of readFileSync(outputFile, 'utf8').split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) outputs[line.slice(0, at)] = line.slice(at + 1);
  }
  return { status: run.status, stderr: run.stderr, outputs };
}

const pullRequest = JSON.stringify({
  pull_request: {
    base: { ref: 'main', sha: SHA_B, repo: { full_name: REPO } },
    head: { sha: SHA_H, repo: { full_name: REPO } },
  },
});
const mergeGroup = JSON.stringify({
  merge_group: { base_ref: 'refs/heads/main', base_sha: SHA_B, head_sha: SHA_H },
});

for (const [label, path] of [
  ['crucible.yml', CI_TEMPLATE_PATH],
  ['crucible-required.yml', REQUIRED_CI_TEMPLATE_PATH],
  ['crucible-ai-review.yml', AI_REVIEW_CI_TEMPLATE_PATH],
] as const) {
  describe(`P4R-14B identity step as GitHub runs it: ${label}`, () => {
    it('derives B/H for a pull_request payload from GITHUB_EVENT_PATH', () => {
      const out = runStep(path, 'pull_request', pullRequest);
      expect(out.stderr).toBe('');
      expect(out.status).toBe(0);
      expect(out.outputs).toEqual({
        event: 'pull_request',
        repository: REPO,
        base_repository: REPO,
        base_ref: 'refs/heads/main',
        base_sha: SHA_B,
        candidate_repository: REPO,
        candidate_sha: SHA_H,
        event_sha: SHA_E,
      });
    });

    it('derives B/H for a merge_group payload from GITHUB_EVENT_PATH', () => {
      const out = runStep(path, 'merge_group', mergeGroup);
      expect(out.status).toBe(0);
      expect(out.outputs).toMatchObject({
        event: 'merge_group',
        base_ref: 'refs/heads/main',
        base_sha: SHA_B,
        candidate_sha: SHA_H,
      });
    });

    it('fails closed with a named error when GITHUB_EVENT_PATH is unset', () => {
      const out = runStep(path, 'pull_request', undefined, { omitEventPath: true });
      expect(out.status).not.toBe(0);
      expect(out.stderr).toContain('CRUCIBLE_EVENT_PATH_MISSING');
      expect(out.stderr).not.toContain('ENOENT');
      expect(out.outputs).toEqual({});
    });

    it('fails closed with a named error when the event file is missing', () => {
      const out = runStep(path, 'pull_request', undefined);
      expect(out.status).not.toBe(0);
      expect(out.stderr).toContain('CRUCIBLE_EVENT_UNREADABLE');
      expect(out.outputs).toEqual({});
    });

    it.each([
      ['empty', ''],
      ['malformed', '{not json'],
      ['non-object', '[]'],
      ['null', 'null'],
    ])('fails closed with a named error for an %s event file', (_name, payload) => {
      const out = runStep(path, 'pull_request', payload);
      expect(out.status).not.toBe(0);
      expect(out.stderr).toContain('CRUCIBLE_EVENT_MALFORMED');
      expect(out.outputs).toEqual({});
    });

    it('still rejects an unsupported event and a mismatched base repository', () => {
      expect(runStep(path, 'push', pullRequest).status).not.toBe(0);
      const forged = JSON.stringify({
        pull_request: {
          base: { ref: 'main', sha: SHA_B, repo: { full_name: 'evil/app' } },
          head: { sha: SHA_H, repo: { full_name: REPO } },
        },
      });
      expect(runStep(path, 'pull_request', forged).status).not.toBe(0);
    });
  });
}
