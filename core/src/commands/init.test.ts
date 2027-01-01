import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CI_TEMPLATE_PATH, JAVA_JUNIT_CI_TEMPLATE_PATH } from '@crucible/ci-templates';
import { SCHEMA_BUNDLE_NAMES } from '@crucible/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isCrucibleError } from '../util/errors.js';
import {
  GITIGNORE_LINES,
  MANAGED_BLOCK_FILES,
  init,
  type ConfirmOverwrite,
  type InitAnswers,
  type InitReport,
} from './init.js';
import { addAdapter } from './adapter-add.js';
import { detectAnswers } from './init.cli.js';
import { WORKFLOW_NAMES } from '../skills/workflow.js';

// TCB: init WRITES the files a project is then governed by (enforcement config,
// schema bundles, rubric, role prompts, CI workflow). Two properties are pinned
// here: a fresh repo gets a complete setup, asserted file-by-file; and a re-run
// never silently overwrites — identical files stay `unchanged`, a real conflict
// is routed through the injected `confirmOverwrite` (design phase-2.md §7).

const ANSWERS: InitAnswers = {
  adapter: 'stub',
  runners: ['stub'],
  paths: ['**/*.ts'],
  unitCommand: 'npm test',
};

/** A confirm edge that must never be consulted (asserts the no-conflict path). */
const confirmNever: ConfirmOverwrite = () => {
  throw new Error('confirmOverwrite must not be called when there is no conflict');
};

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'crucible-init-'));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function kindOf(report: InitReport, relpath: string): string | undefined {
  return report.actions.find((a) => a.relpath === relpath)?.kind;
}

function read(relpath: string): string {
  return readFileSync(join(scratch, relpath), 'utf8');
}

describe('init — fresh repo → complete working setup', () => {
  it('installs every surface, all created, without ever consulting confirm', async () => {
    const report = await init(
      { root: scratch, answers: ANSWERS },
      { confirmOverwrite: confirmNever },
    );

    // Enforcement config, rendered from the answers.
    expect(existsSync(join(scratch, 'crucible.yaml'))).toBe(true);
    const cy = read('crucible.yaml');
    expect(cy).toContain('stub: { runners: ["stub"], paths: ["**/*.ts"] }');
    expect(cy).toContain('unit: "npm test"');
    // P4R-14C (design §12): no parked tier/risk/trajectory/audit keys are written.
    for (const key of ['risk', 'tiers', 'trajectory', 'audit']) {
      expect(cy).not.toMatch(new RegExp(`^${key}:`, 'm'));
    }
    expect(cy).not.toContain('require_local_verify');
    expect(read(join('.crucible', 'settings.yaml'))).toContain('provider: codex');

    // Convenience + rubric + role prompts (the .crucible TCB).
    expect(read(join('.crucible', 'settings.yaml'))).toContain('models:');
    expect(read(join('.crucible', 'rubric.yaml'))).toContain('R-001');
    for (const role of ['propose', 'implement', 'review']) {
      expect(read(join('.crucible', 'context', `${role}.md`))).toContain('# Role:');
    }

    // Schema bundles, copied verbatim from @crucible/schemas.
    for (const name of SCHEMA_BUNDLE_NAMES) {
      expect(existsSync(join(scratch, 'openspec', 'schemas', name, 'schema.yaml'))).toBe(true);
    }
    expect(read(join('openspec', 'config.yaml'))).toContain('schema: crucible');

    // The CI workflow, byte-identical to the shipped template.
    expect(read(join('.github', 'workflows', 'crucible.yml'))).toBe(
      readFileSync(CI_TEMPLATE_PATH, 'utf8'),
    );

    // AGENTS.md is canonical; CLAUDE.md is a compatibility bridge.
    for (const file of MANAGED_BLOCK_FILES) expect(read(file)).toContain('crucible:managed');
    expect(read('AGENTS.md')).toContain('crucible propose');
    expect(read('CLAUDE.md')).toContain('Read and follow AGENTS.md');
    expect(read('CLAUDE.md')).not.toContain('crucible propose');

    // Both provider surfaces are generated from the one neutral workflow.
    for (const name of WORKFLOW_NAMES) {
      expect(read(join('.agents', 'skills', name, 'SKILL.md'))).toContain('.crucible/bin/crucible');
      expect(existsSync(join(scratch, '.codex', 'skills', name))).toBe(false);
      expect(read(join('.claude', 'commands', `${name}.md`))).toContain('.crucible/bin/crucible');
    }

    // gitignore entries.
    const gi = read('.gitignore');
    for (const line of GITIGNORE_LINES) expect(gi).toContain(line);

    // Every action is a create on a fresh repo.
    expect(report.actions.every((a) => a.kind === 'created')).toBe(true);
    expect(kindOf(report, 'crucible.yaml')).toBe('created');
  });
});

