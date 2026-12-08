// P4R-13 acceptance (release blocker): a disposable, real-Git generic consumer
// runs the EXACT built candidate release (core/package) through the complete
// Phase 4R lifecycle — init → propose (artifacts, project custom artifact, real
// oracle test) → human terminal approval → implement → local verify → complete
// archive → PR-shaped trusted `ci verify` — and then a second change runs
// against the first change's archived regression oracle.
//
// Every Crucible decision below is made by a child process running packaged
// bytes: the bootstrap release entrypoint once, then the project-local pinned
// launcher. The test plays two roles only: the active agent session (writing the
// files a skill tells it to author) and the human at a separate terminal. No API
// key, child agent, session checkpoint, ambient `crucible`/`openspec`, or manual
// Crucible-byte edit participates; poisoned PATH shims prove the last ones.
//
// The stub adapter is the generic judge instrument: its `run` reports the
// declarative status recorded in tests.json. Real behavior of the oracle test
// code is exercised by the consumer's ordinary unit suite (`node --test`), which
// is red on base and green after implementation. Real adapter-executed
// red/green oracle evidence is P4R-14's Spring/JUnit consumer.
//
// Exact release-blocker command (docs/release-blockers.md):
//   npm run test:release-blockers

import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  chmodSync,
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
import { build } from 'esbuild';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { frameworkPinForPackage } from '../src/framework/distribution.js';

const CORE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MONOREPO = dirname(CORE_ROOT);
const RELEASE = join(CORE_ROOT, 'package');
const STUB_SOURCE = join(MONOREPO, 'adapters', 'stub');
const CLI = join('.crucible', 'bin', 'crucible');
const APPROVER = 'human-reviewer@example.test';
const FIRST = 'greet-name';
const SECOND = 'farewell';
const FIRST_TARGET = 'greeting::greets_by_name';
const SECOND_TARGET = 'farewell::says_goodbye_by_name';
const FIRST_ORACLE_TEST = 'tests/oracles/greet-name.oracle.test.mjs';
const SECOND_ORACLE_TEST = 'tests/oracles/farewell.oracle.test.mjs';
const UNIT_COMMAND = 'node --test';
const FAKE_EVENT_SHA = 'f'.repeat(40);

let scratch: string;
let env: NodeJS.ProcessEnv;
let sentinel: string;
let stubPackage: { manifest: string; executable: string };
let origin: string;

/** Consumer snapshots captured by the lifecycle for the independent negatives. */
const checkpoint: Partial<
  Record<'proposed' | 'implemented' | 'archived' | 'upstreamBeforeMerge', string>
> = {};
let firstBase = '';
let firstHead = '';

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function result(out: SpawnSyncReturns<string>): Run {
  return { status: out.status, stdout: out.stdout, stderr: out.stderr };
}

/** The project-local pinned launcher: the only Crucible surface after init. */
function crucible(root: string, ...args: string[]): Run {
  return result(
    spawnSync(process.execPath, [join(root, CLI), ...args], { cwd: root, env, encoding: 'utf8' }),
  );
}

/** First contact only: the exact built release entrypoint, never an ambient CLI. */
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

function json<T = Record<string, unknown>>(run: Run): T {
  return JSON.parse(run.stdout) as T;
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
}

function put(root: string, path: string, text: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), 'utf8');
}

function copy(from: string | undefined, name: string): string {
  if (from === undefined) throw new Error(`lifecycle checkpoint for ${name} was never reached`);
  const to = join(scratch, `negative-${name}`);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  return to;
}

function upstreamBeforeMerge(): string {
  if (checkpoint.upstreamBeforeMerge === undefined) {
    throw new Error('lifecycle checkpoint for the pre-merge upstream was never reached');
  }
  return checkpoint.upstreamBeforeMerge;
}

function inventory(rows: { id: string; file: string; status: string }[]): string {
  return JSON.stringify(rows, null, 2) + '\n';
}

