// The regression suite — the accumulated correctness criterion of every past
// change (charter §The Regression Suite: "Judgment comes only from oracles
// (current change) and the regression suite (all past changes)"; design
// phase-2.md §1).
//
// Archiving IS registration (charter): there is no separate regression registry.
// The suite is *derived*, deterministically, from what is on disk:
//   - `collectRegressionSuite` scans `openspec/changes/archive/*/oracles.md` with
//     the P1-03 oracle parser and unions every archived binding. This is the set
//     of past promises `verify` re-runs on every change — the machine that makes
//     the refactor tier sound (a refactor promises nothing new; its correctness
//     *is* the regression suite) and the ratchet permanent (a bugfix's
//     reproduction oracle joins it and can never regress silently again).
//   - `collectArchivedRequirementIds` builds the archived-REQ index the
//     traceability lint consults so a bugfix/ratchet oracle may legally bind an
//     OLD requirement id (charter §ID grammar: "every binding's `requirement:`
//     exists in the delta OR in the archived spec"). Sources: the merged
//     `openspec/specs/**/spec.md` (bracketed `[REQ-*]` headings survive OpenSpec's
//     archive merge — spike §Repro) plus the archived deltas themselves.
//
//   - `collectApprovedTests` / `checkApprovedTests` keep every archived change's
//     approved TEST FILES locked (issue #73): re-running an old oracle proves
//     nothing once its test file has been edited to match broken code. The
//     archived `approval.yaml` already holds the approved hashes, so there is no
//     second registry here either.
//
// All of these are pure, deterministic reads (invariant 12): same files →
// same suite, in the same order. They spawn nothing. They fail closed like every
// other parser: a malformed archived oracles.md / spec.md throws exit 3 from the
// P1-03/P1-04 parsers (a corrupt past promise is never silently dropped —
// invariant 3). The date prefix on each archive dir is OpenSpec-owned and opaque
// to collection (design §1); we key off directory presence, never parse it.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ADAPTER_LOCK_RELPATH } from '../adapters/lockfile.js';
import { loadApproval, verifyApprovalFiles, type Approval } from '../artifacts/approval.js';
import { loadOracles, type Oracle } from '../artifacts/oracles.js';
import { loadSpecDelta } from '../artifacts/spec-delta.js';
import { FRAMEWORK_PIN_RELPATH } from '../framework/pin.js';
import { isCrucibleError } from '../util/errors.js';

/** Where OpenSpec's `archive` moves a change dir to (design §1). Root-relative. */
const ARCHIVE_REL = join('openspec', 'changes', 'archive');
/** Where `archive` merges deltas into the living spec set (design §1). Root-relative. */
const SPECS_REL = join('openspec', 'specs');

/** The derived regression suite: every archived oracle, plus a by-runner view. */
export interface RegressionSuite {
  /**
   * Every archived oracle, deterministically ordered: by archive directory name
   * (sorted — the date prefix makes this chronological), then oracle source
   * order within each file. Deduped by oracle id (ids are immutable and never
   * reused — charter §ID grammar — so a duplicate would be corruption; first
   * wins, deterministically).
   */
  oracles: Oracle[];
  /**
   * The same oracles grouped by their binding `runner` (design §1: "union of
   * bindings, grouped by runner") — the shape a per-adapter dispatch consumes.
   * Insertion order within each group follows `oracles`.
   */
  byRunner: Map<string, Oracle[]>;
}

/**
 * Collect the regression suite from the archive. Scans every
 * `openspec/changes/archive/<dir>/oracles.md` (a dir without one — e.g. a
 * refactor that promised no new oracles — is skipped, not an error). Returns the
 * empty suite when nothing has been archived yet. A malformed archived oracles.md
 * fails closed at exit 3 (the P1-03 parser) — a corrupt past promise is a bug,
 * never a silent gap.
 */
export function collectRegressionSuite(root: string): RegressionSuite {
  const archiveDir = join(root, ARCHIVE_REL);
  const oracles: Oracle[] = [];
  const seen = new Set<string>();

  for (const entry of archiveDirs(archiveDir)) {
    const oraclesPath = join(archiveDir, entry, 'oracles.md');
    if (!existsSync(oraclesPath)) continue; // e.g. an archived refactor: no oracles.
    for (const oracle of loadOracles(oraclesPath)) {
      if (seen.has(oracle.id)) continue; // ids never reused; first wins.
      seen.add(oracle.id);
      oracles.push(oracle);
    }
  }

  return { oracles, byRunner: groupByRunner(oracles) };
}