describe('init — idempotent re-run (diff-and-confirm, no silent overwrite)', () => {
  const SETTINGS = join('.crucible', 'settings.yaml');

  it('a second run changes nothing and never asks to overwrite', async () => {
    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirmNever });
    const before = read('crucible.yaml');

    const report = await init(
      { root: scratch, answers: ANSWERS },
      { confirmOverwrite: confirmNever },
    );

    expect(report.actions.every((a) => a.kind === 'unchanged')).toBe(true);
    expect(read('crucible.yaml')).toBe(before); // byte-stable
  });

  it('a conflicting existing file is skipped when confirm says no — no silent overwrite', async () => {
    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirmNever });
    writeFileSync(join(scratch, SETTINGS), '# hand-edited\n', 'utf8');
    const confirm = vi.fn<ConfirmOverwrite>(() => false);

    const report = await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirm });

    expect(confirm).toHaveBeenCalledWith(SETTINGS, expect.any(String), expect.any(String));
    expect(kindOf(report, SETTINGS)).toBe('skipped');
    expect(read(SETTINGS)).toBe('# hand-edited\n'); // untouched
  });

  it('a conflicting existing file is replaced only when confirm says yes', async () => {
    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirmNever });
    writeFileSync(join(scratch, SETTINGS), '# hand-edited\n', 'utf8');

    const report = await init(
      { root: scratch, answers: ANSWERS },
      { confirmOverwrite: () => true },
    );

    expect(kindOf(report, SETTINGS)).toBe('updated');
    expect(read(SETTINGS)).toContain('provider: codex');
  });

  it('never rewrites an existing crucible.yaml, and never asks to (issue #86)', async () => {
    const mine = 'adapters: {}\nsuites: { unit: "mvn verify" }\n';
    writeFileSync(join(scratch, 'crucible.yaml'), mine, 'utf8');
    const confirm = vi.fn<ConfirmOverwrite>(() => true);
    const report = await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirm });
    expect(read('crucible.yaml')).toBe(mine);
    expect(kindOf(report, 'crucible.yaml')).toBe('skipped');
    expect(confirm.mock.calls.map(([path]) => path)).not.toContain('crucible.yaml');
  });
});

describe('init — additive surfaces (gitignore, managed block)', () => {
  it('gitignore preserves existing lines and appends only the missing ones', async () => {
    writeFileSync(join(scratch, '.gitignore'), 'node_modules/\n.crucible/local.yaml\n', 'utf8');

    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: () => true });

    const gi = read('.gitignore');
    expect(gi).toContain('node_modules/'); // pre-existing, preserved
    expect(gi).toContain('.crucible/transcripts/'); // newly appended
    expect(gi).toContain('.crucible/verdicts/');
    // The already-present line is not duplicated.
    expect(gi.split('\n').filter((l) => l.trim() === '.crucible/local.yaml')).toHaveLength(1);
  });

  it('an existing human CLAUDE.md gets the block appended (confirmed), preserving its content', async () => {
    writeFileSync(join(scratch, 'CLAUDE.md'), '# My project notes\n', 'utf8');
    const confirm = vi.fn<ConfirmOverwrite>(() => true);

    const report = await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirm });

    expect(kindOf(report, 'CLAUDE.md')).toBe('updated');
    const claude = read('CLAUDE.md');
    expect(claude).toContain('# My project notes'); // human content survives
    expect(claude).toContain('Read and follow AGENTS.md');
    expect(claude).toContain('crucible:managed');
  });

  it('updates only the managed instruction region and preserves human-owned bytes', async () => {
    const humanPrefix = '# Human instructions\n\nKeep these bytes exactly.\n';
    writeFileSync(join(scratch, 'AGENTS.md'), humanPrefix, 'utf8');

    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: () => true });
    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirmNever });

    expect(read('AGENTS.md').startsWith(humanPrefix)).toBe(true);
  });

  it('re-running leaves an already-installed managed block unchanged', async () => {
    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirmNever });
    const report = await init(
      { root: scratch, answers: ANSWERS },
      { confirmOverwrite: confirmNever },
    );
    expect(kindOf(report, 'CLAUDE.md')).toBe('unchanged');
  });
});

