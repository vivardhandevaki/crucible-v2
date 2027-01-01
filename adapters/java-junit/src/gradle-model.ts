// Ask Gradle for its modules (issue #85): every project with a Java `test` task, and
// for each its evaluated test sources, test classes, report location and, when
// wanted, test runtime classpath (P4R-09). One launch; the project's `test` tasks are
// never invoked. Any failure is a wire error: a model that cannot be read must never
// degrade into a `missing` target.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CompiledModule } from './modules.js';
import { BuildFailure, MAX_BUFFER } from './reports.js';
import { dedupeEntries } from './test-classpath.js';
import { WireError } from './wire.js';

const TASK = 'crucibleTestModel';
const OUTPUT_PROPERTY = 'crucible.test.model.output';
const CLASSPATH_PROPERTY = 'crucible.test.model.classpath';

export interface GradleModelOptions {
  cwd: string;
  gradleBin: string;
  /** Also compile the tests and everything they need, and report the classpath. */
  compile: boolean;
}

/** Gradle's modules, in a stable order. Without `compile` their classpath is empty. */
export function gradleModules(opts: GradleModelOptions): CompiledModule[] {
  const scratch = mkdtempSync(join(tmpdir(), 'crucible-gradle-model-'));
  const output = join(scratch, 'modules');
  const initScript = join(scratch, 'test-model.gradle');
  writeFileSync(initScript, INIT_SCRIPT, 'utf8');
  try {
    const tasks = opts.compile ? ['testClasses', TASK] : [TASK];
    const proc = spawnSync(
      opts.gradleBin,
      [
        '-q',
        '--console=plain',
        '--init-script',
        initScript,
        `-D${OUTPUT_PROPERTY}=${output}`,
        `-D${CLASSPATH_PROPERTY}=${String(opts.compile)}`,
        ...tasks,
      ],
      { cwd: opts.cwd, encoding: 'utf8', maxBuffer: MAX_BUFFER },
    );
    if (proc.error) {
      throw new WireError(`could not spawn \`${opts.gradleBin}\`: ${proc.error.message}`);
    }
    if (proc.status !== 0) {
      throw new BuildFailure(`${opts.gradleBin} ${tasks[0]!}`, { tool: opts.gradleBin, ...proc });
    }
    let files: string[];
    try {
      files = readdirSync(output).sort();
    } catch {
      throw new WireError('Gradle did not write its requested test model');
    }
    if (files.length === 0) throw new WireError('Gradle reported no project with Java tests');
    return files.map((file) => parseGradleModule(readFileSync(join(output, file), 'utf8')));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Parse one module of Gradle's answer strictly; no build-log fallback exists. */
export function parseGradleModule(raw: string): CompiledModule {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new WireError(
      `Gradle test model is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new WireError('Gradle test model must be a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  const text = (key: string): string => {
    const value = record[key];
    if (typeof value !== 'string' || value.length === 0) {
      throw new WireError(`Gradle test model needs a non-empty string \`${key}\``);
    }
    return value;
  };
  const list = (key: string): string[] => {
    const value = record[key];
    if (!Array.isArray(value)) throw new WireError(`Gradle \`${key}\` must be an array`);
    if (!value.every((entry) => typeof entry === 'string')) {
      throw new WireError(`Gradle \`${key}\` entries must be strings`);
    }
    return dedupeEntries(value, 'Gradle');
  };
  return {
    name: text('name'),
    sourceRoots: list('sourceRoots'),
    testClassesDirs: list('testClassesDirs'),
    reportsDir: text('reportsDir'),
    classpath: list('classpath'),
  };
}

// Registered per project, because Gradle lets only a project itself resolve its own
// classpath. `gradle.parent` is set for buildSrc and included builds: not modules.
const INIT_SCRIPT = `
if (gradle.parent == null) {
  gradle.projectsEvaluated {
    def outputPath = System.getProperty('${OUTPUT_PROPERTY}')
    if (outputPath == null || outputPath.trim().isEmpty()) throw new GradleException('missing Crucible test model output path')
    def outputDir = new File(outputPath)
    outputDir.mkdirs()
    def withClasspath = System.getProperty('${CLASSPATH_PROPERTY}') == 'true'
    gradle.rootProject.allprojects { p ->
      p.tasks.register('${TASK}') { task ->
        def test = p.tasks.findByName('test')
        def sourceSets = p.extensions.findByName('sourceSets')
        if (!(test instanceof org.gradle.api.tasks.testing.Test) || sourceSets == null) return
        if (withClasspath) task.dependsOn(test.classpath)
        task.doLast {
          def paths = { files -> files.collect { it.canonicalPath } }
          def model = [
            name: p.path,
            sourceRoots: paths(sourceSets.getByName('test').allJava.srcDirs).sort(),
            testClassesDirs: paths(test.testClassesDirs.files),
            reportsDir: test.reports.junitXml.outputLocation.get().asFile.canonicalPath,
            classpath: withClasspath ? paths(test.classpath.files) : []
          ]
          new File(outputDir, URLEncoder.encode(p.path, 'UTF-8') + '.json').setText(groovy.json.JsonOutput.toJson(model), 'UTF-8')
        }
      }
    }
  }
}
`;
