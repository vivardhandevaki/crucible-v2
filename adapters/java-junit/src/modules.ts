// Modules of the project under test (issue #85). Maven and Gradle each report their
// own modules; everything after that is the same for both and lives here: which
// module holds a target, and which module's report answers for it. A project that is
// not split is simply one module.
//
// A target names a test by `Class#method` only. When two modules both have it, the
// name does not say which one was approved, so it is refused (fail closed, invariant 3).

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  buildFailureResults,
  noResult,
  readReports,
  toRunResult,
  type ResolveResult,
  type RunResult,
} from './reports.js';
import { invokeResolve } from './resolve.js';
import { groundTargetFile } from './source-file.js';
import { splitTarget, WireError } from './wire.js';

export interface JavaModule {
  /** The build tool's own name for it: `group:artifact` or a Gradle path. */
  name: string;
  /** Configured Java test source roots. */
  sourceRoots: string[];
  /** Where its compiled test classes land. */
  testClassesDirs: string[];
  /** Where its `TEST-*.xml` reports land. */
  reportsDir: string;
}

export interface CompiledModule extends JavaModule {
  /** Its evaluated test runtime classpath. */
  classpath: string[];
}

export interface ResolveInModulesOptions {
  cwd: string;
  modules: readonly CompiledModule[];
  targets: readonly string[];
  jarPath: string;
  javaBin?: string;
}

/**
 * Classify `targets` with the Launcher-API helper, each module against its own test
 * classes and libraries, and ground every found one in a source file of that module.
 * The helper's `unsupported` (parameterized / dynamic templates) folds to `missing`,
 * which fails closed at propose time (invariant 11).
 */
export function resolveInModules(opts: ResolveInModulesOptions): ResolveResult[] {
  const unique = [...new Set(opts.targets)];
  const found = new Map<string, { module: string; file: string | undefined }[]>();
  for (const module of opts.modules) {
    // A module can see another one's tests through its libraries; it holds only the
    // ones it compiled itself.
    const targets =
      opts.modules.length === 1 ? unique : unique.filter((target) => hasTestClass(module, target));
    if (targets.length === 0) continue;
    const classified = invokeResolve({
      jarPath: opts.jarPath,
      classpath: module.classpath,
      targets,
      ...(opts.javaBin !== undefined ? { javaBin: opts.javaBin } : {}),
    });
    for (const result of classified) {
      if (result.classification !== 'found') continue;
      const className = result.className ?? splitTarget(result.target).className;
      const file = groundTargetFile({ root: opts.cwd, className, sourceRoots: module.sourceRoots });
      found.set(result.target, [
        ...(found.get(result.target) ?? []),
        { module: module.name, file },
      ]);
    }
  }
  return opts.targets.map((target) => {
    const places = found.get(target);
    if (places === undefined) return { target, status: 'missing' };
    const grounded = places.filter((place) => place.file !== undefined);
    if (grounded.length === 0) {
      throw new WireError(`resolved target cannot be grounded: ${target}`);
    }
    if (grounded.length > 1) {
      throw ambiguous(
        target,
        grounded.map((place) => `${place.module} (${place.file!})`),
      );
    }
    return { target, status: 'found', targetFile: grounded[0]!.file! };
  });
}

/** The targets to run in each module that needs to run, by the sources it holds. */
export function planRun(
  cwd: string,
  modules: readonly JavaModule[],
  targets: readonly string[],
): Map<JavaModule, string[]> {
  if (modules.length === 1) return new Map([[modules[0]!, [...targets]]]);
  const plan = new Map<JavaModule, string[]>();
  for (const module of modules) {
    const own = targets.filter((target) => {
      const { className } = splitTarget(target);
      return groundTargetFile({ root: cwd, className, sourceRoots: module.sourceRoots });
    });
    if (own.length > 0) plan.set(module, own);
  }
  return plan;
}

export interface FinishedBuild {
  /** The command that ran, for the message. */
  tool: string;
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Answer every target, in order, from the reports the modules left behind. `build` is
 * absent when no module holds any target: nothing ran, and no target passes.
 */
export function joinRun(
  modules: readonly JavaModule[],
  plan: ReadonlyMap<JavaModule, readonly string[]>,
  targets: readonly string[],
  build?: FinishedBuild,
): RunResult[] {
  const reports = modules.map((module) => ({ module, cases: readReports(module.reportsDir) }));
  return targets.map((target) => {
    const { className, methodName } = splitTarget(target);
    const answers = reports.filter(({ cases }) => cases.has(`${className}#${methodName}`));
    if (answers.length > 1) {
      throw ambiguous(
        target,
        answers.map(({ module }) => module.name),
      );
    }
    if (answers.length === 1) return toRunResult(target, answers[0]!.cases);
    // No module that should have answered got as far as running a test, and the build
    // failed: a compile error, in that module or in one it depends on.
    const expected = reports.filter(({ module }) => plan.get(module)?.includes(target) === true);
    const neverRan = expected.length > 0 && expected.every(({ cases }) => cases.size === 0);
    return neverRan && build !== undefined && build.status !== 0
      ? buildFailureResults([target], build.tool, build.status, build.stdout, build.stderr)[0]!
      : noResult(target);
  });
}

function hasTestClass(module: JavaModule, target: string): boolean {
  const file = `${splitTarget(target).className.replaceAll('.', '/')}.class`;
  return module.testClassesDirs.some((dir) => existsSync(join(dir, file)));
}

function ambiguous(target: string, places: readonly string[]): WireError {
  return new WireError(
    `${target} exists in more than one module: ${places.join(' and ')}. A test is approved by its class and method name only, so rename one of the classes`,
  );
}
