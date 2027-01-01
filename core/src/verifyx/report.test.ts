import { describe, expect, it } from 'vitest';
import type { LintReport } from '../lint/traceability.js';
import type { OracleResult } from '../adapters/types.js';
import type { VerifyResult } from '../artifacts/approval.js';
import {
  aggregate,
  approvalCheck,
  diffCapCheck,
  oraclesCheck,
  regressionCheck,
  reproductionCheck,
  renderReport,
  reviewCheck,
  routingFor,
  suitesCheck,
  traceabilityCheck,
  verifyReportSchema,
  type CheckResult,
} from './report.js';
import type { TierDecision } from '../tier/tier.js';
import type { VerdictOutcome } from '../review/verdict.js';

// verifyx aggregates independently-computed check results into one machine-
// readable VerifyReport whose verdict is fail iff any check failed. Findings are
// attributed to their check (the `check` field) and name the exact subject id
// (REQ/ORC id or sealed relpath) so verify / status / CI can render + block on
// them. The report validates against its own zod schema — verdict JSON is a
// trust boundary (architecture.md §4).

describe('traceabilityCheck', () => {
  it('passes with no findings when the lint is green', () => {
    const lint: LintReport = { ok: true, findings: [] };
    expect(traceabilityCheck(lint)).toEqual({
      name: 'traceability',
      status: 'pass',
      findings: [],
    });
  });

  it('fails and carries each lint finding, attributed + naming the exact id', () => {
    const lint: LintReport = {
      ok: false,
      findings: [
        {
          kind: 'requirement-without-oracle',
          id: 'REQ-greeting-basic-1',
          message: 'requirement REQ-greeting-basic-1 has no oracle',
        },
        {
          kind: 'unresolved-binding',
          id: 'ORC-greeting-002',
          target: 'greeting::gone',
          message: 'oracle ORC-greeting-002 binds target greeting::gone',
        },
      ],
    };
    const check = traceabilityCheck(lint);
    expect(check.status).toBe('fail');
    expect(check.findings.map((f) => f.id)).toEqual(['REQ-greeting-basic-1', 'ORC-greeting-002']);
    expect(check.findings.every((f) => f.check === 'traceability')).toBe(true);
  });
});

describe('oraclesCheck', () => {
  const passing: OracleResult = {
    oracleId: 'ORC-greeting-001',
    requirement: 'REQ-greeting-basic-1',
    status: 'pass',
    targets: [{ target: 'greeting::a', status: 'pass' }],
  };

  it('passes when every oracle result is pass', () => {
    const check = oraclesCheck([passing]);
    expect(check).toEqual({ name: 'oracles', status: 'pass', findings: [] });
  });

  it('fails, naming the failed oracle id and surfacing the per-target statuses', () => {
    const failed: OracleResult = {
      oracleId: 'ORC-greeting-002',
      requirement: 'REQ-greeting-default-2',
      // skip→fail is already coerced by the adapter client; the target status is
      // surfaced verbatim for the trace.
      status: 'fail',
      targets: [{ target: 'greeting::b', status: 'skip' }],
    };
    const check = oraclesCheck([passing, failed]);
    expect(check.status).toBe('fail');
    expect(check.findings).toHaveLength(1);
    const [finding] = check.findings;
    expect(finding?.check).toBe('oracles');
    expect(finding?.id).toBe('ORC-greeting-002');
    expect(finding?.message).toContain('greeting::b');
    expect(finding?.message).toContain('skip');
  });
});

describe('regressionCheck', () => {
  it('an empty suite is vacuously green (nothing archived yet)', () => {
    expect(regressionCheck([])).toEqual({ name: 'regression', status: 'pass', findings: [] });
  });

  it('a broken past promise fails, attributed to `regression` and naming the oracle', () => {
    const broken: OracleResult = {
      oracleId: 'ORC-farewell-001',
      requirement: 'REQ-farewell-basic-1',
      status: 'fail',
      targets: [{ target: 'farewell::bye', status: 'fail' }],
    };
    const check = regressionCheck([broken]);
    expect(check.status).toBe('fail');
    expect(check.name).toBe('regression');
    const [finding] = check.findings;
    expect(finding?.check).toBe('regression');
    expect(finding?.id).toBe('ORC-farewell-001');
    expect(finding?.message).toContain('past promise');
  });
});

