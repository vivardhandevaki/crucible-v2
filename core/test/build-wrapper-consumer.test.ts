// Issue #86 acceptance from the packaged release: a project whose own Maven or
// Gradle wrapper is the only build tool finishes a change, in a directory whose
// name has a space. The wrapper here records each call and then runs the real tool.

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authorFeature,
  bootstrap,
  consumerEnv,
  crucible,
  git,
  GREETING,
  GREETING_TARGET,
  GREETING_TEST,
  ok,
  put,
  read,
  RELEASE,
} from './support/consumer.js';

const TIMEOUT = 600_000;
const POM = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>app</artifactId>
  <version>1.0.0</version>
  <properties>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    <maven.compiler.release>17</maven.compiler.release>
  </properties>
  <dependencies>
    <dependency>
      <groupId>org.junit.jupiter</groupId>
      <artifactId>junit-jupiter</artifactId>
      <version>5.11.4</version>
      <scope>test</scope>
    </dependency>
  </dependencies>
  <build>
    <plugins>
      <plugin>
        <artifactId>maven-surefire-plugin</artifactId>
        <version>3.5.2</version>
      </plugin>
    </plugins>
  </build>
</project>
`;
const GRADLE = `plugins { id 'java' }
repositories { mavenCentral() }
dependencies {
  testImplementation 'org.junit.jupiter:junit-jupiter:5.11.4'
  testRuntimeOnly 'org.junit.platform:junit-platform-launcher'
}
tasks.withType(JavaCompile).configureEach { options.release = 17 }
tasks.named('test') { useJUnitPlatform() }
`;

const CASES = [
  { tool: 'mvn', wrapper: 'mvnw', files: { 'pom.xml': POM } },
  {
    tool: 'gradle',
    wrapper: 'gradlew',
    files: { 'build.gradle': GRADLE, 'settings.gradle': "rootProject.name = 'app'\n" },
  },
];

let scratch: string;
let env: NodeJS.ProcessEnv;

const which = (tool: string): string =>
  execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();

beforeAll(() => {
  expect(existsSync(join(RELEASE, 'framework-manifest.json')), 'run `npm run package`').toBe(true);
  for (const tool of ['java', 'mvn', 'gradle']) {
    expect(spawnSync(tool, ['-version']).status, `requires ${tool}`).toBe(0);
  }
  scratch = mkdtempSync(join(tmpdir(), 'crucible wrapper consumer '));
  // No Maven and no Gradle on this PATH: only what a project with a wrapper needs.
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  for (const tool of ['node', 'git', 'java', 'sh']) symlinkSync(which(tool), join(bin, tool));
  env = consumerEnv(join(scratch, 'home'), bin);
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('issue #86 — the project wrapper is the only build tool', () => {
  it.concurrent.each(CASES)(
    '$wrapper: init, propose, approve, verify and archive',
    async ({ tool, wrapper, files }) => {
      const root = join(scratch, `my ${tool} app`);
      for (const [path, text] of Object.entries(files)) put(root, path, text);
      put(root, 'src/main/java/com/example/app/Greeting.java', GREETING('"not written yet"'));
      put(
        root,
        wrapper,
        `#!/bin/sh\necho "$*" >> "${scratch}/${tool}.log"\nPATH='${process.env['PATH']}' exec '${which(tool)}' "$@"\n`,
        0o755,
      );
      git(root, env, 'init', '-q', '-b', 'main');
      git(root, env, 'add', '-A');
      git(root, env, 'commit', '-q', '-m', 'App');

      ok(await bootstrap(root, env, 'init', '--yes'), 'init');
      expect(read(root, 'crucible.yaml')).toContain(`unit: "./${wrapper} test"`);
      expect(ok(await crucible(root, env, 'doctor'), 'doctor').stdout).toContain(`./${wrapper}`);

      authorFeature(root, 'greet', GREETING_TARGET);
      put(root, 'src/test/java/com/example/app/GreetingTest.java', GREETING_TEST);

      // A wrapper that lost its execute permission stops here, with the fix.
      chmodSync(join(root, wrapper), 0o644);
      const blocked = await crucible(root, env, 'propose', 'greet');
      expect(blocked.status).toBe(3);
      expect(blocked.stderr).toContain(`chmod +x ${wrapper}`);
      chmodSync(join(root, wrapper), 0o755);

      ok(await crucible(root, env, 'propose', 'greet'), 'propose');
      ok(
        await crucible(root, env, 'approve', 'greet', '--yes', '--approved-by', 'h@x.test'),
        'approve',
      );
      const red = await crucible(root, env, 'verify', 'greet');
      expect(red.status, red.stderr).toBe(1);
      expect(red.stdout).toContain('not written yet');
      put(root, 'src/main/java/com/example/app/Greeting.java', GREETING('"Hello, " + name + "!"'));
      put(root, 'openspec/changes/greet/tasks.md', '# Tasks\n\n- [x] 1.1 Greet\n');
      ok(await crucible(root, env, 'archive', 'greet'), 'archive');
      // Tests were found, run and the whole suite executed through the wrapper.
      const calls = read(scratch, `${tool}.log`).trim().split('\n');
      expect(calls).toContain('test');
      expect(calls.length).toBeGreaterThan(6);
    },
    TIMEOUT,
  );
});
