// Maven's modules, read from the effective model Maven itself evaluates (issue #85).
// Grounding from a hard-coded convention would be a trust grant, so the source roots
// and output directories are the configured ones (design phase-3.md §2).

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { JavaModule } from './modules.js';
import { WireError } from './wire.js';
import { findElements, parseXml, textOf, type XmlElement } from './xml.js';

export interface MavenModule extends JavaModule {
  groupId: string;
  artifactId: string;
  /** Compiled main classes. */
  outputDirectory: string;
}

/**
 * Whether `cwd` is one module, without starting Maven. Maven accepts `<modules>` only
 * in a project packaged as `pom`, so any other packaging settles it. Undecidable
 * (a property, an unreadable file) is `false`: Maven is asked then.
 */
export function isSingleMavenModule(cwd: string): boolean {
  try {
    const project = parseXml(readFileSync(join(cwd, 'pom.xml'), 'utf8'));
    const packaging = directText(project, 'packaging') ?? 'jar';
    return packaging !== 'pom' && !packaging.includes('${');
  } catch {
    return false;
  }
}

/** Every module in an effective-pom document that can hold tests, in Maven's order. */
export function parseMavenModules(cwd: string, effectivePomXml: string): MavenModule[] {
  let root: XmlElement;
  try {
    root = parseXml(effectivePomXml);
  } catch (error) {
    throw new WireError(
      `could not parse Maven's effective model: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  // One project is written as <project>, several as <projects><project>…
  const projects = root.name === 'projects' ? directElements(root, 'project') : [root];
  return projects
    .filter((project) => directText(project, 'packaging') !== 'pom')
    .map((project) => toModule(cwd, project));
}

function toModule(cwd: string, project: XmlElement): MavenModule {
  const build = directElements(project, 'build');
  if (build.length !== 1) {
    throw new WireError('Maven effective model must contain one build section per project');
  }
  const groupId = requiredText(project, 'groupId');
  const artifactId = requiredText(project, 'artifactId');
  return {
    name: `${groupId}:${artifactId}`,
    groupId,
    artifactId,
    sourceRoots: testSourceRoots(cwd, project),
    testClassesDirs: [resolve(cwd, requiredText(build[0]!, 'testOutputDirectory'))],
    outputDirectory: resolve(cwd, requiredText(build[0]!, 'outputDirectory')),
    reportsDir: resolve(cwd, requiredText(build[0]!, 'directory'), 'surefire-reports'),
  };
}

function testSourceRoots(cwd: string, project: XmlElement): string[] {
  // Effective Maven models carry the primary configured root here. Build-
  // helper's add-test-source inputs remain under <sources><source>; include
  // them too so non-conventional roots are not silently ignored.
  const roots = findElements(project, 'testSourceDirectory').map((el) => textOf(el).trim());
  for (const execution of findElements(project, 'execution')) {
    const goals = findElements(execution, 'goal').map((el) => textOf(el).trim());
    if (!goals.includes('add-test-source')) continue;
    roots.push(...findElements(execution, 'source').map((el) => textOf(el).trim()));
  }
  return [
    ...new Set(roots.filter((root) => root.length > 0).map((root) => resolve(cwd, root))),
  ].sort();
}

function directElements(root: XmlElement, name: string): XmlElement[] {
  return root.children.filter(
    (child): child is XmlElement => child.type === 'element' && child.name === name,
  );
}

function directText(root: XmlElement, name: string): string | undefined {
  const [element] = directElements(root, name);
  return element === undefined ? undefined : textOf(element).trim();
}

function requiredText(root: XmlElement, name: string): string {
  const values = directElements(root, name).map((element) => textOf(element).trim());
  if (values.length !== 1 || values[0]!.length === 0) {
    throw new WireError(`Maven effective model must contain one non-empty <${name}>`);
  }
  return values[0]!;
}
