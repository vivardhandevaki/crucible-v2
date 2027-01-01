// Issue #77 acceptance: bug fixes and clean-ups (refactors) finish the whole
// lifecycle from the EXACT built release (core/package), in a real Git repository
// with an origin: propose --type → status → approve → implement → verify → archive
// → PR verify. Only features were covered by a packaged consumer before, which is
// how `status`, `propose` and `archive` came to demand new requirements from every
// kind of change.
//
// The judge is a small adapter defined below that really EXECUTES Node test files,
// so a reproduction test is red on the old code because the old code is wrong.

import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pullRequestPayload, runWorkflowJob } from './support/workflow-runner.js';

const RELEASE = join(dirname(dirname(fileURLToPath(import.meta.url))), 'package');
const CLI = join('.crucible', 'bin', 'crucible');
const REPOSITORY = 'acme/widget';
const ORACLES = 'tests/oracles/greeting.test.mjs';
const BUG_TEST = 'tests/oracles/blank.test.mjs';
const SOURCE = 'src/greeting.mjs';
const TIMEOUT = 120_000;

const BUGGY = 'export const greet = (name) => `Hello, ${name}!`;\n';
const FIXED = 'export const greet = (name) => `Hello, ${name || "world"}!`;\n';

let scratch: string;
let env: NodeJS.ProcessEnv;
/** A consumer whose first feature is archived and merged; each test clones it. */
let origin: string;

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function node(entry: string, root: string, args: string[]): Run {
  const out = spawnSync(process.execPath, [entry, ...args], { cwd: root, env, encoding: 'utf8' });
  return { status: out.status, stdout: out.stdout, stderr: out.stderr };
}
const crucible = (root: string, ...args: string[]): Run => node(join(root, CLI), root, args);

