// The git diff-base edge (P4R-14C, design §6, §12).
//
// Phase 4R computes no tier, diff cap, or routing, so feature and refactor
// changes need no diff base at all. The only consumer left is the bugfix
// red-on-base run (`verify`'s `runOnBase`), which checks out the base commit into
// a throwaway worktree and runs the reproduction oracles there. Its base is CI's
// exact B or `--diff-base <ref>` when given, else the merge-base of HEAD and
// origin/HEAD, computed here.
//
// The base is NEVER guessed from an upstream or default branch: it selects the
// code a reproduction must fail on, so a guessed base could silently change that
// evidence. An uncomputable base is exit 3 (fail-closed, invariant 3). `git push
// -u` and `gh repo create --push` never create origin/HEAD (only `git clone`
// does), so the hint names the one-line repair.

import { execFileSync } from 'node:child_process';
import { invalidInputError } from '../util/errors.js';

/** The default diff base: merge-base of HEAD and origin/HEAD. Uncomputable → exit 3. */
export function defaultBase(root: string): string {
  try {
    return execFileSync('git', ['merge-base', 'HEAD', 'origin/HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (cause) {
    throw invalidInputError(
      'DIFF_UNCOMPUTABLE',
      `Could not compute the base commit for the bugfix red-on-base run (git merge-base HEAD origin/HEAD failed): ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      'Run `git remote set-head origin --auto` once (a repository created with `git push -u` or ' +
        '`gh repo create --push` has no origin/HEAD; only `git clone` sets it), or pass ' +
        '`--diff-base <ref>`. In CI the base is fetched with fetch-depth: 0.',
    );
  }
}
