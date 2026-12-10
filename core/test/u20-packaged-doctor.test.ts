// U20 regression: `doctor` run from the PACKAGED framework (the pinned launcher in
// a consumer project) must resolve shipped assets beside the bundle, not crash.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const RELEASE = join(dirname(dirname(fileURLToPath(import.meta.url))), 'package');
let scratch: string;
let repo: string;
let env: NodeJS.ProcessEnv;

function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, args, { cwd: repo, env, encoding: 'utf8' });
}

beforeAll(() => {
  expect(
    existsSync(join(RELEASE, 'framework-manifest.json')),
    'requires the built release: run `npm run build && npm run package`',
  ).toBe(true);
  scratch = mkdtempSync(join(tmpdir(), 'crucible-u20-'));
  repo = join(scratch, 'consumer');
  env = {
    PATH: process.env.PATH,
    HOME: scratch,
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.test',
    GIT_COMMITTER_NAME: 'Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.test',
  };
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { env });
  writeFileSync(join(repo, 'pom.xml'), '<project/>\n');
  spawnSync('git', ['add', '-A'], { cwd: repo, env });
  spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repo, env });
}, 60_000);

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('U20 packaged doctor', () => {
  it('runs from the pinned launcher without crashing and reports findings', () => {
    const init = run([join(RELEASE, 'crucible.mjs'), 'init', '--yes']);
    expect(init.status, init.stderr).toBe(0);
    const doctor = run([join(repo, '.crucible', 'bin', 'crucible'), 'doctor', '--yes']);
    expect(doctor.stderr).not.toContain('ENOENT');
    expect(doctor.stderr).not.toContain('rubric.default.yaml');
    expect(doctor.status, doctor.stderr).toBe(0);
    expect(doctor.stdout).toContain('nothing to fix');
  }, 60_000);
});