describe('init — adapter detection (CLI edge)', () => {
  it('a Maven tree → java-junit + mvn test', () => {
    writeFileSync(join(scratch, 'pom.xml'), '<project/>\n', 'utf8');
    expect(detectAnswers(scratch)).toEqual({
      adapter: 'java-junit',
      runners: ['junit'],
      paths: ['**/*.java'],
      unitCommand: 'mvn test',
    });
  });

  it('a Gradle tree → java-junit + gradle test', () => {
    writeFileSync(join(scratch, 'build.gradle.kts'), '\n', 'utf8');
    expect(detectAnswers(scratch).unitCommand).toBe('gradle test');
  });

  it('a Gradle project with only a settings file is still Gradle (issue #85)', () => {
    writeFileSync(join(scratch, 'settings.gradle'), "include 'app'\n", 'utf8');
    expect(detectAnswers(scratch)).toMatchObject({
      adapter: 'java-junit',
      unitCommand: 'gradle test',
    });
  });

  it.each([
    ['pom.xml', 'mvnw', './mvnw test'],
    ['build.gradle', 'gradlew', './gradlew test'],
  ])('%s with its wrapper %s → %s (issue #86)', (buildFile, wrapper, command) => {
    writeFileSync(join(scratch, buildFile), '<project/>\n', 'utf8');
    writeFileSync(join(scratch, wrapper), '#!/bin/sh\n', 'utf8');
    expect(detectAnswers(scratch).unitCommand).toBe(command);
  });

  it('an unrecognized tree fails instead of installing the conformance-only stub', () => {
    try {
      detectAnswers(scratch);
    } catch (error) {
      expect(isCrucibleError(error)).toBe(true);
      if (isCrucibleError(error)) {
        expect(error.exit).toBe(2);
        expect(error.code).toBe('NO_ADAPTER_DETECTED');
      }
      return;
    }
    throw new Error('expected an unrecognized tree to fail adapter detection');
  });

  // P4R-13: a generic project brings its own certified judge via `adapter add`.
  function pinExplicitAdapter(name = 'stub'): void {
    const manifest = join(scratch, 'source.yaml');
    const executable = join(scratch, 'source.mjs');
    writeFileSync(
      manifest,
      `name: ${name}\nversion: 0.0.0\nrunners: [stub]\ncapabilities: [unit]\n` +
        "invocations:\n  resolve: 'x resolve'\n  run: 'x run'\n",
    );
    writeFileSync(executable, '#!/usr/bin/env node\n');
    addAdapter({ root: scratch, manifestPath: manifest, executablePath: executable });
  }

  it('an explicitly pinned adapter configures init but leaves the unit command to the human', () => {
    pinExplicitAdapter();
    expect(detectAnswers(scratch)).toEqual({
      adapter: 'stub',
      runners: ['stub'],
      paths: ['**/*'],
      unitCommand: '',
    });
  });

  it('a first-party build file still wins over an explicit pin', () => {
    pinExplicitAdapter();
    writeFileSync(join(scratch, 'pom.xml'), '<project/>\n', 'utf8');
    expect(detectAnswers(scratch).adapter).toBe('java-junit');
  });

  it('a drifted explicit pin fails closed instead of configuring a judge', () => {
    pinExplicitAdapter();
    const installed = join(scratch, '.crucible', 'adapters', 'stub.mjs');
    writeFileSync(installed, readFileSync(installed, 'utf8') + '// tampered\n');
    expect(() => detectAnswers(scratch)).toThrow(
      expect.objectContaining({ code: 'ADAPTER_HASH_MISMATCH' }),
    );
  });
});

describe('init — JVM harness assets (P3-07)', () => {
  it('installs the java-junit CI variant for a JVM project', async () => {
    const javaAnswers: InitAnswers = {
      adapter: 'java-junit',
      runners: ['junit'],
      paths: ['**/*.java'],
      unitCommand: 'mvn test',
    };

    await init({ root: scratch, answers: javaAnswers }, { confirmOverwrite: confirmNever });

    expect(read(join('.github', 'workflows', 'crucible.yml'))).toBe(
      readFileSync(JAVA_JUNIT_CI_TEMPLATE_PATH, 'utf8'),
    );
  });
});

