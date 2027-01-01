// Issue #85 acceptance from the packaged release: a project split into modules goes
// from `init` to a green pull-request check, with approved tests in two modules.

import { appendFileSync, cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GRADLE_MULTI_DIR, MAVEN_MULTI_DIR } from '@crucible/fixtures';
import {
  authorFeature,
  bootstrap,
  consumerEnv,
  crucible,
  git,
  ok,
  put,
  read,
  RELEASE,
} from './support/consumer.js';
import { pullRequestPayload, runWorkflowJob } from './support/workflow-runner.js';

const TIMEOUT = 600_000;
const REPOSITORY = 'acme/modules';
const PACKAGE = 'com.crucible.conformance.multi';
const SOURCES = `java/${PACKAGE.replaceAll('.', '/')}`;
const GREETER = `greeter/src/main/${SOURCES}/Greeter.java`;
const WELCOME_TEST = `apps/web/src/test/${SOURCES}/WelcomePageTest.java`;
const greeter = (body: string): string =>
  `package ${PACKAGE};\n\npublic class Greeter {\n  public String greet(String name) {\n    return ${body};\n  }\n}\n`;
const GREETER_TEST = `package ${PACKAGE};

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class GreeterTest {
  @Test
  void greetsByName() {
    assertEquals("Hello, Ada!", new Greeter().greet("Ada"));
  }
}
`;
const WELCOME_ORACLE = `
## ORC-greeting-002: The page welcomes a person by name

**Given** the name Ada
**When** the page is shown
**Then** it contains "Hello, Ada!"

\`\`\`yaml crucible-binding
requirement: REQ-greeting-1
kind: unit
runner: junit
target: ${PACKAGE}.WelcomePageTest#welcomesByName
\`\`\`
`;

let scratch: string;
let env: NodeJS.ProcessEnv;

beforeAll(() => {
  expect(existsSync(join(RELEASE, 'framework-manifest.json')), 'run `npm run package`').toBe(true);
  for (const tool of ['java', 'mvn', 'gradle']) {
    expect(spawnSync(tool, ['-version']).status, `requires ${tool}`).toBe(0);
  }
  scratch = mkdtempSync(join(tmpdir(), 'crucible-modules-consumer-'));
  env = consumerEnv(join(scratch, 'home'));
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('issue #85 — a project split into modules', () => {
  it.concurrent.each([
    { tool: 'maven', fixture: MAVEN_MULTI_DIR, unit: 'mvn test' },
    { tool: 'gradle', fixture: GRADLE_MULTI_DIR, unit: 'gradle test' },
  ])(
    '$tool: init, propose, approve, verify, archive and the pull-request check',
    async ({ tool, fixture, unit }) => {
      const origin = join(scratch, `${tool}-origin`);
      cpSync(fixture, origin, {
        recursive: true,
        filter: (path) => !/[\\/](target|build|\.gradle)$/.test(path),
      });
      rmSync(join(origin, `greeter/src/test/${SOURCES}/GreeterTest.java`));
      rmSync(join(origin, WELCOME_TEST));
      put(origin, GREETER, greeter('"not written yet"'));
      put(origin, '.gitignore', 'target/\nbuild/\n.gradle/\n');
      git(origin, env, 'init', '-q', '-b', 'main');
      ok(await bootstrap(origin, env, 'init', '--yes'), 'init');
      expect(read(origin, 'crucible.yaml')).toContain(`unit: "${unit}"`);
      git(origin, env, 'add', '-A');
      git(origin, env, 'commit', '-q', '-m', 'App with Crucible');

      const root = join(scratch, `${tool}-clone`);
      git(scratch, env, 'clone', '-q', origin, root);
      git(root, env, 'switch', '-q', '-c', 'greet');
      authorFeature(root, 'greet', `${PACKAGE}.GreeterTest#greetsByName`);
      appendFileSync(join(root, 'openspec/changes/greet/oracles.md'), WELCOME_ORACLE);
      put(root, `greeter/src/test/${SOURCES}/GreeterTest.java`, GREETER_TEST);
      const welcomeTest = read(fixture, WELCOME_TEST);
      put(root, WELCOME_TEST, welcomeTest);

      ok(await crucible(root, env, 'propose', 'greet'), 'propose');
      ok(
        await crucible(root, env, 'approve', 'greet', '--yes', '--approved-by', 'h@x.test'),
        'approve',
      );
      const seal = read(root, 'openspec/changes/greet/approval.yaml');
      expect(seal).toContain(WELCOME_TEST);
      expect(seal).toContain(`greeter/src/test/${SOURCES}/GreeterTest.java`);

      const red = await crucible(root, env, 'verify', 'greet');
      expect(red.status, red.stderr).toBe(1);
      expect(red.stdout).toContain('[PASS] approval');
      expect(red.stdout).toMatch(/\[FAIL\] oracles[\s\S]*ORC-greeting-001[\s\S]*ORC-greeting-002/);

      put(root, GREETER, greeter('"Hello, " + name + "!"'));
      put(root, 'openspec/changes/greet/tasks.md', '# Tasks\n\n- [x] 1.1 Greet\n');
      // An approved test inside a module is locked like any other.
      writeFileSync(join(root, WELCOME_TEST), `${welcomeTest}// edited after approval\n`);
      const edited = await crucible(root, env, 'verify', 'greet');
      expect(edited.status, edited.stderr).toBe(1);
      expect(edited.stdout).toContain('[FAIL] approval');
      writeFileSync(join(root, WELCOME_TEST), welcomeTest);

      ok(await crucible(root, env, 'archive', 'greet'), 'archive');
      git(root, env, 'add', '-A');
      git(root, env, 'commit', '-q', '-m', 'Greet by name');

      const baseSha = git(origin, env, 'rev-parse', 'main');
      const headSha = git(root, env, 'rev-parse', 'HEAD');
      const { last } = await runWorkflowJob({
        workflow: git(origin, env, 'show', `${baseSha}:.github/workflows/crucible.yml`),
        job: 'advisory',
        eventName: 'pull_request',
        eventPayload: pullRequestPayload({
          repository: REPOSITORY,
          baseRef: 'main',
          baseSha,
          headSha,
        }),
        repository: REPOSITORY,
        eventSha: 'f'.repeat(40),
        env,
        resolveCheckout: (_repository, ref) => (ref === headSha ? root : origin),
        workspace: join(scratch, `${tool}-pr`),
      });
      expect(last.status, `${last.name}\n${last.stdout}\n${last.stderr}`).toBe(0);
      expect(last.stdout).toContain('"verdict":"pass"');
    },
    TIMEOUT,
  );
});
