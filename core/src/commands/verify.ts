// `crucible verify` — the machine that decides green/red (charter §How Verify
// Executes; design phase-0-1.md §8). verify is the read-only check the implement
// inner loop runs on every iteration and the authority CI runs on merge. It
// orchestrates three checks and aggregates them into a VerifyReport:
//
//   1. traceability lint — every REQ has an oracle, every oracle a real REQ,
//      every binding resolves (the cheap millisecond gate; charter: run this
//      before you run anything).
//   2. oracle run — execute the current-change oracles via the adapter and join
//      results back to oracle ids (skip→fail is already coerced in the client) —
//      PLUS the regression suite: every archived binding, collected from the
//      archive on disk and re-run so a broken past promise is a red verdict
//      (charter §The Regression Suite; design phase-2.md §1). Reported as a
//      distinct `regression` check when the suite is non-empty. The same check is
//      red when an archived change's approved test FILE was edited or removed
//      without a newer approval (issue #73): a re-run proves nothing about an old
//      promise if the test was changed to match the code.
//   3. approval-hash — recompute every sealed file's hash; any mismatch or
//      missing file voids the approval (invariant 6). Run ONLY when an
//      approval.yaml exists, so a pre-approve verify (during propose) skips it
//      cleanly rather than failing.
//
// Phase 4R (P4R-14C, design §12): verify computes no tier, routing, diff cap, or
// trajectory stamp, and honours no override.yaml (P4R-14D). The verdict is exactly
// the checks' verdict. The only consumer of a git diff base is the bugfix
// red-on-base run, injected as `runOnBase`.
//
// Verdict is `fail` if any check is red; the CLI layer maps that to exit 1 via
// `CheckFailure` (a verdict, not an error). Fail-closed (invariant 3): a
// malformed artifact throws exit 3 from the parsers; adapter transport failure
// throws exit 3 from the client — neither is downgraded to a red finding.
//
// Determinism (invariant 12): the dry-run resolver and the oracle runner are
// injected (`VerifyDeps`); the core spawns no process and writes NO state — verify
// is a pure check that also runs in CI's ephemeral checkout (charter §State &
// Audit: CI can't commit state back). The lint gate short-circuits the oracle
// run: running tests against unresolved bindings is meaningless.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadOracles, type Oracle } from '../artifacts/oracles.js';
import { lintTraceability, type ResolveFn } from '../lint/traceability.js';
import { loadApproval, verifyApprovalFiles } from '../artifacts/approval.js';
import { gatherTypeFacts, loadRequirementsForType } from './bundle.js';
import { assertTypeConformance, readChangeType } from '../changetype/changetype.js';
import type { OracleResult } from '../adapters/types.js';
import {
  aggregate,
  approvalCheck,
  oraclesCheck,
  regressionCheck,
  suitesCheck,
  reproductionCheck,
  traceabilityCheck,
  type CheckResult,
  type DeclaredSuiteResult,
  type VerifyReport,
} from '../verifyx/report.js';
import {
  checkApprovedTests,
  collectArchivedRequirementIds,
  collectRegressionSuite,
} from '../regression/regression.js';
import type { EnforcementConfig } from '../config/enforcement.js';
import { preconditionError } from '../util/errors.js';

/** The diff facts the tier computation rests on (design phase-2.md §2). */
export interface DiffFacts {
  /** Repo-relative paths changed vs the diff base (for risk-glob matching). */
  touchedPaths: readonly string[];
  /** Total changed lines (added + deleted) vs the diff base (for the cap). */
  diffLines: number;
}