describe('reproductionCheck (bugfix red-on-base; P2-08)', () => {
  const failedOnBase: OracleResult = {
    oracleId: 'ORC-refund-013',
    requirement: 'REQ-refund-dispute-7',
    status: 'fail',
    targets: [{ target: 'refund::disputed', status: 'fail' }],
  };
  const passedOnBase: OracleResult = {
    oracleId: 'ORC-refund-013',
    requirement: 'REQ-refund-dispute-7',
    status: 'pass',
    targets: [{ target: 'refund::disputed', status: 'pass' }],
  };

  it('an empty batch is vacuously green (no reproduction oracles to run on base)', () => {
    expect(reproductionCheck([])).toEqual({ name: 'reproduction', status: 'pass', findings: [] });
  });

  it('a reproduction that FAILS on base is green — it reproduces the bug', () => {
    const check = reproductionCheck([failedOnBase]);
    expect(check).toEqual({ name: 'reproduction', status: 'pass', findings: [] });
  });

  it('a reproduction that PASSES on base is red — "does not reproduce", naming the oracle', () => {
    const check = reproductionCheck([passedOnBase]);
    expect(check.status).toBe('fail');
    expect(check.name).toBe('reproduction');
    const [finding] = check.findings;
    expect(finding?.check).toBe('reproduction');
    expect(finding?.id).toBe('ORC-refund-013');
    expect(finding?.message).toContain('does not reproduce');
    // The per-target evidence is surfaced so the trace shows WHY it is red.
    expect(finding?.message).toContain('refund::disputed=pass');
  });

  it('only the reproductions that passed on base are findings (input order preserved)', () => {
    const other: OracleResult = { ...passedOnBase, oracleId: 'ORC-refund-014' };
    const check = reproductionCheck([failedOnBase, passedOnBase, other]);
    expect(check.status).toBe('fail');
    expect(check.findings.map((f) => f.id)).toEqual(['ORC-refund-013', 'ORC-refund-014']);
  });
});

describe('approvalCheck', () => {
  it('passes when the seal is valid', () => {
    const valid: VerifyResult = { valid: true };
    expect(approvalCheck(valid)).toEqual({ name: 'approval', status: 'pass', findings: [] });
  });

  it('fails, listing each mismatched relpath as a finding attributed to approval', () => {
    const voided: VerifyResult = {
      valid: false,
      void: true,
      mismatches: ['openspec/changes/add-greeting/oracles.md', 'tests/greeting.test.ts'],
    };
    const check = approvalCheck(voided);
    expect(check.status).toBe('fail');
    expect(check.findings.map((f) => f.id)).toEqual([
      'openspec/changes/add-greeting/oracles.md',
      'tests/greeting.test.ts',
    ]);
    expect(check.findings.every((f) => f.check === 'approval')).toBe(true);
  });
});

describe('aggregate + schema', () => {
  const pass: CheckResult = { name: 'traceability', status: 'pass', findings: [] };
  const fail: CheckResult = {
    name: 'oracles',
    status: 'fail',
    findings: [{ check: 'oracles', id: 'ORC-x', message: 'x failed' }],
  };

  it('verdict is pass iff every check passed', () => {
    expect(aggregate('c', [pass]).verdict).toBe('pass');
    expect(aggregate('c', [pass, fail]).verdict).toBe('fail');
    // An empty check list (nothing to disprove) is vacuously green.
    expect(aggregate('c', []).verdict).toBe('pass');
  });

  it('preserves the change name and check order', () => {
    const report = aggregate('add-greeting', [pass, fail]);
    expect(report.change).toBe('add-greeting');
    expect(report.checks.map((c) => c.name)).toEqual(['traceability', 'oracles']);
  });

  it('every aggregated report validates against verifyReportSchema', () => {
    expect(() => verifyReportSchema.parse(aggregate('c', [pass, fail]))).not.toThrow();
    expect(() => verifyReportSchema.parse(aggregate('c', [pass]))).not.toThrow();
  });

  it('the schema is strict — an unknown field is rejected (fail-closed)', () => {
    const report = aggregate('c', [pass]) as Record<string, unknown>;
    expect(() => verifyReportSchema.parse({ ...report, sneaky: true })).toThrow();
  });
});

