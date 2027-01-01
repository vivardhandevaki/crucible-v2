// Declared ordinary suites are configured project commands, separate from the
// adapter-governed oracle protocol. Their output is intentionally not trusted as
// a verdict: only the process outcome becomes a compact, attributable input to
// verify's machine report. The end of a FAILING suite's output travels with it so
// the reader sees why (issue #80); nothing is decided from that text.

import { spawn } from 'node:child_process';
import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeclaredSuiteResult } from '../verifyx/report.js';

/** How much of the end of a failing suite's output is read back into memory. */
const OUTPUT_TAIL_BYTES = 64 * 1024;

/** Run configured suites in sorted name order so report order is byte-stable. */
export async function runDeclaredSuites(
  root: string,
  suites: Record<string, string>,
): Promise<DeclaredSuiteResult[]> {
  const results: DeclaredSuiteResult[] = [];
  for (const [name, command] of Object.entries(suites).sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    results.push(await runSuite(root, name, command));
  }
  return results;
}

/**
 * The output goes to a temporary file, not a pipe: a build can print any amount
 * without using memory, and a background process it leaves running (a Gradle
 * daemon, a dev server) cannot keep verify waiting on an open pipe.
 */
async function runSuite(root: string, name: string, command: string): Promise<DeclaredSuiteResult> {
  const scratch = mkdtempSync(join(tmpdir(), 'crucible-suite-'));
  const log = openSync(join(scratch, 'output.log'), 'a+');
  try {
    const failure = await outcome(root, command, log);
    if (failure === undefined) return { name, status: 'pass' };
    return { name, status: 'fail', message: failure, output: readTail(log) };
  } finally {
    closeSync(log);
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Run the command to completion; `undefined` is success, else a one-line failure. */
function outcome(root: string, command: string, log: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd: root, shell: true, stdio: ['ignore', log, log] });
    child.once('error', (error) => resolve(`could not start: ${error.message}`));
    child.once('close', (code, signal) => {
      if (code === 0) resolve(undefined);
      else if (signal !== null) resolve(`signal ${signal}`);
      else resolve(`exit ${code ?? 'unknown'}`);
    });
  });
}

function readTail(log: number): string {
  const size = fstatSync(log).size;
  const buffer = Buffer.alloc(Math.min(size, OUTPUT_TAIL_BYTES));
  const read = readSync(log, buffer, 0, buffer.length, size - buffer.length);
  return buffer.subarray(0, read).toString('utf8');
}
