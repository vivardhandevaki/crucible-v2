// Issue #86: the project's own wrapper decides the build-tool version. These tests
// use a fake wrapper that records its calls and then runs the real installed tool,
// in a directory whose name has a space.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GRADLE_BASIC_DIR, MAVEN_BASIC_DIR } from '@crucible/fixtures';

import { buildCommand } from './build-command.js';
import { resolveGradle, runGradle } from './gradle.js';
import { resolveMaven, runMaven } from './maven.js';

const HELPER = join(dirname(dirname(fileURLToPath(import.meta.url))), 'resolve-helper');
const JAR_PATH = join(HELPER, 'target', 'resolve-helper.jar');
const TARGET = 'com.crucible.conformance.CalculatorTest#addsTwoNumbers';

let project: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'crucible wrapper '));
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

function wrapper(name: string, body: string, mode = 0o755): void {
  writeFileSync(join(project, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(project, name), mode);
}

const TOOLS = [
  {
    tool: 'maven',
    installed: 'mvn',
    wrapperName: 'mvnw',
    versionArg: '-v',
    dir: MAVEN_BASIC_DIR,
    files: ['pom.xml', 'src'],
    run: runMaven,
    resolve: resolveMaven,
  },
  {
    tool: 'gradle',
    installed: 'gradle',
    wrapperName: 'gradlew',
    versionArg: '-version',
    dir: GRADLE_BASIC_DIR,
    files: ['build.gradle', 'settings.gradle', 'src'],
    run: runGradle,
    resolve: resolveGradle,
  },
] as const;

describe.each(TOOLS)('buildCommand — $tool', ({ tool, installed, wrapperName }) => {
  it('uses the installed tool when the project has no wrapper', () => {
    expect(buildCommand(tool, project)).toBe(installed);
  });

  it('uses the wrapper when the project has one', () => {
    wrapper(wrapperName, 'exit 0');
    expect(buildCommand(tool, project)).toBe(`./${wrapperName}`);
  });

  it('refuses a wrapper that cannot be executed and says how to fix it', () => {
    wrapper(wrapperName, 'exit 0', 0o644);
    expect(() => buildCommand(tool, project)).toThrow(
      new RegExp(`\\./${wrapperName}.*chmod \\+x ${wrapperName}`),
    );
  });
});

describe.each(TOOLS)('drivers use the $tool wrapper for every call', (entry) => {
  const { installed, wrapperName, versionArg, dir, files, run, resolve } = entry;
  const ready =
    spawnSync('java', ['-version']).status === 0 && spawnSync(installed, [versionArg]).status === 0;

  beforeAll(() => {
    if (!ready || existsSync(JAR_PATH)) return;
    const helper = spawnSync('mvn', ['-q', 'package'], { cwd: HELPER, encoding: 'utf8' });
    if (helper.status !== 0) throw new Error(helper.stderr || helper.stdout);
  }, 300_000);

  it.skipIf(!ready)(
    'finds and runs tests through it, with no installed tool',
    () => {
      for (const file of files) cpSync(join(dir, file), join(project, file), { recursive: true });
      const real = spawnSync('/bin/sh', ['-c', `command -v ${installed}`], { encoding: 'utf8' });
      const path = process.env['PATH'] ?? '';
      wrapper(
        wrapperName,
        `echo "$1" >> calls.log\nPATH='${path}' exec '${real.stdout.trim()}' "$@"`,
      );
      // An installed tool that fails: reaching for it would turn this test red.
      const fake = mkdtempSync(join(tmpdir(), 'crucible-fake-tool-'));
      writeFileSync(join(fake, installed), '#!/bin/sh\nexit 97\n', { mode: 0o755 });
      process.env['PATH'] = `${fake}:${path}`;
      try {
        expect(resolve({ cwd: project, targets: [TARGET], jarPath: JAR_PATH })).toEqual([
          {
            target: TARGET,
            status: 'found',
            targetFile: 'src/test/java/com/crucible/conformance/CalculatorTest.java',
          },
        ]);
        const before = readFileSync(join(project, 'calls.log'), 'utf8');
        expect(run({ cwd: project, targets: [TARGET] })).toMatchObject([{ status: 'pass' }]);
        expect(readFileSync(join(project, 'calls.log'), 'utf8').length).toBeGreaterThan(
          before.length,
        );
      } finally {
        process.env['PATH'] = path;
        rmSync(fake, { recursive: true, force: true });
      }
    },
    300_000,
  );

  it('names the command that was used when the build breaks', () => {
    wrapper(wrapperName, 'echo "COMPILATION ERROR"; exit 1');
    expect(() => resolve({ cwd: project, targets: [TARGET], jarPath: JAR_PATH })).toThrow(
      new RegExp(`\`\\./${wrapperName} .*failed`),
    );
    expect(run({ cwd: project, targets: [TARGET] })[0]!.message).toContain(
      `./${wrapperName} exit 1`,
    );
  });
});
