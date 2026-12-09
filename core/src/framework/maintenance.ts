// P4R-12 framework maintenance. Updating Crucible changes the judge, so it is a
// separate human-confirmed transaction over a closed managed set — never a
// product change. The accepted (old) framework stages its successor; trusted CI
// on B recomputes the expected managed bytes and human-gates the transition.
// See docs/design/p4r-12-framework-maintenance.md.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  FRAMEWORK_BIN_DIR_RELPATH,
  FRAMEWORK_PACKAGE_RELPATH,
  frameworkLauncherFiles,
  frameworkPinForPackage,
  installFrameworkDistribution,
  loadInstalledFramework,
  resolveFrameworkEntrypoint,
} from './distribution.js';
import {
  FRAMEWORK_PIN_RELPATH,
  loadFrameworkPin,
  parseFrameworkPin,
  serializeFrameworkPin,
  type FrameworkPin,
} from './pin.js';
import { invalidInputError, isCrucibleError, preconditionError } from '../util/errors.js';

/** The closed set a framework transition may write. Nothing else is managed. */
export const FRAMEWORK_MANAGED_PATHS = [
  FRAMEWORK_PIN_RELPATH,
  FRAMEWORK_PACKAGE_RELPATH,
  FRAMEWORK_BIN_DIR_RELPATH,
] as const;

export function isFrameworkManagedPath(path: string): boolean {
  const normalized = path.replaceAll('\\', '/');
  return (
    normalized === FRAMEWORK_PIN_RELPATH ||
    normalized.startsWith(`${FRAMEWORK_PACKAGE_RELPATH}/`) ||
    normalized.startsWith(`${FRAMEWORK_BIN_DIR_RELPATH}/`)
  );
}

export interface FrameworkUpdateOptions {
  root: string;
  /** A packaged release directory; never a registry specifier or checkout. */
  source: string;
  /** The exact release the human expects; ranges and tags are rejected. */
  release: string;
  /** The full lowercase package SHA-256 the human expects. */
  contentHash: string;
}

export interface FrameworkUpdateDeps {
  /** The one human decision edge; it sees the full plan before any write. */
  confirm: (plan: FrameworkUpdatePlan) => Promise<boolean>;
  /** Test seam called after each managed file write (fault injection). */
  afterManagedWrite?: (relpath: string) => void;
}

export interface FrameworkChange {
  path: string;
  kind: 'added' | 'modified' | 'removed';
  before?: string;
  after?: string;
}

export interface FrameworkUpdatePlan {
  from: FrameworkPin;
  to: FrameworkPin;
  changes: FrameworkChange[];
  text: string;
  authorizes_itself: false;
}

export interface FrameworkUpdateReport {
  status: 'updated' | 'unchanged' | 'declined';
  from: FrameworkPin;
  to: FrameworkPin;
  plan?: FrameworkUpdatePlan;
}

