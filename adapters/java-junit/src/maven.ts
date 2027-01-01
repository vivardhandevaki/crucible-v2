// Maven build-tool driver (design phase-3.md §2 run/resolve paths). Spawns Maven
// in the project directory and normalizes what it produces:
//
//   run:     `mvn test -Dtest=<class#method...>` → parse Surefire XML → one
//            normalized result per requested target. A build failure BEFORE any
//            test runs (a compile error) yields ALL requested targets `error`
//            with the build-log tail as the message (fail-closed, attributable).
//            In a project split into modules only the ones holding a target run,
//            plus what they depend on (`-pl <modules> -am`, issue #85).
//   resolve: `mvn test-compile`, then Maven's evaluated test outputs and test
//            dependency classpath feed the bundled Launcher-API helper, which
//            classifies each target; the helper's three-way vocabulary is folded
//            to the wire's found | missing, with the verified source file.
//
// Finding the module of a target and reading its report is shared with the Gradle
// driver (modules.ts); Maven differs only in how it is invoked and how it describes
// its modules (maven-model.ts). Determinism (invariant 12): the report is read from
// disk, not the flaky aggregate exit code; results keep the caller's input order.

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCommand } from './build-command.js';
import { isSingleMavenModule, parseMavenModules } from './maven-model.js';
import {
  joinRun,
  planRun,
  resolveInModules,
  type CompiledModule,
  type JavaModule,
} from './modules.js';
import {
  BuildFailure,
  buildFailureResults,
  clearReports,
  MAX_BUFFER,
  type ResolveResult,
  type RunResult,
} from './reports.js';
import {
  assembleTestClasspath,
  MAVEN_DEPENDENCY_PLUGIN,
  readMavenDependencyClasspath,
} from './test-classpath.js';
import { splitTarget, WireError } from './wire.js';

export type { ResolveResult, RunResult } from './reports.js';

export interface MavenRunOptions {
  /** The project directory (contains pom.xml). */
  cwd: string;
  /** Targets to run, `com.acme.FooTest#bar`, in wire order. */
  targets: string[];
  /** The Maven command (default: the project's `./mvnw`, else `mvn`). */
  mvnBin?: string;
}

