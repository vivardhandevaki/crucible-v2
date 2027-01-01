// P4R-14 acceptance (release blocker): a disposable, real-Git Spring Boot/Maven
// consumer runs the EXACT built candidate release (core/package) through the
// same single-branch Phase 4R lifecycle as P4R-13 — init → propose (artifacts,
// project custom artifact, dependency-backed JUnit oracle) → human terminal
// approval → implement → local verify → complete archive → PR-shaped trusted
// `ci verify` — and then a second change runs against the first change's
// archived regression oracle.
//
// Unlike P4R-13's declarative stub judge, every oracle verdict here is real:
// `init` discovers pom.xml and pins the packaged first-party java-junit adapter,
// which discovers targets against Maven's evaluated test classpath (Spring Boot
// test dependencies included) and executes them through Surefire. The oracle is
// red on the unimplemented base and green after implementation, as executed by
// the adapter, not as recorded by the test.
//
// The test plays two roles only: the active agent session (writing the files a
// skill tells it to author) and the human at a separate terminal. No API key,
// child agent, ambient `crucible`/`openspec`, or Crucible-byte edit participates;
// poisoned PATH shims prove the ambient ones are never invoked.
//
// Exact release-blocker command (docs/release-blockers.md):
//   npm run test:release-blockers

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hashAdapterPackage } from '../src/adapters/lockfile.js';
import { frameworkPinForPackage } from '../src/framework/distribution.js';
import { pullRequestPayload, runWorkflowJob } from './support/workflow-runner.js';

const CORE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MONOREPO = dirname(CORE_ROOT);
const RELEASE = join(CORE_ROOT, 'package');
const RELEASE_ADAPTER = join(RELEASE, 'adapters', 'java-junit');
const FIXTURE = join(MONOREPO, 'fixtures', 'spring-hello-world');
const CANNED = join(FIXTURE, 'canned');
const CLI = join('.crucible', 'bin', 'crucible');
const APPROVER = 'human-reviewer@example.test';
const REPOSITORY = 'acme/spring-consumer';
const FIRST = 'greet-world';
const SECOND = 'greet-by-name';
const PKG = join('src', 'main', 'java', 'com', 'crucible', 'hello');
const TEST_PKG = join('src', 'test', 'java', 'com', 'crucible', 'hello');
const SERVICE = join(PKG, 'GreetingService.java');
const FIRST_ORACLE_TEST = join(TEST_PKG, 'GreetingApplicationTest.java');
const SECOND_ORACLE_TEST = join(TEST_PKG, 'NamedGreetingTest.java');
const FIRST_TARGET = 'com.crucible.hello.GreetingApplicationTest#greetsWorldFromSpringContext';
const SECOND_TARGET = 'com.crucible.hello.NamedGreetingTest#greetsByNameFromSpringContext';
const UNIT_COMMAND = 'mvn test';
const FAKE_EVENT_SHA = 'f'.repeat(40);
const JVM_TIMEOUT = 900_000;
const GUIDE = '.crucible/context/propose.md';

let scratch: string;
let env: NodeJS.ProcessEnv;
let sentinel: string;
let origin: string;

/** Consumer snapshots captured by the lifecycle for the independent negatives. */
const checkpoint: Partial<
  Record<
    | 'approved'
    | 'implemented'
    | 'archived'
    | 'upstreamBeforeMerge'
    | 'secondImplemented'
    | 'secondArchived',
    string
  >
> = {};
let firstBase = '';

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Asynchronous child process: JVM-backed Crucible commands run for tens of
 * seconds, and a synchronous spawn would starve Vitest's worker RPC.
 */
