import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDeclaredSuites } from './suites.js';

// Issue #80: a failing ordinary suite keeps the end of its output as evidence. The
// exit code alone decides the outcome.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'crucible suites ')); // a path with a space
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function script(body: string): Record<string, string> {
  writeFileSync(join(root, 'suite.mjs'), body);
  return { unit: `"${process.execPath}" suite.mjs` };
}

describe('runDeclaredSuites', () => {
  it('a failing suite returns the end of stdout and stderr, in the order written', async () => {
    const [result] = await runDeclaredSuites(
      root,
      script(`import { writeSync } from 'node:fs';
        writeSync(1, 'compiling\\n'); writeSync(2, 'FooTest.bar expected 1\\n'); writeSync(1, 'done\\n');
        process.exit(3);`),
    );
    expect(result).toEqual({
      name: 'unit',
      status: 'fail',
      message: 'exit 3',
      output: 'compiling\nFooTest.bar expected 1\ndone\n',
    });
  });

  it('a passing suite returns no output at all', async () => {
    const results = await runDeclaredSuites(root, script(`console.log('FAIL exit 1');`));
    expect(results).toEqual([{ name: 'unit', status: 'pass' }]);
  });

  it('keeps only the end of a very large output', async () => {
    const [result] = await runDeclaredSuites(
      root,
      script(`import { writeSync } from 'node:fs';
        const block = ('x'.repeat(99) + '\\n').repeat(10000);
        for (let i = 0; i < 20; i++) writeSync(1, block);
        writeSync(1, 'the last line\\n');
        process.exit(1);`),
    );
    expect(result!.output!.length).toBeLessThanOrEqual(64 * 1024);
    expect(result!.output!.endsWith('the last line\n')).toBe(true);
  });

  it('does not wait for a background process that keeps the output open', async () => {
    const started = Date.now();
    const [result] = await runDeclaredSuites(
      root,
      script(`import { spawn } from 'node:child_process';
        spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit', detached: true }).unref();
        process.exit(1);`),
    );
    expect(result?.status).toBe('fail');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('leaves nothing behind in the project', async () => {
    await runDeclaredSuites(root, script('process.exit(1);'));
    expect(readdirSync(root)).toEqual(['suite.mjs']);
  });
});
