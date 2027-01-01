// Gradle build-tool driver (design phase-3.md §2 run/resolve paths). The Gradle
// twin of maven.ts — same normalized verdicts, same fail-closed posture; only
// the invocation and report location differ:
//
//   run:     `gradle :module:test --rerun-tasks --tests <Class.method>...` for each
//            module that holds a target (issue #85) → parse the JUnit XML Gradle
//            writes there → one normalized result per requested target.
//            `--rerun-tasks` defeats Gradle's up-to-date cache so the XML is always
//            fresh (invariant 12). A build failure BEFORE any test runs (a compile
//            error, or no `--tests` filter matched any test) yields `error` with the
//            build-log tail (fail-closed, attributable).
//   resolve: `gradle testClasses` to compile, and in the same launch each module's
//            evaluated `test` classpath (gradle-model.ts), which feeds the bundled
//            Launcher-API helper.
//
// Finding the module of a target and reading its report is shared with the Maven
// driver (modules.ts), so a target's pass/fail/skip/error is decided identically
// regardless of build tool.

import { spawnSync } from 'node:child_process';

import { buildCommand } from './build-command.js';
import { gradleModules } from './gradle-model.js';
import { joinRun, planRun, resolveInModules, type JavaModule } from './modules.js';
import {
  BuildFailure,
  buildFailureResults,
  clearReports,
  MAX_BUFFER,
  type ResolveResult,
  type RunResult,
} from './reports.js';
import { splitTarget, WireError } from './wire.js';

export interface GradleRunOptions {
  /** The project directory (contains build.gradle(.kts)). */
  cwd: string;
  /** Targets to run, `com.acme.FooTest#bar`, in wire order. */
  targets: string[];
  /** The Gradle command (default: the project's `./gradlew`, else `gradle`). */
  gradleBin?: string;
}

/** Run `targets` via Gradle and normalize the JUnit reports, in input order. */
export function runGradle(opts: GradleRunOptions): RunResult[] {
  if (opts.targets.length === 0) return [];
  const gradleBin = opts.gradleBin ?? buildCommand('gradle', opts.cwd);
  let modules: JavaModule[];
  try {
    modules = gradleModules({ cwd: opts.cwd, gradleBin, compile: false });
  } catch (error) {
    if (!(error instanceof BuildFailure)) throw error;
    const { tool, status, stdout, stderr } = error.build;
    return buildFailureResults(opts.targets, tool, status, stdout, stderr);
  }
  // Clear our own prior reports, in every module, so "no reports after the run"
  // reliably means a pre-test build failure rather than stale success artifacts.
  for (const module of modules) clearReports(module.reportsDir);

  const plan = planRun(opts.cwd, modules, opts.targets);
  if (plan.size === 0) return joinRun(modules, plan, opts.targets);
  // `--continue`: a failure in one module must not keep the others from running.
  const args = ['--rerun-tasks', '--continue', '-q', '--console=plain'];
  for (const [module, targets] of plan) {
    args.push(module.name === ':' ? ':test' : `${module.name}:test`, ...buildTestArgs(targets));
  }
  const proc = spawnSync(gradleBin, args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
  });
  if (proc.error) throw new WireError(`could not spawn \`${gradleBin}\`: ${proc.error.message}`);
  return joinRun(modules, plan, opts.targets, { tool: gradleBin, ...proc });
}

export interface GradleResolveOptions {
  cwd: string;
  targets: string[];
  /** Path to the bundled resolve-helper jar. */
  jarPath: string;
  gradleBin?: string;
  javaBin?: string;
}

/** Classify `targets` via the Launcher-API helper against a Gradle-built classpath. */
export function resolveGradle(opts: GradleResolveOptions): ResolveResult[] {
  if (opts.targets.length === 0) return [];
  // Compile only (`testClasses`, never `test`): resolve is discovery, it must not
  // execute a test body (the P3-03 canary guarantee). A compile failure is fail-
  // closed: without classes we cannot honestly classify, so we refuse.
  const gradleBin = opts.gradleBin ?? buildCommand('gradle', opts.cwd);
  const modules = gradleModules({ cwd: opts.cwd, gradleBin, compile: true });
  return resolveInModules({ ...opts, modules });
}

// ─── helpers ─────────────────────────────────────────────────────────────────

/**
 * Build Gradle's test filter: one `--tests <Class.method>` per unique target
 * (Gradle has no `+`-grouping analogue to Surefire's `-Dtest`). A target naming
 * no method filters the whole class. Unmatched filters are ignored by Gradle as
 * long as at least one matches — mirroring Maven's `failIfNoTests=false`.
 */
function buildTestArgs(targets: readonly string[]): string[] {
  const patterns: string[] = [];
  for (const t of targets) {
    const { className, methodName } = splitTarget(t);
    const pattern = methodName.length > 0 ? `${className}.${methodName}` : className;
    if (!patterns.includes(pattern)) patterns.push(pattern);
  }
  return patterns.flatMap((p) => ['--tests', p]);
}