export async function updateFramework(
  options: FrameworkUpdateOptions,
  deps: FrameworkUpdateDeps,
): Promise<FrameworkUpdateReport> {
  const requested = parseFrameworkPin(
    JSON.stringify({
      version: 2,
      package: '@crucible/core',
      release: options.release,
      content_hash: options.contentHash,
    }),
    'requested framework pin',
  );
  const root = options.root;
  assertRepositoryRoot(root);
  assertCleanInput(root);
  resolveFrameworkEntrypoint(root);
  const from = loadInstalledFramework(root);

  if (!existsSync(options.source) || !statSync(options.source).isDirectory()) {
    throw preconditionError(
      'FRAMEWORK_UNREACHABLE',
      `The framework release ${options.source} is not a reachable packaged directory.`,
      'Point --from at a packaged @crucible/core release directory.',
    );
  }
  const packaged = frameworkPinForPackage(options.source);
  if (!samePin(packaged, requested)) {
    throw invalidInputError(
      'FRAMEWORK_UPDATE_PIN_MISMATCH',
      `The packaged release is ${packaged.release} sha256:${packaged.content_hash}, ` +
        `not the requested ${requested.release} sha256:${requested.content_hash}.`,
      'Confirm the exact release and hash you intend to adopt, then re-run.',
    );
  }
  if (samePin(from, requested)) return { status: 'unchanged', from, to: requested };

  const staging = mkdtempSync(join(tmpdir(), 'crucible-framework-update-'));
  try {
    installFrameworkDistribution({ root: staging, source: options.source });
    const desired = managedFiles(staging, true);
    const currentFiles = managedFiles(root, false);
    const plan = renderPlan(from, requested, currentFiles, desired);
    if (!(await deps.confirm(plan))) return { status: 'declined', from, to: requested, plan };
    applyTransition(root, staging, desired, requested, deps);
    return { status: 'updated', from, to: requested, plan };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export interface FrameworkTransition {
  status: 'human-gate-required';
  code: 'FRAMEWORK_MAINTENANCE_HUMAN_GATE';
  from: FrameworkPin;
  to: FrameworkPin;
  authorized_by_candidate: false;
}

/**
 * Classify B→H for trusted CI, reading H only as data. Returns undefined when
 * no managed path changed. A valid transition is human-gated, never passed.
 */
export function classifyFrameworkTransition(input: {
  baseRoot: string;
  candidateRoot: string;
  changedPaths: readonly string[];
}): FrameworkTransition | undefined {
  const changed = input.changedPaths.map((path) => path.replaceAll('\\', '/'));
  if (!changed.some(isFrameworkManagedPath)) return undefined;
  if (!changed.includes(FRAMEWORK_PIN_RELPATH)) {
    fail(
      'FRAMEWORK_MANAGED_BYTES_WITHOUT_PIN',
      'Candidate changes managed framework bytes without a framework pin transition.',
    );
  }
  const mixed = [...new Set(changed.filter((path) => !isFrameworkManagedPath(path)))].sort();
  if (mixed.length > 0) {
    fail(
      'FRAMEWORK_MAINTENANCE_MIXED',
      `A framework transition must change only managed framework paths; also changed: ${mixed.join(', ')}.`,
    );
  }

  const from = loadFrameworkPin(join(input.baseRoot, FRAMEWORK_PIN_RELPATH));
  for (const relpath of FRAMEWORK_MANAGED_PATHS) assertNoSymlinks(input.candidateRoot, relpath);
  const lockText = readFileSync(join(input.candidateRoot, FRAMEWORK_PIN_RELPATH), 'utf8');
  const to = parseFrameworkPin(lockText, `candidate ${FRAMEWORK_PIN_RELPATH}`);
  if (lockText !== serializeFrameworkPin(to)) {
    fail('INVALID_FRAMEWORK_PIN', 'Candidate framework lock is not in its canonical form.');
  }
  const packaged = frameworkPinForPackage(join(input.candidateRoot, FRAMEWORK_PACKAGE_RELPATH));
  if (!samePin(packaged, to)) {
    fail('FRAMEWORK_PIN_MISMATCH', 'Candidate framework package does not match its lock.');
  }
  assertExpectedLaunchers(input.candidateRoot);
  if (samePin(from, to)) {
    fail(
      'FRAMEWORK_MANAGED_BYTES_WITHOUT_PIN',
      'Candidate rewrites the framework lock without changing the pin.',
    );
  }
  return {
    status: 'human-gate-required',
    code: 'FRAMEWORK_MAINTENANCE_HUMAN_GATE',
    from,
    to,
    authorized_by_candidate: false,
  };
}

// --- local transaction -------------------------------------------------------

function git(root: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function assertRepositoryRoot(root: string): void {
  let top: string;
  try {
    top = git(root, ['rev-parse', '--show-toplevel']).trim();
  } catch {
    top = '';
  }
  if (top === '' || realpathSync(top) !== realpathSync(root)) {
    throw preconditionError(
      'FRAMEWORK_UPDATE_NOT_REPOSITORY_ROOT',
      `${root} is not the root of a Git working tree.`,
      'Run `.crucible/bin/crucible framework update` from the governed repository root.',
    );
  }
}

function assertCleanInput(root: string): void {
  const tracked = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no']);
  const managed = git(root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--ignored=matching',
    '--',
    ...FRAMEWORK_MANAGED_PATHS,
  ]);
  if (tracked !== '' || managed !== '') {
    throw preconditionError(
      'FRAMEWORK_UPDATE_DIRTY',
      'The working tree has uncommitted tracked changes or stray managed framework bytes.',
      'Commit or discard them first; a framework transition never mixes with other edits.',
    );
  }
}

function managedFiles(root: string, requireOnlyManaged: boolean): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const visit = (relpath: string): void => {
    const path = join(root, relpath);
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      fail('FRAMEWORK_MANAGED_PATH_INVALID', `${relpath} is a symbolic link.`);
    }
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(`${relpath}/${name}`);
    } else {
      files.set(relpath, readFileSync(path));
    }
  };
  if (requireOnlyManaged) {
    for (const name of readdirSync(root).sort()) visit(name);
    for (const relpath of files.keys()) {
      if (!isFrameworkManagedPath(relpath)) {
        fail('FRAMEWORK_MAINTENANCE_MIXED', `Staged bytes escape the managed set: ${relpath}.`);
      }
    }
  } else {
    for (const relpath of FRAMEWORK_MANAGED_PATHS) visit(relpath);
  }
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function renderPlan(
  from: FrameworkPin,
  to: FrameworkPin,
  current: Map<string, Buffer>,
  desired: Map<string, Buffer>,
): FrameworkUpdatePlan {
  const paths = [...new Set([...current.keys(), ...desired.keys()])].sort();
  const changes: FrameworkChange[] = [];
  for (const path of paths) {
    const before = current.has(path) ? sha256(current.get(path)!) : undefined;
    const after = desired.has(path) ? sha256(desired.get(path)!) : undefined;
    if (before === after) continue;
    const kind = before === undefined ? 'added' : after === undefined ? 'removed' : 'modified';
    changes.push({
      path,
      kind,
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
    });
  }

  const letter = { added: 'A', modified: 'M', removed: 'D' } as const;
  const lines = [
    'Crucible framework maintenance: a judge transition, not a product change.',
    `  from: ${from.package} ${from.release} sha256:${from.content_hash}`,
    `  to:   ${to.package} ${to.release} sha256:${to.content_hash}`,
    `  managed set: ${FRAMEWORK_PIN_RELPATH}, ${FRAMEWORK_PACKAGE_RELPATH}/**, ${FRAMEWORK_BIN_DIR_RELPATH}/**`,
    '',
    ...changes.map(
      (change) =>
        `${letter[change.kind]} ${change.path}  ${change.before ?? '(none)'} -> ${change.after ?? '(none)'}`,
    ),
    '',
    `--- a/${FRAMEWORK_PIN_RELPATH}`,
    `+++ b/${FRAMEWORK_PIN_RELPATH}`,
    ...lineDiff(
      current.get(FRAMEWORK_PIN_RELPATH)?.toString('utf8') ?? '',
      desired.get(FRAMEWORK_PIN_RELPATH)?.toString('utf8') ?? '',
    ),
    '',
    'This new framework does not authorize itself. Commit it alone as a maintenance',
    'PR; trusted CI reports FRAMEWORK_MAINTENANCE_HUMAN_GATE and the selected',
    'required-workflow/App root must be explicitly bypassed by a human to merge it.',
  ];
  return { from, to, changes, text: `${lines.join('\n')}\n`, authorizes_itself: false };
}

