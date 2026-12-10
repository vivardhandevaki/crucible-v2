// P4R-14C acceptance (design §3, §5, §6, §8, §12): the walkthrough UX findings,
// proven end to end against the EXACT built release (core/package), the same way
// the P4R-13/14 consumers are — but from a repository created the way a real
// walkthrough creates it: `git init` + `git push -u` to a bare remote, which NEVER
// creates refs/remotes/origin/HEAD (only `git clone` does). The P4R-13/14 blockers
// clone, so they could not see U8.
//
//   U8   verify/archive work without origin/HEAD (no diff base for a feature change)
//   U9   a green verify prints no tier/routing/LOCAL_VERIFY_NOT_RUN, writes no cache;
//        status says `archive` once tasks.md exists
//   U10  the implement preflight says to run verify red before any code
//   U13  after archive, status reports archived (dir named, nothing further)
//   U15  approve shows the review surface exactly once
//   U16  propose labels its own validation `propose`
//   U17  init writes no parked keys; a legacy crucible.yaml still loads and is ignored

import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CORE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MONOREPO = dirname(CORE_ROOT);
const RELEASE = join(CORE_ROOT, 'package');
const STUB_SOURCE = join(MONOREPO, 'adapters', 'stub');
const CLI = join('.crucible', 'bin', 'crucible');
const CHANGE = 'greet-name';
const TARGET = 'greeting::greets_by_name';
const ORACLE_TEST = 'tests/oracles/greet-name.oracle.test.mjs';
const APPROVER = 'human-reviewer@example.test';

let scratch: string;
let env: NodeJS.ProcessEnv;
let stub: { manifest: string; executable: string };

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function result(out: SpawnSyncReturns<string>): Run {
  return { status: out.status, stdout: out.stdout, stderr: out.stderr };
}

function crucible(root: string, ...args: string[]): Run {
  return result(
    spawnSync(process.execPath, [join(root, CLI), ...args], { cwd: root, env, encoding: 'utf8' }),
  );
}

function bootstrap(root: string, ...args: string[]): Run {
  return result(
    spawnSync(process.execPath, [join(RELEASE, 'crucible.mjs'), ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
    }),
  );
}

function ok(run: Run, label: string): Run {
  expect(run.status, `${label}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0);
  return run;
}

function git(root: string, ...args: string[]): string {
  const out = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
  return out.stdout.trim();
}

function put(root: string, path: string, text: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), 'utf8');
}

function commitAll(root: string, message: string): void {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
}

function inventory(status: 'pass' | 'fail'): string {
  return JSON.stringify([{ id: TARGET, file: ORACLE_TEST, status }], null, 2) + '\n';
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** The human at a separate terminal: answers the approval prompts one at a time. */
function interactiveApprove(root: string, answer: 'y' | 'n'): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [join(root, CLI), 'approve', CHANGE, '--approved-by', APPROVER],
      { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    let answered = 0;
    let sealed = false;
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      const walks = occurrences(stdout, 'Press Enter to continue, or q to decline: ');
      while (answered < walks) {
        answered += 1;
        child.stdin.write('\n');
      }
      if (!sealed && stdout.includes('Seal this reviewed bundle? [y/N] ')) {
        sealed = true;
        child.stdin.write(`${answer}\n`);
        child.stdin.end();
      }
    });
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

interface Scaffold {
  directory: string;
  metadata: { path: string; content: string };
}

function authorProposal(root: string, scaffold: Scaffold): void {
  put(root, scaffold.metadata.path, scaffold.metadata.content);
  const dir = scaffold.directory;
  put(
    root,
    join(dir, 'proposal.md'),
    [
      `# Proposal — ${CHANGE}`,
      '',
      '## Why',
      '',
      'People want to be greeted by name.',
      '',
      '## What Changes',
      '',
      '- `greet(name)` returns `Hello, <name>!` for a non-empty name.',
      '',
      '## Impact',
      '',
      '- Capability `greeting`; requirement `REQ-greeting-name-1`; oracle `ORC-greeting-001`.',
      '',
      '## Unspecified',
      '',
      '- Whitespace-only names.',
      '',
      '## Seams',
      '',
      'None known.',
      '',
    ].join('\n'),
  );
  put(
    root,
    join(dir, 'specs', 'greeting', 'spec.md'),
    [
      '# greeting',
      '',
      '## ADDED Requirements',
      '',
      '### Requirement: Greeting a named user [REQ-greeting-name-1]',
      '',
      'The system SHALL return `Hello, <name>!` for any non-empty name.',
      '',
      '#### Scenario: A name is provided',
      '',
      '- **WHEN** `greet("Ada")` is called',
      '- **THEN** it returns `Hello, Ada!`',
      '',
    ].join('\n'),
  );
  put(root, join(dir, 'design.md'), `# Design — ${CHANGE}\n\nInterpolate the name.\n`);
  put(
    root,
    join(dir, 'oracles.md'),
    [
      `# Oracles — ${CHANGE}`,
      '',
      '## ORC-greeting-001: Named behavior holds',
      '**Given** a non-empty name',
      '**When** the function is called',
      '**Then** the result names the person',
      '',
      '```yaml crucible-binding',
      'requirement: REQ-greeting-name-1',
      'kind: unit',
      'runner: stub',
      `target: ${TARGET}`,
      '```',
      '',
    ].join('\n'),
  );
  put(
    root,
    ORACLE_TEST,
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { greet } from '../../src/greeting.mjs';",
      `test('${TARGET}', () => assert.equal(greet('Ada'), 'Hello, Ada!'));`,
      '',
    ].join('\n'),
  );
  put(root, 'tests.json', inventory('fail'));
}

