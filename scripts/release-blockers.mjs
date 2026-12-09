// Release-blocker gate (docs/release-blockers.md). Runs each named consumer
// acceptance file and fails unless every test in it was discovered, executed,
// and passed. A skipped, todo, missing, or zero-test file is red: missing
// consumer evidence is never a pass (Phase 4R §14 delivery law).

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const RELEASE_BLOCKERS = [
  'core/test/p4r-13-generic-consumer.test.ts',
  'core/test/p4r-14-spring-consumer.test.ts',
];

const scratch = mkdtempSync(join(tmpdir(), 'crucible-release-blockers-'));
const reportPath = join(scratch, 'report.json');
let failures = [];
try {
  const run = spawnSync(
    'npx',
    [
      'vitest',
      'run',
      ...RELEASE_BLOCKERS,
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${reportPath}`,
    ],
    { stdio: 'inherit' },
  );
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (error) {
    failures.push(`no machine-readable vitest report: ${error.message}`);
  }
  if (run.status !== 0) failures.push(`vitest exited ${run.status ?? run.signal}`);
  if (report) {
    for (const file of RELEASE_BLOCKERS) {
      const entry = report.testResults.find((result) => result.name.endsWith(file));
      if (!entry) {
        failures.push(`${file}: not discovered`);
        continue;
      }
      const tests = entry.assertionResults;
      if (tests.length === 0) failures.push(`${file}: zero tests`);
      for (const test of tests) {
        if (test.status !== 'passed') failures.push(`${file}: ${test.fullName} is ${test.status}`);
      }
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (failures.length > 0) {
  process.stderr.write(`Release blockers RED:\n${failures.map((f) => `  - ${f}`).join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Release blockers GREEN: ${RELEASE_BLOCKERS.join(', ')}\n`);
}