function ok(run: Run): Run {
  expect(run.status, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0);
  return run;
}
const json = <T = Record<string, unknown>>(run: Run): T => JSON.parse(run.stdout) as T;

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
}
function put(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
function commitAll(root: string, message: string): string {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

/** An adapter for targets `<file>#<test name>`: `run` executes `node --test`. */
const NODE_TEST_ADAPTER = `import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const { targets } = JSON.parse(readFileSync(0, 'utf8'));
const results = targets.map((target) => {
  const [file, name] = target.split('#');
  const found = existsSync(file) && readFileSync(file, 'utf8').includes("'" + name + "'");
  if (process.argv[2] === 'resolve')
    return found ? { target, status: 'found', targetFile: file } : { target, status: 'missing' };
  if (!found) return { target, status: 'error', message: 'test not found' };
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern', '^' + name + '$', file], { env });
  return { target, status: run.status === 0 ? 'pass' : 'fail' };
});
process.stdout.write(JSON.stringify({ results }));
`;
const MANIFEST = `name: node-test
version: 1.0.0
runners: [node-test]
capabilities: [unit]
invocations:
  resolve: 'node-test resolve'
  run: 'node-test run'
`;

const PROPOSAL = `# Proposal

## Why

The greeting needs this change so that visitors always see a sensible text.

## What Changes

- The greeting module.

## Impact

- \`${SOURCE}\`.

## Unspecified

- None known.

## Seams

- None known: in-process only.
`;

function testFile(name: string, call: string, expected: string): string {
  return [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { greet } from '../../src/greeting.mjs';",
    `test('${name}', () => assert.equal(${call}, '${expected}'));`,
    '',
  ].join('\n');
}

function oracle(id: string, file: string, name: string, extra = ''): string {
  return `## ${id}: ${name}

**Given** a visitor
**When** they are greeted
**Then** the text is sensible

\`\`\`yaml crucible-binding
requirement: REQ-greeting-1
kind: unit
runner: node-test
target: ${file}#${name}
${extra}\`\`\`
`;
}

const SPEC = `# greeting

## ADDED Requirements

### Requirement: Greeting [REQ-greeting-1]

The system SHALL greet a visitor by name, or as \`world\` when the name is blank.

#### Scenario: A name is given

- **WHEN** the visitor is Ada
- **THEN** the text is \`Hello, Ada!\`
`;

interface Scaffold {
  directory: string;
  metadata: { path: string; content: string };
  artifacts: { id: string; path: string; template: string }[];
}

function scaffold(root: string, change: string, ...args: string[]): Scaffold {
  return json<{ scaffold: Scaffold }>(ok(crucible(root, '--json', 'propose', change, ...args)))
    .scaffold;
}

/** The agent authors what the scaffold lists. */
function author(root: string, plan: Scaffold, oracles: string): void {
  put(root, plan.metadata.path, plan.metadata.content);
  put(root, join(plan.directory, 'proposal.md'), PROPOSAL);
  put(root, join(plan.directory, 'design.md'), '# Design\n\nChange the greeting module.\n');
  put(root, join(plan.directory, 'oracles.md'), `# Oracles\n\n${oracles}`);
}

const approve = (root: string, change: string): Run =>
  crucible(root, 'approve', change, '--yes', '--approved-by', 'human@example.test');
const tasks = (root: string, change: string): void =>
  put(root, `openspec/changes/${change}/tasks.md`, '# Tasks\n\n- [x] 1.1 Do it\n');

function consumer(name: string): string {
  const root = join(scratch, name);
  git(scratch, 'clone', '-q', origin, root); // a clone sets origin/HEAD
  git(root, 'switch', '-q', '-c', `change/${name}`);
  return root;
}

/** A bug fix, proposed and approved: the fixture code greets a blank name wrongly. */
function approvedBugfix(name: string): string {
  const root = consumer(name);
  author(
    root,
    scaffold(root, 'fix-blank', '--type', 'bugfix'),
    oracle('ORC-greeting-002', BUG_TEST, 'greets blank', 'reproduces: true\n'),
  );
  put(root, BUG_TEST, testFile('greets blank', "greet('')", 'Hello, world!'));
  ok(crucible(root, 'propose', 'fix-blank'));
  ok(approve(root, 'fix-blank'));
  return root;
}

function approvedRefactor(name: string): string {
  const root = consumer(name);
  author(
    root,
    scaffold(root, 'tidy', '--type', 'refactor'),
    'The regression suite is the check.\n',
  );
  ok(crucible(root, 'propose', 'tidy'));
  ok(approve(root, 'tidy'));
  tasks(root, 'tidy');
  return root;
}

interface Report {
  verdict: string;
  checks: { name: string; status: string; findings: { id: string; message: string }[] }[];
}
const statuses = (report: Report): Record<string, string> =>
  Object.fromEntries(report.checks.map((check) => [check.name, check.status]));

/** The shipped PR workflow, from exact base B, judging this branch's HEAD. */
async function prVerify(root: string): Promise<Run> {
  const headSha = commitAll(root, 'Implement and archive');
  const baseSha = git(origin, 'rev-parse', 'main');
  const run = await runWorkflowJob({
    workflow: git(origin, 'show', `${baseSha}:.github/workflows/crucible.yml`),
    job: 'advisory',
    eventName: 'pull_request',
    eventPayload: pullRequestPayload({ repository: REPOSITORY, baseRef: 'main', baseSha, headSha }),
    repository: REPOSITORY,
    eventSha: 'f'.repeat(40),
    env,
    resolveCheckout: (_repository, ref) => (ref === headSha ? root : origin),
    workspace: `${root}-pr`,
  });
  return run.last;
}

beforeAll(() => {
  expect(
    existsSync(join(RELEASE, 'framework-manifest.json')),
    'requires the built release: run `npm run build && npm run package`',
  ).toBe(true);
  scratch = mkdtempSync(join(tmpdir(), 'crucible-change-types-'));
  mkdirSync(join(scratch, 'home'));
  env = {
    PATH: process.env['PATH'] ?? '',
    HOME: join(scratch, 'home'),
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Consumer Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.test',
    GIT_COMMITTER_NAME: 'Consumer Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.test',
  };
  const release = (root: string, ...args: string[]): Run =>
    node(join(RELEASE, 'crucible.mjs'), root, args);

  const seed = join(scratch, 'seed');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  put(seed, SOURCE, 'export const greet = () => "";\n');
  put(scratch, 'adapter/adapter.yaml', MANIFEST);
  put(scratch, 'adapter/adapter.mjs', NODE_TEST_ADAPTER);
  ok(
    release(
      seed,
      'adapter',
      'add',
      join(scratch, 'adapter/adapter.yaml'),
      join(scratch, 'adapter/adapter.mjs'),
    ),
  );
  ok(release(seed, 'init', '--yes', '--unit-command', 'node --check src/greeting.mjs'));

  // The finished feature every later change builds on.
  const plan = scaffold(seed, 'greet');
  author(seed, plan, oracle('ORC-greeting-001', ORACLES, 'greets Ada'));
  put(seed, join(plan.directory, 'specs/greeting/spec.md'), SPEC);
  put(seed, ORACLES, testFile('greets Ada', "greet('Ada')", 'Hello, Ada!'));
  ok(crucible(seed, 'propose', 'greet'));
  ok(approve(seed, 'greet'));
  tasks(seed, 'greet');
  put(seed, SOURCE, BUGGY);
  ok(crucible(seed, 'archive', 'greet'));
  commitAll(seed, 'Greet');
  origin = join(scratch, 'origin.git');
  git(scratch, 'clone', '-q', '--bare', seed, origin);
}, TIMEOUT);

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('issue #77 — every kind of change finishes, from the packaged release', () => {
  it(
    'a bug fix: propose → status → approve → implement → verify → archive → PR verify',
    { timeout: TIMEOUT },
    async () => {
      const root = approvedBugfix('bugfix');
      expect(json(ok(crucible(root, '--json', 'status', 'fix-blank')))).toMatchObject({
        phase: 'approved',
        changeType: 'bugfix',
      });
      ok(crucible(root, 'implement', 'fix-blank'));
      tasks(root, 'fix-blank');

      const red = crucible(root, '--json', 'verify', 'fix-blank');
      expect(red.status, red.stderr).toBe(1);
      expect(statuses(json(red))).toMatchObject({ oracles: 'fail', reproduction: 'pass' });

      put(root, SOURCE, FIXED);
      expect(statuses(json(ok(crucible(root, '--json', 'verify', 'fix-blank'))))).toMatchObject({
        oracles: 'pass',
        regression: 'pass',
        reproduction: 'pass',
      });
      ok(crucible(root, 'archive', 'fix-blank'));
      expect(json(ok(crucible(root, '--json', 'status', 'fix-blank')))).toMatchObject({
        phase: 'archived',
        changeType: 'bugfix',
      });
      const pr = json<{ verdict: string; changes: { change: string }[] }>(ok(await prVerify(root)));
      expect(pr.verdict).toBe('pass');
      expect(pr.changes.map((change) => change.change)).toEqual(['fix-blank']);
    },
  );

  it('a clean-up does the same, judged by the old tests alone', { timeout: TIMEOUT }, async () => {
    const root = approvedRefactor('refactor');
    put(root, SOURCE, 'export const greet = (who) => "Hello, " + who + "!";\n');
    expect(statuses(json(ok(crucible(root, '--json', 'verify', 'tidy'))))).toMatchObject({
      regression: 'pass',
    });
    const specs = readFileSync(join(root, 'openspec/specs/greeting/spec.md'), 'utf8');
    ok(crucible(root, 'archive', 'tidy'));
    expect(readFileSync(join(root, 'openspec/specs/greeting/spec.md'), 'utf8')).toBe(specs);
    expect(json(ok(crucible(root, '--json', 'status', 'tidy')))).toMatchObject({
      phase: 'archived',
      changeType: 'refactor',
    });
    expect(json(ok(await prVerify(root)))).toMatchObject({ verdict: 'pass' });
  });

  it('a bug-fix test that already passes on the old code is refused', { timeout: TIMEOUT }, () => {
    const root = consumer('not-a-bug');
    author(
      root,
      scaffold(root, 'fix-nothing', '--type', 'bugfix'),
      oracle('ORC-greeting-002', BUG_TEST, 'greets Bob', 'reproduces: true\n'),
    );
    put(root, BUG_TEST, testFile('greets Bob', "greet('Bob')", 'Hello, Bob!'));
    ok(crucible(root, 'propose', 'fix-nothing'));
    ok(approve(root, 'fix-nothing'));
    tasks(root, 'fix-nothing');
    const run = crucible(root, 'archive', 'fix-nothing');
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('does not reproduce the bug');
    expect(existsSync(join(root, 'openspec/changes/fix-nothing'))).toBe(true);
  });

  it.each(['requirement', 'approved test'])(
    'a clean-up that adds a %s is refused',
    { timeout: TIMEOUT },
    (added) => {
      const root = consumer(`refactor-adds-${added.replace(' ', '-')}`);
      const plan = scaffold(root, 'tidy', '--type', 'refactor');
      if (added === 'requirement') {
        author(root, plan, 'None.\n');
        put(
          root,
          join(plan.directory, 'specs/greeting/spec.md'),
          SPEC.replaceAll('REQ-greeting-1', 'REQ-greeting-2'),
        );
      } else {
        author(root, plan, oracle('ORC-greeting-002', ORACLES, 'greets Ada'));
      }
      for (const run of [crucible(root, 'propose', 'tidy'), approve(root, 'tidy')]) {
        expect(run.status).not.toBe(0);
        expect(run.stderr + run.stdout).toMatch(/refactor/);
      }
      expect(existsSync(join(root, plan.directory, 'approval.yaml'))).toBe(false);
    },
  );

  it('a clean-up that breaks an old approved test is refused', { timeout: TIMEOUT }, () => {
    const root = approvedRefactor('refactor-breaks');
    put(root, SOURCE, 'export const greet = (name) => `Hi, ${name}!`;\n');
    const run = crucible(root, 'archive', 'tidy');
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/\[FAIL\] regression\n.*ORC-greeting-001/);
  });

  it('a feature without requirements is still refused', { timeout: TIMEOUT }, () => {
    const root = consumer('empty-feature');
    author(root, scaffold(root, 'wish'), oracle('ORC-greeting-002', ORACLES, 'greets Ada'));
    for (const command of ['status', 'propose', 'archive']) {
      const run = crucible(root, command, 'wish');
      expect(run.status, command).not.toBe(0);
      expect(run.status, command).not.toBe(null);
    }
    expect(crucible(root, 'status', 'wish').stderr).toContain('No spec delta');
  });

  it('amend works on a bug fix bound to an existing requirement', { timeout: TIMEOUT }, () => {
    const root = approvedBugfix('amend');
    put(root, 'openspec/changes/fix-blank/design.md', '# Design\n\nTreat blank as world.\n');
    expect(json(ok(crucible(root, '--json', 'amend', 'fix-blank')))).toMatchObject({
      phase: 'ready-for-reseal',
    });
  });

  it('propose --type hands out the matching template', { timeout: TIMEOUT }, () => {
    const root = consumer('templates');
    const ids = (...args: string[]): string[] =>
      scaffold(root, 'new-change', ...args).artifacts.map((artifact) => artifact.id);
    expect(ids()).toEqual(ids('--type', 'feature'));
    expect(ids('--type', 'feature')).toContain('specs');
    for (const type of ['bugfix', 'refactor']) {
      const plan = scaffold(root, 'new-change', '--type', type);
      expect(plan.metadata.content).toBe(`schema: crucible-${type}\n`);
      expect(plan.artifacts.map((artifact) => artifact.id)).toEqual([
        'proposal',
        'design',
        'oracles',
      ]);
      for (const artifact of plan.artifacts) {
        expect(artifact.template).toContain(`crucible-${type}/`);
        expect(existsSync(join(root, artifact.template))).toBe(true);
      }
    }
    // A clean-up has no approved test to write, so it is not told to write one.
    const text = (type: string): string =>
      ok(crucible(root, 'propose', 'new-change', '--type', type)).stdout;
    expect(text('bugfix')).toContain('oracle tests');
    expect(text('refactor')).not.toContain('oracle tests');

    const unknown = crucible(root, 'propose', 'new-change', '--type', 'chore');
    expect(unknown.status).toBe(3);
    expect(unknown.stderr).toContain('feature, bugfix, refactor');
    expect(readdirSync(join(root, 'openspec/changes'))).toEqual(['archive']);
  });

  it('propose refuses a type that does not match the existing change', { timeout: TIMEOUT }, () => {
    const root = consumer('mismatch');
    author(root, scaffold(root, 'tidy', '--type', 'refactor'), 'None.\n');
    const run = crucible(root, 'propose', 'tidy', '--type', 'bugfix');
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('refactor');
    ok(crucible(root, 'propose', 'tidy', '--type', 'refactor'));
    ok(crucible(root, 'propose', 'tidy'));
  });

  it('a half-made archive is undone completely', { timeout: TIMEOUT }, () => {
    const root = approvedRefactor('rollback');
    // The destination already exists: the change must stay exactly as it was.
    const today = new Date().toISOString().slice(0, 10);
    put(root, `openspec/changes/archive/${today}-tidy/note.md`, 'already here\n');
    const before = join(scratch, 'rollback-before');
    cpSync(root, before, { recursive: true });
    expect(crucible(root, 'archive', 'tidy').status).not.toBe(0);
    const diff = spawnSync('diff', ['-r', before, root], { encoding: 'utf8' });
    expect(diff.stdout).toBe('');
  });
});
