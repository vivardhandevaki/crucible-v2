// Issue #85: projects split into modules. Each test copies the multi-module fixture
// into a fresh directory (so it starts as a clean checkout) and breaks one thing.

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GRADLE_MULTI_DIR, MAVEN_MULTI_DIR } from '@crucible/fixtures';

import { resolveGradle, runGradle } from './gradle.js';
import { resolveMaven, runMaven } from './maven.js';

const HELPER = join(dirname(dirname(fileURLToPath(import.meta.url))), 'resolve-helper');
const JAR_PATH = join(HELPER, 'target', 'resolve-helper.jar');
const TIMEOUT = 300_000;

const PACKAGE = 'com.crucible.conformance.multi';
const GREETS = `${PACKAGE}.GreeterTest#greetsByName`;
const FAILS = `${PACKAGE}.GreeterTest#failsOnPurpose`;
const SKIPPED = `${PACKAGE}.GreeterTest#skippedFeature`;
const WELCOMES = `${PACKAGE}.WelcomePageTest#welcomesByName`;
const MISSING = `${PACKAGE}.WelcomePageTest#doesNotExist`;

const source = (module: string, kind: 'main' | 'test', name: string): string =>
  `${module}/src/${kind}/java/com/crucible/conformance/multi/${name}.java`;
const GREETER_TEST = source('greeter', 'test', 'GreeterTest');
const WELCOME_TEST = source('apps/web', 'test', 'WelcomePageTest');

/** Runs the build once: `toThrow` would start it again for every expectation. */
function refusal(attempt: () => unknown): string {
  try {
    attempt();
  } catch (error) {
    return String(error);
  }
  return 'nothing was refused';
}

const has = (tool: string, arg: string): boolean => spawnSync(tool, [arg]).status === 0;
const HAS_MVN = has('java', '-version') && has('mvn', '-v');

beforeAll(() => {
  if (!HAS_MVN || existsSync(JAR_PATH)) return;
  const helper = spawnSync('mvn', ['-q', 'package'], { cwd: HELPER, encoding: 'utf8' });
  if (helper.status !== 0) throw new Error(helper.stderr || helper.stdout);
}, TIMEOUT);

describe.each([
  {
    tool: 'maven',
    ready: HAS_MVN,
    fixture: MAVEN_MULTI_DIR,
    reports: 'target/surefire-reports',
    names: [/multi:greeter/, /multi:web/],
    run: runMaven,
    resolve: resolveMaven,
  },
  {
    tool: 'gradle',
    ready: HAS_MVN && has('gradle', '-version'),
    fixture: GRADLE_MULTI_DIR,
    reports: 'build/test-results/test',
    names: [/:greeter/, /:apps:web/],
    run: runGradle,
    resolve: resolveGradle,
  },
])('$tool project split into modules', ({ ready, fixture, reports, names, run, resolve }) => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'crucible-modules-'));
    cpSync(fixture, cwd, {
      recursive: true,
      filter: (path) => !/[\\/](target|build|\.gradle)$/.test(path),
    });
  });
  afterEach(async () => {
    rmSync(cwd, { recursive: true, force: true });
    // The builds block this process; without a pause between tests the runner gets
    // no progress report for over a minute and gives up on the whole file.
    await new Promise((resolvePause) => setTimeout(resolvePause, 50));
  });

  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  const find = (...targets: string[]) => resolve({ cwd, targets, jarPath: JAR_PATH });

  it.skipIf(!ready)(
    'finds tests in two modules, one nested and dependent, with paths from the project root',
    () => {
      expect(find(GREETS, WELCOMES, MISSING)).toEqual([
        { target: GREETS, status: 'found', targetFile: GREETER_TEST },
        { target: WELCOMES, status: 'found', targetFile: WELCOME_TEST },
        { target: MISSING, status: 'missing' },
      ]);
      // Finding tests never runs them.
      expect(existsSync(join(cwd, 'greeter', reports, `TEST-${PACKAGE}.GreeterTest.xml`))).toBe(
        false,
      );
    },
    TIMEOUT,
  );

  it.skipIf(!ready)(
    'runs them from a clean checkout; a failure in one module does not hide the other',
    () => {
      const results = run({ cwd, targets: [WELCOMES, FAILS, SKIPPED, GREETS, MISSING] });
      expect(results.map(({ target, status }) => [target, status])).toEqual([
        [WELCOMES, 'pass'],
        [FAILS, 'fail'],
        [SKIPPED, 'skip'],
        [GREETS, 'pass'],
        [MISSING, 'error'],
      ]);
      expect(results[1]!.message).toContain('Goodbye, Ada!');
    },
    TIMEOUT,
  );

  it.skipIf(!ready)(
    'never reads a result from an earlier run, and a broken dependency is an error',
    () => {
      for (const [module, test, method] of [
        ['greeter', 'GreeterTest', 'greetsByName'],
        ['apps/web', 'WelcomePageTest', 'welcomesByName'],
      ]) {
        write(
          `${module}/${reports}/TEST-${PACKAGE}.${test}.xml`,
          `<testsuite name="old"><testcase name="${method}" classname="${PACKAGE}.${test}" time="0"/></testsuite>`,
        );
      }
      write(source('greeter', 'main', 'Greeter'), 'this is not Java\n');
      for (const result of run({ cwd, targets: [GREETS, WELCOMES] })) {
        expect(result.status).toBe('error');
        expect(result.message).toMatch(/build failed before tests ran[\s\S]*Greeter\.java/);
      }
      expect(() => find(WELCOMES)).toThrow(/failed[\s\S]*Greeter\.java/);
    },
    TIMEOUT,
  );

  it.skipIf(!ready)(
    'runs only the modules that are needed',
    () => {
      write(source('apps/web', 'test', 'WelcomePageTest'), 'this is not Java\n');
      expect(run({ cwd, targets: [GREETS] })).toMatchObject([{ target: GREETS, status: 'pass' }]);
    },
    TIMEOUT,
  );

  it.skipIf(!ready)(
    'refuses a test name that exists in two modules and names both',
    () => {
      const twin = readFileSync(join(cwd, GREETER_TEST), 'utf8');
      write(source('apps/web', 'test', 'GreeterTest'), twin);
      // Only the name that is used twice is refused.
      expect(find(WELCOMES)).toMatchObject([{ status: 'found' }]);
      for (const attempt of [() => find(GREETS), () => run({ cwd, targets: [GREETS] })]) {
        const message = refusal(attempt);
        expect(message).toContain('more than one module');
        for (const name of names) expect(message).toMatch(name);
      }
    },
    TIMEOUT,
  );
});
