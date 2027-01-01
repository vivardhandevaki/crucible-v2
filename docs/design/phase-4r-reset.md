# Design — Phase 4R (Crucible V2 Framework Reset)

**Status: RATIFIED (P4R-00, 2026-08-24).** This design supersedes conflicting
Phase 4 experiments.  Phase 4 history remains preserved as evidence; no P4
runtime mechanism is inherited unless a task below explicitly ports it through
new failing acceptance coverage.

## 1. Objective and exit

Restore Crucible to its first-principles product: a thin, deterministic layer
over OpenSpec in which humans approve intent artifacts and oracle tests, agents
implement against sealed goalposts, and deterministic verification supplies
the evidence.

Phase 4R exits only when disposable generic and Spring/JUnit repositories both
complete the same branch-local lifecycle:

```text
init
  → propose skill authors artifacts and bound oracle tests
  → human terminal approval seals them
  → implement skill writes tasks, code, and ordinary tests
  → deterministic local verify is green
  → archive skill validates, syncs, and archives the complete change
  → a PR-shaped trusted verifier reruns deterministic checks
```

No API key is required for that lifecycle.  A manual UX walkthrough must show
that it feels like OpenSpec plus one explicit human approval gate.

## 2. Ratified principles

1. Crucible CLI commands never spawn Codex, Claude, or another agent.
2. Skills/custom commands run inside the user's existing agent session.
3. Skills may write files; only the CLI determines whether those files are
   valid.
4. Agent messages and conversation history have no authority.
5. Human approval is created only by an explicit terminal command outside the
   agent session.
6. Approved artifacts and bound oracle tests are sealed and immutable during
   implementation.
7. Local deterministic verification provides feedback; deterministic CI
   verification provides merge authority and never requires an LLM.
8. AI review is separate and configurable as `off`, `advisory`, or `required`.
9. A normal feature is proposed, approved, implemented, verified, archived,
   and submitted in one branch and one PR.
10. Framework maintenance is separate from product-change governance.

## 3. Actors and surfaces

### CLI: deterministic engine

The CLI owns scaffolding, schema resolution, parsing, validation, hashing,
approval, status derivation, adapter execution, verification, amendment
validation, archive mutation, framework diagnostics, and machine-readable
reports.  It never invokes an AI process.

### Skills/commands: agent steering wheel

`init` installs tool-appropriate wrappers for at least:

```text
crucible-propose
crucible-implement
crucible-verify
crucible-amend
crucible-archive
crucible-submit
crucible-status
```

Exact invocation syntax may differ by Codex, Claude Code, or another supported
tool, but the intent and CLI calls are the same.  A skill calls `status`, asks
the CLI for scaffold/instructions, authors allowed files in the active session,
then calls the CLI validator.  It cannot manufacture an allowed transition.

There is deliberately no approval skill.  `crucible approve` and amendment
re-seal are human terminal commands.

### Artifact-derived state

There are no persisted conversational checkpoints and no
`start`/`next`/`resume`/`finish` protocol.  `crucible status <change> --json`
derives the phase and exact next actions from files, schemas, bindings, seals,
and verification evidence.  Interrupted work resumes by inspecting reality.

Any local cache is gitignored, disposable, and forbidden as an enforcement
input.  Git plus sealed artifacts provide the audit record.

*P4R-14C amendment (status rule):* `status` derives each phase and its next
action from files alone; it runs no adapter and reads no cache.

| Phase | Derived from | Next |
| --- | --- | --- |
| `absent` | no `openspec/changes/<change>/` and no archived directory for the name | `propose <change>` |
| `proposed` | the bundle parses; no `approval.yaml` | `approve <change> --approved-by <your-email>` (human terminal) |
| `approval-void` | a seal exists and a sealed hash mismatches | `amend <change>` |
| `approved` | the seal is current; no non-empty `tasks.md` | `implement <change>` |
| `implemented` | the seal is current; `tasks.md` is non-empty | `archive <change>` |
| `archived` | no active directory; `openspec/changes/archive/<YYYY-MM-DD>-<change>/` exists (the lexically last one if several) | none; the report names the archive directory |

An active directory always wins over an archived one of the same name.