/** Run `targets` via Maven Surefire and normalize the reports, in input order. */
export function runMaven(opts: MavenRunOptions): RunResult[] {
  if (opts.targets.length === 0) return [];
  const mvnBin = opts.mvnBin ?? buildCommand('maven', opts.cwd);
  const single = isSingleMavenModule(opts.cwd);
  let modules: JavaModule[];
  try {
    modules = single ? [conventionalModule(opts.cwd)] : queryMavenModules(opts.cwd, mvnBin);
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
  const proc = launch(mvnBin, opts.cwd, [
    '-q',
    '-DfailIfNoTests=false',
    '-Dsurefire.failIfNoSpecifiedTests=false',
    // A failing test must not keep the modules after it from running; the verdict is
    // read from the reports. A compile error still stops everything that needs it.
    ...(single
      ? []
      : [
          '-fae',
          '-Dmaven.test.failure.ignore=true',
          '-pl',
          [...plan.keys()].map((module) => module.name).join(','),
          '-am',
        ]),
    'test',
    `-Dtest=${buildSelector(opts.targets)}`,
  ]);
  return joinRun(modules, plan, opts.targets, { tool: mvnBin, ...proc });
}

export interface MavenResolveOptions {
  cwd: string;
  targets: string[];
  /** Path to the bundled resolve-helper jar. */
  jarPath: string;
  mvnBin?: string;
  javaBin?: string;
}

/** Classify `targets` via the Launcher-API helper against a Maven-built classpath. */
export function resolveMaven(opts: MavenResolveOptions): ResolveResult[] {
  if (opts.targets.length === 0) return [];
  const mvnBin = opts.mvnBin ?? buildCommand('maven', opts.cwd);
  return resolveInModules({ ...opts, modules: compileMavenModules(opts.cwd, mvnBin) });
}

// ─── helpers ─────────────────────────────────────────────────────────────────

/** A project that is not split needs no model to run: only its report directory. */
function conventionalModule(cwd: string): JavaModule {
  return {
    name: '.',
    sourceRoots: [],
    testClassesDirs: [],
    reportsDir: join(cwd, 'target', 'surefire-reports'),
  };
}

/** Maven's modules, without compiling anything. */
function queryMavenModules(cwd: string, mvnBin: string): JavaModule[] {
  return withScratch((scratch) => {
    const effectivePom = join(scratch, 'effective-pom.xml');
    const goal = 'help:effective-pom';
    const proc = launch(mvnBin, cwd, ['-q', goal, `-Doutput=${effectivePom}`, '-Dverbose=false']);
    if (proc.status !== 0) throw new BuildFailure(`${mvnBin} ${goal}`, { tool: mvnBin, ...proc });
    return parseMavenModules(cwd, readFileSync(effectivePom, 'utf8'));
  });
}

/**
 * Compile the tests of every module and read each one's classpath, in a single launch
 * (U5): Maven pays its JVM start-up and project-model cost once. Compile only, never
 * `test`: resolve is discovery and must not execute a test body (the P3-03 canary
 * guarantee). Any non-zero exit is a wire error carrying the build-log tail; without
 * classes we cannot honestly classify, so nothing is guessed.
 */
function compileMavenModules(cwd: string, mvnBin: string): CompiledModule[] {
  return withScratch((scratch) => {
    const effectivePom = join(scratch, 'effective-pom.xml');
    const proc = launch(mvnBin, cwd, [
      '-q',
      'help:effective-pom',
      // Together and last, so that a module finds the classes of the ones it needs
      // in this very build, without an earlier `mvn install`.
      'test-compile',
      MAVEN_DEPENDENCY_PLUGIN,
      `-Doutput=${effectivePom}`,
      '-Dverbose=false',
      '-DincludeScope=test',
      // Maven fills these in for each module.
      `-Dmdep.outputFile=${join(scratch, '${project.groupId}__${project.artifactId}.classpath')}`,
    ]);
    if (proc.status !== 0) {
      throw new BuildFailure(`${mvnBin} test-compile`, { tool: mvnBin, ...proc });
    }
    const modules = parseMavenModules(cwd, readFileSync(effectivePom, 'utf8'));
    const outputs = new Set(modules.flatMap((m) => [m.outputDirectory, ...m.testClassesDirs]));
    return modules.map((module) => ({
      ...module,
      classpath: assembleTestClasspath(
        [...module.testClassesDirs, module.outputDirectory],
        readMavenDependencyClasspath(
          join(scratch, `${module.groupId}__${module.artifactId}.classpath`),
          outputs,
        ),
      ),
    }));
  });
}

function launch(mvnBin: string, cwd: string, args: string[]): SpawnSyncReturns<string> {
  const proc = spawnSync(mvnBin, args, { cwd, encoding: 'utf8', maxBuffer: MAX_BUFFER });
  if (proc.error) throw new WireError(`could not spawn \`${mvnBin}\`: ${proc.error.message}`);
  return proc;
}

function withScratch<T>(use: (dir: string) => T): T {
  const scratch = mkdtempSync(join(tmpdir(), 'crucible-maven-model-'));
  try {
    return use(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Group targets by class into a Surefire `-Dtest` selector: `C#m1+m2,D#m3`. */
function buildSelector(targets: readonly string[]): string {
  const byClass = new Map<string, string[]>();
  for (const t of targets) {
    const { className, methodName } = splitTarget(t);
    const methods = byClass.get(className) ?? [];
    if (methodName.length > 0 && !methods.includes(methodName)) methods.push(methodName);
    byClass.set(className, methods);
  }
  return [...byClass.entries()]
    .map(([className, methods]) =>
      methods.length > 0 ? `${className}#${methods.join('+')}` : className,
    )
    .join(',');
}
