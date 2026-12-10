import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isCrucibleError } from '../util/errors.js';
import { defaultBase } from './diff-facts.js';

// P4R-14C (U8, design §6): the diff base exists only for the bugfix red-on-base
// run. When `origin/HEAD` is missing — normal after `git push -u` or
// `gh repo create --push`, which never set it (only `git clone` does) — the base
// is NOT guessed: the command fails closed (exit 3) with a hint that names the
// one-line repair and the explicit escape hatch.

let scratch: string;
let repo: string;
let origin: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: scratch,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.test',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.test',
    },
  }).trim();
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'crucible-diff-base-'));
  origin = join(scratch, 'origin.git');
  repo = join(scratch, 'repo');
  git(scratch, 'init', '-q', '--bare', '-b', 'main', origin);
  git(scratch, 'init', '-q', '-b', 'main', repo);
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', '-u', 'origin', 'main'); // never creates refs/remotes/origin/HEAD
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

describe('defaultBase without origin/HEAD', () => {
  it('fails closed (exit 3) naming `git remote set-head origin --auto` and --diff-base', () => {
    let caught: unknown;
    try {
      defaultBase(repo);
    } catch (error) {
      caught = error;
    }
    expect(isCrucibleError(caught)).toBe(true);
    if (!isCrucibleError(caught)) return;
    expect(caught.exit).toBe(3);
    expect(caught.hint).toContain('git remote set-head origin --auto');
    expect(caught.hint).toContain('--diff-base');
    expect(caught.message).toContain('bugfix');
  });

  it('resolves the merge-base once the human has run the named repair', () => {
    const base = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'switch', '-q', '-c', 'feature/x');
    writeFileSync(join(repo, 'b.txt'), 'b\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'feature');
    git(repo, 'remote', 'set-head', 'origin', '--auto');
    expect(defaultBase(repo)).toBe(base);
  });
});