*Issue #77 amendment (kinds of change):* "the bundle parses" means by the rule
for the change's own type: a feature needs new requirements, a bugfix or a
refactor does not.  `propose <change> --type feature|bugfix|refactor` returns the
scaffold of that type's schema, `feature` when omitted.  An unknown type is
invalid input (exit 3), and a type that differs from an existing change's pin is
refused (exit 2).  `propose` and `amend` accept a test bound to a requirement
that an earlier change archived.  Rationale: `status` demanded new requirements
from every change, so bugfixes and refactors could not pass `propose`.
Rationale: a green `verify` leaves no artifact and a cache cannot decide
(invariants 1, 12), so `status` points at `archive`, which re-runs `verify`
and refuses red with `VERIFY_RED` naming `verify`; a premature suggestion
costs one refused command, never a wrong transition.

## 4. Proposal and oracle lifecycle

The propose skill uses the packaged, pinned OpenSpec runtime and Crucible's
custom schema to create the change.  It authors every pre-approval artifact,
including project-defined schema extensions, plus real oracle test files.

The agent chooses test locations and binding targets by inspecting the
repository's existing conventions.  Core does not prescribe a file.  The
configured adapter validates the result:

- each normative requirement has at least one oracle;
- every oracle references an existing requirement;
- every binding uses a configured runner and valid target grammar;
- `resolve` reports the target as collected and grounds it to a contained test
  file;
- the exact grounded test file enters the approval hash scope;
- new behavior or bug reproduction is proven red on the approved baseline when
  the change type requires it.

`resolve` returns only `found` with an exact `targetFile`, or `missing`.
`candidateFile` and CLI-authorized test paths are not part of the protocol.
Missing, ambiguous, outside-root, unsupported, or uncollected targets are red;
the agent edits the proposal/test and validates again.

`tasks.md` remains post-approval.  It is the implementation work breakdown, not
human-reviewed intent.

*Issue #88 amendment (the writing guide):* the propose skill, the managed
`AGENTS.md` block, and the `propose` scaffold (`guide`) name the installed
`.crucible/context/propose.md`.  It holds the shared rules plus one example for the
configured adapter: JUnit for `java-junit`, a neutral one otherwise.  When the
build breaks while `propose` resolves targets, the hint suggests an empty
placeholder for code that does not exist yet.  Rationale: the guide was installed
but nothing mentioned it, and a test for a new class cannot compile without one.

## 5. Human approval and sealing

From a terminal outside the agent session, the human runs:

```text
crucible approve <change>
```

Approve revalidates the resolved schema, renders the complete review surface,
shows declarative oracles beside grounded test code, and requires explicit
confirmation.  Decline writes nothing.

The seal covers:

- every schema-declared pre-approval artifact;
- every file under the change that the schema marks as approved intent;
- every bound oracle test file;
- pinned adapter/harness inputs that directly affect oracle judgment.

The schema, not a fixed filename list, determines custom artifact membership.
Any hash mismatch voids approval.  The agent cannot create or refresh a seal.

*P4R-14C amendment:* the review surface shows no tier, and an interactive
approval renders it once, through the pager, before the prompts; after the
prompts `approve` prints only the sealed or declined line (`--yes`, which
pages nothing, prints the surface once).  Rationale: the walkthrough's second
full copy after `y` (U15) buried the confirmation.

## 6. Implement and deterministic verify

The implement skill calls a CLI preflight.  Implementation is refused unless
the approval is present, valid, and current.  The agent writes `tasks.md`,
implementation code, and freely mutable ordinary unit/integration tests in the
same active session.

`crucible verify` is code, not an agent.  Locally and in CI it runs the
applicable deterministic set:

- current approved oracle targets;
- all prior archived regression oracle targets;
- configured unit/integration suites;
- build, typecheck, lint, and other declared deterministic suites;
- schema, traceability, approval-hash, adapter-pin, and oracle-immutability
  checks;
- concrete size and protected-path policies once ratified for the reset (none
  is active in `verify` as of P4R-14C; see §12).

Oracle `skip`, missing targets, malformed tool output, missing prerequisites,
or uncertain parsing are red.  Same-session agent review may produce useful
observations but is never completion evidence.

*P4R-14C amendment (red first):* after writing `tasks.md` and before editing
implementation code, the implement skill, following the implement preflight's
instruction, runs `verify` once and reports the current-change oracle as red.
If a current-change oracle already passes before any code change, the agent
reports it to the human and stops, because the oracle may not pin the new
behavior and an amendment may be needed.  A change with no current-change
oracle (a refactor) skips this step.  Rationale: the walkthrough's "red before
the code change" evidence must not depend on the operator asking for it (U10).
It is steering only (invariant 10): the CLI neither records nor requires the
red run, and bugfix red-on-base stays the CLI-judged rule.