function lineDiff(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.at(-1) === '') a.pop();
  if (b.at(-1) === '') b.pop();
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] === b[i]) out.push(`  ${a[i]}`);
    else {
      if (a[i] !== undefined) out.push(`- ${a[i]}`);
      if (b[i] !== undefined) out.push(`+ ${b[i]}`);
    }
  }
  return out;
}

function applyTransition(
  root: string,
  staging: string,
  desired: Map<string, Buffer>,
  to: FrameworkPin,
  deps: FrameworkUpdateDeps,
): void {
  const backup = mkdtempSync(join(tmpdir(), 'crucible-framework-backup-'));
  const existed = FRAMEWORK_MANAGED_PATHS.filter((relpath) => existsSync(join(root, relpath)));
  try {
    for (const relpath of existed) {
      cpSync(join(root, relpath), join(backup, relpath), { recursive: true });
    }
    try {
      removeManaged(root);
      for (const relpath of desired.keys()) {
        mkdirSync(dirname(join(root, relpath)), { recursive: true });
        cpSync(join(staging, relpath), join(root, relpath));
        deps.afterManagedWrite?.(relpath);
      }
      resolveFrameworkEntrypoint(root);
      if (!samePin(loadInstalledFramework(root), to)) {
        fail('FRAMEWORK_PIN_MISMATCH', 'The staged lock does not record the requested pin.');
      }
      const escaped = changedWorktreePaths(root).filter((path) => !isFrameworkManagedPath(path));
      if (escaped.length > 0) {
        fail('FRAMEWORK_MAINTENANCE_MIXED', `Transition changed ${escaped.join(', ')}.`);
      }
    } catch (cause) {
      removeManaged(root);
      for (const relpath of existed) {
        cpSync(join(backup, relpath), join(root, relpath), { recursive: true });
      }
      throw invalidInputError(
        'FRAMEWORK_UPDATE_ROLLED_BACK',
        `Framework transition failed and was rolled back: ${
          isCrucibleError(cause) ? `${cause.code}: ${cause.message}` : messageOf(cause)
        }`,
        'Fix the cause and re-run `.crucible/bin/crucible framework update`; no managed byte changed.',
      );
    }
  } finally {
    rmSync(backup, { recursive: true, force: true });
  }
}