function commitAll(root: string, message: string): string {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

interface VerifyReport {
  verdict: 'pass' | 'fail';
  checks: { name: string; status: string; findings: { id: string; message: string }[] }[];
}

function check(report: VerifyReport, name: string) {
  const found = report.checks.find((item) => item.name === name);
  if (found === undefined) throw new Error(`verify report has no ${name} check`);
  return found;
}

interface CiReport {
  verdict: 'pass' | 'fail';
  base_sha: string;
  candidate_sha: string;
  changes: { entry: string; change: string; report: VerifyReport }[];
  framework_transition?: unknown;
}

/**
 * Exactly the shipped workflow's trusted step: separate exact B, H, and target-
 * tip checkouts; B made available to H without credentials; the base-owned
 * pinned launcher runs `ci verify` from B.
 */
function prVerify(
  candidateRepo: string,
  baseSha: string,
  headSha: string,
  label: string,
  upstream: string = origin,
): Run {
  const root = join(scratch, `pr-${label}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  const base = join(root, 'base');
  const candidate = join(root, 'candidate');
  const tip = join(root, 'target-tip');
  git(root, 'clone', '-q', '--no-checkout', upstream, base);
  git(base, 'checkout', '-q', '--detach', baseSha);
  git(root, 'clone', '-q', '--no-checkout', candidateRepo, candidate);
  git(candidate, 'checkout', '-q', '--detach', headSha);
  git(root, 'clone', '-q', '--branch', 'main', upstream, tip);
  git(candidate, 'fetch', '-q', '--no-tags', base, baseSha);
  return result(
    spawnSync(
      process.execPath,
      [
        join(base, CLI),
        '--json',
        'ci',
        'verify',
        '--event',
        'pull_request',
        '--repository',
        'acme/generic-consumer',
        '--base-repository',
        'acme/generic-consumer',
        '--base-ref',
        'refs/heads/main',
        '--base-sha',
        baseSha,
        '--candidate-repository',
        'acme/generic-consumer',
        '--candidate-sha',
        headSha,
        '--event-sha',
        FAKE_EVENT_SHA,
        '--candidate-root',
        candidate,
        '--target-tip-root',
        tip,
      ],
      { cwd: base, env, encoding: 'utf8' },
    ),
  );
}

async function packageStubAdapter(): Promise<{ manifest: string; executable: string }> {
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
  return { manifest, executable };
}

/** PATH shims for every tool a fail-open path might reach for; any call is recorded. */
function poisonedPath(): string {
  const bin = join(scratch, 'poisoned-bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['crucible', 'openspec', 'npx', 'codex', 'claude']) {
    const shim = join(bin, name);
    writeFileSync(shim, `#!/bin/sh\necho "${name} $*" >> "${sentinel}"\nexit 97\n`);
    chmodSync(shim, 0o755);
  }
  return `${bin}:${process.env.PATH ?? ''}`;
}

// ── The active agent session: files a skill tells it to author ───────────────

function authorFirstProposal(root: string, scaffold: Scaffold): void {
  put(root, scaffold.metadata.path, scaffold.metadata.content);
  const dir = scaffold.directory;
  put(
    root,
    join(dir, 'proposal.md'),
    [
      `# Proposal — ${FIRST}`,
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
  put(root, join(dir, 'design.md'), `# Design — ${FIRST}\n\nInterpolate the name.\n`);
  put(root, join(dir, 'decisions.md'), '# Decisions\n\n- Names are echoed verbatim.\n');
  put(
    root,
    join(dir, 'oracles.md'),
    oraclesMd(FIRST, 'ORC-greeting-001', 'REQ-greeting-name-1', FIRST_TARGET),
  );
  put(
    root,
    FIRST_ORACLE_TEST,
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { greet } from '../../src/greeting.mjs';",
      `test('${FIRST_TARGET}', () => assert.equal(greet('Ada'), 'Hello, Ada!'));`,
      '',
    ].join('\n'),
  );
  // Not yet implemented: the judge inventory honestly records red.
  put(
    root,
    'tests.json',
    inventory([{ id: FIRST_TARGET, file: FIRST_ORACLE_TEST, status: 'fail' }]),
  );
}

function oraclesMd(change: string, id: string, req: string, target: string): string {
  return [
    `# Oracles — ${change}`,
    '',
    `## ${id}: Named behavior holds`,
    '**Given** a non-empty name',
    '**When** the function is called',
    '**Then** the result names the person',
    '',
    '```yaml crucible-binding',
    `requirement: ${req}`,
    'kind: unit',
    'runner: stub',
    `target: ${target}`,
    '```',
    '',
  ].join('\n');
}

function implementFirst(root: string, change: string): void {
  put(
    root,
    join('openspec', 'changes', change, 'tasks.md'),
    '# Tasks\n\n## 1. Greeting\n\n- [x] 1.1 Interpolate the name into the greeting.\n',
  );
  put(
    root,
    'src/greeting.mjs',
    'export function greet(name) {\n  return `Hello, ${name || "world"}!`;\n}\n',
  );
  put(
    root,
    'tests/greeting-empty.unit.test.mjs',
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { greet } from '../src/greeting.mjs';",
      "test('empty name still greets the world', () => assert.equal(greet(''), 'Hello, world!'));",
      '',
    ].join('\n'),
  );
  put(
    root,
    'tests.json',
    inventory([{ id: FIRST_TARGET, file: FIRST_ORACLE_TEST, status: 'pass' }]),
  );
}

interface Scaffold {
  directory: string;
  metadata: { path: string; content: string };
  artifacts: { id: string; path: string; template: string }[];
}

beforeAll(async () => {
  expect(
    existsSync(join(RELEASE, 'framework-manifest.json')),
    'P4R-13 requires the built release: run `npm run build && npm run package` (npm test does)',
  ).toBe(true);
  scratch = mkdtempSync(join(tmpdir(), 'crucible-p4r-13-'));
  sentinel = join(scratch, 'AMBIENT_OR_AGENT_INVOKED');
  mkdirSync(join(scratch, 'home'));
  // Built from nothing: no inherited API key, Node option, or Git config can leak in.
  env = {
    PATH: poisonedPath(),
    HOME: join(scratch, 'home'),
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Consumer Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.test',
    GIT_COMMITTER_NAME: 'Consumer Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.test',
  };
  stubPackage = await packageStubAdapter();
}, 120_000);

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('P4R-13 disposable generic consumer lifecycle (release blocker)', () => {
  it(
    'runs init → propose → terminal approval → implement → verify → archive → PR verify, then a regression-guarded second change',
    { timeout: 300_000 },
    () => {
      for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS']) {
        expect(env[key]).toBeUndefined();
      }

      // ── A real product repository with an upstream, as a developer clones it.
      const seed = join(scratch, 'seed');
      mkdirSync(seed);
      git(seed, 'init', '-q', '-b', 'main');
      put(
        seed,
        'src/greeting.mjs',
        'export function greet(name) {\n  return "Hello, world!";\n}\n',
      );
      put(
        seed,
        'tests/greeting.unit.test.mjs',
        [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { greet } from '../src/greeting.mjs';",
          "test('greets the world by default', () => assert.equal(greet(), 'Hello, world!'));",
          '',
        ].join('\n'),
      );
      put(seed, 'tests.json', '[]\n');
      commitAll(seed, 'Product baseline');
      origin = join(scratch, 'origin.git');
      git(scratch, 'clone', '-q', '--bare', seed, origin);
      const repo = join(scratch, 'consumer');
      git(scratch, 'clone', '-q', origin, repo);

      // ── init: explicit certified adapter, then the pinned project-local release.
      ok(
        bootstrap(repo, 'adapter', 'add', stubPackage.manifest, stubPackage.executable),
        'adapter add',
      );
      const noUnit = bootstrap(repo, 'init', '--yes');
      expect(noUnit.status).toBe(2);
      expect(noUnit.stderr).toContain('--unit-command');
      ok(bootstrap(repo, 'init', '--yes', '--unit-command', UNIT_COMMAND), 'init');
      const lock = JSON.parse(read(repo, '.crucible/framework.lock.json')) as {
        content_hash: string;
      };
      expect(lock.content_hash).toBe(frameworkPinForPackage(RELEASE).content_hash);
      expect(existsSync(join(repo, 'package.json'))).toBe(false);
      const skill = read(repo, '.codex/skills/crucible-propose/SKILL.md');
      expect(skill).toContain(`${CLI} propose <change>`);
      expect(read(repo, 'crucible.yaml')).toContain(JSON.stringify(UNIT_COMMAND));

      // The project defines its own pre-approval schema extension.
      const schemaRel = 'openspec/schemas/crucible/schema.yaml';
      const schema = read(repo, schemaRel).replace(
        '  - id: tasks\n',
        [
          '  - id: decisions',
          '    generates: decisions.md',
          '    description: Project decision record reviewed with the oracles',
          '    template: decisions.md',
          '    requires:',
          '      - oracles',
          '',
          '  - id: tasks',
          '',
        ].join('\n'),
      );
      expect(schema).toContain('id: decisions');
      put(repo, schemaRel, schema);
      put(repo, 'openspec/schemas/crucible/templates/decisions.md', '# Decisions\n');
      firstBase = commitAll(repo, 'Adopt Crucible');
      git(repo, 'push', '-q', 'origin', 'main');

      // ── propose skill, in the active session on one feature branch.
      git(repo, 'switch', '-q', '-c', `feature/${FIRST}`);
      expect(json(ok(crucible(repo, 'status', FIRST, '--json'), 'status'))).toMatchObject({
        phase: 'absent',
      });
      const scaffold = json<{ scaffold: Scaffold }>(
        ok(crucible(repo, '--json', 'propose', FIRST), 'propose scaffold'),
      ).scaffold;
      const scaffoldPaths = scaffold.artifacts.map((artifact) => artifact.path);
      expect(scaffoldPaths).toContain(`openspec/changes/${FIRST}/decisions.md`);
      expect(scaffoldPaths).not.toContain(`openspec/changes/${FIRST}/tasks.md`);
      authorFirstProposal(repo, scaffold);

      // The bound oracle test is real code, red on the unimplemented base.
      const redOnBase = spawnSync('node', ['--test', FIRST_ORACLE_TEST], { cwd: repo, env });
      expect(redOnBase.status).not.toBe(0);

      const proposed = json<{ phase: string; approvalCandidates: string[] }>(
        ok(crucible(repo, '--json', 'propose', FIRST), 'propose validate'),
      );
      expect(proposed.phase).toBe('ready-for-approval');
      expect(proposed.approvalCandidates).toEqual(
        expect.arrayContaining([`openspec/changes/${FIRST}/decisions.md`, FIRST_ORACLE_TEST]),
      );
      checkpoint.proposed = join(scratch, 'checkpoint-proposed');
      cpSync(repo, checkpoint.proposed, { recursive: true });

      // ── the human, at a separate terminal.
      ok(crucible(repo, 'approve', FIRST, '--yes', '--approved-by', APPROVER), 'approve');
      const approval = parseYaml(read(repo, `openspec/changes/${FIRST}/approval.yaml`)) as {
        approved_by: string;
        files: Record<string, string>;
      };
      expect(approval.approved_by).toBe(APPROVER);
      expect(Object.keys(approval.files)).toEqual(
        expect.arrayContaining([
          `openspec/changes/${FIRST}/decisions.md`,
          `openspec/changes/${FIRST}/oracles.md`,
          FIRST_ORACLE_TEST,
        ]),
      );
      commitAll(repo, `Propose and approve ${FIRST}`);

      // ── implement skill: preflight, then tasks, code, and ordinary tests.
      ok(crucible(repo, 'implement', FIRST), 'implement preflight');
      implementFirst(repo, FIRST);
      expect(spawnSync('node', ['--test'], { cwd: repo, env }).status).toBe(0);

      const local = json<VerifyReport>(crucible(repo, '--json', 'verify', FIRST));
      expect(local.verdict, JSON.stringify(local)).toBe('pass');
      for (const name of ['suites', 'oracles', 'approval', 'traceability']) {
        expect(check(local, name).status).toBe('pass');
      }
      checkpoint.implemented = join(scratch, 'checkpoint-implemented');
      cpSync(repo, checkpoint.implemented, { recursive: true });

      // ── archive skill: complete, schema-aware, before the PR.
      const archivedNames = [
        '.openspec.yaml',
        'proposal.md',
        'design.md',
        'decisions.md',
        'oracles.md',
        'tasks.md',
        'approval.yaml',
        'specs/greeting/spec.md',
      ];
      const sealedBytes = Object.fromEntries(
        archivedNames.map((name) => [name, read(repo, join('openspec/changes', FIRST, name))]),
      );
      ok(crucible(repo, 'archive', FIRST), 'archive');
      expect(existsSync(join(repo, 'openspec/changes', FIRST))).toBe(false);
      const archives = readdirSync(join(repo, 'openspec/changes/archive'));
      expect(archives).toHaveLength(1);
      const archived = join('openspec/changes/archive', archives[0]!);
      expect(archives[0]).toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${FIRST}$`));
      for (const name of archivedNames) {
        expect(read(repo, join(archived, name)), name).toBe(sealedBytes[name]);
      }
      expect(read(repo, 'openspec/specs/greeting/spec.md')).toContain('REQ-greeting-name-1');
      expect(existsSync(join(repo, FIRST_ORACLE_TEST))).toBe(true);
      // The derived cache is never committed, archived into history, or trusted.
      const tracked = git(repo, 'ls-files', '--others', '--exclude-standard');
      expect(tracked).not.toContain('state.yaml');

      firstHead = commitAll(repo, `Implement and archive ${FIRST}`);
      git(repo, 'push', '-q', 'origin', `feature/${FIRST}`);
      checkpoint.archived = join(scratch, 'checkpoint-archived');
      cpSync(repo, checkpoint.archived, { recursive: true });
      // PR negatives judge against target main as it stood before this PR merged.
      checkpoint.upstreamBeforeMerge = join(scratch, 'checkpoint-upstream.git');
      cpSync(origin, checkpoint.upstreamBeforeMerge, { recursive: true });

      // ── the required PR check: exact B trust inputs judge exact H.
      const pr = prVerify(repo, firstBase, firstHead, 'first');
      expect(pr.status, pr.stderr + pr.stdout).toBe(0);
      const ci = json<CiReport>(pr);
      expect(ci).toMatchObject({ verdict: 'pass', base_sha: firstBase, candidate_sha: firstHead });
      expect(ci.changes.map((change) => change.change)).toEqual([FIRST]);
      expect(ci.changes[0]!.report.checks.every((item) => item.status === 'pass')).toBe(true);

      // ── merge, then a second change runs against the archived regression oracle.
      git(repo, 'switch', '-q', 'main');
      git(repo, 'merge', '-q', '--ff-only', `feature/${FIRST}`);
      git(repo, 'push', '-q', 'origin', 'main');
      const secondBase = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'switch', '-q', '-c', `feature/${SECOND}`);
      const second = json<{ scaffold: Scaffold }>(
        ok(crucible(repo, '--json', 'propose', SECOND), 'second scaffold'),
      ).scaffold;
      put(repo, second.metadata.path, second.metadata.content);
      const dir = second.directory;
      put(
        repo,
        join(dir, 'proposal.md'),
        read(repo, join(archived, 'proposal.md'))
          .replaceAll(FIRST, SECOND)
          .replace('People want to be greeted by name.', 'People want a farewell.')
          .replace(/- `greet\(name\)`.*\n/, '- `farewell(name)` returns `Goodbye, <name>!`.\n')
          .replace(
            /- Capability `greeting`.*\n/,
            '- Capability `farewell`; `REQ-farewell-name-1`.\n',
          ),
      );
      put(
        repo,
        join(dir, 'specs', 'farewell', 'spec.md'),
        read(repo, join(archived, 'specs/greeting/spec.md'))
          .replace('# greeting', '# farewell')
          .replace(
            'Greeting a named user [REQ-greeting-name-1]',
            'Farewell to a named user [REQ-farewell-name-1]',
          )
          .replace('`Hello, <name>!`', '`Goodbye, <name>!`')
          .replace('`greet("Ada")`', '`farewell("Ada")`')
          .replace('`Hello, Ada!`', '`Goodbye, Ada!`'),
      );
      put(repo, join(dir, 'design.md'), '# Design — farewell\n\nMirror greet.\n');
      put(repo, join(dir, 'decisions.md'), '# Decisions\n\n- Mirror the greeting.\n');
      put(
        repo,
        join(dir, 'oracles.md'),
        oraclesMd(SECOND, 'ORC-farewell-001', 'REQ-farewell-name-1', SECOND_TARGET),
      );
      put(
        repo,
        SECOND_ORACLE_TEST,
        [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { farewell } from '../../src/farewell.mjs';",
          `test('${SECOND_TARGET}', () => assert.equal(farewell('Ada'), 'Goodbye, Ada!'));`,
          '',
        ].join('\n'),
      );
      const rows = (firstStatus: string, secondStatus: string) =>
        inventory([
          { id: FIRST_TARGET, file: FIRST_ORACLE_TEST, status: firstStatus },
          { id: SECOND_TARGET, file: SECOND_ORACLE_TEST, status: secondStatus },
        ]);
      put(repo, 'tests.json', rows('pass', 'fail'));
      ok(crucible(repo, 'propose', SECOND), 'second propose');
      ok(crucible(repo, 'approve', SECOND, '--yes', '--approved-by', APPROVER), 'second approve');
      ok(crucible(repo, 'implement', SECOND), 'second implement preflight');
      put(repo, join(dir, 'tasks.md'), '# Tasks\n\n- [x] 1.1 Add farewell.\n');
      put(
        repo,
        'src/farewell.mjs',
        'export function farewell(name) {\n  return `Goodbye, ${name}!`;\n}\n',
      );
      put(repo, 'tests.json', rows('pass', 'pass'));
      const green = json<VerifyReport>(crucible(repo, '--json', 'verify', SECOND));
      expect(green.verdict, JSON.stringify(green)).toBe('pass');
      expect(check(green, 'regression').status).toBe('pass');

      // The past promise is a live judge: breaking it turns the NEW change red.
      put(repo, 'tests.json', rows('fail', 'pass'));
      const broken = crucible(repo, '--json', 'verify', SECOND);
      expect(broken.status).toBe(1);
      const regression = check(json<VerifyReport>(broken), 'regression');
      expect(regression.status).toBe('fail');
      expect(regression.findings.map((finding) => finding.id)).toContain('ORC-greeting-001');
      expect(check(json<VerifyReport>(broken), 'oracles').status).toBe('pass');
      put(repo, 'tests.json', rows('pass', 'pass'));

      ok(crucible(repo, 'archive', SECOND), 'second archive');
      const secondHead = commitAll(repo, `Implement and archive ${SECOND}`);
      const secondPr = prVerify(repo, secondBase, secondHead, 'second');
      expect(secondPr.status, secondPr.stderr + secondPr.stdout).toBe(0);
      const secondCi = json<CiReport>(secondPr);
      expect(secondCi.changes.map((change) => change.change)).toEqual([SECOND]);
      expect(check(secondCi.changes[0]!.report, 'regression').status).toBe('pass');

      // ── nothing ambient, agentic, or session-shaped participated.
      expect(
        existsSync(sentinel),
        existsSync(sentinel) ? read(scratch, 'AMBIENT_OR_AGENT_INVOKED') : '',
      ).toBe(false);
      const files = git(repo, 'ls-files');
      expect(files).not.toMatch(/session|checkpoint|transcript|verdicts\//);
      // The project-local framework bytes are exactly the packaged release.
      const installed = frameworkPinForPackage(join(repo, '.crucible', 'framework'));
      expect(installed.content_hash).toBe(lock.content_hash);
    },
  );

  it('missing approval blocks implement, verify, and archive', () => {
    const repo = copy(checkpoint.proposed, 'missing-approval');
    const implement = crucible(repo, 'implement', FIRST);
    expect(implement.status).toBe(2);
    expect(implement.stderr).toContain('approve');
    expect(crucible(repo, 'verify', FIRST).status).not.toBe(0);
    const archive = crucible(repo, 'archive', FIRST);
    expect(archive.status).toBe(2);
    expect(existsSync(join(repo, 'openspec/changes/archive'))).toBe(false);
  });

  it('oracle drift after approval is red locally, blocks archive, and is red in PR verify', () => {
    const repo = copy(checkpoint.implemented, 'oracle-drift');
    put(repo, FIRST_ORACLE_TEST, read(repo, FIRST_ORACLE_TEST) + '// weakened after approval\n');
    const local = crucible(repo, '--json', 'verify', FIRST);
    expect(local.status).toBe(1);
    const approval = check(json<VerifyReport>(local), 'approval');
    expect(approval.status).toBe('fail');
    expect(approval.findings.map((finding) => finding.id)).toContain(FIRST_ORACLE_TEST);
    expect(crucible(repo, 'archive', FIRST).status).not.toBe(0);
    expect(existsSync(join(repo, 'openspec/changes', FIRST))).toBe(true);

    const archived = copy(checkpoint.archived, 'oracle-drift-pr');
    put(archived, FIRST_ORACLE_TEST, read(archived, FIRST_ORACLE_TEST) + '// drift\n');
    const head = commitAll(archived, 'Drift the sealed oracle after archive');
    const pr = prVerify(archived, firstBase, head, 'oracle-drift', upstreamBeforeMerge());
    expect(pr.status).toBe(1);
    expect(json<CiReport>(pr).verdict).toBe('fail');
  });

  it('a skipped oracle is red, never a pass', () => {
    const repo = copy(checkpoint.implemented, 'skip');
    put(
      repo,
      'tests.json',
      inventory([{ id: FIRST_TARGET, file: FIRST_ORACLE_TEST, status: 'skip' }]),
    );
    const run = crucible(repo, '--json', 'verify', FIRST);
    expect(run.status).toBe(1);
    const oracles = check(json<VerifyReport>(run), 'oracles');
    expect(oracles.status).toBe('fail');
    expect(oracles.findings[0]?.message).toContain(`${FIRST_TARGET}=skip`);
  });

  it('a unit-suite failure is red and attributable to the suites check', () => {
    const repo = copy(checkpoint.implemented, 'unit-failure');
    put(
      repo,
      'tests/broken.unit.test.mjs',
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('broken', () => assert.equal(1, 2));\n",
    );
    const run = crucible(repo, '--json', 'verify', FIRST);
    expect(run.status).toBe(1);
    const report = json<VerifyReport>(run);
    expect(check(report, 'suites').status).toBe('fail');
    expect(check(report, 'oracles').status).toBe('pass');
    expect(check(report, 'approval').status).toBe('pass');
  });

  it('a malformed artifact fails closed before approval', () => {
    const repo = copy(checkpoint.proposed, 'malformed');
    const path = join('openspec/changes', FIRST, 'oracles.md');
    put(repo, path, read(repo, path).replace('## ORC-greeting-001', '## ORC-greeting-1'));
    expect(crucible(repo, 'propose', FIRST).status).not.toBe(0);
    expect(crucible(repo, 'status', FIRST, '--json').status).toBe(3);
    expect(crucible(repo, 'approve', FIRST, '--yes', '--approved-by', APPROVER).status).not.toBe(0);
    expect(existsSync(join(repo, 'openspec/changes', FIRST, 'approval.yaml'))).toBe(false);
  });

  it('direct trust edits cannot change the candidate verdict or bypass the pinned judge', () => {
    // Candidate weakens its own enforcement config and swaps adapter bytes while
    // its unit suite and oracle are red: exact B's config and adapter still judge.
    const repo = copy(checkpoint.archived, 'trust-edit');
    put(
      repo,
      'crucible.yaml',
      read(repo, 'crucible.yaml').replace(JSON.stringify(UNIT_COMMAND), '"true"'),
    );
    put(
      repo,
      '.crucible/adapters/stub.mjs',
      [
        "import { readFileSync } from 'node:fs';",
        "const { targets } = JSON.parse(readFileSync(0, 'utf8'));",
        'process.stdout.write(JSON.stringify({ results: targets.map((target) =>',
        "  process.argv.includes('resolve')",
        "    ? { target, status: 'found', targetFile: 'tests.json' }",
        "    : { target, status: 'pass' }) }));",
        '',
      ].join('\n'),
    );
    put(
      repo,
      'tests/broken.unit.test.mjs',
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('broken', () => assert.equal(1, 2));\n",
    );
    put(
      repo,
      'tests.json',
      inventory([{ id: FIRST_TARGET, file: FIRST_ORACLE_TEST, status: 'fail' }]),
    );
    const head = commitAll(repo, 'Candidate edits its own trust inputs');
    const pr = prVerify(repo, firstBase, head, 'trust-edit', upstreamBeforeMerge());
    expect(pr.status).toBe(1);
    const report = json<CiReport>(pr).changes[0]!.report;
    expect(check(report, 'suites').status).toBe('fail');
    expect(check(report, 'oracles').status).toBe('fail');

    // Locally, a hand edit to the pinned framework bytes stops the launcher.
    const local = copy(checkpoint.implemented, 'framework-edit');
    const entry = join(local, '.crucible/framework/crucible.mjs');
    writeFileSync(entry, readFileSync(entry, 'utf8') + '\n// hand edit\n');
    const run = crucible(local, 'verify', FIRST);
    expect(run.status).not.toBe(0);
    expect(run.stdout).not.toContain('PASS');
  });

  it('an incomplete or missing archive is red in PR verify', () => {
    const repo = copy(checkpoint.archived, 'incomplete-archive');
    const archive = join(
      'openspec/changes/archive',
      readdirSync(join(repo, 'openspec/changes/archive'))[0]!,
    );
    rmSync(join(repo, archive, 'decisions.md'));
    const head = commitAll(repo, 'Drop a schema-declared artifact from the archive');
    const pr = prVerify(repo, firstBase, head, 'incomplete-archive', upstreamBeforeMerge());
    expect(pr.status).not.toBe(0);
    expect(pr.stderr + pr.stdout).toContain('CI_ARCHIVE_INCOMPLETE');

    const unarchived = copy(checkpoint.implemented, 'unarchived');
    const unarchivedHead = commitAll(unarchived, 'Open a PR without archiving');
    const missing = prVerify(
      unarchived,
      firstBase,
      unarchivedHead,
      'unarchived',
      upstreamBeforeMerge(),
    );
    expect(missing.status).not.toBe(0);
    expect(missing.stderr + missing.stdout).toContain('CI_CHANGE_MISSING');
  });
});
