# P4R-12: separate framework maintenance workflow

This bounded refinement implements Phase 4R §13. It reuses P4R-08's immutable
project-local distribution and P4R-10's exact B/H trust partition. It adds no
release automation, registry lookup, bootstrap classifier, finalization lane,
archive-recovery path, or persisted lifecycle state.

## Requirements restated

From Phase 4R §13, the P4R-10 target-owned CI decision, and the Phase 4
upgrade/bootstrap lessons:

- updating Crucible changes the judge; it is not a product feature and never
  travels through propose/approve/archive;
- one dedicated command stages only the immutable framework pin and the
  deterministic managed bytes derived from it, shows the exact diff, and needs
  an explicit human confirmation;
- the transaction refuses to mix product, tests, OpenSpec changes, enforcement
  policy, schemas, adapters, skills, or any unrelated byte;
- the old accepted verifier may report what it can, but no product oracle is
  invented and the new framework never claims to have authorized itself;
- the selected trusted-workflow/App deployment, not the candidate, supplies the
  external root of trust for the transition;
- none of P4's bootstrap, finalization, or archive-recovery classifiers return.

## Plan and acceptance boundary

1. Commit this design and failing acceptance tests before production code.
2. Add the maintenance transaction and a human-only `crucible framework update`
   terminal command; reuse P4R-08 packaging, hashing, and launcher bytes.
3. Teach B's trusted CI transport to classify a framework transition before
   archive discovery and to human-gate it.
4. Run the full repository gate, update the ledgers, and raise one PR. P4R-13
   and P4R-14 remain separate tasks.

## Managed set

The maintenance transaction owns exactly:

```text
.crucible/framework.lock.json
.crucible/framework/**
.crucible/bin/**
```

Everything else — `crucible.yaml`, `.crucible/{settings,rubric,adapters}`,
`.crucible/context/**`, generated skills/commands, `openspec/**`, CI workflow
files, product code, and tests — is outside the set and can never be written by
it. Managed bytes are a pure function of the packaged release: the release
directory as packaged, its lock, and the launcher bytes the running (old)
framework renders. Updating the generated skills or other `init` surfaces is a
separate, ordinary reviewed edit, not part of the judge transition: after the
maintenance PR merges, re-running `.crucible/bin/crucible init` from the new pin
renders them again and asks before it replaces each file.  `framework update`
prints that next step (issue #88).

## Local transaction

`crucible framework update --from <packaged-release> --release <x.y.z>
--sha256 <hash>` runs through the currently pinned launcher, so the accepted
old framework stages its successor. It:

1. rejects a malformed or mutable requested pin (`latest`, ranges, tags, short
   or uppercase hashes) before touching the source;
2. requires the repository root, a clean tracked tree, and no untracked or
   ignored bytes inside the managed set;
3. requires the current installation to resolve against its own lock;
4. rejects an unreachable source, a malformed/drifted package, and a package
   whose manifest is not exactly the requested release and hash;
5. renders the managed bytes into an isolated staging root and refuses any
   staged path outside the managed set;
6. renders a byte-stable plan: from/to pins, one line per added, modified, or
   removed managed path with full before/after SHA-256, and the full lock diff;
7. asks for confirmation; the terminal edge requires an interactive TTY and the
   exact target release typed back. There is no `--yes` and no agent skill;
8. applies with a backup of every managed path, re-resolves the new pin,
   and checks that Git reports changes only inside the managed set. Any failure,
   including an interrupted copy, restores the previous managed bytes exactly.

Declining writes nothing. Re-running for the current pin is a reported no-op.
The command never commits, creates an OpenSpec change, or writes approval or
oracle files; the human commits the result as a standalone maintenance PR.

## Trusted CI transition

B's `crucible ci verify` lists the paths changed between exact B and H before
archive discovery. If any managed path changed:

- unchanged lock with changed framework or launcher bytes is red
  (`FRAMEWORK_MANAGED_BYTES_WITHOUT_PIN`);
- any changed path outside the managed set is red
  (`FRAMEWORK_MAINTENANCE_MIXED`), so product or policy edits cannot ride along;
- H's lock, package manifest, package bytes, and launcher bytes are read as data
  by B's code and must equal what B's maintenance transaction would stage for
  that pin; anything else, including a symlink in the managed set, is red;
- a well-formed transition is still red with
  `FRAMEWORK_MAINTENANCE_HUMAN_GATE` and a machine report naming the from/to
  pins and `authorized_by_candidate: false`.

No archived change is required or invented for a maintenance PR, and H's
framework is never executed. The required check therefore never turns green for
a judge transition: merging it is an explicit human act by whoever holds bypass
authority on the selected organization ruleset (or App) root. After that merge,
the new pin becomes B for later PRs. Rationale: the old judge can prove the
bytes are exactly a packaged release and that nothing else moved, but it cannot
vouch for a new judge, and the candidate cannot vouch for itself.

## Non-scope

Automatic releases, registries or download transports, refreshing generated
skills during the transition, and any App-specific approval API.