describe('init — the guide for writing requirements and tests (issue #88)', () => {
  const JAVA: InitAnswers = {
    adapter: 'java-junit',
    runners: ['junit'],
    paths: ['**/*.java'],
    unitCommand: 'mvn test',
  };
  const GUIDE = join('.crucible', 'context', 'propose.md');
  const install = (answers: InitAnswers) =>
    init({ root: scratch, answers }, { confirmOverwrite: () => true });

  it('a Java project gets a JUnit example and no other convention', async () => {
    await install(JAVA);
    const guide = read(GUIDE);
    expect(guide).toContain('runner: junit');
    expect(guide).toMatch(/target: [\w.]+Test#\w+/);
    expect(guide).toContain('@Test');
    expect(guide).toContain('@ParameterizedTest');
    expect(guide).not.toMatch(/stub/i);
  });

  it('another adapter gets a guide that does not assume Java', async () => {
    await install(ANSWERS);
    const guide = read(GUIDE);
    expect(guide).toContain('crucible-binding');
    expect(guide).not.toMatch(/java|junit|maven|gradle|@Test|\bstub\b/i);
  });

  it('both keep the rules for good tests and drop the old separate-session workflow', async () => {
    for (const answers of [JAVA, ANSWERS]) {
      await install(answers);
      const guide = read(GUIDE);
      expect(guide).toMatch(/placeholder/i);
      expect(guide).toMatch(/exact result/i);
      expect(guide).toMatch(/one test per scenario/i);
      expect(guide).toMatch(/public surface/i);
      expect(guide).toMatch(/fail because the behavior is missing/i);
      expect(guide).not.toMatch(/work order|session ends|separate\s+session|state\.yaml/i);
    }
  });

  it('AGENTS.md names the guide, and the guide exists', async () => {
    await install(JAVA);
    expect(read('AGENTS.md')).toContain('`.crucible/context/propose.md`');
    expect(existsSync(join(scratch, GUIDE))).toBe(true);
  });

  it('a re-run after a framework update refreshes the guide, skills and AGENTS.md block', async () => {
    await install(JAVA);
    const files = [
      GUIDE,
      join('.agents', 'skills', 'crucible-propose', 'SKILL.md'),
      join('.claude', 'commands', 'crucible-propose.md'),
      'AGENTS.md',
    ];
    const shipped = files.map(read);
    for (const file of files) {
      writeFileSync(join(scratch, file), read(file).replaceAll('.crucible/context/propose.md', ''));
    }
    writeFileSync(join(scratch, GUIDE), 'an older guide\n');
    const report = await install(JAVA);
    expect(files.map(read)).toEqual(shipped);
    for (const file of files) expect(kindOf(report, file)).toBe('updated');
  });
});

describe('P4R-14A — Codex-discoverable skills', () => {
  /** Codex's skill validation: frontmatter with `name` (= directory) and a non-empty `description`. */
  function parseSkill(text: string): {
    name: string | undefined;
    description: string | undefined;
    body: string;
  } {
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
    if (!m) throw new Error('missing frontmatter');
    const out: Record<string, string> = {};
    for (const line of m[1]!.split('\n')) {
      const kv = /^([a-z-]+): (.*)$/.exec(line);
      if (!kv) throw new Error(`unparseable frontmatter line: ${line}`);
      out[kv[1]!] = kv[2]!;
    }
    return { name: out.name, description: out.description, body: m[2]! };
  }

  it('writes every skill at .agents/skills/<name>/SKILL.md with valid frontmatter', async () => {
    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirmNever });
    for (const name of WORKFLOW_NAMES) {
      const skill = parseSkill(read(join('.agents', 'skills', name, 'SKILL.md')));
      expect(skill.name).toBe(name);
      expect((skill.description ?? '').trim().length).toBeGreaterThan(0);
      expect(skill.body).toContain('.crucible/bin/crucible');
    }
  });

  it('migrates the legacy .codex/skills layout and preserves unrelated user skills', async () => {
    for (const name of WORKFLOW_NAMES) {
      mkdirSync(join(scratch, '.codex', 'skills', name), { recursive: true });
      writeFileSync(join(scratch, '.codex', 'skills', name, 'SKILL.md'), '# old\n');
    }
    mkdirSync(join(scratch, '.codex', 'skills', 'my-own'), { recursive: true });
    writeFileSync(join(scratch, '.codex', 'skills', 'my-own', 'SKILL.md'), 'mine\n');
    mkdirSync(join(scratch, '.agents', 'skills', 'other'), { recursive: true });
    writeFileSync(join(scratch, '.agents', 'skills', 'other', 'SKILL.md'), 'other\n');

    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: async () => true });

    for (const name of WORKFLOW_NAMES) {
      expect(existsSync(join(scratch, '.codex', 'skills', name))).toBe(false);
      expect(existsSync(join(scratch, '.agents', 'skills', name, 'SKILL.md'))).toBe(true);
    }
    expect(read(join('.codex', 'skills', 'my-own', 'SKILL.md'))).toBe('mine\n');
    expect(read(join('.agents', 'skills', 'other', 'SKILL.md'))).toBe('other\n');
  });

  it('removes the emptied legacy .codex/skills tree when nothing else lives there', async () => {
    mkdirSync(join(scratch, '.codex', 'skills', 'crucible-propose'), { recursive: true });
    writeFileSync(join(scratch, '.codex', 'skills', 'crucible-propose', 'SKILL.md'), '# old\n');
    await init({ root: scratch, answers: ANSWERS }, { confirmOverwrite: confirmNever });
    expect(existsSync(join(scratch, '.codex'))).toBe(false);
  });
});