beforeAll(async () => {
  expect(
    existsSync(join(RELEASE, 'framework-manifest.json')),
    'P4R-14C requires the built release: run `npm run build && npm run package`',
  ).toBe(true);
  scratch = mkdtempSync(join(tmpdir(), 'crucible-p4r-14c-'));
  mkdirSync(join(scratch, 'home'));
  env = {
    PATH: process.env.PATH ?? '',
    HOME: join(scratch, 'home'),
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Consumer Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.test',
    GIT_COMMITTER_NAME: 'Consumer Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.test',
  };
  const dir = join(scratch, 'certified-stub-adapter');
  mkdirSync(dir, { recursive: true });
  const executable = join(dir, 'stub.mjs');
  await build({
    entryPoints: [join(STUB_SOURCE, 'dist', 'cli.js')],
    outfile: executable,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    legalComments: 'none',
  });
  const manifest = join(dir, 'crucible-adapter.yaml');
  cpSync(join(STUB_SOURCE, 'crucible-adapter.yaml'), manifest);
  stub = { manifest, executable };
  chmodSync(executable, 0o755);
}, 120_000);

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('P4R-14C walkthrough UX, from a repository with no origin/HEAD', () => {
  it(
    'init → propose → approve → implement → verify → archive → status, all clean',
    { timeout: 240_000 },
    async () => {
      // ── the walkthrough's repository: git init + push -u (never clone).
      const origin = join(scratch, 'origin.git');
      const repo = join(scratch, 'consumer');
      mkdirSync(origin);
      mkdirSync(repo);
      git(origin, 'init', '-q', '--bare', '-b', 'main');
      git(repo, 'init', '-q', '-b', 'main');
      put(repo, 'src/greeting.mjs', 'export function greet() {\n  return "Hello, world!";\n}\n');
      put(
        repo,
        'tests/greeting.unit.test.mjs',
        [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { greet } from '../src/greeting.mjs';",
          "test('greets the world', () => assert.equal(greet(), 'Hello, world!'));",
          '',
        ].join('\n'),
      );
      put(repo, 'tests.json', '[]\n');
      commitAll(repo, 'Product baseline');

      ok(bootstrap(repo, 'adapter', 'add', stub.manifest, stub.executable), 'adapter add');
      ok(bootstrap(repo, 'init', '--yes', '--unit-command', 'node --test'), 'init');

      // U17: init writes only what the reset enforces.
      const fresh = read(repo, 'crucible.yaml');
      for (const key of ['risk', 'tiers', 'trajectory', 'audit']) {
        expect(fresh, key).not.toMatch(new RegExp(`^${key}:`, 'm'));
      }
      // U17: a legacy crucible.yaml (parked blocks still present) loads and is ignored.
      put(
        repo,
        'crucible.yaml',
        fresh +
          [
            '',
            'risk:',
            '  critical: ["src/**/auth/**"]',
            'tiers:',
            '  trivial: { diff_cap: 1 }',
            '  standard: { diff_cap: 1 }',
            '  critical: { diff_cap: 1, mutation: blocking }',
            'trajectory:',
            '  require_local_verify: true',
            'audit:',
            '  sample_rate: 0.1',
            '',
          ].join('\n'),
      );
      commitAll(repo, 'Adopt Crucible');
      git(repo, 'remote', 'add', 'origin', origin);
      git(repo, 'push', '-q', '-u', 'origin', 'main');
      const noHead = spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/remotes/origin/HEAD'], {
        cwd: repo,
        env,
      });
      expect(noHead.status, 'the scenario must have no origin/HEAD').not.toBe(0);

      // ── propose (U16)
      git(repo, 'switch', '-q', '-c', `feature/${CHANGE}`);
      const scaffold = (
        JSON.parse(ok(crucible(repo, '--json', 'propose', CHANGE), 'scaffold').stdout) as {
          scaffold: Scaffold;
        }
      ).scaffold;
      authorProposal(repo, scaffold);
      const proposed = ok(crucible(repo, 'propose', CHANGE), 'propose validate');
      expect(proposed.stdout).toContain(`propose ${CHANGE}:`);
      expect(proposed.stdout).not.toContain(`verify ${CHANGE}:`);

      // ── approve (U15, U17): the surface appears once, with no tier.
      const declined = join(scratch, 'declined');
      cpSync(repo, declined, { recursive: true });
      const no = await interactiveApprove(declined, 'n');
      expect(no.stdout, no.stderr).toContain('Approval declined');
      expect(occurrences(no.stdout, `APPROVE ${CHANGE}`)).toBe(1);

      const batch = join(scratch, 'batch');
      cpSync(repo, batch, { recursive: true });
      const yes = ok(
        crucible(batch, 'approve', CHANGE, '--yes', '--approved-by', APPROVER),
        '--yes',
      );
      expect(occurrences(yes.stdout, `APPROVE ${CHANGE}`)).toBe(1);
      expect(yes.stdout).not.toMatch(/tier/i);

      const sealed = await interactiveApprove(repo, 'y');
      expect(sealed.status, sealed.stderr).toBe(0);
      expect(occurrences(sealed.stdout, `APPROVE ${CHANGE}`)).toBe(1);
      expect(sealed.stdout).not.toMatch(/tier/i);
      expect(sealed.stdout).toMatch(/Approved greet-name; sealed \d+ files\./);
      commitAll(repo, `Propose and approve ${CHANGE}`);

      // ── implement (U10): the preflight orders red-first.
      const preflight = ok(crucible(repo, 'implement', CHANGE), 'implement preflight').stdout;
      expect(preflight).toContain('BEFORE changing any code');

      // ── verify red BEFORE the code change (U8: no origin/HEAD, still exit 1 not 3).
      put(
        repo,
        `openspec/changes/${CHANGE}/tasks.md`,
        '# Tasks\n\n## 1. Greeting\n\n- [ ] 1.1 Interpolate the name.\n',
      );
      const stateBytes = (): string =>
        existsSync(join(repo, `openspec/changes/${CHANGE}/state.yaml`))
          ? read(repo, `openspec/changes/${CHANGE}/state.yaml`)
          : '(absent)';
      const stateBeforeVerify = stateBytes();
      const red = crucible(repo, '--json', 'verify', CHANGE);
      expect(red.status, red.stderr + red.stdout).toBe(1);
      expect(JSON.parse(red.stdout)).toMatchObject({ verdict: 'fail' });

      // status after tasks.md exists, even though verify is red: the rule is artifact-only.
      const midway = JSON.parse(ok(crucible(repo, '--json', 'status', CHANGE), 'status').stdout);
      expect(midway.phase).toBe('implemented');
      expect(midway.next).toContain(`archive ${CHANGE}`);

      // ── implement, then verify green (U9): no parked noise, no cache.
      put(
        repo,
        'src/greeting.mjs',
        'export function greet(name) {\n  return `Hello, ${name || "world"}!`;\n}\n',
      );
      put(repo, 'tests.json', inventory('pass'));
      const green = ok(crucible(repo, '--json', 'verify', CHANGE), 'verify green');
      const report = JSON.parse(green.stdout) as Record<string, unknown>;
      expect(report.verdict).toBe('pass');
      for (const key of ['tier', 'routing', 'trajectory']) expect(key in report, key).toBe(false);
      const text = ok(crucible(repo, 'verify', CHANGE), 'verify text');
      expect(text.stdout).not.toMatch(/tier:|routing:|LOCAL_VERIFY_NOT_RUN/);
      expect(text.stderr).not.toContain('LOCAL_VERIFY_NOT_RUN');
      // verify never writes the derived cache (approve's own event log is not touched).
      expect(stateBytes()).toBe(stateBeforeVerify);

      // ── archive without origin/HEAD (U8), then status (U13).
      ok(crucible(repo, 'archive', CHANGE), 'archive');
      const archives = readdirSync(join(repo, 'openspec/changes/archive'));
      expect(archives).toHaveLength(1);
      const dir = `openspec/changes/archive/${archives[0]}`;
      const after = JSON.parse(ok(crucible(repo, '--json', 'status', CHANGE), 'status').stdout);
      expect(after).toMatchObject({ phase: 'archived', archive: dir, next: null });
      const afterText = ok(crucible(repo, 'status', CHANGE), 'status text').stdout;
      expect(afterText).toContain(dir);
      expect(afterText).not.toContain('propose');

      const again = crucible(repo, 'propose', CHANGE);
      expect(again.status).toBe(2);
      expect(again.stderr + again.stdout).toContain(dir);
    },
  );
});