/** A tier decision fixture with the given effective tier and cap state. */
function tierDecision(
  tier: 'trivial' | 'standard' | 'critical',
  capExceeded: boolean,
): TierDecision {
  return {
    tier,
    computed: tier,
    forced: null,
    reasons: [`computed ${tier}`],
    facts: {
      spec_delta: tier !== 'trivial',
      risk_matches: tier === 'critical' ? [{ path: 'src/auth/x.ts', glob: 'src/**/auth/**' }] : [],
      diff_lines: capExceeded ? 500 : 40,
      diff_cap: 400,
      cap_exceeded: capExceeded,
    },
  };
}

describe('diffCapCheck', () => {
  it('passes when the diff is within the tier cap', () => {
    expect(diffCapCheck(tierDecision('standard', false))).toEqual({
      name: 'diff-cap',
      status: 'pass',
      findings: [],
    });
  });

  it('fails naming the tier and the cap on a breach (acceptance: exit 1 names tier + cap)', () => {
    const check = diffCapCheck(tierDecision('standard', true));
    expect(check.status).toBe('fail');
    expect(check.findings).toHaveLength(1);
    const [finding] = check.findings;
    expect(finding?.check).toBe('diff-cap');
    // The tier and its cap both appear in the message so the operator sees WHY.
    expect(finding?.message).toContain('standard');
    expect(finding?.message).toContain('400');
    expect(finding?.message).toContain('500');
  });
});

describe('routingFor', () => {
  it('routes a critical tier to human review', () => {
    const routing = routingFor(tierDecision('critical', false));
    expect(routing.decision).toBe('human');
    expect(routing.reasons.length).toBeGreaterThan(0);
  });

  it('routes trivial and standard tiers to the auto path', () => {
    expect(routingFor(tierDecision('standard', false)).decision).toBe('auto');
    expect(routingFor(tierDecision('trivial', false)).decision).toBe('auto');
  });
});

describe('aggregate + tier/routing extras', () => {
  const pass: CheckResult = { name: 'traceability', status: 'pass', findings: [] };

  it('threads the tier decision and routing through into the report', () => {
    const decision = tierDecision('critical', false);
    const report = aggregate('c', [pass], { tier: decision, routing: routingFor(decision) });
    expect(report.tier?.tier).toBe('critical');
    expect(report.routing?.decision).toBe('human');
    expect(() => verifyReportSchema.parse(report)).not.toThrow();
  });

  it('a report without tier/routing still validates (propose reuses this shape)', () => {
    const report = aggregate('c', [pass]);
    expect(report.tier).toBeUndefined();
    expect(report.routing).toBeUndefined();
    expect(() => verifyReportSchema.parse(report)).not.toThrow();
  });
});

describe('renderReport', () => {
  it('renders the verdict, each check status, and every finding id', () => {
    const report = aggregate('add-greeting', [
      { name: 'traceability', status: 'pass', findings: [] },
      {
        name: 'oracles',
        status: 'fail',
        findings: [{ check: 'oracles', id: 'ORC-greeting-002', message: 'oracle failed' }],
      },
    ]);
    const text = renderReport(report);
    expect(text).toContain('add-greeting');
    expect(text.toLowerCase()).toContain('fail');
    expect(text).toContain('traceability');
    expect(text).toContain('oracles');
    expect(text).toContain('ORC-greeting-002');
  });
});

// ── Adversarial reviewer (P2-10; charter §Verdict Schema & Enumerated-Blocking) ──

/** A verdict as `evaluateVerdict` would return it — see review/verdict.ts. */
function passOutcome(observations: { note: string }[] = []): VerdictOutcome {
  return {
    status: 'pass',
    verdict: {
      change: 'c',
      reviewed_sha: 'abc1234',
      rubric_hash: 'a'.repeat(64),
      model: 'claude-haiku-4-5-20251001',
      verdict: 'pass',
      findings: [],
      observations,
    },
    observations,
  };
}

function blockOutcome(): VerdictOutcome {
  const finding = {
    rubric: 'R-002',
    severity: 'block' as const,
    evidence: {
      file: 'src/payments/RefundService.java',
      line: 141,
      excerpt: 'Math.abs(...) < 0.05',
    },
    explanation: 'Tolerance widened; ORC-refund-002 measures this path.',
    remediation: 'Restore exact comparison per design.md §3.',
  };
  return {
    status: 'fail',
    code: 'REVIEWER_BLOCK',
    reason: 'reviewer blocked on R-002',
    blockingFindings: [finding],
    observations: [{ note: 'Idempotency under retry is untested.' }],
  };
}

