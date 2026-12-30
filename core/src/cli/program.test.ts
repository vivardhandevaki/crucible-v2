import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildProgram, P1_VERBS } from './program.js';
import { type RunnerIO, runProgram } from './runner.js';

function captureIO(): { io: RunnerIO; out: () => string; err: () => string } {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  return {
    io: {
      writeOut: (s) => outChunks.push(s),
      writeErr: (s) => errChunks.push(s),
    },
    out: () => outChunks.join(''),
    err: () => errChunks.join(''),
  };
}

describe('buildProgram', () => {
  it('registers every P1 verb so it appears in help', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['--help'], cap.io);
    expect(code).toBe(0);
    for (const verb of P1_VERBS) {
      expect(cap.out()).toContain(verb);
    }
  });

  it('exposes exactly the P1 tracer verbs', () => {
    expect([...P1_VERBS].sort()).toEqual(
      ['approve', 'implement', 'propose', 'status', 'verify'].sort(),
    );
  });

  // Every P1 verb is now implemented (status landed with P1-14); no stubs remain.
  // The fail-closed stub loop stays in program.ts for any future unwired verb.
  const REAL_VERBS = ['approve', 'implement', 'propose', 'status', 'verify'];
  const STUB_VERBS = P1_VERBS.filter((v) => !REAL_VERBS.includes(v));

  it('every P1 verb is wired to a real command (no stubs remain)', () => {
    expect(STUB_VERBS).toEqual([]);
  });

  it('requires an explicit reviewer identity for terminal approval', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['approve', 'some-change'], cap.io);
    expect(code).toBe(2);
    expect(cap.err()).toContain('--approved-by');
  });

  it('advertises the explicit non-interactive approval form', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['approve', '--help'], cap.io);
    expect(code).toBe(0);
    expect(cap.out()).toContain('--yes');
    expect(cap.out()).toContain('--approved-by');
  });

  it.each(REAL_VERBS)(
    'real verb `%s`: no <change> arg → usage error (exit 2), not stub exit 4',
    async (verb) => {
      const cap = captureIO();
      const code = await runProgram(buildProgram(), [verb], cap.io);
      // A missing required argument is a usage/precondition failure, never exit 4.
      expect(code).toBe(2);
    },
  );

  it('registers the P2 `override` verb so it appears in help', async () => {
    const cap = captureIO();
    await runProgram(buildProgram(), ['--help'], cap.io);
    expect(cap.out()).toContain('override');
  });

  it('override with a change but no <reason> → exit 2 (P2-06 acceptance)', async () => {
    const cap = captureIO();
    // A missing required argument is a commander usage error the runner maps to
    // exit 2 — never a silent success or exit 4.
    const code = await runProgram(buildProgram(), ['override', 'some-change'], cap.io);
    expect(code).toBe(2);
  });

  it('override is parked: exit 2 (code OVERRIDE_PARKED), nothing written (P4R-14D)', async () => {
    const cap = captureIO();
    const code = await runProgram(
      buildProgram(),
      ['override', 'some-change', '2am prod fix'],
      cap.io,
    );
    expect(code).toBe(2);
    expect(cap.err()).toContain('parked in Phase 4R');
    expect(cap.out()).not.toContain('Override recorded');
    expect(existsSync(join(process.cwd(), 'openspec', 'changes', 'some-change'))).toBe(false);
  });

  it('registers the P2 `escalate` verb so it appears in help', async () => {
    const cap = captureIO();
    await runProgram(buildProgram(), ['--help'], cap.io);
    expect(cap.out()).toContain('escalate');
  });

  it('escalate with a change but no --question → exit 2 (required option)', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['escalate', 'some-change'], cap.io);
    expect(code).toBe(2);
  });

  it('registers the P2 `archive` verb so it appears in help', async () => {
    const cap = captureIO();
    await runProgram(buildProgram(), ['--help'], cap.io);
    expect(cap.out()).toContain('archive');
  });

  it('`archive --help` documents the UTC archive date (U18)', async () => {
    const cap = captureIO();
    await runProgram(buildProgram(), ['archive', '--help'], cap.io);
    expect(cap.out()).toContain('UTC');
  });

  it('archive with no <change> argument → exit 2 (required argument)', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['archive'], cap.io);
    expect(code).toBe(2);
  });

  it('registers the P2 `doctor` verb so it appears in help', async () => {
    const cap = captureIO();
    await runProgram(buildProgram(), ['--help'], cap.io);
    expect(cap.out()).toContain('doctor');
  });

  it('doctor --help exposes the --yes fix-all flag (verb fully wired)', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['doctor', '--help'], cap.io);
    expect(code).toBe(0);
    expect(cap.out()).toContain('--yes');
  });

  it('doctor --help exposes evidence-based CI diagnostics', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['doctor', '--help'], cap.io);
    expect(code).toBe(0);
    expect(cap.out()).toContain('--ci');
    expect(cap.out()).toContain('--ci-observation');
  });

  it('registers the exact-commit trusted CI transport', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['ci', 'verify', '--help'], cap.io);
    expect(code).toBe(0);
    expect(cap.out()).toContain('--base-sha');
    expect(cap.out()).toContain('--candidate-sha');
    expect(cap.out()).toContain('--target-tip-root');
  });

  it('unknown command against the real program → exit 2 with help + hint', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['frobnicate'], cap.io);
    expect(code).toBe(2);
    expect(cap.err()).toContain('frobnicate');
    expect(cap.err().toLowerCase()).toContain('--help');
  });

  it('--version exits 0', async () => {
    const cap = captureIO();
    const code = await runProgram(buildProgram(), ['--version'], cap.io);
    expect(code).toBe(0);
    expect(cap.out().trim().length).toBeGreaterThan(0);
  });

  it('parses --config-from into the program options (target-branch seam)', () => {
    const program = buildProgram();
    program.exitOverride();
    program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
    // Global options are recorded before the subcommand's action runs; `status`
    // with no <change> raises a usage error (exitOverride), which we swallow — we
    // only assert the global option was captured.
    try {
      program.parse(['--config-from', '/tmp/target', 'status'], { from: 'user' });
    } catch {
      /* missing required <change> throws by design */
    }
    expect(program.opts().configFrom).toBe('/tmp/target');
  });

  it('advertises --config-from in help', async () => {
    const cap = captureIO();
    await runProgram(buildProgram(), ['--help'], cap.io);
    expect(cap.out()).toContain('--config-from');
  });
});
