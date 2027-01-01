import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOY_REPO_ROOT } from '@crucible/fixtures';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CrucibleError, isCrucibleError } from '../util/errors.js';
import type { ResolveFn, TargetResolution } from '../lint/traceability.js';
import type { Oracle } from '../artifacts/oracles.js';
import type { OracleResult } from '../adapters/types.js';
import { sealBundle, serializeApproval } from '../artifacts/approval.js';
import { collectApprovedTests } from '../regression/regression.js';
import { renderReport, verifyReportSchema } from '../verifyx/report.js';
import { loadEnforcementConfig, type EnforcementConfig } from '../config/enforcement.js';
import { verify, type VerifyDeps } from './verify.js';

// TCB: verify is the machine that decides green/red. It parses the bundle, runs
// the three checks (traceability lint → oracle run → approval-hash), and
// aggregates them into a report whose verdict is fail iff any check failed
// (design phase-0-1.md §8; charter §How Verify Executes). It must attribute each
// red to its check and stay deterministic (invariant 12): the dry-run resolver
// and the oracle runner are injected, so the core never spawns a real adapter.

const CHANGE = 'add-greeting';
const CHANGE_REL = join('openspec', 'changes', CHANGE);

// The toy repo's two oracle targets → the files they live in (tests.json).
const TARGET_FILES: Record<string, string> = {
  'greeting::returns_hello_for_a_name': 'tests/greeting.test.ts',
  'greeting::defaults_to_world_when_empty': 'tests/greeting.test.ts',
};

/** Resolver: every requested target `found` with its file (green lint). */
const resolveAllFound: ResolveFn = (targets) =>
  Promise.resolve(
    targets.map((target): TargetResolution => {
      const targetFile = TARGET_FILES[target];
      return targetFile !== undefined
        ? { target, status: 'found', targetFile }
        : { target, status: 'missing' };
    }),
  );

/** Resolver: every target missing (drives the red-lint / unresolved-binding path). */
const resolveAllMissing: ResolveFn = (targets) =>
  Promise.resolve(targets.map((target): TargetResolution => ({ target, status: 'missing' })));

/** Runner: every oracle passes (green oracle check). */
const runAllPass = (oracles: readonly Oracle[]): Promise<OracleResult[]> =>
  Promise.resolve(
    oracles.map((o): OracleResult => ({
      oracleId: o.id,
      requirement: o.binding.requirement,
      status: 'pass',
      targets: o.binding.targets.map((t) => ({ target: t, status: 'pass' as const })),
    })),
  );

/** Runner: the FIRST oracle fails (a bound target reports skip → fail). */
const runFirstFails = (oracles: readonly Oracle[]): Promise<OracleResult[]> =>
  Promise.resolve(
    oracles.map((o, i): OracleResult => ({
      oracleId: o.id,
      requirement: o.binding.requirement,
      status: i === 0 ? 'fail' : 'pass',
      targets: o.binding.targets.map((t) => ({
        target: t,
        status: i === 0 ? ('skip' as const) : ('pass' as const),
      })),
    })),
  );

/** A runner that must never be called (asserts the lint gate short-circuits). */
const runNeverCalled = (): Promise<OracleResult[]> => {
  throw new Error('deps.run must not be called when the traceability gate is red');
};

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'crucible-verify-'));
  cpSync(TOY_REPO_ROOT, scratch, { recursive: true });
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function deps(overrides: Partial<VerifyDeps> = {}): VerifyDeps {
  return {
    resolve: resolveAllFound,
    run: runAllPass,
    runSuites: async (suites) =>
      Object.keys(suites)
        .sort()
        .map((name) => ({ name, status: 'pass' as const })),
    ...overrides,
  };
}