describe('reviewCheck (P2-10)', () => {
  it('a pass outcome is a green check with no findings', () => {
    expect(reviewCheck(passOutcome())).toEqual({ name: 'review', status: 'pass', findings: [] });
  });

  it('a reviewer block is red: finding id = rubric line, message = explanation — file:line + remediation (the `why` trail)', () => {
    const check = reviewCheck(blockOutcome());
    expect(check.name).toBe('review');
    expect(check.status).toBe('fail');
    const finding = check.findings[0]!;
    expect(finding.check).toBe('review');
    expect(finding.id).toBe('R-002');
    // The `why` path format (design §8: rubric line + evidence + remediation):
    // evidence renders as file:line so P2-16 can walk finding → source.
    expect(finding.message).toContain('src/payments/RefundService.java:141');
    expect(finding.message).toContain('Tolerance widened');
    expect(finding.message).toContain('Restore exact comparison');
  });

  it('a fail-closed outcome (malformed / no verdict / invented rule) is red, naming the machine code', () => {
    const outcome: VerdictOutcome = {
      status: 'fail',
      code: 'MALFORMED_VERDICT',
      reason: 'verdict is not valid JSON — Unexpected token',
      blockingFindings: [],
      observations: [],
    };
    const check = reviewCheck(outcome);
    expect(check.status).toBe('fail');
    expect(check.findings[0]!.id).toBe('MALFORMED_VERDICT');
    expect(check.findings[0]!.message).toContain('not valid JSON');
  });
});

describe('aggregate + review extras (observations ride the report)', () => {
  const pass: CheckResult = { name: 'review', status: 'pass', findings: [] };
  const review = {
    rubric_hash: 'b'.repeat(64),
    model: 'claude-haiku-4-5-20251001',
    observations: [{ note: 'Candidate for a new oracle: retry idempotency.' }],
  };

  it('threads rubric_hash, model, and observations into a schema-valid report', () => {
    const report = aggregate('c', [pass], { review });
    expect(report.review).toEqual(review);
    expect(() => verifyReportSchema.parse(report)).not.toThrow();
  });

  it('a report without review extras still validates (inner-loop verify)', () => {
    const report = aggregate('c', [pass]);
    expect(report.review).toBeUndefined();
    expect(() => verifyReportSchema.parse(report)).not.toThrow();
  });

  it('renders observations as non-blocking notes', () => {
    const text = renderReport(aggregate('c', [pass], { review }));
    expect(text).toContain('observations');
    expect(text).toContain('Candidate for a new oracle: retry idempotency.');
  });
});

