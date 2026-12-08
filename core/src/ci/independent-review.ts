// Read immutable Git objects only. Candidate worktree files, Git attributes,
// executable configuration, and local verdict files never become authority.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { parseEnforcementConfig } from '../config/enforcement.js';
import {
  runIndependentReview,
  type ReviewInput,
  type ReviewPolicy,
  type ReviewTransport,
} from '../review/independent.js';
import type { CiTrustPartition } from './trust.js';

const LIMIT = 1_048_576;
const ARCHIVE = 'openspec/changes/archive/';

/** No inherited credential, external diff, Node loader, or Git config injection. */
export function reviewGitEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...(env.PATH ? { PATH: env.PATH } : {}),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };
}

function git(root: string, ...args: string[]): string {
  const result = execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root,
    env: reviewGitEnvironment(),
    maxBuffer: LIMIT,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  // Preserve a leading BOM: rubric pins hash raw UTF-8 bytes, not normalized text.
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result);
}
export function reviewGitHead(root: string): string {
  return git(root, 'rev-parse', '--verify', 'HEAD^{commit}').trim();
}
interface Blob {
  mode: string;
  oid: string;
  path: string;
}
function tree(root: string, commit: string, path?: string): Blob[] {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Invalid commit identity');
  return git(root, 'ls-tree', '-r', '-z', commit, ...(path ? ['--', path] : []))
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const match = /^(\d{6}) (?:blob|commit) ([0-9a-f]{40})\t([\s\S]+)$/.exec(entry);
      if (!match) throw new Error('Malformed Git tree');
      return { mode: match[1]!, oid: match[2]!, path: match[3]! };
    });
}
function blob(root: string, entry: Blob): string {
  if (!['100644', '100755'].includes(entry.mode))
    throw new Error('Review artifact is not a regular blob');
  const text = git(root, 'cat-file', 'blob', entry.oid);
  if (text.includes('\0')) throw new Error('Binary review artifact');
  return text;
}
function regularFile(root: string, commit: string, path: string): string {
  const entries = tree(root, commit, path);
  if (entries.length !== 1 || entries[0]?.path !== path)
    throw new Error('Missing regular review input');
  return blob(root, entries[0]);
}
export function readBaseReviewPolicy(root: string): ReviewPolicy {
  return parseEnforcementConfig(
    regularFile(root, reviewGitHead(root), 'crucible.yaml'),
    'B/crucible.yaml',
  ).ai_review;
}

export function collectReviewInput(partition: CiTrustPartition): ReviewInput {
  const roots = [partition.base.root, partition.candidate.root];
  const real = roots.map((root) => realpathSync(root));
  if (
    real[0] === real[1] ||
    real[0]!.startsWith(real[1]! + sep) ||
    real[1]!.startsWith(real[0]! + sep)
  )
    throw new Error('Overlapping checkouts');
  if (
    reviewGitHead(roots[0]!) !== partition.base.sha ||
    reviewGitHead(roots[1]!) !== partition.candidate.sha
  )
    throw new Error('Stale checkout');
  // Objects enter B's Git database, never its worktree; no candidate code runs.
  git(
    partition.base.root,
    'fetch',
    '--no-tags',
    '--no-recurse-submodules',
    '--no-write-fetch-head',
    partition.candidate.root,
    partition.candidate.sha,
  );
  const baseFiles = tree(partition.base.root, partition.base.sha);
  const headFiles = tree(partition.base.root, partition.candidate.sha);
  const oldArchives = new Set(
    baseFiles
      .filter((entry) => entry.path.startsWith(ARCHIVE))
      .map((entry) => entry.path.slice(ARCHIVE.length).split('/')[0]),
  );
  const selected = headFiles.filter(
    (entry) =>
      entry.path.startsWith(ARCHIVE) &&
      !oldArchives.has(entry.path.slice(ARCHIVE.length).split('/')[0]),
  );
  if (!selected.length) throw new Error('Missing newly archived change');
  for (const entry of selected) {
    if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\//.test(entry.path.slice(ARCHIVE.length)))
      throw new Error('Noncanonical candidate archive');
  }
  let artifactBytes = 0;
  const artifact = (entry: Blob, prefix = '') => {
    const text = blob(partition.base.root, entry);
    artifactBytes += Buffer.byteLength(text);
    if (artifactBytes > LIMIT) throw new Error('Review artifacts too large');
    return { path: prefix + entry.path, text };
  };
  const artifacts = [
    ...baseFiles
      .filter((entry) => entry.path.startsWith('openspec/specs/'))
      .map((entry) => artifact(entry, 'B/')),
    ...selected.map((entry) => artifact(entry)),
  ];
  const input: ReviewInput = {
    repository: partition.repository,
    base_sha: partition.base.sha,
    candidate_sha: partition.candidate.sha,
    rubric_text: regularFile(partition.base.root, partition.base.sha, '.crucible/rubric.yaml'),
    diff: git(
      partition.base.root,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--binary',
      '--no-color',
      partition.base.sha,
      partition.candidate.sha,
      '--',
    ),
    artifacts,
  };
  if (Buffer.byteLength(JSON.stringify(input)) > LIMIT) throw new Error('Review input too large');
  return input;
}

export function runLiveCiReview(
  partition: CiTrustPartition,
  credential: string | undefined,
  transport?: ReviewTransport,
) {
  if (reviewGitHead(partition.base.root) !== partition.base.sha)
    throw new Error('Base checkout changed');
  const policy = readBaseReviewPolicy(partition.base.root);
  return runIndependentReview({
    policy,
    credential,
    loadInput: () => collectReviewInput(partition),
    ...(transport ? { transport } : {}),
  });
}