*P4R-14C amendment (diff base):* `verify`, `archive`, and `ci verify` compute
no diff for feature or refactor changes.  The only consumer of a diff base is
the bugfix red-on-base run.  Its base is CI's exact base commit B, or
`--diff-base <ref>` locally, else the merge-base of `HEAD` and `origin/HEAD`.
If that cannot be computed the command fails closed (exit 3) with a hint naming
`git remote set-head origin --auto` and `--diff-base <ref>`.  There is no
upstream or default-branch guessing.  Rationale: the base selects the code a
reproduction must fail on, so a guessed base could silently change that
evidence; and `init` usually runs before a remote exists, so it cannot set
`origin/HEAD`.  `git push -u` and `gh repo create --push` never create it (U8).

*P4R-14C amendment (labels):* each command labels its own validation report
(`propose <change>: …`, never `verify <change>: …`).  Rationale: a proposal
reported as a passing `verify` read as green before any code existed (U16).

*Issue #73 amendment (archived tests stay locked):* `verify` compares every
archived change's approved test files with the hashes in its archived
`approval.yaml`, and a changed or missing file fails the `regression` check.

- Approvals are read from B in CI and files from H; a PR that changes or removes
  an archived `approval.yaml` is red, because after merge it would be the trusted
  record for the next PR.
- Only test files are compared.  The change's own documents moved with the
  archive, and the two `.crucible` lock files follow framework maintenance.