// Issue #80: a red check says WHY. The evidence is display only: the verdict comes
// from test statuses and exit codes alone.
describe('failure reasons (issue #80)', () => {
  const COMPARISON = 'expected: <Hello, world!> but was: <Not implemented>';
  const failing = (targets: OracleResult['targets']): OracleResult => ({
    oracleId: 'ORC-greeting-001',
    requirement: 'REQ-greeting-world-1',
    status: 'fail',
    targets,
  });
  const report = (check: CheckResult) => aggregate('greet', [check]);

  it.each([
    ['oracles', oraclesCheck],
    ['regression', regressionCheck],
  ] as const)(
    '%s: reason and location are separate fields, printed below the line',
    (_n, build) => {
      const check = build([
        failing([
          { target: 'T#a', status: 'fail', message: COMPARISON, location: 'GreetingTest.java:17' },
        ]),
      ]);
      expect(check.findings[0]).toMatchObject({
        reason: COMPARISON,
        location: 'GreetingTest.java:17',
      });
      // The first line is what it was before; the details follow it, indented.
      const lines = renderReport(report(check)).split('\n');
      const at = lines.findIndex((line) => line.includes('✗ ORC-greeting-001'));
      expect(lines[at]).toContain('T#a=fail');
      expect(lines[at]).not.toContain(COMPARISON);
      expect(lines.slice(at + 1)).toEqual([
        `          | ${COMPARISON}`,
        '          | at GreetingTest.java:17',
      ]);
    },
  );

  it('reproduction: whatever the adapter said about the passing run is carried too', () => {
    const check = reproductionCheck([
      {
        ...failing([{ target: 'T#a', status: 'pass', message: 'ran on the old code' }]),
        status: 'pass',
      },
    ]);
    expect(check.findings[0]?.reason).toBe('ran on the old code');
  });

  it('several failing targets: every reason is kept and says which test it is from', () => {
    const [finding] = oraclesCheck([
      failing([
        { target: 'T#a', status: 'fail', message: 'first' },
        { target: 'T#ok', status: 'pass', message: 'not a reason' },
        { target: 'T#b', status: 'error', message: 'second', location: 'T.java:9' },
      ]),
    ]).findings;
    expect(finding?.reason).toBe('T#a: first\nT#b: second');
    expect(finding?.location).toBe('T.java:9');
  });

  it('one build failure shared by several tests is printed once', () => {
    const broken = 'build failed before tests ran (mvn exit 1):\n[ERROR] Foo.java:[3,1] expected ;';
    const check = oraclesCheck([
      failing([
        { target: 'T#a', status: 'error', message: broken },
        { target: 'T#b', status: 'error', message: broken },
      ]),
      { ...failing([{ target: 'U#c', status: 'error', message: broken }]), oracleId: 'ORC-x-002' },
    ]);
    expect(check.findings.map((f) => f.reason)).toEqual([broken, broken]);
    const text = renderReport(report(check));
    expect(text.split('Foo.java:[3,1]')).toHaveLength(2);
    expect(text).toContain('| same reason as ORC-greeting-001');
  });

  it.each([[undefined], [''], ['  \n ']])(
    'no usable message (%j) keeps the plain line',
    (message) => {
      const check = oraclesCheck([
        failing([{ target: 'T#a', status: 'skip', ...(message === undefined ? {} : { message }) }]),
      ]);
      expect(check.findings[0]).not.toHaveProperty('reason');
      expect(renderReport(report(check)).split('\n').at(-1)).toMatch(/T#a=skip$/);
    },
  );

  it('cuts a very long message and says so, in the report as well as on screen', () => {
    const many = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join('\n');
    for (const message of [many, 'x'.repeat(100_000)]) {
      const [finding] = oraclesCheck([
        failing([{ target: 'T#a', status: 'fail', message }]),
      ]).findings;
      expect(finding!.reason!.length).toBeLessThan(10_000);
      expect(finding!.reason!.split('\n').length).toBeLessThanOrEqual(41);
      expect(finding!.reason).toMatch(/shortened/);
    }
  });

  it('a failing suite shows the END of its output; a passing one adds nothing', () => {
    const output = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
    const red = suitesCheck({ unit: 'x' }, [
      { name: 'unit', status: 'fail', message: 'exit 1', output },
    ]);
    expect(red.findings[0]?.message).toBe('suite unit failed: exit 1');
    const shown = red.findings[0]!.reason!.split('\n');
    expect(shown[0]).toMatch(/shortened/);
    expect(shown.slice(1)).toEqual(output.split('\n').slice(-40));

    const green = suitesCheck({ unit: 'x' }, [{ name: 'unit', status: 'pass', output }]);
    expect(green).toEqual({ name: 'suites', status: 'pass', findings: [] });
  });

  it('text from a test cannot drive the terminal or the CI runner', () => {
    const message = '\u001b[31mred\u001b[0m\r::error::forged\u0007\n::stop-commands::x';
    const check = oraclesCheck([failing([{ target: 'T#a', status: 'fail', message }])]);
    expect(check.findings[0]?.reason).toBe('red\n::error::forged\n::stop-commands::x');
    // GitHub Actions obeys a line that STARTS with `::`, even when it is indented.
    for (const line of renderReport(report(check)).split('\n')) {
      expect(line.trimStart().startsWith('::')).toBe(false);
    }
  });

  it('the text never decides the verdict', () => {
    const passing = failing([{ target: 'T#a', status: 'pass', message: 'FAIL error exit 1' }]);
    expect(oraclesCheck([{ ...passing, status: 'pass' }]).status).toBe('pass');
    expect(
      oraclesCheck([failing([{ target: 'T#a', status: 'fail', message: 'PASS' }])]).status,
    ).toBe('fail');
  });

  it('a report saved before these fields existed still loads', () => {
    const old = {
      change: 'greet',
      checks: [
        {
          name: 'oracles',
          status: 'fail',
          findings: [{ check: 'oracles', id: 'ORC-greeting-001', message: 'T#a=fail' }],
        },
      ],
      verdict: 'fail',
    };
    expect(verifyReportSchema.parse(old)).toEqual(old);
  });
});