/** Seal an approval.yaml over the given relpaths so the hash check has something to verify. */
function writeApproval(root: string, relpaths: string[]): void {
  const approval = sealBundle(root, relpaths, {
    version: 1,
    change: CHANGE,
    approved_by: 'ada@example.com',
    approved_at: '2026-07-23T00:00:00Z',
  });
  writeFileSync(join(root, CHANGE_REL, 'approval.yaml'), serializeApproval(approval), 'utf8');
}

/** Capture the CrucibleError a call throws, or fail the test loudly. */
async function catchCrucible(fn: () => Promise<unknown>): Promise<CrucibleError> {
  try {
    await fn();
  } catch (err) {
    if (isCrucibleError(err)) return err;
    throw err;
  }
  throw new Error('expected a CrucibleError to be thrown');
}

describe('verify — green path', () => {
  it('valid fixture, no approval yet → verdict pass, exit-worthy 0', async () => {
    const report = await verify({ root: scratch, change: CHANGE }, deps());
    expect(report.verdict).toBe('pass');
    expect(report.checks.map((c) => c.name)).toEqual(['traceability', 'oracles']);
    expect(report.checks.every((c) => c.status === 'pass')).toBe(true);
    // The approval-hash check is skipped cleanly when no seal exists (pre-approve
    // verify during propose) — no 'approval' entry, and NOT a failure.
    expect(report.checks.some((c) => c.name === 'approval')).toBe(false);
  });

  it('the report validates against verifyReportSchema (verdict JSON is a trust boundary)', async () => {
    const report = await verify({ root: scratch, change: CHANGE }, deps());
    expect(() => verifyReportSchema.parse(report)).not.toThrow();
  });
});

