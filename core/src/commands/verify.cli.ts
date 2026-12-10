// CLI wiring for `crucible verify` — binds the deterministic core (`verify`) to
// the real, non-deterministic edges (the adapter client's dry-run resolver and
// oracle runner, plus the git diff-facts edge) and prints the report. The core
// stays testable and reproducible (invariant 12); this file is the thin shim that
// supplies live dependencies at invocation time and maps the verdict to the exit
// code.
//
// Phase 4R (design §12): no tier, routing, diff cap, or trajectory is computed, so
// no git diff is assembled for feature or refactor changes. The diff base is
// resolved lazily, only inside the bugfix red-on-base edge below (design §6).
//
// A red verdict is signaled with `CheckFailure` (exit 1) AFTER the report is
// rendered — so `--json` writes the report to stdout, not an error object. A
// genuine error (missing bundle, malformed artifact, broken adapter, uncomputable
// diff) still throws a `CrucibleError` (exit 2/3) from the core/edges and is
// handled by the runner.
//
// The live resolver/runner must spawn the pinned adapter, which `init` records
// (P2). Until then those deps fail closed with a message naming the missing piece
// rather than pretending the checks ran. The `verify` core itself is complete and
// directly tested (verify.test.ts); the tracer (P1-16) wires a real stub-adapter
// client into these deps.

import type { Command } from 'commander';
import { loadPinnedAdapterClient } from '../adapters/runtime.js';
import { verify, type VerifyDeps } from './verify.js';
import { defaultBase } from './diff-facts.js';
import { liveWorktreeGit, runReproductionOnBase } from '../reproduction/reproduction.js';
import { renderReport } from '../verifyx/report.js';
import {
  loadEnforcementConfig,
  resolveEnforcementRoot,
  type EnforcementConfig,
} from '../config/enforcement.js';
import { createLiveNotifier } from '../notify/live.js';
import { CheckFailure } from '../util/errors.js';
import { runDeclaredSuites } from './suites.js';

/** Register the real `verify` subcommand on the program. */
export function registerVerify(program: Command): void {
  program
    .command('verify')
    .description(
      'Run traceability, oracle, regression, suite, and approval checks; report green/red',
    )
    .argument('<change>', 'the change name to verify (openspec/changes/<change>/)')
    .option(
      '--diff-base <ref>',
      'the base commit for a bugfix change red-on-base run only (feature and refactor ' +
        'changes need none); default: merge-base of HEAD and origin/HEAD',
    )
    .action(async (change: string, opts: { diffBase?: string }) => {
      const root = process.cwd();

      // Enforcement config: `--config-from` (the CI target-branch checkout) wins,
      // else the working tree (invariant 7). Missing/malformed → exit 2/3 from the
      // loader — verify is an enforcement command; it does not run without config.
      const configRoot = resolveEnforcementRoot(program.opts().configFrom, root);
      const config: EnforcementConfig = loadEnforcementConfig(configRoot);

      const report = await verify({ root, change, config }, liveVerifyDeps(root, opts.diffBase));

      const json = program.opts().json === true;
      if (json) {
        process.stdout.write(JSON.stringify(report) + '\n');
      } else {
        process.stdout.write(renderReport(report) + '\n');
      }

      // Announce the verdict (charter §Notify Hooks; P2-15). Fire-and-forget from
      // the CLI edge so the deterministic verify core (invariant 12) stays pure of
      // the notify seam. The dispatcher never throws (invariant 11); we await it so
      // pending hooks complete before the process exits on a red verdict. The
      // working-tree convenience config drives it — notify is not enforcement, so
      // invariant 7's target-branch rule does not apply to the announcement channel.
      await createLiveNotifier(root)({
        kind: 'verify',
        change,
        summary: report.verdict.toUpperCase(),
      });

      // A red verdict exits 1 (architecture.md §2) — a verdict, not an error. The
      // report is already printed; CheckFailure carries the exit code silently.
      if (report.verdict === 'fail') {
        throw new CheckFailure();
      }
    });
}

/** The live dependencies for a real verify invocation. */
export function liveVerifyDeps(
  root: string,
  diffBase: string | undefined,
  trustRoot: string = root,
): VerifyDeps {
  const adapter = loadPinnedAdapterClient(trustRoot, root);
  return {
    resolve: (targets) => adapter.resolve(targets),
    run: (oracles) => adapter.run(oracles),
    runSuites: (suites) => runDeclaredSuites(root, suites),
    // The bugfix red-on-base run: check out the merge-base into a throwaway
    // worktree (real git edge) and run the reproduction oracles there. The
    // adapter that resolves + runs the targets is still `init`-pinned (P2), so
    // resolve/runIn fail closed exactly like the HEAD run above until then; the
    // worktree plumbing is wired and proven by the P2-08 reproduction tests.
    runOnBase: (oracles) =>
      runReproductionOnBase(
        { root, base: diffBase ?? defaultBase(root), oracles },
        {
          git: liveWorktreeGit(root),
          resolve: (targets) => adapter.resolve(targets),
          runIn: (worktreePath, reproductionOracles) =>
            loadPinnedAdapterClient(trustRoot, worktreePath).run(reproductionOracles),
        },
      ),
  };
}