function node(entry: string, args: string[], cwd: string, runEnv: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd,
      env: runEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

/** The project-local pinned launcher: the only Crucible surface after init. */
function crucible(root: string, ...args: string[]): Promise<Run> {
  return crucibleWith(env, root, ...args);
}

function crucibleWith(runEnv: NodeJS.ProcessEnv, root: string, ...args: string[]): Promise<Run> {
  return node(join(root, CLI), args, root, runEnv);
}

/** First contact only: the exact built release entrypoint, never an ambient CLI. */
function bootstrap(root: string, ...args: string[]): Promise<Run> {
  return node(join(RELEASE, 'crucible.mjs'), args, root, env);
}

function ok(run: Run, label: string): Run {
  expect(run.status, `${label}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0);
  return run;
}

function json<T = Record<string, unknown>>(run: Run): T {
  try {
    return JSON.parse(run.stdout) as T;
  } catch {
    throw new Error(`expected JSON on stdout\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
  }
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

function commitAll(root: string, message: string): string {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

/** Maven build output is never product source: snapshots and commits exclude it. */
function snapshot(root: string, name: string): string {
  const to = join(scratch, `checkpoint-${name}`);
  cpSync(root, to, { recursive: true, filter: (src) => !src.includes(`${root}/target`) });
  return to;
}

interface VerifyReport {
  verdict: 'pass' | 'fail';
  checks: {
    name: string;
    status: string;
    findings: { id: string; message: string; reason?: string; location?: string }[];
  }[];
}

function check(report: VerifyReport, name: string) {
  const found = report.checks.find((item) => item.name === name);
  if (found === undefined) throw new Error(`verify report has no ${name} check`);
  return found;
}

function messages(report: VerifyReport, name: string): string {
  return check(report, name)
    .findings.map((finding) => `${finding.id}: ${finding.message}`)
    .join('\n');
}

interface CiReport {
  verdict: 'pass' | 'fail';
  base_sha: string;
  candidate_sha: string;
  changes: { entry: string; change: string; report: VerifyReport }[];
}

/**
 * The shipped workflow, executed as GitHub runs it (P4R-14B): the consumer's
 * installed `.github/workflows/crucible.yml` at B is read from upstream, its
 * identity step reads the `pull_request` payload from GITHUB_EVENT_PATH, B/H/
 * target-tip are checked out, B is made available to H, and the base-owned
 * pinned launcher runs `ci verify` from B. The result is the final step's.
 */
async function prVerify(
  candidateRepo: string,
  baseSha: string,
  headSha: string,
  label: string,
  upstream: string = origin,
): Promise<Run> {
  const root = join(scratch, `pr-${label}`);
  rmSync(root, { recursive: true, force: true });
  const run = await runWorkflowJob({
    workflow: git(upstream, 'show', `${baseSha}:.github/workflows/crucible.yml`),
    job: 'advisory',
    eventName: 'pull_request',
    eventPayload: pullRequestPayload({ repository: REPOSITORY, baseRef: 'main', baseSha, headSha }),
    repository: REPOSITORY,
    eventSha: FAKE_EVENT_SHA,
    env,
    resolveCheckout: (_repository, ref) => (ref === headSha ? candidateRepo : upstream),
    workspace: root,
  });
  return run.last;
}

/** PATH shims for every tool a fail-open path might reach for; any call is recorded. */
function poisonedBin(): string {
  const bin = join(scratch, 'poisoned-bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['crucible', 'openspec', 'npx', 'codex', 'claude']) {
    const shim = join(bin, name);
    writeFileSync(shim, `#!/bin/sh\necho "${name} $*" >> "${sentinel}"\nexit 97\n`);
    chmodSync(shim, 0o755);
  }
  return bin;
}

/** A PATH carrying only Node and Git: the JVM build tool is absent. */
function pathWithoutJvmTools(): string {
  const bin = join(scratch, 'no-jvm-bin');
  mkdirSync(bin, { recursive: true });
  const gitPath = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  symlinkSync(process.execPath, join(bin, 'node'));
  symlinkSync(gitPath, join(bin, 'git'));
  return `${poisonedBin()}:${bin}`;
}

/**
 * The isolated HOME gets a Maven settings file that reuses the host's local
 * artifact repository (or CRUCIBLE_MAVEN_REPO), so Spring Boot dependencies are
 * not re-downloaded per run. No other user Maven configuration leaks in.
 */
function isolatedMavenHome(home: string): void {
  const repository = process.env['CRUCIBLE_MAVEN_REPO'] ?? join(homedir(), '.m2', 'repository');
  put(
    home,
    '.m2/settings.xml',
    [
      '<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0">',
      `  <localRepository>${repository}</localRepository>`,
      '</settings>',
      '',
    ].join('\n'),
  );
}

// ── The active agent session: files a skill tells it to author ───────────────

interface Scaffold {
  directory: string;
  metadata: { path: string; content: string };
  artifacts: { id: string; path: string; template: string }[];
}

function canned(rel: string): string {
  return readFileSync(join(CANNED, rel), 'utf8');
}

function authorFirstProposal(root: string, scaffold: Scaffold): void {
  put(root, scaffold.metadata.path, scaffold.metadata.content);
  const dir = scaffold.directory;
  const from = join('openspec', 'changes', FIRST);
  for (const name of ['proposal.md', 'design.md', 'oracles.md', 'specs/greeting/spec.md']) {
    put(root, join(dir, name), canned(join(from, name)));
  }
  put(root, join(dir, 'decisions.md'), '# Decisions\n\n- The greeting is a Spring bean.\n');
  // The dependency-backed JUnit oracle: @SpringBootTest from spring-boot-starter-test.
  put(root, FIRST_ORACLE_TEST, canned(FIRST_ORACLE_TEST));
}

function implementFirst(root: string): void {
  put(
    root,
    join('openspec', 'changes', FIRST, 'tasks.md'),
    '# Tasks\n\n## 1. Greeting\n\n- [x] 1.1 Return the approved greeting from GreetingService.\n',
  );
  put(root, SERVICE, serviceSource('"Hello, world!"'));
  // An ordinary, freely mutable unit test written during implementation.
  put(
    root,
    join(TEST_PKG, 'GreetingServiceTest.java'),
    [
      'package com.crucible.hello;',
      '',
      'import static org.junit.jupiter.api.Assertions.assertTrue;',
      '',
      'import org.junit.jupiter.api.Test;',
      '',
      'class GreetingServiceTest {',
      '    @Test',
      '    void greetingEndsWithBang() {',
      '        assertTrue(new GreetingService().greet().endsWith("!"));',
      '    }',
      '}',
      '',
    ].join('\n'),
  );
}

function serviceSource(world: string, named?: string): string {
  return [
    'package com.crucible.hello;',
    '',
    'import org.springframework.stereotype.Service;',
    '',
    '@Service',
    'public class GreetingService {',
    '    public String greet() {',
    `        return ${world};`,
    '    }',
    ...(named === undefined
      ? []
      : ['', '    public String greet(String name) {', `        return ${named};`, '    }']),
    '}',
    '',
  ].join('\n');
}

function authorSecondProposal(root: string, scaffold: Scaffold): void {
  put(root, scaffold.metadata.path, scaffold.metadata.content);
  const dir = scaffold.directory;
  put(
    root,
    join(dir, 'proposal.md'),
    [
      `# Proposal — ${SECOND}`,
      '',
      '## Why',
      '',
      'People want to be greeted by name, not only as the world.',
      '',
      '## What Changes',
      '',
      '- `GreetingService.greet(name)` returns `Hello, <name>!`.',
      '',
      '## Impact',
      '',
      '- Capability `named-greeting`; requirement `REQ-named-greeting-1`; oracle `ORC-named-greeting-001`.',
      '',
      '## Unspecified',
      '',
      '- Blank or null names.',
      '',
      '## Seams',
      '',
      '- The Spring application context.',
      '',
    ].join('\n'),
  );
  put(
    root,
    join(dir, 'specs', 'named-greeting', 'spec.md'),
    [
      '# named-greeting',
      '',
      '## ADDED Requirements',
      '',
      '### Requirement: Named greeting [REQ-named-greeting-1]',
      '',
      'The Spring-managed greeting service SHALL return `Hello, <name>!` for a non-empty name.',
      '',
      '#### Scenario: A name is provided',
      '',
      '- **GIVEN** the Spring Boot application context is running',
      '- **WHEN** the greeting service greets `Ada`',
      '- **THEN** the response is exactly `Hello, Ada!`',
      '',
    ].join('\n'),
  );
  put(root, join(dir, 'design.md'), `# Design — ${SECOND}\n\nOverload greet with a name.\n`);
  put(root, join(dir, 'decisions.md'), '# Decisions\n\n- Names are echoed verbatim.\n');
  put(
    root,
    join(dir, 'oracles.md'),
    [
      `# Oracles — ${SECOND}`,
      '',
      '## ORC-named-greeting-001: Spring context greets by name',
      '',
      '**Given** the Spring Boot application context is running',
      '**When** the greeting service greets `Ada`',
      '**Then** it returns `Hello, Ada!`',
      '',
      '```yaml crucible-binding',
      'requirement: REQ-named-greeting-1',
      'kind: integration',
      'runner: junit',
      `target: ${SECOND_TARGET}`,
      '```',
      '',
    ].join('\n'),
  );
  // Compiles on the base (reflection, not a direct call) and every step is an
  // assertion, so the base red is an assertion failure, not a test error.
  put(
    root,
    SECOND_ORACLE_TEST,
    [
      'package com.crucible.hello;',
      '',
      'import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;',
      'import static org.junit.jupiter.api.Assertions.assertEquals;',
      '',
      'import java.lang.reflect.Method;',
      'import org.junit.jupiter.api.Test;',
      'import org.springframework.beans.factory.annotation.Autowired;',
      'import org.springframework.boot.test.context.SpringBootTest;',
      '',
      '@SpringBootTest',
      'class NamedGreetingTest {',
      '    @Autowired',
      '    private GreetingService greetingService;',
      '',
      '    @Test',
      '    void greetsByNameFromSpringContext() {',
      '        Method greet = assertDoesNotThrow(',
      '            () -> GreetingService.class.getMethod("greet", String.class));',
      '        assertEquals("Hello, Ada!", assertDoesNotThrow(() -> greet.invoke(greetingService, "Ada")));',
      '    }',
      '}',
      '',
    ].join('\n'),
  );
}

beforeAll(() => {
  expect(
    existsSync(join(RELEASE, 'framework-manifest.json')),
    'P4R-14 requires the built release: run `npm run build && npm run package`',
  ).toBe(true);
  expect(
    existsSync(join(RELEASE_ADAPTER, 'java-junit.mjs')),
    'P4R-14 requires the packaged java-junit adapter inside the release',
  ).toBe(true);
  for (const tool of ['java', 'mvn']) {
    const probe = spawnSync(tool, tool === 'java' ? ['-version'] : ['-v'], { encoding: 'utf8' });
    expect(probe.status, `P4R-14 requires ${tool} on PATH (framework CI provisions JDK 17)`).toBe(
      0,
    );
  }
  scratch = mkdtempSync(join(tmpdir(), 'crucible-p4r-14-'));
  sentinel = join(scratch, 'AMBIENT_OR_AGENT_INVOKED');
  const home = join(scratch, 'home');
  mkdirSync(home);
  isolatedMavenHome(home);
  // Built from nothing: no inherited API key, Node option, or Git config can leak
  // in. JAVA_HOME is the only toolchain variable passed through.
  env = {
    PATH: `${poisonedBin()}:${process.env['PATH'] ?? ''}`,
    HOME: home,
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Consumer Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.test',
    GIT_COMMITTER_NAME: 'Consumer Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.test',
    ...(process.env['JAVA_HOME'] ? { JAVA_HOME: process.env['JAVA_HOME'] } : {}),
  };
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('P4R-14 disposable Spring Boot/JUnit consumer lifecycle (release blocker)', () => {
  it(
    'runs init → propose → terminal approval → red → implement → green → archive → PR verify, then a regression-guarded second change',
    { timeout: JVM_TIMEOUT },
    async () => {
      for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS']) {
        expect(env[key]).toBeUndefined();
      }

      // ── A real Spring Boot/Maven repository with an upstream.
      const seed = join(scratch, 'seed');
      cpSync(FIXTURE, seed, {
        recursive: true,
        filter: (src) => !src.startsWith(CANNED) && !src.startsWith(join(FIXTURE, 'target')),
      });
      put(seed, '.gitignore', 'target/\n');
      git(seed, 'init', '-q', '-b', 'main');
      commitAll(seed, 'Spring Boot product baseline');
      origin = join(scratch, 'origin.git');
      git(scratch, 'clone', '-q', '--bare', seed, origin);
      const repo = join(scratch, 'consumer');
      git(scratch, 'clone', '-q', origin, repo);

      // ── init: pom.xml discovers the first-party adapter; packaged bytes are pinned.
      const initRun = ok(await bootstrap(repo, 'init', '--yes'), 'init');
      // UX exit: every next step init and the managed AGENTS.md block advertise is
      // the project-local launcher form the generated skills use — never an
      // ambient `crucible`, never an argument the command does not accept.
      expect(initRun.stdout).toContain('crucible-propose');
      expect(initRun.stdout).toContain(`${CLI} propose <change>`);
      const agents = read(repo, 'AGENTS.md');
      for (const text of [initRun.stdout, agents]) {
        expect(text).not.toContain('"<intent>"');
        expect(text).not.toMatch(/`crucible (status|propose|approve|implement|verify|archive)\b/);
      }
      for (const verb of ['status', 'propose', 'approve', 'implement', 'verify', 'archive']) {
        expect(agents).toContain(`${CLI} ${verb} <change>`);
      }
      expect(agents).toMatch(/separate terminal/i);
      const lock = JSON.parse(read(repo, '.crucible/framework.lock.json')) as {
        content_hash: string;
      };
      expect(lock.content_hash).toBe(frameworkPinForPackage(RELEASE).content_hash);
      const adapters = parseYaml(read(repo, '.crucible/adapters.lock.yaml')) as {
        adapters: Record<string, { content_hash: string; manifest: string; executable: string }>;
      };
      expect(Object.keys(adapters.adapters)).toEqual(['java-junit']);
      const pin = adapters.adapters['java-junit']!;
      expect(pin.content_hash).toBe(
        hashAdapterPackage(
          join(RELEASE_ADAPTER, 'crucible-adapter.yaml'),
          join(RELEASE_ADAPTER, 'java-junit.mjs'),
        ),
      );
      expect(hashAdapterPackage(join(repo, pin.manifest), join(repo, pin.executable))).toBe(
        pin.content_hash,
      );
      expect(read(repo, 'crucible.yaml')).toContain(UNIT_COMMAND);
      expect(existsSync(join(repo, 'package.json'))).toBe(false);
      for (const skill of ['propose', 'implement', 'archive']) {
        expect(read(repo, `.agents/skills/crucible-${skill}/SKILL.md`)).toContain(CLI);
      }

      // The project defines its own pre-approval schema extension.
      const schemaRel = 'openspec/schemas/crucible/schema.yaml';
      put(
        repo,
        schemaRel,
        read(repo, schemaRel).replace(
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
        ),
      );
      put(repo, 'openspec/schemas/crucible/templates/decisions.md', '# Decisions\n');
      firstBase = commitAll(repo, 'Adopt Crucible');
      git(repo, 'push', '-q', 'origin', 'main');

      // ── propose skill, in the active session on one feature branch.
      git(repo, 'switch', '-q', '-c', `feature/${FIRST}`);
      expect(json(ok(await crucible(repo, 'status', FIRST, '--json'), 'status'))).toMatchObject({
        phase: 'absent',
      });
      const scaffold = json<{ scaffold: Scaffold }>(
        ok(await crucible(repo, '--json', 'propose', FIRST), 'propose scaffold'),
      ).scaffold;
      expect(scaffold.artifacts.map((artifact) => artifact.path)).toContain(
        `openspec/changes/${FIRST}/decisions.md`,
      );
      // Issue #88: every surface names the installed writing guide.
      for (const text of [
        ok(await crucible(repo, 'propose', FIRST), 'propose text').stdout,
        ok(await crucible(repo, '--json', 'propose', FIRST), 'propose json').stdout,
        agents,
        read(repo, '.agents/skills/crucible-propose/SKILL.md'),
        read(repo, '.claude/commands/crucible-propose.md'),
      ]) {
        expect(text).toContain(GUIDE);
      }
      authorFirstProposal(repo, scaffold);

      const proposed = json<{ phase: string; approvalCandidates: string[] }>(
        ok(await crucible(repo, '--json', 'propose', FIRST), 'propose validate'),
      );
      expect(proposed.phase).toBe('ready-for-approval');
      expect(proposed.approvalCandidates).toEqual(
        expect.arrayContaining([`openspec/changes/${FIRST}/decisions.md`, FIRST_ORACLE_TEST]),
      );

      // ── the human, at a separate terminal.
      ok(await crucible(repo, 'approve', FIRST, '--yes', '--approved-by', APPROVER), 'approve');
      const approval = parseYaml(read(repo, `openspec/changes/${FIRST}/approval.yaml`)) as {
        approved_by: string;
        files: Record<string, string>;
      };
      expect(approval.approved_by).toBe(APPROVER);
      expect(Object.keys(approval.files)).toEqual(
        expect.arrayContaining([`openspec/changes/${FIRST}/decisions.md`, FIRST_ORACLE_TEST]),
      );
      commitAll(repo, `Propose and approve ${FIRST}`);
      checkpoint.approved = snapshot(repo, 'approved');

      // ── implement preflight, then the sealed oracle is RED on the base, as
      // executed by the adapter (real Spring context, real assertion failure).
      ok(await crucible(repo, 'implement', FIRST), 'implement preflight');
      const red = await crucible(repo, '--json', 'verify', FIRST);
      expect(red.status, red.stderr).toBe(1);
      const redReport = json<VerifyReport>(red);
      expect(check(redReport, 'oracles').status).toBe('fail');
      expect(messages(redReport, 'oracles')).toContain(`${FIRST_TARGET}=fail`);
      // Issue #80: the report says why, and where.
      expect(check(redReport, 'oracles').findings[0]).toMatchObject({
        reason: 'expected: <Hello, world!> but was: <Not implemented>',
        location: expect.stringMatching(/^GreetingApplicationTest\.java:\d+$/) as string,
      });
      expect(check(redReport, 'suites').findings[0]!.reason).toContain('Not implemented');
      expect(check(redReport, 'approval').status).toBe('pass');

      implementFirst(repo);
      const local = json<VerifyReport>(await crucible(repo, '--json', 'verify', FIRST));
      expect(local.verdict, JSON.stringify(local, null, 2)).toBe('pass');
      for (const name of ['suites', 'oracles', 'approval', 'traceability']) {
        expect(check(local, name).status).toBe('pass');
      }
      checkpoint.implemented = snapshot(repo, 'implemented');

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
      ok(await crucible(repo, 'archive', FIRST), 'archive');
      expect(existsSync(join(repo, 'openspec/changes', FIRST))).toBe(false);
      const archives = readdirSync(join(repo, 'openspec/changes/archive'));
      expect(archives).toHaveLength(1);
      expect(archives[0]).toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${FIRST}$`));
      const archived = join('openspec/changes/archive', archives[0]!);
      for (const name of archivedNames) {
        expect(read(repo, join(archived, name)), name).toBe(sealedBytes[name]);
      }
      expect(read(repo, 'openspec/specs/greeting/spec.md')).toContain('REQ-greeting-world-1');
      expect(existsSync(join(repo, FIRST_ORACLE_TEST))).toBe(true);
      expect(git(repo, 'status', '--porcelain', '--ignored')).not.toContain('state.yaml\n?');

      const firstHead = commitAll(repo, `Implement and archive ${FIRST}`);
      expect(git(repo, 'ls-files')).not.toMatch(/^target\//m);
      git(repo, 'push', '-q', 'origin', `feature/${FIRST}`);
      checkpoint.archived = snapshot(repo, 'archived');
      checkpoint.upstreamBeforeMerge = join(scratch, 'checkpoint-upstream.git');
      cpSync(origin, checkpoint.upstreamBeforeMerge, { recursive: true });

      // ── the required PR check: exact B trust inputs judge exact H.
      const pr = await prVerify(repo, firstBase, firstHead, 'first');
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
        ok(await crucible(repo, '--json', 'propose', SECOND), 'second scaffold'),
      ).scaffold;
      authorSecondProposal(repo, second);
      ok(await crucible(repo, 'propose', SECOND), 'second propose');
      ok(
        await crucible(repo, 'approve', SECOND, '--yes', '--approved-by', APPROVER),
        'second approve',
      );
      ok(await crucible(repo, 'implement', SECOND), 'second implement preflight');

      const secondRed = await crucible(repo, '--json', 'verify', SECOND);
      expect(secondRed.status).toBe(1);
      const secondRedReport = json<VerifyReport>(secondRed);
      expect(messages(secondRedReport, 'oracles')).toContain(`${SECOND_TARGET}=fail`);
      expect(check(secondRedReport, 'regression').status).toBe('pass');

      put(repo, join(second.directory, 'tasks.md'), '# Tasks\n\n- [x] 1.1 Greet by name.\n');
      put(repo, SERVICE, serviceSource('"Hello, world!"', '"Hello, " + name + "!"'));
      const green = json<VerifyReport>(await crucible(repo, '--json', 'verify', SECOND));
      expect(green.verdict, JSON.stringify(green, null, 2)).toBe('pass');
      expect(check(green, 'regression').status).toBe('pass');

      // The past promise is a live, executed judge: breaking it turns the NEW change red.
      put(repo, SERVICE, serviceSource('"Hi, world!"', '"Hello, " + name + "!"'));
      const broken = await crucible(repo, '--json', 'verify', SECOND);
      expect(broken.status).toBe(1);
      const brokenReport = json<VerifyReport>(broken);
      expect(check(brokenReport, 'regression').status).toBe('fail');
      expect(check(brokenReport, 'regression').findings.map((f) => f.id)).toContain(
        'ORC-greeting-001',
      );
      expect(check(brokenReport, 'oracles').status).toBe('pass');
      put(repo, SERVICE, serviceSource('"Hello, world!"', '"Hello, " + name + "!"'));

      checkpoint.secondImplemented = snapshot(repo, 'second-implemented');

      ok(await crucible(repo, 'archive', SECOND), 'second archive');
      const secondArchive = readdirSync(join(repo, 'openspec/changes/archive')).find((name) =>
        name.endsWith(SECOND),
      );
      expect(secondArchive).toBeDefined();
      expect(
        existsSync(join(repo, 'openspec/changes/archive', secondArchive!, 'decisions.md')),
      ).toBe(true);
      const secondHead = commitAll(repo, `Implement and archive ${SECOND}`);
      const secondPr = await prVerify(repo, secondBase, secondHead, 'second');
      expect(secondPr.status, secondPr.stderr + secondPr.stdout).toBe(0);
      const secondCi = json<CiReport>(secondPr);
      expect(secondCi.changes.map((change) => change.change)).toEqual([SECOND]);
      expect(check(secondCi.changes[0]!.report, 'regression').status).toBe('pass');

      checkpoint.secondArchived = snapshot(repo, 'second-archived');

      // ── nothing ambient, agentic, or session-shaped participated.
      expect(existsSync(sentinel), existsSync(sentinel) ? readFileSync(sentinel, 'utf8') : '').toBe(
        false,
      );
      expect(git(repo, 'ls-files')).not.toMatch(/session|checkpoint|transcript|verdicts\//);
      const installed = frameworkPinForPackage(join(repo, '.crucible', 'framework'));
      expect(installed.content_hash).toBe(lock.content_hash);
    },
  );

  it('missing approval blocks implement and archive', { timeout: JVM_TIMEOUT }, async () => {
    const repo = copy(checkpoint.approved, 'missing-approval');
    rmSync(join(repo, 'openspec/changes', FIRST, 'approval.yaml'));
    const implement = await crucible(repo, 'implement', FIRST);
    expect(implement.status).toBe(2);
    expect(implement.stderr).toContain(`${CLI} approve ${FIRST}`);
    expect((await crucible(repo, 'archive', FIRST)).status).toBe(2);
    expect(existsSync(join(repo, 'openspec/changes/archive'))).toBe(false);
  });

  it(
    'a @Disabled JUnit oracle is an executed skip and red, never a pass',
    { timeout: JVM_TIMEOUT },
    async () => {
      const repo = copy(checkpoint.implemented, 'disabled-oracle');
      put(
        repo,
        FIRST_ORACLE_TEST,
        read(repo, FIRST_ORACLE_TEST).replace(
          '    @Test\n',
          '    @org.junit.jupiter.api.Disabled("skip negative")\n    @Test\n',
        ),
      );
      const run = await crucible(repo, '--json', 'verify', FIRST);
      expect(run.status).toBe(1);
      const report = json<VerifyReport>(run);
      expect(check(report, 'oracles').status).toBe('fail');
      expect(messages(report, 'oracles')).toContain(`${FIRST_TARGET}=skip`);
      // The edit is also attributable to the seal it broke.
      expect(check(report, 'approval').findings.map((f) => f.id)).toContain(FIRST_ORACLE_TEST);
    },
  );

  it(
    'a Java compile failure fails closed and is attributable, never a pass',
    { timeout: JVM_TIMEOUT },
    async () => {
      const repo = copy(checkpoint.implemented, 'compile-failure');
      put(repo, SERVICE, read(repo, SERVICE).replace('return "Hello, world!";', 'return;'));
      const run = await crucible(repo, '--json', 'verify', FIRST);
      // Discovery cannot run against uncompilable code: the judge aborts with
      // the adapter's error envelope, which names the build step and the source
      // line, and no report (pass or otherwise) is emitted.
      expect(run.status).toBe(3);
      expect(run.stdout).toBe('');
      const error = (
        JSON.parse(run.stderr) as { error: { code: string; message: string; hint: string } }
      ).error;
      expect(error.code).toBe('ADAPTER_TRANSPORT');
      expect(error.message).toContain('`mvn test-compile` failed');
      expect(error.message).toMatch(/GreetingService\.java:\[\d+,\d+\]/);
      // U4: the hint sends the reader to the reported project build failure.
      expect(error.hint).toMatch(/project/i);
      expect(error.hint).not.toMatch(/^The adapter is part of the TCB/);
    },
  );

  it(
    'an ordinary JUnit failure is red and attributable to the suites check',
    { timeout: JVM_TIMEOUT },
    async () => {
      const repo = copy(checkpoint.implemented, 'unit-failure');
      put(
        repo,
        join(TEST_PKG, 'BrokenTest.java'),
        [
          'package com.crucible.hello;',
          '',
          'import static org.junit.jupiter.api.Assertions.assertEquals;',
          '',
          'import org.junit.jupiter.api.Test;',
          '',
          'class BrokenTest {',
          '    @Test',
          '    void broken() {',
          '        assertEquals(1, 2);',
          '    }',
          '}',
          '',
        ].join('\n'),
      );
      const run = await crucible(repo, '--json', 'verify', FIRST);
      expect(run.status).toBe(1);
      const report = json<VerifyReport>(run);
      expect(check(report, 'suites').status).toBe('fail');
      expect(check(report, 'suites').findings[0]!.reason).toContain('BrokenTest.broken');
      expect(check(report, 'oracles').status).toBe('pass');
      expect(check(report, 'approval').status).toBe('pass');
    },
  );

  it(
    'a missing JVM build tool fails closed and names the tool, never a pass',
    { timeout: JVM_TIMEOUT },
    async () => {
      const repo = copy(checkpoint.implemented, 'no-maven');
      const run = await crucibleWith(
        { ...env, PATH: pathWithoutJvmTools() },
        repo,
        '--json',
        'verify',
        FIRST,
      );
      expect(run.status).not.toBe(0);
      expect(run.stdout).not.toMatch(/"verdict":\s*"pass"/);
      expect(run.stdout + run.stderr).toMatch(/mvn/);
    },
  );

  it(
    "the installed guide's Java example passes propose as written and its tests fail for the missing behavior (#88)",
    { timeout: JVM_TIMEOUT },
    async () => {
      const repo = copy(checkpoint.approved, 'guide-example');
      const change = 'shipping-fee';
      const dir = join('openspec/changes', change);
      for (const name of ['proposal.md', 'design.md', 'decisions.md']) {
        put(repo, join(dir, name), read(repo, join('openspec/changes', FIRST, name)));
      }
      put(repo, join(dir, '.openspec.yaml'), 'schema: crucible\n');
      // Each example block follows a line that names its file.
      const files = [
        ...read(repo, GUIDE).matchAll(/^`([^`\n]+)`:\n\n(`{3,})\w*\n([\s\S]*?)\n\2$/gm),
      ].map(([, path, , text]) => [path!.replace('<change>', change), text! + '\n'] as const);
      expect(files.map(([path]) => path.split('/').at(-1))).toEqual([
        'spec.md',
        'oracles.md',
        'ShippingFeeTest.java',
        'ShippingFee.java',
      ]);
      for (const [path, text] of files) put(repo, path, text);
      expect(json(ok(await crucible(repo, '--json', 'propose', change), 'example'))).toMatchObject({
        phase: 'ready-for-approval',
      });

      const tests = spawnSync('mvn', ['-q', 'test', '-Dtest=ShippingFeeTest'], {
        cwd: repo,
        env,
        encoding: 'utf8',
      });
      expect(tests.status).not.toBe(0);
      expect(tests.stdout).toMatch(/Tests run: 3, Failures: 1, Errors: 2/);

      // Without the placeholder the test does not compile, and propose says what to add.
      rmSync(join(repo, files[3]![0]));
      const missing = await crucible(repo, 'propose', change);
      expect(missing.status).toBe(3);
      expect(missing.stderr).toContain('ShippingFee');
      expect(missing.stderr).toMatch(/hint: .*placeholder/);
    },
  );

  it(
    'an edited old approved test is red although every test passes, locally and in PR verify (#73)',
    { timeout: JVM_TIMEOUT },
    async () => {
      // Break the first promise and edit its approved test to match: archive re-runs
      // verify, refuses, and names the file and the change that approved it.
      const breakPromise = (repo: string): string => {
        const test = read(repo, FIRST_ORACLE_TEST).replace('Hello, world!', 'Hi, world!');
        put(repo, FIRST_ORACLE_TEST, test);
        put(repo, SERVICE, serviceSource('"Hi, world!"', '"Hello, " + name + "!"'));
        return test;
      };
      const local = copy(checkpoint.secondImplemented, 'edited-old-test');
      breakPromise(local);
      const refused = await crucible(local, 'archive', SECOND);
      expect(refused.status, refused.stdout + refused.stderr).toBe(2);
      expect(refused.stderr).toContain(FIRST_ORACLE_TEST);
      expect(refused.stderr).toContain(`${FIRST} approved it`);
      expect(existsSync(join(local, 'openspec/changes', SECOND))).toBe(true);

      // A PR that also rewrites the archived approval to match is still refused,
      // because the PR check reads that approval from B.
      const rewritten = copy(checkpoint.secondArchived, 'rewritten-approval');
      const base = git(rewritten, 'rev-parse', 'HEAD~1');
      const entry = readdirSync(join(rewritten, 'openspec/changes/archive')).find((name) =>
        name.endsWith(FIRST),
      )!;
      const approvalPath = join('openspec/changes/archive', entry, 'approval.yaml');
      const sealed = (parseYaml(read(rewritten, approvalPath)) as { files: Record<string, string> })
        .files[FIRST_ORACLE_TEST]!;
      const edited = breakPromise(rewritten);
      const forged = createHash('sha256').update(edited).digest('hex');
      put(rewritten, approvalPath, read(rewritten, approvalPath).replace(sealed, forged));
      const head = commitAll(rewritten, 'Edit an old test and its approval');
      const pr = await prVerify(rewritten, base, head, 'rewritten');
      expect(pr.status, pr.stderr + pr.stdout).toBe(1);
      const report = json<CiReport>(pr).changes[0]!.report;
      expect(check(report, 'regression').findings.map((f) => f.id)).toEqual(
        expect.arrayContaining([FIRST_ORACLE_TEST, approvalPath]),
      );
    },
  );

  it(
    'PR verify: oracle drift, a missing archive, and candidate trust edits stay red',
    { timeout: JVM_TIMEOUT },
    async () => {
      // A sealed JUnit oracle weakened after archive.
      const drift = copy(checkpoint.archived, 'oracle-drift');
      put(
        drift,
        FIRST_ORACLE_TEST,
        read(drift, FIRST_ORACLE_TEST).replace(
          'assertEquals("Hello, world!", greetingService.greet());',
          'assertEquals(greetingService.greet(), greetingService.greet());',
        ),
      );
      const driftHead = commitAll(drift, 'Weaken the sealed oracle after archive');
      const driftPr = await prVerify(
        drift,
        firstBase,
        driftHead,
        'oracle-drift',
        upstreamBeforeMerge(),
      );
      expect(driftPr.status).toBe(1);
      expect(json<CiReport>(driftPr).verdict).toBe('fail');

      // A PR that never archived its change.
      const unarchived = copy(checkpoint.implemented, 'unarchived');
      const unarchivedHead = commitAll(unarchived, 'Open a PR without archiving');
      const missing = await prVerify(
        unarchived,
        firstBase,
        unarchivedHead,
        'unarchived',
        upstreamBeforeMerge(),
      );
      expect(missing.status).not.toBe(0);
      expect(missing.stderr + missing.stdout).toContain('CI_CHANGE_MISSING');

      // The candidate weakens its unit command and swaps adapter bytes while its
      // product is broken: exact B's config and pinned java-junit still judge.
      const trust = copy(checkpoint.archived, 'trust-edit');
      put(
        trust,
        'crucible.yaml',
        read(trust, 'crucible.yaml').replace(JSON.stringify(UNIT_COMMAND), '"true"'),
      );
      const adapterPath = join(trust, '.crucible/adapters/java-junit.mjs');
      expect(existsSync(adapterPath)).toBe(true);
      put(
        trust,
        '.crucible/adapters/java-junit.mjs',
        [
          "import { readFileSync } from 'node:fs';",
          "const { targets } = JSON.parse(readFileSync(0, 'utf8'));",
          'process.stdout.write(JSON.stringify({ results: targets.map((target) =>',
          "  process.argv.includes('resolve')",
          `    ? { target, status: 'found', targetFile: ${JSON.stringify(FIRST_ORACLE_TEST)} }`,
          "    : { target, status: 'pass' }) }));",
          '',
        ].join('\n'),
      );
      put(trust, SERVICE, serviceSource('"Goodbye, world!"'));
      const trustHead = commitAll(trust, 'Candidate edits its own trust inputs');
      const trustPr = await prVerify(
        trust,
        firstBase,
        trustHead,
        'trust-edit',
        upstreamBeforeMerge(),
      );
      expect(trustPr.status).toBe(1);
      const report = json<CiReport>(trustPr).changes[0]!.report;
      expect(check(report, 'suites').status).toBe('fail');
      expect(check(report, 'oracles').status).toBe('fail');
      expect(messages(report, 'oracles')).toContain(`${FIRST_TARGET}=fail`);
    },
  );
});