describe('P4R-10 base/candidate filesystem partition', () => {
  it('verifies a pre-PR archived H bundle while preserving its active-path approval seal', async () => {
    writeApproval(scratch, [
      join(CHANGE_REL, 'proposal.md'),
      join(CHANGE_REL, 'design.md'),
      join(CHANGE_REL, 'oracles.md'),
      join(CHANGE_REL, 'specs', 'greeting', 'spec.md'),
      'tests/greeting.test.ts',
    ]);
    const archivedRel = join('openspec', 'changes', 'archive', `2026-10-25-${CHANGE}`);
    mkdirSync(join(scratch, archivedRel, '..'), { recursive: true });
    renameSync(join(scratch, CHANGE_REL), join(scratch, archivedRel));
    const base = mkdtempSync(join(tmpdir(), 'crucible-verify-base-'));

    try {
      const report = await verify(
        {
          root: scratch,
          trustRoot: base,
          change: CHANGE,
          changeLocation: {
            dir: join(scratch, archivedRel),
            rel: archivedRel,
            sealedRel: CHANGE_REL,
          },
        },
        deps(),
      );
      expect(report.verdict).toBe('pass');
      expect(report.checks.find((check) => check.name === 'approval')?.status).toBe('pass');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('reads malformed historical oracle input from B, never a candidate trust-file edit', async () => {
    const base = mkdtempSync(join(tmpdir(), 'crucible-verify-base-'));
    const candidateArchive = join(
      scratch,
      'openspec',
      'changes',
      'archive',
      '2026-01-01-attacker-edit',
    );
    mkdirSync(candidateArchive, { recursive: true });
    writeFileSync(
      join(candidateArchive, 'oracles.md'),
      [
        '## ORC-bad-001',
        '```yaml crucible-binding',
        'requirement: REQ-bad-1',
        'unknown: rejected',
        '```',
        '',
      ].join('\n'),
    );

    try {
      const report = await verify({ root: scratch, trustRoot: base, change: CHANGE }, deps());
      expect(report.verdict).toBe('pass');

      await expect(verify({ root: scratch, change: CHANGE }, deps())).rejects.toSatisfy(
        (error: unknown) => isCrucibleError(error) && error.exit === 3,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('verify — red source: traceability lint', () => {
  it('unresolved bindings → verdict fail, finding attributed to traceability, oracles NOT run', async () => {
    const report = await verify(
      { root: scratch, change: CHANGE },
      deps({ resolve: resolveAllMissing, run: runNeverCalled }),
    );
    expect(report.verdict).toBe('fail');
    const trace = report.checks.find((c) => c.name === 'traceability');
    expect(trace?.status).toBe('fail');
    expect(trace?.findings.every((f) => f.check === 'traceability')).toBe(true);
    // The lint gate short-circuits the oracle run.
    expect(report.checks.some((c) => c.name === 'oracles')).toBe(false);
    // The exact offending oracle id is named.
    expect(trace?.findings.map((f) => f.id)).toContain('ORC-greeting-001');
  });
});

describe('verify — red source: oracle failure', () => {
  it('a bound target fails → verdict fail, finding attributed to oracles, naming the ORC id', async () => {
    const report = await verify({ root: scratch, change: CHANGE }, deps({ run: runFirstFails }));
    expect(report.verdict).toBe('fail');
    const trace = report.checks.find((c) => c.name === 'traceability');
    expect(trace?.status).toBe('pass');
    const oracles = report.checks.find((c) => c.name === 'oracles');
    expect(oracles?.status).toBe('fail');
    expect(oracles?.findings).toHaveLength(1);
    expect(oracles?.findings[0]?.check).toBe('oracles');
    expect(oracles?.findings[0]?.id).toBe('ORC-greeting-001');
  });
});

describe('P4R-05 verify — declared deterministic suites', () => {
  it('runs every declared suite and attributes a failure to its suite name', async () => {
    const report = await verify(
      { root: scratch, change: CHANGE, config: loadEnforcementConfig(scratch) },
      deps({
        runSuites: async (suites) => {
          expect(suites).toEqual({ unit: 'npm test' });
          return [{ name: 'unit', status: 'fail', message: 'exit 1' }];
        },
      }),
    );

    expect(report.verdict).toBe('fail');
    expect(report.checks.find((check) => check.name === 'suites')).toEqual({
      name: 'suites',
      status: 'fail',
      findings: [
        {
          check: 'suites',
          id: 'unit',
          message: 'suite unit failed: exit 1',
        },
      ],
    });
  });

  it('produces byte-stable reports for identical verification inputs', async () => {
    const first = await verify({ root: scratch, change: CHANGE }, deps());
    const second = await verify({ root: scratch, change: CHANGE }, deps());

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('fails closed when a configured suite has no result', async () => {
    const report = await verify(
      { root: scratch, change: CHANGE, config: loadEnforcementConfig(scratch) },
      { resolve: resolveAllFound, run: runAllPass, runSuites: async () => [] },
    );

    expect(report.verdict).toBe('fail');
    expect(report.checks.find((check) => check.name === 'suites')?.findings).toEqual([
      { check: 'suites', id: 'unit', message: 'suite unit returned no result' },
    ]);
  });
});

describe('verify — red source: hash void', () => {
  it('a sealed file edited after approval → verdict fail, finding attributed to approval', async () => {
    // Seal + tamper proposal.md (a sealed artifact the lint does NOT re-parse) so
    // the ONLY red source is the hash void — editing oracles.md would also break
    // the traceability lint and muddy the attribution.
    const sealed = join(CHANGE_REL, 'proposal.md');
    writeApproval(scratch, [sealed]);
    // Tamper with a sealed file after the seal — the classic post-approval edit.
    writeFileSync(join(scratch, sealed), '# tampered\n', 'utf8');

    const report = await verify({ root: scratch, change: CHANGE }, deps());
    expect(report.verdict).toBe('fail');
    const approval = report.checks.find((c) => c.name === 'approval');
    expect(approval?.status).toBe('fail');
    expect(approval?.findings.map((f) => f.id)).toContain(sealed);
    expect(approval?.findings.every((f) => f.check === 'approval')).toBe(true);
    // Lint + oracles are still green — only the hash void is red.
    expect(report.checks.find((c) => c.name === 'traceability')?.status).toBe('pass');
    expect(report.checks.find((c) => c.name === 'oracles')?.status).toBe('pass');
  });

  it('a valid, untampered seal → the approval check passes', async () => {
    writeApproval(scratch, [join(CHANGE_REL, 'oracles.md'), join(CHANGE_REL, 'proposal.md')]);
    const report = await verify({ root: scratch, change: CHANGE }, deps());
    expect(report.verdict).toBe('pass');
    expect(report.checks.find((c) => c.name === 'approval')?.status).toBe('pass');
  });
});

describe('verify — no parked tier/routing/diff-cap/trajectory machinery (P4R-14C, design §12)', () => {
  // The toy repo's legacy crucible.yaml still carries risk/tiers/trajectory
  // (require_local_verify: true). It must load, and nothing may read it.
  function legacyConfig(): EnforcementConfig {
    const config = loadEnforcementConfig(scratch);
    expect(config.tiers).toBeDefined();
    expect(config.trajectory?.require_local_verify).toBe(true);
    return config;
  }

  it('a green verify with a legacy config reports no tier, routing, diff-cap, or trajectory', async () => {
    // Even a caller that still supplies a git diff edge must not make verify size the diff.
    const staleDiffEdge = {
      diffFacts: () => ({ touchedPaths: ['src/app/auth/login.ts'], diffLines: 500 }),
    } as Partial<VerifyDeps>;
    const report = await verify(
      { root: scratch, change: CHANGE, config: legacyConfig() },
      deps(staleDiffEdge),
    );
    expect(report.verdict).toBe('pass');
    for (const key of ['tier', 'routing', 'trajectory'] as const) {
      expect(key in report, key).toBe(false);
    }
    expect(report.checks.some((c) => c.name === 'diff-cap')).toBe(false);
    expect(JSON.stringify(report)).not.toContain('LOCAL_VERIFY_NOT_RUN');
    expect(renderReport(report)).not.toMatch(/tier:|routing:/);
  });

  it('verify writes no state.yaml', async () => {
    const statePath = join(scratch, CHANGE_REL, 'state.yaml');
    rmSync(statePath, { force: true });
    await verify({ root: scratch, change: CHANGE, config: legacyConfig() }, deps());
    expect(existsSync(statePath)).toBe(false);
  });
});

describe('verify — no override bypass (P4R-14D, design §7, charter row 5)', () => {
  /** A syntactically valid override.yaml an agent could write into the bundle. */
  function writeOverride(): void {
    writeFileSync(
      join(scratch, CHANGE_REL, 'override.yaml'),
      [
        'version: 1',
        `change: ${CHANGE}`,
        'reason: "2am prod incident"',
        'created_by: ada@example.com',
        'created_at: 2026-07-25T02:00:00Z',
        '',
      ].join('\n'),
      'utf8',
    );
  }

  it('a valid override.yaml cannot turn a RED oracle check green', async () => {
    writeOverride();
    const report = await verify({ root: scratch, change: CHANGE }, deps({ run: runFirstFails }));
    expect(report.verdict).toBe('fail');
    expect(report.checks.find((c) => c.name === 'oracles')?.status).toBe('fail');
    expect('override' in report).toBe(false);
  });

  it('override.yaml is an ordinary unknown file: even a malformed one is never read', async () => {
    writeFileSync(join(scratch, CHANGE_REL, 'override.yaml'), 'reason: 42\nrogue: [\n', 'utf8');
    const report = await verify({ root: scratch, change: CHANGE }, deps());
    expect(report.verdict).toBe('pass');
    expect('override' in report).toBe(false);
  });
});

describe('verify — regression suite (design phase-2.md §1)', () => {
  // A prior change, archived: its oracles are the regression suite that every
  // later change's verify must re-run (charter §The Regression Suite).
  const ARCHIVED_ORACLES = `# Oracles — add-farewell

## ORC-farewell-001: Farewell names the person
**Then** the result is \`Bye, <name>!\`

\`\`\`yaml crucible-binding
requirement: REQ-farewell-basic-1
kind: unit
runner: stub
target: farewell::bye_for_a_name
\`\`\`
`;

  function archivePriorChange(root: string): void {
    const dir = join(root, 'openspec', 'changes', 'archive', '2026-07-24-add-farewell');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'oracles.md'), ARCHIVED_ORACLES, 'utf8');
    writeFileSync(join(root, 'tests', 'farewell.test.ts'), 'says bye\n', 'utf8');
    const approval = sealBundle(root, ['tests/farewell.test.ts'], {
      version: 1,
      change: 'add-farewell',
      approved_by: 'ada@example.com',
      approved_at: '2026-07-22T00:00:00Z',
    });
    writeFileSync(join(dir, 'approval.yaml'), serializeApproval(approval), 'utf8');
  }

  it('verify on a later change RE-RUNS every archived binding (acceptance)', async () => {
    archivePriorChange(scratch);
    const ranIds: string[] = [];
    const run = (oracles: readonly Oracle[]): Promise<OracleResult[]> => {
      for (const o of oracles) ranIds.push(o.id);
      return runAllPass(oracles);
    };

    const report = await verify({ root: scratch, change: CHANGE }, deps({ run }));

    // The archived oracle was executed alongside the current change's oracles.
    expect(ranIds).toContain('ORC-farewell-001');
    expect(ranIds).toContain('ORC-greeting-001');
    // A distinct `regression` check is emitted and green.
    const regression = report.checks.find((c) => c.name === 'regression');
    expect(regression?.status).toBe('pass');
    expect(report.verdict).toBe('pass');
  });

  it('a broken PAST promise fails the verdict, attributed to `regression`', async () => {
    archivePriorChange(scratch);
    // The archived (regression) oracle now fails; current-change oracles pass.
    const run = (oracles: readonly Oracle[]): Promise<OracleResult[]> =>
      Promise.resolve(
        oracles.map((o): OracleResult => {
          const failing = o.id === 'ORC-farewell-001';
          return {
            oracleId: o.id,
            requirement: o.binding.requirement,
            status: failing ? 'fail' : 'pass',
            targets: o.binding.targets.map((t) => ({
              target: t,
              status: failing ? ('fail' as const) : ('pass' as const),
            })),
          };
        }),
      );

    const report = await verify({ root: scratch, change: CHANGE }, deps({ run }));

    expect(report.verdict).toBe('fail');
    const regression = report.checks.find((c) => c.name === 'regression');
    expect(regression?.status).toBe('fail');
    expect(regression?.findings[0]?.id).toBe('ORC-farewell-001');
    // The current change's own oracles check stays green — the red is the past promise.
    expect(report.checks.find((c) => c.name === 'oracles')?.status).toBe('pass');
  });

  it('no archive → no `regression` check emitted (nothing to re-run)', async () => {
    const report = await verify({ root: scratch, change: CHANGE }, deps());
    expect(report.checks.some((c) => c.name === 'regression')).toBe(false);
  });

  // Issue #73: the archived test files themselves stay locked.
  const LOCKED = 'tests/farewell.test.ts';
  const ARCHIVED_APPROVAL = 'openspec/changes/archive/2026-07-24-add-farewell/approval.yaml';

  const regressionOf = async (options: Partial<Parameters<typeof verify>[0]> = {}) => {
    const report = await verify({ root: scratch, change: CHANGE, ...options }, deps());
    return { report, regression: report.checks.find((c) => c.name === 'regression') };
  };

  it.each([
    ['editing', (root: string) => writeFileSync(join(root, LOCKED), 'weakened\n')],
    ['deleting', (root: string) => rmSync(join(root, LOCKED))],
  ])('%s an archived test file is red even when every test passes (#73)', async (_name, tamper) => {
    archivePriorChange(scratch);
    tamper(scratch);
    const { report, regression } = await regressionOf();
    expect(report.verdict).toBe('fail');
    expect(regression?.status).toBe('fail');
    expect(regression?.findings.map((f) => f.id)).toEqual([LOCKED]);
    expect(regression?.findings[0]?.message).toContain('add-farewell');
    expect(report.checks.find((c) => c.name === 'oracles')?.status).toBe('pass');
  });

  it('the current change may re-approve the file, and only with a newer, valid seal (#73)', async () => {
    archivePriorChange(scratch);
    writeFileSync(join(scratch, LOCKED), 'deliberately changed\n');
    writeApproval(scratch, [LOCKED]); // approved 2026-07-23, after the archived seal
    expect((await regressionOf()).report.verdict).toBe('pass');

    // A seal that no longer matches the disk covers nothing.
    writeFileSync(join(scratch, LOCKED), 'changed again\n');
    expect((await regressionOf()).regression?.status).toBe('fail');
  });

  it('a seal older than the archived approval cannot undo it (#73)', async () => {
    writeFileSync(join(scratch, LOCKED), 'old version\n');
    writeApproval(scratch, [LOCKED]);
    archivePriorChange(scratch);
    const approvalPath = join(scratch, ARCHIVED_APPROVAL);
    writeFileSync(
      approvalPath,
      readFileSync(approvalPath, 'utf8').replace('2026-07-22', '2026-07-30'),
    );
    writeFileSync(join(scratch, LOCKED), 'old version\n');
    const { regression } = await regressionOf();
    expect(regression?.findings.map((f) => f.id)).toEqual([LOCKED]);
  });

  it('CI reads archived approvals from B: rewriting them in H does not help (#73)', async () => {
    archivePriorChange(scratch);
    const base = mkdtempSync(join(tmpdir(), 'crucible-verify-base-'));
    try {
      cpSync(scratch, base, { recursive: true });
      expect((await regressionOf({ trustRoot: base })).regression?.status).toBe('pass');

      writeFileSync(join(scratch, LOCKED), 'weakened\n');
      const forged = sealBundle(scratch, [LOCKED], {
        version: 1,
        change: 'add-farewell',
        approved_by: 'ada@example.com',
        approved_at: '2026-07-31T00:00:00Z',
      });
      writeFileSync(join(scratch, ARCHIVED_APPROVAL), serializeApproval(forged));
      expect(collectApprovedTests(scratch).defects).toEqual([]);
      const { regression } = await regressionOf({ trustRoot: base });
      expect(regression?.findings.map((f) => f.id).sort()).toEqual(
        [ARCHIVED_APPROVAL, LOCKED].sort(),
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it.each([
    ['rewriting', (path: string) => writeFileSync(path, 'forged for the next PR\n')],
    ['removing', (path: string) => rmSync(path)],
  ])('CI refuses a PR %s an archived approval on its own (#73)', async (_name, tamper) => {
    archivePriorChange(scratch);
    const base = mkdtempSync(join(tmpdir(), 'crucible-verify-base-'));
    try {
      cpSync(scratch, base, { recursive: true });
      tamper(join(scratch, ARCHIVED_APPROVAL));
      const { regression } = await regressionOf({ trustRoot: base });
      expect(regression?.findings.map((f) => f.id)).toEqual([ARCHIVED_APPROVAL]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('a missing archived approval is red, never a skip (#73)', async () => {
    archivePriorChange(scratch);
    rmSync(join(scratch, ARCHIVED_APPROVAL));
    const { regression } = await regressionOf();
    expect(regression?.findings.map((f) => f.id)).toEqual([ARCHIVED_APPROVAL]);
  });

  it('a red current lint short-circuits the regression run too (cheap gate first)', async () => {
    archivePriorChange(scratch);
    const report = await verify(
      { root: scratch, change: CHANGE },
      deps({ resolve: resolveAllMissing, run: runNeverCalled }),
    );
    expect(report.verdict).toBe('fail');
    expect(report.checks.some((c) => c.name === 'regression')).toBe(false);
  });
});

describe('verify — reproduction (bugfix red-on-base; P2-08)', () => {
  // A separate bugfix change: schema `crucible-bugfix`, one reproduction oracle
  // (marked `reproduces: true`) binding a REQ carried in its own spec delta so the
  // traceability lint stays green. The reproduction target reuses a resolvable toy
  // target so the injected resolver is happy.
  const BUGFIX = 'fix-greeting';
  const BUGFIX_REL = join('openspec', 'changes', BUGFIX);

  const BUGFIX_SPEC = `# greeting

## ADDED Requirements

### Requirement: Greeting rejects null bytes [REQ-greeting-nullbyte-9]

The system SHALL strip embedded null bytes before greeting.

#### Scenario: A name contains a null byte

- **WHEN** \`greet("a\\u0000b")\` is called
- **THEN** it returns \`Hello, ab!\`
`;

  const BUGFIX_ORACLES = `# Oracles — fix-greeting

## ORC-greeting-repro-001: Null byte is stripped (reproduction)
**Given** a name with an embedded null byte
**When** \`greet(name)\` is called
**Then** the null byte is stripped

\`\`\`yaml crucible-binding
requirement: REQ-greeting-nullbyte-9
kind: unit
runner: stub
target: greeting::returns_hello_for_a_name
reproduces: true
\`\`\`
`;

  /** Scaffold the bugfix bundle in scratch (pins the crucible-bugfix schema). */
  function writeBugfix(): void {
    const dir = join(scratch, BUGFIX_REL, 'specs', 'greeting');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(scratch, BUGFIX_REL, '.openspec.yaml'), 'schema: crucible-bugfix\n', 'utf8');
    writeFileSync(join(scratch, BUGFIX_REL, 'oracles.md'), BUGFIX_ORACLES, 'utf8');
    writeFileSync(join(dir, 'spec.md'), BUGFIX_SPEC, 'utf8');
  }

  /** A runOnBase spy returning the given base status for every reproduction oracle. */
  function runOnBaseWith(status: 'pass' | 'fail'): {
    runOnBase: (oracles: readonly Oracle[]) => Promise<OracleResult[]>;
    seen: string[];
  } {
    const seen: string[] = [];
    return {
      seen,
      runOnBase: (oracles) => {
        for (const o of oracles) seen.push(o.id);
        return Promise.resolve(
          oracles.map((o): OracleResult => ({
            oracleId: o.id,
            requirement: o.binding.requirement,
            status,
            targets: o.binding.targets.map((t) => ({ target: t, status })),
          })),
        );
      },
    };
  }

  it('reproduction FAILS on base → green: the fixture bugfix passes (acceptance)', async () => {
    writeBugfix();
    const { runOnBase, seen } = runOnBaseWith('fail');
    const report = await verify({ root: scratch, change: BUGFIX }, deps({ runOnBase }));
    expect(report.verdict).toBe('pass');
    const repro = report.checks.find((c) => c.name === 'reproduction');
    expect(repro?.status).toBe('pass');
    // ONLY the reproduction oracle was run on base (green-on-fix is the HEAD run).
    expect(seen).toEqual(['ORC-greeting-repro-001']);
  });

  it('reproduction PASSES on base → red "does not reproduce" (exit-worthy 1)', async () => {
    writeBugfix();
    const { runOnBase } = runOnBaseWith('pass');
    const report = await verify({ root: scratch, change: BUGFIX }, deps({ runOnBase }));
    expect(report.verdict).toBe('fail');
    const repro = report.checks.find((c) => c.name === 'reproduction');
    expect(repro?.status).toBe('fail');
    expect(repro?.findings[0]?.id).toBe('ORC-greeting-repro-001');
    expect(repro?.findings[0]?.message).toContain('does not reproduce');
    // The HEAD oracle run is unaffected — the red is purely the base run.
    expect(report.checks.find((c) => c.name === 'oracles')?.status).toBe('pass');
  });

  it('reproduction FAILS on head → normal red via the ordinary oracles check', async () => {
    writeBugfix();
    // runFirstFails makes the HEAD oracle run red; the base run still reproduces.
    const { runOnBase } = runOnBaseWith('fail');
    const report = await verify(
      { root: scratch, change: BUGFIX },
      deps({ run: runFirstFails, runOnBase }),
    );
    expect(report.verdict).toBe('fail');
    // green-on-fix failed: the ordinary oracles check is the red source.
    expect(report.checks.find((c) => c.name === 'oracles')?.status).toBe('fail');
    // red-on-base still held (the reproduction did fail on base).
    expect(report.checks.find((c) => c.name === 'reproduction')?.status).toBe('pass');
  });

  it('a FEATURE change never runs the reproduction check (bugfix-only)', async () => {
    // add-greeting is a feature; runOnBase must not be consulted for it.
    const runOnBase = (): Promise<OracleResult[]> => {
      throw new Error('runOnBase must not be called for a feature change');
    };
    const report = await verify({ root: scratch, change: CHANGE }, deps({ runOnBase }));
    expect(report.checks.some((c) => c.name === 'reproduction')).toBe(false);
  });

  it('without runOnBase, a bugfix runs the P1 checks only (inner-loop verify)', async () => {
    writeBugfix();
    const report = await verify({ root: scratch, change: BUGFIX }, deps());
    expect(report.verdict).toBe('pass');
    expect(report.checks.some((c) => c.name === 'reproduction')).toBe(false);
  });

  it('a red lint short-circuits the base run too (no worktree for unresolved bindings)', async () => {
    writeBugfix();
    const runOnBase = (): Promise<OracleResult[]> => {
      throw new Error('runOnBase must not run when the traceability gate is red');
    };
    const report = await verify(
      { root: scratch, change: BUGFIX },
      deps({ resolve: resolveAllMissing, run: runNeverCalled, runOnBase }),
    );
    expect(report.verdict).toBe('fail');
    expect(report.checks.some((c) => c.name === 'reproduction')).toBe(false);
  });
});

describe('verify — preconditions & fail-closed', () => {
  it('missing change bundle → exit 2 naming the next command', async () => {
    const err = await catchCrucible(() =>
      verify({ root: scratch, change: 'no-such-change' }, deps()),
    );
    expect(err.exit).toBe(2);
    expect(err.hint.toLowerCase()).toContain('propose');
  });

  it('malformed oracles.md → exit 3 (fail-closed on bad artifact, not a red verdict)', async () => {
    writeFileSync(
      join(scratch, CHANGE_REL, 'oracles.md'),
      readFileSync(join(scratch, CHANGE_REL, 'oracles.md'), 'utf8').replace(
        'crucible-binding',
        'not-a-binding',
      ),
      'utf8',
    );
    const err = await catchCrucible(() => verify({ root: scratch, change: CHANGE }, deps()));
    expect(err.exit).toBe(3);
  });
});

describe('P4R-11 — deterministic verify is independent of review policy', () => {
  it('has identical bytes in every mode and never invokes a historical review edge', async () => {
    const config = loadEnforcementConfig(scratch);
    const reports: string[] = [];
    for (const mode of ['off', 'advisory', 'required'] as const) {
      const supplied = {
        ...deps(),
        review: () => {
          throw new Error('review must never run inside verify');
        },
      };
      const report = await verify(
        { root: scratch, change: CHANGE, config: { ...config, ai_review: { mode } } },
        supplied,
      );
      expect(report.checks.some((check) => check.name === 'review')).toBe(false);
      expect(report.review).toBeUndefined();
      reports.push(JSON.stringify(report));
    }
    expect(new Set(reports).size).toBe(1);
  });
});