function removeManaged(root: string): void {
  for (const relpath of FRAMEWORK_MANAGED_PATHS) {
    rmSync(join(root, relpath), { recursive: true, force: true });
  }
}

function changedWorktreePaths(root: string): string[] {
  return git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])
    .split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(3));
}

// --- CI helpers --------------------------------------------------------------

function assertNoSymlinks(root: string, relpath: string): void {
  const path = join(root, relpath);
  if (!existsSync(path) && !isDanglingLink(path)) return;
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) {
    fail('FRAMEWORK_MANAGED_PATH_INVALID', `Candidate ${relpath} is a symbolic link.`);
  }
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) assertNoSymlinks(root, `${relpath}/${name}`);
  }
}

function isDanglingLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function assertExpectedLaunchers(candidateRoot: string): void {
  const expected = frameworkLauncherFiles();
  const binRoot = join(candidateRoot, FRAMEWORK_BIN_DIR_RELPATH);
  const actual = existsSync(binRoot)
    ? readdirSync(binRoot)
        .sort()
        .map((name) => `${FRAMEWORK_BIN_DIR_RELPATH}/${name}`)
    : [];
  const wanted = Object.keys(expected).sort();
  const sameSet = actual.length === wanted.length && actual.every((path, i) => path === wanted[i]);
  if (
    !sameSet ||
    wanted.some((relpath) => {
      const path = join(candidateRoot, relpath);
      return !statSync(path).isFile() || readFileSync(path, 'utf8') !== expected[relpath]!.text;
    })
  ) {
    fail(
      'FRAMEWORK_LAUNCHER_MISMATCH',
      'Candidate launcher bytes differ from what the accepted framework stages.',
    );
  }
}

function samePin(a: FrameworkPin, b: FrameworkPin): boolean {
  return (
    a.version === b.version &&
    a.package === b.package &&
    a.release === b.release &&
    a.content_hash === b.content_hash
  );
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(code: string, message: string): never {
  throw invalidInputError(
    code,
    message,
    'Stage the transition with `.crucible/bin/crucible framework update` in its own commit and PR.',
  );
}