/** Injected non-deterministic edges — so verify's core stays reproducible. */
export interface VerifyDeps {
  /**
   * Batch dry-run resolver (charter §Bindings & the Adapter Protocol) — powers
   * the traceability lint. Injected because the real one spawns the adapter (P1-11
   * client); tests pass a pure function.
   */
  resolve: ResolveFn;
  /**
   * Execute every oracle's bound targets and join results back to oracle ids
   * (the adapter client's `run`). skip→fail is coerced in the client, not here.
   */
  run: (oracles: readonly Oracle[]) => Promise<OracleResult[]>;
  /** Execute every configured ordinary deterministic suite. The CLI owns process spawning. */
  runSuites?: (suites: Record<string, string>) => Promise<DeclaredSuiteResult[]>;
  /**
   * Run a bugfix's reproduction oracles against the MERGE-BASE checkout (a git
   * worktree at the diff base, the new tests carried onto the old source) and join
   * back to oracle ids — the RED-ON-BASE half of red-on-base/green-on-fix (charter
   * §Change Types; design phase-2.md §4). Injected because it spawns git (worktree
   * add/remove) + the adapter; supplied on the authoritative CLI/CI path alongside
   * `diffFacts`. Omitted (inner-loop / pre-approve verify) → the reproduction check
   * is skipped, exactly as tier is skipped without `diffFacts`. Green-on-fix needs
   * no separate edge: the reproduction oracles run against HEAD in the ordinary
   * `run` above like any other oracle.
   */
  runOnBase?: (oracles: readonly Oracle[]) => Promise<OracleResult[]>;
}

/** verify invocation options. `root` is the repo root the seal is relative to. */
export interface VerifyOptions {
  /** Repo root: approval hashes are recomputed relative to this (design §4). */
  root: string;
  /** The change to verify (its bundle lives at openspec/changes/<change>/). */
  change: string;
  /**
   * Exact base-owned repository root for historical specs and archived oracle
   * definitions. CI sets this to checkout B; local verify defaults to `root`.
   */
  trustRoot?: string;
  /**
   * Pre-PR archive location for a current candidate bundle. Its approval still
   * seals paths beneath `sealedRel`, because archive preserves approval bytes.
   */
  changeLocation?: {
    dir: string;
    rel: string;
    sealedRel: string;
  };
  /**
   * Enforcement config the tier is computed against (risk globs + diff caps). In
   * CI this is the *target-branch* config (invariant 7), resolved by the CLI via
   * `--config-from`. Supplied together with `deps.diffFacts` to enable the tier /
   * routing / diff-cap checks; omitted → verify runs the P1 checks only.
   */
  config?: EnforcementConfig;
}

/**
 * Run verify's three checks and aggregate them into a report. Throws
 * `CrucibleError` (exit 2) if the change bundle is absent, or exit 3 (bubbling
 * from the parsers / adapter client) on a malformed artifact or a broken judge.
 * A red *verdict* is returned in the report (verdict `fail`), never thrown — the
 * CLI maps it to exit 1.
 */