/**
 * Build the archived-REQ id index the traceability lint consults (charter §ID
 * grammar; design §1). Union of every `[REQ-*]` id in:
 *   (a) the merged living spec set under `openspec/specs/`, and
 *   (b) the archived deltas under each `openspec/changes/archive/<dir>/specs/`.
 * Both are read with the P1-04 spec-delta extractor, so a malformed archived
 * requirement heading fails closed at exit 3. Returns the empty set when neither
 * source exists yet (a P1-era repo with nothing archived).
 */
export function collectArchivedRequirementIds(root: string): Set<string> {
  const ids = new Set<string>();

  // (a) the merged living spec set.
  for (const specFile of specMarkdownUnder(join(root, SPECS_REL))) {
    for (const req of loadSpecDelta(specFile)) ids.add(req.id);
  }

  // (b) the archived deltas (defensive belt-and-suspenders: the merge is the
  // primary source, but an archived delta's own specs/** carry the same ids and
  // guarantee coverage even if a future OpenSpec merge shape changes).
  const archiveDir = join(root, ARCHIVE_REL);
  for (const entry of archiveDirs(archiveDir)) {
    for (const specFile of specMarkdownUnder(join(archiveDir, entry, 'specs'))) {
      for (const req of loadSpecDelta(specFile)) ids.add(req.id);
    }
  }

  return ids;
}

/** One test file locked by an archived change's approval. */
export interface ApprovedTest {
  /** sha256 of the file as the human approved it. */
  sha256: string;
  /** The change whose approval is the newest one covering the file. */
  change: string;
  /** When that approval (or its last amendment) was given, in epoch ms. */
  approvedAt: number;
}

/** A broken lock: the exact path at fault and a one-line explanation. */
export interface ApprovedTestViolation {
  id: string;
  message: string;
}

/**
 * Collect the test files every archived change had approved, from the archived
 * `approval.yaml` files under `root`. A change's own documents (they moved when it
 * was archived) and the two `.crucible` lock files (a framework update changes them
 * legitimately) are not test files, so they are left out.
 *
 * When several approvals cover one file the newest approval TIME wins: two changes
 * archived on the same day share a folder date. An archived change whose approval
 * is missing, unreadable, or belongs to another change is returned as a defect,
 * never skipped (invariant 3). An archive entry with neither an `oracles.md` nor an
 * approval is a plain OpenSpec archive that bound no test, as in
 * `collectRegressionSuite`.
 */
export function collectApprovedTests(root: string): {
  locks: Map<string, ApprovedTest>;
  defects: ApprovedTestViolation[];
} {
  const locks = new Map<string, ApprovedTest>();
  const defects: ApprovedTestViolation[] = [];

  for (const entry of archiveDirs(join(root, ARCHIVE_REL))) {
    const id = join(ARCHIVE_REL, entry, 'approval.yaml');
    const defect = (why: string): void => {
      defects.push({
        id,
        message: `the approval archived with ${entry} ${why}, so its approved tests cannot be checked — restore the file from Git history`,
      });
    };
    if (!existsSync(join(root, id))) {
      if (existsSync(join(root, ARCHIVE_REL, entry, 'oracles.md'))) defect('is missing');
      continue;
    }

    let approval: Approval;
    try {
      approval = loadApproval(join(root, id));
    } catch (err) {
      if (!isCrucibleError(err)) throw err;
      defect('is unreadable');
      continue;
    }
    if (!entry.endsWith(`-${approval.change}`)) {
      defect(`belongs to another change (${approval.change})`);
      continue;
    }
    const approvedAt = approvalTime(approval);
    if (Number.isNaN(approvedAt)) {
      defect('has an unreadable approval time');
      continue;
    }

    const ownDocuments = `openspec/changes/${approval.change}/`;
    for (const [relpath, sha256] of Object.entries(approval.files)) {
      if (relpath.startsWith(ownDocuments)) continue;
      if (relpath === ADAPTER_LOCK_RELPATH || relpath === FRAMEWORK_PIN_RELPATH) continue;
      const known = locks.get(relpath);
      if (known === undefined || approvedAt >= known.approvedAt) {
        locks.set(relpath, { sha256, change: approval.change, approvedAt });
      }
    }
  }
  return { locks, defects };
}

