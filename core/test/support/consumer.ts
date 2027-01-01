// Shared plumbing for packaged-release tests that play a small Java project through
// the exact built release (core/package): child processes only, an environment built
// from nothing, and the agent's and the human's steps of one ordinary change.

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

export const RELEASE = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'package');

export interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function consumerEnv(home: string, path = process.env['PATH'] ?? ''): NodeJS.ProcessEnv {
  const repository = process.env['CRUCIBLE_MAVEN_REPO'] ?? join(homedir(), '.m2', 'repository');
  put(
    home,
    '.m2/settings.xml',
    `<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0">\n  <localRepository>${repository}</localRepository>\n</settings>\n`,
  );
  return {
    PATH: path,
    HOME: home,
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Consumer Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.test',
    GIT_COMMITTER_NAME: 'Consumer Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.test',
    GRADLE_USER_HOME: process.env['GRADLE_USER_HOME'] ?? join(homedir(), '.gradle'),
    ...(process.env['JAVA_HOME'] ? { JAVA_HOME: process.env['JAVA_HOME'] } : {}),
  };
}

export function put(root: string, path: string, text: string, mode?: number): void {
  const absolute = join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, text, mode === undefined ? {} : { mode });
}

export const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8');

export function git(root: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
}

/** Asynchronous, so that slow builds of several projects can run side by side. */
export function node(
  entry: string,
  root: string,
  env: NodeJS.ProcessEnv,
  ...args: string[]
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd: root,
      env,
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

/** First contact: the release entrypoint. Everything later uses the local launcher. */
export const bootstrap = (root: string, env: NodeJS.ProcessEnv, ...args: string[]): Promise<Run> =>
  node(join(RELEASE, 'crucible.mjs'), root, env, ...args);

export const crucible = (root: string, env: NodeJS.ProcessEnv, ...args: string[]): Promise<Run> =>
  node(join(root, '.crucible/bin/crucible'), root, env, ...args);

export function ok(run: Run, label: string): Run {
  expect(run.status, `${label}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0);
  return run;
}

/** One oracle bound to a JUnit test, in the smallest complete feature proposal. */
export function authorFeature(
  root: string,
  change: string,
  target: string,
  slug = 'greeting',
): void {
  const dir = join('openspec/changes', change);
  put(root, join(dir, '.openspec.yaml'), 'schema: crucible\n');
  put(
    root,
    join(dir, 'proposal.md'),
    '# Proposal\n\n## Why\n\nThe app must greet people by name, so visitors feel welcome.\n\n## What Changes\n\n- Greeting.\n\n## Impact\n\n- Greeting.\n\n## Unspecified\n\n- None known.\n\n## Seams\n\n- None known: in-process only.\n',
  );
  put(root, join(dir, 'design.md'), '# Design\n\nReturn the text from one method.\n');
  put(
    root,
    join(dir, `specs/${slug}/spec.md`),
    `## ADDED Requirements\n\n### Requirement: Greeting [REQ-${slug}-1]\n\nThe system SHALL greet a person by name.\n\n#### Scenario: A name is given\n\n- **WHEN** the name is Ada\n- **THEN** the text is \`Hello, Ada!\`\n`,
  );
  put(
    root,
    join(dir, 'oracles.md'),
    `# Oracles\n\n## ORC-${slug}-001: A person is greeted by name\n\n**Given** the name Ada\n**When** the greeting is asked for\n**Then** it is "Hello, Ada!"\n\n\`\`\`yaml crucible-binding\nrequirement: REQ-${slug}-1\nkind: unit\nrunner: junit\ntarget: ${target}\n\`\`\`\n`,
  );
}

export const GREETING = (body: string): string =>
  `package com.example.app;\n\npublic class Greeting {\n    public String greet(String name) {\n        return ${body};\n    }\n}\n`;
export const GREETING_TEST =
  'package com.example.app;\n\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\nimport org.junit.jupiter.api.Test;\n\nclass GreetingTest {\n    @Test\n    void greetsByName() {\n        assertEquals("Hello, Ada!", new Greeting().greet("Ada"));\n    }\n}\n';
export const GREETING_TARGET = 'com.example.app.GreetingTest#greetsByName';