export async function verify(options: VerifyOptions, deps: VerifyDeps): Promise<VerifyReport> {
  const { root, change } = options;
  const trustRoot = options.trustRoot ?? root;
  const sealedChangeRel = options.changeLocation?.sealedRel ?? join('openspec', 'changes', change);
  const changeRel = options.changeLocation?.rel ?? sealedChangeRel;
  const changeDir = options.changeLocation?.dir ?? join(root, changeRel);

  if (!existsSync(changeDir)) {
    throw preconditionError(
      'NO_CHANGE',
      `No change bundle found at ${changeRel}.`,
      `Run \`.crucible/bin/crucible propose ${change}\` to scaffold the bundle first.`,
    );
  }

  // The pinned change type (charter §Change Types; design phase-2.md §4). It
  // decides whether a spec delta is required and is REVALIDATED below (the type
  // analogue of "tiers are computed, never declared"). An unknown pin → exit 3.
  const type = readChangeType(changeDir);

  // Parse the bundle, honoring the type: a FEATURE with no spec delta → exit 2; a
  // refactor/bugfix may have none. A malformed artifact → exit 3 (fail-closed).
  const requirements = loadRequirementsForType(changeDir, changeRel, type);
  const oracles = loadOracles(join(changeDir, 'oracles.md'));

  // Revalidate the type against the bundle's real shape (design §4): a refactor
  // that carries a spec delta or oracles, or a bugfix with no reproduction oracle,
  // fails closed at exit 3 — CI recomputes type conformance exactly as it
  // recomputes the tier (invariant 8's stance, applied to change types).
  assertTypeConformance(type, gatherTypeFacts(changeDir, oracles));

  // The change's own seal, judged up front: the regression check needs to know
  // which already approved test files this change was approved to edit.
  const approvalPath = join(changeDir, 'approval.yaml');
  const approval = existsSync(approvalPath) ? loadApproval(approvalPath) : undefined;
  const seal =
    approval &&
    verifyApprovalFiles(approval, (relpath) =>
      options.changeLocation &&
      (relpath === sealedChangeRel || relpath.startsWith(`${sealedChangeRel}/`))
        ? join(changeDir, relpath.slice(sealedChangeRel.length))
        : join(root, relpath),
    );

  const checks: CheckResult[] = [];

  // Check 1 — traceability lint (the cheap gate; no tests run). The archived-REQ
  // index lets a bugfix/ratchet oracle legally bind an OLD requirement id that
  // lives only in the archived spec (charter §ID grammar; design §1). It is a
  // deterministic filesystem read (like loading the bundle), not an injected edge.
  const archivedReqIds = collectArchivedRequirementIds(trustRoot);
  const lint = await lintTraceability(requirements, oracles, deps.resolve, archivedReqIds);
  const trace = traceabilityCheck(lint);
  checks.push(trace);

  // Declared unit/build/lint/typecheck suites are independent from oracle
  // traceability. Run all of them and preserve their configured names in the
  // report, so a routine suite failure is actionable rather than an anonymous
  // non-zero command. The real CLI always supplies this edge; legacy core-only
  // callers remain process-free. Once a runner is invoked, missing output for a
  // declared suite is a red, fail-closed finding in `suitesCheck`.
  if (options.config && deps.runSuites) {
    checks.push(suitesCheck(options.config.suites, await deps.runSuites(options.config.suites)));
  }

  // Checks 3 & 4 — oracle run + regression run, ONLY when the lint gate is green.
  // Running tests against unresolved or uncovered bindings is meaningless; a red
  // lint already fails the verdict, so short-circuit. verify judges the current
  // change's oracles AND re-runs the whole regression suite — every archived
  // binding, collected from the archive on disk (charter §The Regression Suite;
  // design §1). A broken PAST promise (a refactor that changed pinned behavior) is
  // a red verdict just like a failing current oracle. Both run through the one
  // injected `run` edge in a single batch; results are partitioned back by id so
  // each is attributed to its own check (`oracles` vs `regression`).
  if (trace.status === 'pass') {
    const regression = collectRegressionSuite(trustRoot).oracles;
    const currentIds = new Set(oracles.map((o) => o.id));
    const results = await deps.run([...oracles, ...regression]);
    checks.push(oraclesCheck(results.filter((r) => currentIds.has(r.oracleId))));
    const violations = checkApprovedTests({
      root,
      trustRoot,
      ...(approval && seal?.valid ? { current: approval } : {}),
    });
    if (regression.length > 0 || violations.length > 0) {
      checks.push(
        regressionCheck(
          results.filter((r) => !currentIds.has(r.oracleId)),
          violations,
        ),
      );
    }

    // Reproduction check (bugfix RED-ON-BASE; charter §Change Types, design §4).
    // Runs only for a bugfix on the authoritative path (the worktree edge is
    // supplied). The reproduction oracles must FAIL against the pre-fix source;
    // green-on-fix is the `oracles` check above (they ran against HEAD there).
    // Conformance already guarantees a bugfix has ≥1 reproduction oracle, so this
    // never runs an empty batch for a well-formed bundle. Gated on the green lint
    // like the oracle run — a merge-base run against unresolved bindings is moot.
    if (type === 'bugfix' && deps.runOnBase) {
      const reproduction = oracles.filter((o) => o.binding.reproduces === true);
      const baseResults = await deps.runOnBase(reproduction);
      checks.push(reproductionCheck(baseResults));
    }
  }

  // Check 4 — approval-hash, ONLY when a seal exists. A pre-approve verify (during
  // propose) has no approval.yaml and skips this cleanly (not a failure). A void
  // seal is a red check here (exit 1), never a silent pass (invariant 6).
  if (seal) checks.push(approvalCheck(seal));

  return aggregate(change, checks);
}