/** When an approval was last given: its last amendment, else the first approval. */
function approvalTime(approval: Approval): number {
  return Date.parse(approval.amendments.at(-1)?.at ?? approval.approved_at);
}

/** The locked files among `locks` whose bytes under `root` are not the approved ones. */
export function changedApprovedTests(
  root: string,
  locks: ReadonlyMap<string, ApprovedTest>,
): string[] {
  const files = Object.fromEntries([...locks].map(([relpath, lock]) => [relpath, lock.sha256]));
  const result = verifyApprovalFiles({ files }, (relpath) => join(root, relpath));
  return result.valid ? [] : result.mismatches;
}

/**
 * Check that every archived approved test under `root` is still the approved one.
 *
 * The approvals are read from `trustRoot`. In CI that is the target branch, so a PR
 * cannot rewrite an old approval to match its edit. A PR may not touch an archived
 * approval at all: once merged, a rewritten one would be the trusted record for the
 * next PR.
 *
 * `current` is the change being verified's own approval. Pass it only when it is
 * valid: it accounts for the files it covers, provided it is at least as new as the
 * archived approval it replaces (newest wins, as between two archived approvals).
 */
export function checkApprovedTests(options: {
  root: string;
  trustRoot: string;
  current?: Approval;
}): ApprovedTestViolation[] {
  const { root, trustRoot, current } = options;
  const { locks, defects } = collectApprovedTests(trustRoot);
  const violations = [...defects];

  if (trustRoot !== root) {
    for (const entry of archiveDirs(join(trustRoot, ARCHIVE_REL))) {
      const id = join(ARCHIVE_REL, entry, 'approval.yaml');
      if (!existsSync(join(trustRoot, id))) continue;
      if (
        existsSync(join(root, id)) &&
        readFileSync(join(root, id)).equals(readFileSync(join(trustRoot, id)))
      ) {
        continue;
      }
      violations.push({
        id,
        message: `the approval archived with ${entry} differs from the target branch — an archived approval is permanent; restore it (or update this branch if it is behind the target branch)`,
      });
    }
  }

  const currentTime = current === undefined ? Number.NaN : approvalTime(current);
  for (const relpath of changedApprovedTests(root, locks)) {
    const lock = locks.get(relpath)!;
    if (current?.files[relpath] !== undefined && currentTime >= lock.approvedAt) continue;
    const what = existsSync(join(root, relpath)) ? 'was edited after' : 'is missing since';
    violations.push({
      id: relpath,
      message: `approved test ${relpath} ${what} ${lock.change} approved it — restore it, or have a human approve the new version as part of this change`,
    });
  }
  return violations;
}

/** Group oracles by their binding runner, preserving first-appearance order. */
export function groupByRunner(oracles: readonly Oracle[]): Map<string, Oracle[]> {
  const byRunner = new Map<string, Oracle[]>();
  for (const oracle of oracles) {
    const group = byRunner.get(oracle.binding.runner);
    if (group) group.push(oracle);
    else byRunner.set(oracle.binding.runner, [oracle]);
  }
  return byRunner;
}

/**
 * The archive's immediate child directories, sorted. The `archive/` dir itself is
 * OpenSpec-created on first archive; absent → empty (nothing archived yet). Only
 * directories are returned (a stray file is ignored — collection is tolerant of
 * foreign files, spike §Repro).
 */
function archiveDirs(archiveDir: string): string[] {
  if (!existsSync(archiveDir)) return [];
  return readdirSync(archiveDir)
    .filter((entry) => statSync(join(archiveDir, entry)).isDirectory())
    .sort();
}

/** Every `spec.md` under `dir` (recursive), absolute paths, sorted. Empty if absent. */
function specMarkdownUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...specMarkdownUnder(full));
    } else if (entry === 'spec.md') {
      out.push(full);
    }
  }
  return out;
}