- When several approvals cover a file, the newest approval time (the last
  amendment's, if any) wins.  The change being verified takes part with its own
  valid approval, so a deliberate edit needs a new approval that covers the file;
  `approve` names the older change whose test it replaces.
- A missing or unreadable archived approval is red, never a skip.  An archive
  entry with neither `oracles.md` nor `approval.yaml` is a plain OpenSpec archive
  that bound no test.

Rationale: without this, a later change could break an old promise, edit its test
to match, and be green locally and in CI.

*Issue #80 amendment (say why):* a finding may carry two optional fields,
`reason` (the test's message, or the end of a failing suite's output) and
`location` (where the adapter says it failed).  They are printed below the
finding, cut to 40 lines and 8,000 characters with a note, and stripped of
terminal control codes; a suite's output is captured only to show its end when
it fails.  Nothing decides on this text: the verdict still comes from test
statuses and exit codes alone.  Rationale: the implement loop acts on the
failure message, so dropping it forced a second, manual test run.

The words `verify` and `ai-review` are never interchangeable:

- `verify` is deterministic, credential-free, and required for merge;
- `ai-review` requires an LLM and follows its independent mode.

## 7. Amendment

Ordinary implementation defects require only a code/test fix and another
verify.  `amend` is reserved for changing approved intent, design promises,
oracle scenarios, or bound oracle tests.

The amend skill lets the active agent revise the affected artifacts and tests,
then the CLI validates the complete dependent set.  A human must separately
run `crucible approve --amend <change>` to inspect the delta and append a new
seal generation.  Until then implementation is blocked.  No amendment
checkpoint or agent-authored approval exists.

Override, escalation automation, tier ceremony, and ratchet issue automation
are parked until the ordinary lifecycle is qualified.

## 8. Schema-complete archive

Archive occurs on the feature branch before its PR is opened.  The active
change therefore never lands on the target branch as an intermediate state.

`crucible archive <change>` must:

1. revalidate the current schema, bindings, seal, and final deterministic
   verification evidence;
2. sync spec deltas into canonical `openspec/specs/`;
3. move the complete change directory, byte-for-byte, to OpenSpec's dated
   archive location;
4. preserve `.openspec.yaml`, proposal, design, `oracles.md`, `tasks.md`,
   `approval.yaml`, amendment history, and every custom extension artifact;
5. retain unknown extra files in the directory without silently granting them
   trusted status;
6. leave bound oracle code in the real project test suite so it joins permanent
   regression execution;
7. fail without a partial move if any validation, sync, or filesystem step
   fails.

Because the feature PR introduces the already-archived change, there is no
ordinary archive-only PR, blocked-archive recovery lane, or post-merge archive
registration protocol.

*P4R-14C amendment:* after archive, `status <change>` reports `archived`, names
the archive directory, and suggests no further Crucible step (§3), and
`propose <change>` refuses the archived name and asks for a new one.
Rationale: reporting `absent` and suggesting `propose` (U13) invited a second
change under a name the archive already holds.

*Issue #77 amendment:* a bugfix or refactor with no spec delta has nothing to
sync, so archive skips OpenSpec's strict delta validation, which always wants a
new requirement, and moves the directory with OpenSpec's own `--skip-specs`.
Every Crucible check in step 1 still runs, and the move is still undone on any
failure.  A feature, or any change that carries a spec delta, is validated and
synced as before.

## 9. Distribution and adapters

Retain project-local, immutable distribution:

- the consumer records an exact released version or full source commit;
- a project-local launcher resolves only that pin and never an ambient CLI;
- Crucible packages its compatible OpenSpec runtime;
- Node runtime imports resolve to built JavaScript, not workspace TypeScript;
- installed adapter manifests and executables are version/content-hash pinned;
- `doctor` detects drift and offers explicit repairs.

*P4R-08 implementation contract:* `.crucible/framework.lock.json` v2 pins
`@crucible/core` by an exact release and a full package SHA-256. `init` copies
that built, self-contained release to `.crucible/framework/` and writes the
only launcher at `.crucible/bin/crucible`; the launcher verifies the lock,
manifest, and complete package bytes before invoking Node on its built
JavaScript entrypoint. The release embeds the tested OpenSpec runtime, so no
consumer `package.json`, `npx`, ambient `crucible`, or ambient `openspec` can
affect propose/archive. Packaging rejects source-only workspace output and
produces deterministic bytes; `doctor` reports framework drift but never
silently replaces the judge. Rationale: the project-local package makes the
ordinary Java consumer lifecycle independent of ambient Node tooling while
keeping framework upgrades outside ordinary initialization.

*P4R-13 amendment:* a generic project with no first-party build file first
pins a certified adapter with `crucible adapter add`; `init` then configures
that single explicit pin and requires the human to state `--unit-command`
(no convention exists to guess). The packaged OpenSpec runtime resolves
`import.meta.url` and its own version inside the release, never beside the
consumer, and every OpenSpec child runs with telemetry disabled so the judge is
offline and its JSON output uncorrupted. Rationale: the first real-Git generic
consumer could not initialize or archive from packaged bytes without them.

*P4R-14 amendment:* `init`'s next step and the managed `AGENTS.md` block name
only the generated skills and the project-local launcher form
(`.crucible/bin/crucible <verb> <change>`, including `archive`) and state that
approval happens in a separate terminal. Rationale: the Spring consumer
walkthrough otherwise starts from an ambient `crucible` that does not exist and
a `propose` intent argument the command does not accept. The same rule holds for every
CLI hint and `status` next-action, and a non-zero adapter exit's hint points at
the adapter's reported cause (often a project build failure) rather than
presuming the judge is broken; the failure remains fail-closed.

*Issue #86 amendment (the project's wrapper):* the java-junit adapter drives the
build with `./mvnw` or `./gradlew` from the project root when it exists, else with
the installed `mvn` or `gradle`, and uses that one command for finding tests,
running them, and reading the project model.  A wrapper without execute
permission fails closed with the `chmod` to run.  `init` writes the matching unit
command into a new `crucible.yaml` and never rewrites an existing one; `doctor`
shows the command.  Rationale: the wrapper pins the build-tool version, so an
installed one could judge a different build than the project's own.  A wrapper from
H gives a PR no new power: H's build file already runs code in the same process.

*Issue #85 amendment (projects split into modules):* the adapter takes the list of
modules, with their test sources, test classes, classpath and report directory,
from the evaluated Maven or Gradle model.  A target belongs to the module that
compiled it and has its source; `targetFile` stays relative to the project root.
`run` clears old reports in every module, builds only the modules that hold a
target and what they depend on, and lets a failing test in one module not hide
another's result.  A build failure is `error` for the targets it stopped.  The
same `Class#method` in two modules fails closed and names both, so existing
approvals keep their meaning without a new target format.  Several separate
builds in one repository remain out of scope.

Framework core never imports a test framework.  Adapters remain separate JSON
executables.  The P4 Maven/Gradle dependency-backed discovery fix may be ported
only through the java-junit task's focused conformance, failure, no-test-
execution, and reproducible-package coverage.

## 10. Trusted CI and target-branch law

Every PR is judged by accepted target-branch trust inputs, even when the PR does
not edit them.  For base commit `B` and candidate `H`:

```text
trusted from B:
  enforcement config
  framework/verifier pin
  adapter pins
  historical oracle/harness inputs
  AI-review policy and rubric when applicable

evaluated from H:
  product implementation
  ordinary tests
  proposed approved change and new oracle tests
  proposed trust-file edits as untrusted candidate data
```

A candidate edit to policy or the verifier cannot affect its own evaluation;
after independent merge it affects later PRs.

The preferred GitHub design is an organization/enterprise ruleset-required
workflow stored in a separately trusted workflow repository and run on the
ordinary restricted `pull_request` event.  It checks out exact base and
candidate commits separately, reads trust inputs from base, uses the exact base
pin, executes candidate code without secrets or write permission, and emits the
required `verify` check.  Merge queues additionally require `merge_group`.

This logical contract is ratified; implementation is gated on a focused threat
model and executable proof.  `pull_request_target` is not the default because
GitHub warns against executing untrusted PR code in its privileged context.
Phase 4R must also choose an honest offering for repositories without required-
workflow support: a GitHub App, or a clearly labeled advisory repository-local
workflow.  `doctor --ci` must report the actual protection grade.

P4R-10's exact identities, attacker model, input-origin table, and transport
evidence are maintained in
[`p4r-10-target-owned-ci.md`](p4r-10-target-owned-ci.md).

## 11. Optional AI review

AI review is a separate check and has three strict modes:

- `off`: no model call or AI-review check;
- `advisory`: run only when credentials are configured; findings never block;
- `required`: missing credentials, transport failure, malformed verdict, or a
  blocking valid finding is red.

The default must not require an API key.  Deterministic `verify` is identical in
all three modes.  A required reviewer is independent of the implementing
session and its output is schema-validated; agent prose is not a verdict.

The bounded CI transport, isolation rules, and delivery evidence are specified
in [P4R-11 independent AI review](p4r-11-independent-ai-review.md). Rationale:
keep model transport outside the deterministic CLI and reuse P4R-10's boundary.

## 12. Parked policy

The reset MVP does not vary authoring, approval, checks, or merge routing by a
computed tier.  Concrete policies such as size caps or protected trust paths
may be enforced directly when required by an acceptance test.  Existing tier,
override, trajectory, mutation, routing, and ratchet designs are historical
inputs, not active Phase 4R contracts.  They may return only after the thin
lifecycle is qualified and a separate design proves their user value.

*P4R-14C decision (U17, 2026-12-10):* the reset lifecycle computes no tier,
routing, diff cap, or trajectory stamp.

- `verify`, `archive`'s verify re-run, and `ci verify` assemble no diff facts,
  report no tier or routing, add no `LOCAL_VERIFY_NOT_RUN` advisory, and write
  no tier snapshot.
- `approve` computes and shows no tier.
- `init` writes only the `crucible.yaml` keys the reset enforces (`adapters`
  and `suites`; `ai_review` stays an optional key the human adds).
- The enforcement loader still accepts the legacy `risk`, `tiers`,
  `trajectory`, and `audit` blocks, strictly validated, so existing consumers
  and target-branch configs keep loading.  No reset command reads them.

Rationale: this section and the charter already park these designs.  Their live
remnants enforced nothing the reset promises.  They produced the U8 exit 3 and
the U9 noise.  Removing them makes U8 disappear for feature and refactor
changes, so diff-base discovery does not need to get cleverer.  The charter
still allows a repository-level size cap.  It returns only through its own task
with acceptance tests, and it takes its base from CI's exact B or an explicit
ref (§6), never a guess.  The parked `override.yaml` bypass found live in
`verify` by the same review (U22) is removed separately by P4R-14D.

## 13. Framework maintenance

Updating Crucible changes the judge and is not a product feature.  A dedicated
maintenance command stages only the immutable framework pin and deterministic
managed bytes, shows the exact diff, requires explicit human confirmation, and
refuses to mix product, test, OpenSpec change, or enforcement-policy edits.

The old accepted verifier may report what it can, but Crucible does not invent
product oracles or claim that a new judge authorized itself.  The selected
trusted-workflow/App deployment supplies the external root of trust.  No legacy
bootstrap classifier or consumer-specific root transaction is part of Phase
4R.

The managed set, local transaction, and CI human gate are specified in
[P4R-12 framework maintenance](p4r-12-framework-maintenance.md). Rationale: the
old judge proves the transition is exactly a packaged release and nothing else,
while the human holding the trusted root decides to adopt it.

## 14. Delivery law

- Every task reads the sections named in its `Reads:` field and restates them
  before implementation.
- Acceptance tests are committed red before production code.
- A unit suite or template-string assertion is not consumer evidence.
- Required consumer tests are named, discovered, and non-skipped; missing or
  skipped evidence is red.
- Each green step is a small commit.
- Phase 5 cannot start until P4R-14 records both executable consumer flows and
  the manual UX walkthrough as green.
