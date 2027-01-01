// P4R-09 — build-tool-evaluated test classpaths for Launcher discovery. These
// queries may resolve/compile dependencies but never invoke a project's test
// task or goal. Any failure is a wire error: discovery must never degrade a
// broken judge into a `missing` target.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { WireError } from './wire.js';

export const MAVEN_DEPENDENCY_PLUGIN =
  'org.apache.maven.plugins:maven-dependency-plugin:3.11.0:build-classpath';
const MAX_BUFFER = 10 * 1024 * 1024;

export interface MavenDependencyClasspathOptions {
  cwd: string;
  mvnBin?: string;
}

/** Parse ordered Maven Dependency Plugin output; empty output means no dependencies. */
export function parseMavenDependencyClasspath(raw: string, separator = delimiter): string[] {
  if (separator.length === 0) throw new WireError('classpath separator must not be empty');
  if (raw.trim().length === 0) return [];
  return dedupeEntries(raw.replace(/(?:\r?\n)+$/, '').split(separator), 'Maven');
}

/** Preserve test-output, main-output, then dependency order, dropping only later duplicates. */
export function assembleTestClasspath(
  outputDirectories: readonly string[],
  dependencies: readonly string[],
): string[] {
  return dedupeEntries([...outputDirectories, ...dependencies], 'test');
}

/**
 * Read and validate the classpath file Maven's Dependency Plugin was asked to write.
 * `moduleOutputs` are the class directories of the project's own modules: one without
 * sources has none on disk, and that is not a broken dependency.
 */
export function readMavenDependencyClasspath(
  output: string,
  moduleOutputs: ReadonlySet<string> = new Set(),
): string[] {
  if (!existsSync(output)) {
    throw new WireError('Maven did not write its requested test classpath output file');
  }
  const entries = parseMavenDependencyClasspath(readFileSync(output, 'utf8')).filter(
    (entry) => existsSync(entry) || !moduleOutputs.has(entry),
  );
  for (const entry of entries) {
    if (!existsSync(entry)) {
      throw new WireError(`Maven reported a test dependency that does not exist: ${entry}`);
    }
  }
  return entries;
}

/** Ask Maven for its resolved test-scope dependency classpath. */
export function mavenDependencyClasspath(opts: MavenDependencyClasspathOptions): string[] {
  const scratch = mkdtempSync(join(tmpdir(), 'crucible-maven-classpath-'));
  const output = join(scratch, 'classpath.txt');
  const mvnBin = opts.mvnBin ?? 'mvn';
  try {
    const proc = spawnSync(
      mvnBin,
      ['-q', MAVEN_DEPENDENCY_PLUGIN, '-DincludeScope=test', `-Dmdep.outputFile=${output}`],
      { cwd: opts.cwd, encoding: 'utf8', maxBuffer: MAX_BUFFER },
    );
    if (proc.error) throw new WireError(`could not spawn \`${mvnBin}\`: ${proc.error.message}`);
    if (proc.status !== 0) {
      throw new WireError(
        `\`${mvnBin} ${MAVEN_DEPENDENCY_PLUGIN}\` failed (exit ${String(proc.status)}); cannot resolve test classpath:\n${tail(proc.stdout, proc.stderr)}`,
      );
    }
    return readMavenDependencyClasspath(output);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Reject blank entries and drop later duplicates, keeping the tool's order. */
export function dedupeEntries(entries: readonly string[], tool: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of entries) {
    if (entry.trim().length === 0)
      throw new WireError(`${tool} test classpath entries must be non-empty`);
    if (!seen.has(entry)) {
      seen.add(entry);
      result.push(entry);
    }
  }
  return result;
}

function tail(stdout: string | null, stderr: string | null): string {
  return `${stdout ?? ''}\n${stderr ?? ''}`.trim().slice(-4000);
}
