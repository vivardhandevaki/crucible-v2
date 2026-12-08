# Release blockers

A Crucible release is not cut unless every command below exits 0 on the exact
release candidate. Each is executable consumer evidence, not a unit suite.
`scripts/release-blockers.mjs` fails if any named test is missing, skipped,
todo, or the file collects zero tests — missing evidence is red (Phase 4R §14).

| Blocker | Exact command | Evidence |
| --- | --- | --- |
| P4R-13 generic consumer lifecycle | `npm run test:release-blockers` | `core/test/p4r-13-generic-consumer.test.ts` |

`npm run test:release-blockers` first runs `npm run build && npm run package`,
then drives the packaged `core/package` bytes. Framework CI runs the same
command as its own named step (`.github/workflows/ci.yml`).

## P4R-13 generic consumer lifecycle

A disposable real-Git consumer with an upstream is driven only through child
processes running the packaged release: the release entrypoint for the first
`adapter add` and `init`, then the project-local launcher
`.crucible/bin/crucible`. The test plays the active agent session (authoring the
files a skill names) and the human at a separate terminal (`approve --yes
--approved-by`). Flow:

1. `adapter add` (certified generic stub judge) → `init --yes --unit-command "node --test"`;
   the project adds a `decisions` schema extension.
2. Feature branch: `status` → `propose` (returns the schema-derived scaffold) →
   author artifacts, custom artifact, and a real oracle test that is red on base →
   `propose` validates ready-for-approval.
3. Human `approve`; `implement` preflight; tasks, code, ordinary tests; local
   `verify` green; `archive` moves the complete change byte-for-byte.
4. Push; PR-shaped `ci verify` from exact base B judges exact candidate H green.
5. Merge; a second change verifies against the first archived regression oracle
   (and goes red when that past promise breaks); archive; PR verify green.

Independently red: missing approval, oracle drift (local and PR), oracle skip,
unit-suite failure, malformed artifact, candidate edits to its own trust inputs
(config and adapter bytes) and hand edits to framework bytes, incomplete archive,
and a PR without an archive. Poisoned PATH shims prove no ambient `crucible`,
`openspec`, `npx`, `codex`, or `claude` is invoked, and the environment carries
no API key.

The generic stub judge reports the declarative status in `tests.json`; the
oracle test code's real behavior is exercised by the consumer's ordinary suite.
Adapter-executed red/green oracle evidence is P4R-14's Spring/JUnit consumer.
