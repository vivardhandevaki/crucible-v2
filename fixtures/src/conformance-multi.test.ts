// Issue #85 acceptance: the packaged java-junit adapter passes the full conformance
// run on a project split into modules, once for Maven and once for Gradle.

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { CONFORMANCE_DIR } from './index.js';
import { CONFORMANCE_CHECKS, runConformance } from '../conformance/run.js';

const MONOREPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const TIMEOUT_MS = 300_000;

const has = (...tools: [string, string][]): boolean =>
  tools.every(([tool, arg]) => spawnSync(tool, [arg]).status === 0);
const HAS_MVN = has(['java', '-version'], ['mvn', '-v']);

beforeAll(() => {
  if (!HAS_MVN) return;
  const built = spawnSync('npm', ['run', 'package'], {
    cwd: join(MONOREPO_ROOT, 'adapters', 'java-junit'),
    encoding: 'utf8',
  });
  if (built.status !== 0) throw new Error(built.stderr || built.stdout);
}, TIMEOUT_MS);

describe.each([
  { tool: 'maven', ready: HAS_MVN },
  { tool: 'gradle', ready: HAS_MVN && has(['gradle', '-version']) },
])('java-junit conformance — $tool-multi', ({ tool, ready }) => {
  it.skipIf(!ready)(
    'passes the full conformance run with zero findings',
    () => {
      const report = runConformance(join(CONFORMANCE_DIR, `java-junit-${tool}-multi.script.json`));
      expect(report.checks.map((check) => check.check).sort()).toEqual(
        [...CONFORMANCE_CHECKS].sort(),
      );
      for (const check of report.checks) {
        expect(check.evaluated, `${check.check} was not evaluated`).toBe(true);
        expect(check.findings, check.check).toEqual([]);
      }
    },
    TIMEOUT_MS,
  );
});
