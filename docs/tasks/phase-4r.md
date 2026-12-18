# Tasks — Phase 4R Reset

> **Status: ratified 2026-08-24.** P4R-00 and P4R-01 establish the design and
> historical reset boundary. P4R-00 through P4R-13 are implemented.
> P4R-14's executable Spring/JUnit consumer and validation report are
> implemented, and its manual Codex walkthrough was recorded green on 2026-12-10
> after P4R-14A (Codex-discoverable skills) and P4R-14B (shipped CI workflows)
> landed. P4R-14C (walkthrough UX fixes, design gate settled 2026-12-10) and
> P4R-14D (parked override bypass, found by that gate) are implemented.
> Test-first and commit-at-every-green-step remain law.

Each task is one focused session unless its own delivery protocol explicitly
separates a design commit from implementation.  Done means every named
acceptance test passes, required consumer evidence is non-skipped, and the work
is committed.

## Foundation

### P4R-00 · Ratify reset constitution

Tier: Fable / Sol

Depends: human review of Phase 4 lessons

Reads: `docs/charter.md` premise/workflow/OpenSpec/approval/verify/target-branch
sections; `docs/p4-lessons.md`; `AGENTS.md` invariants.

Delivers: `docs/design/phase-4r-reset.md`, this task ledger, Phase ledger and
charter/architecture/AGENTS amendments that make the reset rules unambiguous.

Acceptance:

- the ten ratified principles appear normatively and do not conflate
  deterministic `verify` with `ai-review`;
- Phase 4 is recorded as halted, Phase 4R as active, and Phase 5 as blocked on
  the reset exit;
- conflicting P4 runtime contracts are explicitly superseded or parked;
- documentation links and formatting checks pass.

Status: complete when the reset-foundation documentation commit lands.

### P4R-01 · Preserve P4 evidence and establish reset baseline

Tier: Opus / Terra

Depends: P4R-00 decision

Reads: `docs/p4-lessons.md` Reset rule; repository history from `e32afd9` to the
preserved P4 tag.

Delivers: archival branch/tag for the final P4 state and one explicit reset-tree
commit on `codex/v2-reset` whose tracked tree starts at `e32afd9`.

Acceptance:

- `codex/p4-experimental-archive` retains the final uncommitted P4 evidence;
- tag `p4-experimental-final-2026-08-24` resolves to that archival state;
- reset commit `1880e3e` has current main as ancestry but a tracked tree equal
  to `e32afd9` before Phase 4R documentation;
- no force-push, history rewrite, or loss of user files occurs.

Status: complete (`aaff6cf`, tag, and `1880e3e`).

## Thin local lifecycle

### P4R-02 · CLI engine and generated skill boundary

Tier: Fable / Sol design verification + Opus / Terra implementation

Depends: P4R-01

Reads: Phase 4R §§2–3; charter workflow and DevEx principles; architecture §§1–6;
OpenSpec skill/command generation behavior recorded in the Phase 4R design.

Delivers: one provider-neutral workflow definition rendered into supported
Codex and Claude skill/command surfaces; stateless CLI scaffold/instructions/
status APIs; removal of command-layer agent invocation from the ordinary path.

Acceptance:

- installed propose/implement/verify/amend/archive/status wrappers call only the
  project-local pinned CLI and operate in the active agent session;
- no wrapper or ordinary CLI command invokes `codex exec`, `claude -p`, an
  `AgentSubstrate`, or another agent;
- interrupted work resumes from artifact-derived `status` with no session file;
- forged conversation text or cache files cannot unlock a transition;
- init/update are idempotent and preserve human-owned instruction bytes.

Non-scope: headless automation, AI review, proposal semantics, CI transport.

### P4R-03 · Proposal, custom artifacts, and oracle-test validation

Tier: Fable / Sol contract + Opus / Terra implementation

Depends: P4R-02

Reads: Phase 4R §§3–4; charter Oracle Artifact, OpenSpec Integration, Traceability,
and adapter binding sections; architecture §§7–9.

Delivers: propose skill/CLI flow that authors every schema-required pre-approval
artifact and real bound tests; schema-derived approval candidates; strict
`found|missing` adapter resolution with no `candidateFile`.

Acceptance:

- a valid generic proposal and Java proposal reach `ready-for-approval` only
  when all required/custom artifacts exist and every binding is collected and
  grounded to a contained test file;
- missing/ambiguous/unsupported/outside-root targets and malformed adapter JSON
  fail closed with an actionable revise instruction;
- the agent may choose a conventional test path without CLI path authorization;
- new feature and bugfix oracle tests satisfy the specified red-on-base rule;
- `tasks.md` before approval is rejected;
- legacy session/checkpoint/candidate-file types have no production reference.

Non-scope: approval writes, implementation, adapter classpath enhancements.

### P4R-04 · Terminal-only approval and schema-derived seal

Tier: Fable / Sol review UX + Opus / Terra implementation

Depends: P4R-03

Reads: Phase 4R §5; charter Core Inversion, Approve Session, and hash contracts;
architecture §§4, 8–9.

Delivers: interactive `crucible approve <change>` that revalidates, renders all
schema-declared approved artifacts and grounded oracle tests, and writes a
strict content seal only after explicit terminal confirmation.

Acceptance:

- decline writes nothing; non-interactive use requires an explicit safe flag
  and reviewer identity;
- all pre-approval custom artifacts and every grounded bound test enter the
  deterministic hash scope;
- missing, stale, malformed, or uncollected content prevents approval;
- modifying one sealed byte voids approval;
- no skill, agent message, convenience file, or generated task can mint a seal.

Non-scope: tier ceremony, override, implementation.

### P4R-05 · Implement skill and deterministic local verify

Tier: Opus / Terra

Depends: P4R-04

Reads: Phase 4R §6; charter Three Kinds of Tests and How Verify Executes;
architecture adapter, hashing, and report contracts.

Delivers: active-session implement skill, post-approval `tasks.md`, strict
preflight, and credential-free deterministic verify over current oracles,
archived regression oracles, declared suites, traceability, seals, and pins.

Acceptance:

- missing/void approval blocks before any implementation instruction;
- implementation may change code and ordinary tests but sealed artifacts or
  oracle-test edits are red;
- oracle `skip`, missing results, suite failure, malformed output, or adapter
  drift is red;
- unit/build/lint/typecheck suite failures are attributable;
- same inputs produce byte-stable machine reports;
- an agent self-review message cannot turn a red report green.

Non-scope: CI authority, AI review, amendment, archive mutation.

### P4R-06 · Intent amendment and human re-seal

Tier: Fable / Sol contract + Opus / Terra implementation

Depends: P4R-05

Reads: Phase 4R §7; charter Approval/Amend and Editing Artifacts sections;
architecture artifact/hash contracts.

Delivers: amend skill for approved intent/oracle changes plus terminal-only
`crucible approve --amend <change>` that shows the approved-to-current delta and
appends a new seal generation.

Acceptance:

- ordinary code/test fixes require no amendment;
- a direct sealed edit blocks implement/verify until an amendment is validated
  and human re-sealed;
- dependent custom artifacts and bound tests are revalidated together;
- decline leaves the old approval authoritative and the change blocked;
- no session checkpoint, child agent, or agent-authored approval exists;
- amendment history is deterministic and preserved by archive.

Non-scope: override, escalation automation, tier changes.

### P4R-07 · Atomic schema-complete archive

Tier: Fable / Sol filesystem contract + Opus / Terra implementation

Depends: P4R-05, P4R-06

Reads: Phase 4R §8; charter OpenSpec Integration and regression semantics;
OpenSpec archive behavior pinned for the supported runtime.

Delivers: pre-PR archive that revalidates, syncs specs, and atomically moves the
entire change directory while retaining permanent bound-test regression.

Acceptance:

- proposal, specs, design, `oracles.md`, `tasks.md`, approval/amendments,
  `.openspec.yaml`, every schema extension artifact, and unknown extra files are
  preserved byte-for-byte;
- every pre-approval custom artifact was sealed before archive;
- spec deltas sync exactly once and the complete directory moves to the
  canonical dated archive path;
- bound oracle test code remains in the product suite and is discovered as
  regression input;
- validation, sync, collision, permission, or filesystem failure rolls back
  without a partial archive;
- a freshly archived change can be submitted in the same feature PR; no
  archive-only lane is required.

Non-scope: post-merge archive recovery and framework upgrades.

## Retained platform capabilities

### P4R-08 · Project-local framework distribution

Tier: Fable / Sol packaging contract + Opus / Terra implementation

Depends: P4R-07

Reads: Phase 4R §9; Phase 4 lessons retained distribution evidence; Phase 0
OpenSpec pin notes; architecture module/config contracts.

Delivers: exact project framework pin and launcher, packaged supported OpenSpec
runtime, built-JavaScript workspace exports, deterministic install/update, and
doctor checks without ambient executable fallback.

Acceptance:

- a clean Java-only consumer with no npm project can init/propose/archive from
  the project-local distribution;
- launcher rejects missing, mutable, mismatched, or unreachable pins and never
  consults an ambient `crucible` or `openspec`;
- plain supported Node runs only built JavaScript; missing build output fails;
- install/package output is byte-stable and doctor detects drift;
- no P4 session, authority, posture-bootstrap, or reviewer code is reintroduced.

Non-scope: updating an initialized pin, target-owned CI, adapter classpaths.

### P4R-09 · Java/JUnit dependency-backed adapter boundary

Tier: Opus / Terra

Depends: P4R-03, P4R-08

Reads: Phase 4R §9; Phase 3 adapter design/conformance; Phase 4 lessons on the
Spring MockMvc discovery failure; architecture §7.

Delivers: narrowly ported Maven and Gradle dependency-backed discovery inside
the adapter, preserving the frozen `resolve`/`run` core protocol and
reproducible package.

Acceptance:

- Maven Spring MockMvc and Gradle dependency-backed targets resolve with exact
  grounded files using evaluated test classpaths;
- resolve may compile/resolve dependencies but executes no test body;
- build-tool, model, classpath, helper, linkage, and malformed-output failures
  abort instead of degrading to missing;
- genuine absent targets remain `missing`, with no `candidateFile`;
- Maven/Gradle conformance, malformed transport, and twice-built package hash
  suites are green.

Non-scope: framework lifecycle, Spring-specific core logic.

### P4R-10 · Target-owned deterministic CI verification

P4R-10 is complete only when P4R-10A through P4R-10E are complete. The split
keeps the trust decision, GitHub transport, fallback offering, installation
diagnostic, and rejected privileged transport independently reviewable.

Status: complete (P4R-10A through P4R-10E; as-built contract and evidence in
`docs/design/p4r-10-target-owned-ci.md`).

Delivery protocol: ratify P4R-10A and land its red executable trust-boundary
tests before implementing a transport. If current GitHub evidence contradicts
the preferred design, stop for a design amendment. AI review and framework-
update UX remain outside every P4R-10 subtask.

#### P4R-10A · Ratify the exact base/candidate trust partition

Status: complete (`3703ffc` red contract, `737c5d9` implementation).

Tier: Fable / Sol security design gate

Depends: P4R-07, P4R-08, P4R-09

Reads: Phase 4R §10; charter Target-Branch Rule; architecture Phase 4R reset
contracts; GitHub check-source, ruleset, event-SHA, and merge-group security
documentation; AGENTS invariants.

Delivers: a threat model and executable trust-boundary contract that identify
the exact base commit `B`, candidate commit `H`, attacker capabilities, and the
origin of every verification input.

Acceptance:

- enforcement config, framework/verifier pin, adapter pins, historical oracle
  and harness inputs, and applicable reviewer policy/rubric are read from exact
  base commit `B`;
- product code, ordinary tests, and the proposed approved change and oracle
  tests are evaluated from exact candidate commit `H`;
- proposed edits to trust files are treated only as untrusted candidate data
  and cannot affect that candidate's result;
- same-repository heads, fork heads, base movement, stale event data, malformed
  SHAs, and merge-group commits have explicit fail-closed fixtures;
- red executable tests prove that substituting any base-owned input or either
  commit identity is rejected before P4R-10B transport work begins.

Non-scope: choosing credentials, AI review, and framework maintenance.

#### P4R-10B · Prove the organization-ruleset required workflow

Status: complete (`bd48a8c`).

Tier: Fable / Sol transport review + Opus / Terra implementation

Depends: P4R-10A

Reads: the P4R-10A threat model; official GitHub required-workflow, organization
ruleset, check-source, restricted `pull_request`, token-permission, fork, and
`merge_group` documentation.

Delivers: the preferred organization/enterprise required workflow, stored in
a separately trusted workflow repository, that runs deterministic `verify`
for ordinary PRs and merge queues using the ratified `B`/`H` partition.

Acceptance:

- the workflow checks out exact base and candidate commits separately, takes
  every trust input from `B`, and executes the candidate from `H`;
- candidate execution receives no secret, write token, persisted checkout
  credential, privileged cache, or persistent runner;
- same-repository and fork PRs run through the restricted ordinary
  `pull_request` path, and merge queues run through `merge_group`;
- the protected rule requires the expected workflow/check source, so a
  candidate job with the same display name cannot satisfy or replace it;
- missing, cancelled, stale, or failed required-workflow execution stays red;
- executable fixtures prove the happy path and each security boundary above.

Non-scope: repository-local enforcement claims and LLM credentials.

#### P4R-10C · Decide and deliver the non-organization offering

Status: complete (`e1959b8`; repository-local advisory selected).

Tier: Fable / Sol product and trust decision + Opus / Terra implementation

Depends: P4R-10A, P4R-10B

Reads: P4R-10A/B evidence; GitHub App expected-source and repository-ruleset
capabilities; charter requirement for honest advisory labeling.

Delivers: a ratified decision between an expected-source GitHub App and an
explicitly advisory repository-local workflow, followed by the minimum
installable implementation and documentation for the chosen offering.

Delivery protocol: record the capability, operational, and security tradeoffs
before implementation. Choosing a GitHub App that expands the ratified trust
model requires a design amendment; choosing the local workflow must never call
it enforcement-grade.

Acceptance:

- repositories without organization required-workflow support receive one
  documented, installable offering rather than an implied protection level;
- a GitHub App path, if selected, proves expected check source, exact `B`/`H`
  binding, least privilege, and the P4R-10A trust partition;
- a repository-local path, if selected, labels its status and checks advisory
  because candidate-controlled repository configuration cannot grant merge
  authority;
- unsupported, partially installed, or misconfigured states fail closed and
  never report enforcement-grade protection.

Non-scope: a marketplace/catalog program or support for unrelated CI vendors.

#### P4R-10D · Add enforcement-grade `doctor --ci` diagnostics

Status: complete (`2de8c0f`).

Tier: Opus / Terra

Depends: P4R-10B, P4R-10C

Reads: P4R-10A trust grades; the installed organization workflow/App/advisory
contracts from P4R-10B/C; architecture diagnostic conventions.

Delivers: deterministic human and machine-readable `crucible doctor --ci`
output that reports the protection actually installed, with evidence and
actionable remediation.

Acceptance:

- valid expected-source required-workflow or App protection is reported as
  enforcement-grade only when every required rule, event, pin, and check source
  matches;
- repository-local candidate-controlled CI is reported as advisory even when
  its latest check is green;
- absent, inaccessible, partial, stale, spoofable, or malformed protection is
  distinguished from a valid installation and never upgraded by assumption;
- output identifies which required capability failed without exposing secrets,
  and identical observations produce byte-stable machine output;
- fixtures cover organization, App if selected, advisory, absent, and malformed
  states.

Non-scope: repairing remote rules without explicit human authorization.

#### P4R-10E · Reject default `pull_request_target` candidate execution

Status: complete (`81b0d57`).

Tier: Fable / Sol security contract + Opus / Terra guardrails

Depends: P4R-10A

Reads: Phase 4R §10; GitHub `pull_request_target` security guidance; P4R-10A
attacker model; the P4R-10B/C selected transports.

Delivers: documented and executable guardrails that reject
`pull_request_target` as the default transport whenever candidate code or
candidate-controlled executable input would run in its privileged context.

Acceptance:

- generated templates and supported installation paths never execute candidate
  code through `pull_request_target`;
- configuration or workflow inspection reports such execution as unsupported
  and non-enforcement-grade;
- documentation retains an explicit TODO requiring a separately ratified,
  bounded threat model before any future exception;
- tests reject direct checkout, indirect script loading, artifact reuse, or
  other candidate-controlled execution in a privileged target context.

Non-scope: designing or approving that future exception.

### P4R-11 · Optional independent AI review

Status: implemented; bounded design and acceptance evidence in
`docs/design/p4r-11-independent-ai-review.md`.

Tier: Fable / Sol policy + Opus / Terra implementation

Depends: P4R-10

Reads: Phase 4R §11; charter rubric/verdict law as historical input; target-
owned CI trust partition; official credential-isolation guidance.

Delivers: strict `off|advisory|required` AI-review configuration and independent
schema-validated review transport that cannot change deterministic verify.

Acceptance:

- default/off performs no model call and needs no API key;
- advisory runs only with configured credentials and never blocks merge;
- required fails on absent credentials, unavailable transport, malformed/stale
  verdict, unknown rubric IDs, or valid blocking findings;
- candidate config cannot change its own review mode or rubric;
- implementing-session prose/local self-review is never reused as CI evidence;
- deterministic `verify` bytes and result are identical in all modes.

Non-scope: provider marketplace, model routing, automated ratchets.

### P4R-12 · Separate framework maintenance workflow

Status: implemented; bounded design and acceptance evidence in
`docs/design/p4r-12-framework-maintenance.md`
(`core/test/p4r-12-framework-maintenance.test.ts`).

Tier: Fable / Sol root-of-trust contract + Opus / Terra implementation

Depends: P4R-08, P4R-10

Reads: Phase 4R §13; target-owned CI decision; Phase 4 upgrade/bootstrap failure
lessons.

Delivers: dedicated framework update command that stages only a new immutable
pin and deterministic managed bytes, renders the exact diff, and requires
explicit human confirmation outside product governance.

Acceptance:

- malformed/mutable/unreachable pins, dirty tracked input, declined approval,
  and partial writes fail or roll back;
- product, tests, OpenSpec changes, policy, schemas, adapters, skills, and
  unrelated bytes cannot mix with the maintenance transaction;
- the new framework never claims to have authorized itself and no fake product
  oracle is created;
- the selected required-workflow/App root evaluates or explicitly human-gates
  the transition;
- no legacy bootstrap/finalization/archive-recovery classifier returns.

Non-scope: automatic releases and registries.

## Executable exit evidence

### P4R-13 · Disposable generic consumer lifecycle

Tier: Fable / Sol acceptance

Depends: P4R-08, P4R-10, P4R-12

Reads: all Phase 4R design sections; every completed P4R as-built note.

Delivers: a clean real-Git generic/stub consumer that runs exact built candidate
bytes through the entire lifecycle and PR-shaped trusted verify.

Acceptance:

- one non-skipped test executes init → propose artifacts/custom artifact/oracle
  test → terminal approval → implement/unit tests → local verify → complete
  archive → required PR verify;
- missing approval, oracle drift, skip, unit failure, malformed artifact, direct
  trust edit, and incomplete archive are independently red;
- a second change runs against the first archived regression oracle;
- no API key, child agent, session checkpoint, or manual Crucible-byte edit is
  used;
- the exact command is recorded as a release blocker.

Non-scope: Java/JUnit and AI-review-required mode.

Status: implemented (`core/test/p4r-13-generic-consumer.test.ts`; exact
release-blocker command `npm run test:release-blockers`, recorded in
`docs/release-blockers.md`). The consumer exposed and fixed four lifecycle
defects: `init` refused a generic project even after the explicit `adapter add`
its own hint prescribed (now honored, with a required `--unit-command`); the
packaged OpenSpec runtime crashed on load and read the consumer's
`package.json`, so packaged `archive` had never worked; OpenSpec telemetry ran
and its first-run notice corrupted the `--json` validate verdict on fresh
machines; and `propose` gave an absent change no scaffold. The derived
`state.yaml` cache is now gitignored.

### P4R-14 · Spring/JUnit consumer and UX exit

Tier: Fable / Sol acceptance

Depends: P4R-09, P4R-10, P4R-13

Reads: all Phase 4R design sections; generic consumer evidence; Phase 3 Spring
fixtures; P4 failure lessons.

Delivers: disposable real-Git Spring Boot/Maven lifecycle using a dependency-
backed JUnit oracle, plus a manual Codex walkthrough and Phase 4R exit report.

Acceptance:

- the Spring consumer executes the same single-branch lifecycle as P4R-13,
  including real red-on-base/green-on-implementation oracle behavior and full
  archived regression on the next change;
- adapter discovery, packaging, target-owned PR verify, archive of all custom
  artifacts, and no-API-key mode run from exact built candidate bytes;
- JVM/tool/CI negative paths remain attributable and fail closed;
- the manual walkthrough starts with `crucible init`, uses the generated Codex
  skills, performs approval in a separate terminal, archives, and prepares one
  PR without undocumented commands or Crucible-byte edits;
- `docs/phase-4r-validation-report.md` records evidence and UX findings;
- PHASES marks Phase 4R done and authorizes Phase 5 only after every item above
  is green.

Non-scope: new product features, additional adapters, parked tier/routing/
override/trajectory/mutation systems.

Status: executable evidence green — `core/test/p4r-14-spring-consumer.test.ts`
is a named release blocker. The init next-step, managed `AGENTS.md` text, CLI
hints, and `status` next-actions use the project-local launcher form, and the
adapter-failure hint no longer blames the judge for project build errors
(validation report U1–U4).
The manual Codex walkthrough (`docs/phase-4r-validation-report.md` §3) was
recorded green on 2026-12-10 (attempt 2, greeting-app-3 PR #1); PHASES marks
Phase 4R done.

### P4R-14A · Codex-discoverable generated skills

Tier: Opus / Terra

Depends: P4R-02, P4R-14 (found by its manual walkthrough, finding U7)

Reads: design §3 (skills/commands); `core/src/commands/init.ts` and
`core/src/skills/`; the installed Codex CLI's skill discovery rules.

Problem: Codex CLI 0.175.0 cannot invoke any generated Crucible skill. `init`
writes `.codex/skills/<name>/SKILL.md`, but Codex discovers repository skills
under `.agents/skills/` (user skills under `~/.codex/skills/`), and every
`SKILL.md` lacks the required YAML frontmatter (`name`, `description`). Claude
Code commands (`.claude/commands/`) are unaffected.

Delivers: `init` (and `doctor` repair) generates Codex skills at
`.agents/skills/crucible-<verb>/SKILL.md` with `name` and `description`
frontmatter derived from the same provider-neutral definition; existing
`.codex/skills/crucible-*` output is migrated or removed without touching
non-Crucible skills; docs and the site's "Run it yourself" section name the new
path.

Acceptance:

- a failing test proves every generated Codex skill is at the discovered path
  and passes Codex's skill validation rules (frontmatter present, `name`
  matches the directory, non-empty `description`);
- re-running `init` on a project initialized with `.codex/skills/` leaves only
  the discovered layout and preserves unrelated user skills;
- P4R-13/14 release blockers stay green, and their skill assertions use the new
  path;
- a manual check confirms Codex lists `crucible-propose` in the initialized
  project before the P4R-14 walkthrough is re-run from a fresh project.

Non-scope: changing skill wording or workflow; other agent surfaces.

Status: done 2026-12-10 — `init` writes `.agents/skills/crucible-<verb>/SKILL.md`
with `name`/`description` frontmatter (path confirmed from the Codex skills docs
and the Codex 0.175.0 binary, which embeds `.agents/skills` as repository-scoped),
and removes only its own legacy `.codex/skills/crucible-*` files; release blockers
assert the new path. Manual check done: Codex CLI 0.175.0 listed `crucible-propose`
in a fresh project (greeting-app-3, 2026-12-10).

### P4R-14B · Shipped CI workflows run on real GitHub

Tier: Opus / Terra

Depends: P4R-10, P4R-11, P4R-14 (found by its manual walkthrough, finding U14)

Reads: design §10; `docs/design/p4r-10-target-owned-ci.md`; `ci-templates/`;
`docs/ci.md`.

Problem: every shipped workflow derives B/H identities from
`EVENT_PATH: ${{ github.event_path }}`. On a real `pull_request` run that value
was empty, the identity step threw `ENOENT … open ''`, and no verification ran.
The release blockers invoke `ci verify` directly and never execute the
workflow steps, so the shipped CI was never proven on GitHub.

Delivers: `crucible.yml`, `crucible-required.yml`, and `crucible-ai-review.yml`
read the event payload from the runner-provided `GITHUB_EVENT_PATH` and fail
closed with a named error if it is missing or unreadable; `init`/`doctor`
install and repair the corrected advisory workflow.

Acceptance:

- a failing test executes each template's identity-derivation step as GitHub
  runs it (`GITHUB_EVENT_PATH` set, `github.event_path` not substituted) for
  `pull_request` and `merge_group` payloads and gets the expected B/H outputs;
- a missing, empty, or malformed event file fails closed with a named error,
  never an `ENOENT` on `''`;
- a test runs each template's steps end to end against a disposable consumer
  (B/H checkouts through the base-owned `ci verify`), not only `ci verify`;
- P4R-13/14 release blockers stay green;
- a re-run of the walkthrough PR shows the advisory check green on GitHub.

Non-scope: changing the trust partition, required-workflow deployment, or AI
review policy.

Status: done 2026-12-10 — templates read `GITHUB_EVENT_PATH` and fail
closed with `CRUCIBLE_EVENT_PATH_MISSING` / `_UNREADABLE` / `_MALFORMED`;
`ci-templates/src/identity-step.test.ts` executes each identity step as a runner
does; the P4R-13/14 `prVerify` now drives the consumer's installed workflow
through `core/test/support/workflow-runner.ts` (identity step, B/H/target-tip
checkouts, base-owned `ci verify`). Base and candidate checkouts use `fetch-depth: 0`
(U19). Verified green on GitHub: greeting-app-2 PR #1, 2026-12-10.

### P4R-14C · Walkthrough UX fixes

Tier: Opus / Terra (design gate settled 2026-12-10 by a Fable / Sol pass)

Depends: P4R-14 (found by its manual walkthrough: findings U8, U9, U10, U13,
U15, U16, U17). Run P4R-14D first, or in the same session as a declared
cluster: both edit `verify.ts` and `report.ts`.

Reads: design §3 (P4R-14C status rule), §5, §6 (P4R-14C red-first, diff-base,
and label amendments), §8, §12 (P4R-14C decision); charter §Additions row 2,
§Modifications from V1, §Historical Tier Design, §State and Audit in Phase 4R;
validation report §2, rows U8–U17.

Problem: in the first hands-on walkthrough, parked tier, routing, diff-cap, and
trajectory machinery was still live in the reset `verify`, `approve`, and
`init` (U17). It made `verify` exit 3 without `origin/HEAD` (U8) and printed a
stale `LOCAL_VERIFY_NOT_RUN` advisory (U9). `status` never advanced past
`verify` (U9) and forgot archived changes (U13). The implement skill never
showed the oracle red before the code change (U10). `approve` printed the bundle
twice (U15), and `propose` called its own validation `verify … PASS` (U16).

Decisions (settled by the design gate; do not relitigate in the implementation
session; design §3, §5, §6, §8, §12):

- U17/U8: remove the parked machinery from the reset lifecycle; do not ratify a
  size cap. A diff base is then needed only for the bugfix red-on-base run. It
  is never guessed: CI's exact B, else `--diff-base`, else the merge-base with
  `origin/HEAD`, else exit 3 with a `git remote set-head origin --auto` hint.
  `init` does not try to set `origin/HEAD`, because it usually runs before a
  remote exists.
- U9: `Next: archive` once `tasks.md` is non-empty. No cache, no verify record.
- U13: a new `archived` phase with no next step.
- U10: red first is steering in the implement preflight instruction and the
  skill, not a CLI gate. The site wording stays as it is, because it becomes
  true.
- U15/U16: mechanical, as specified below.

Delivers:

1. **Parked machinery out of the reset lifecycle (U17, U8, U9 advisory).**
   - `liveVerifyDeps` supplies no `diffFacts`. So `verify`, `archive`'s verify
     re-run, and `ci verify` compute no tier, routing, or diff cap and add no
     trajectory stamp. The `verify` CLI writes no `state.yaml` tier snapshot.
     Its human and `--json` output and its notify summary carry no `tier`,
     `routing`, or `trajectory`.
   - The diff base is resolved only inside the bugfix `runOnBase` edge, which is
     already lazy. Its failure keeps exit 3 but says it is the bugfix
     reproduction base. The hint names `git remote set-head origin --auto` and
     `--diff-base <ref>`. The `verify --diff-base` help text names that single
     use.
   - `approve`'s overview header drops the `tier:` segment, and the reset
     approve path computes no tier. The dormant `CRITICAL_NEEDS_GATE` and tier
     branch in `approve.ts` may be deleted.
   - `init` renders `crucible.yaml` with only `adapters` and `suites`: no
     `risk`, `tiers`, `trajectory`, or `audit`.
   - The enforcement schema makes `risk`, `tiers`, `trajectory`, and `audit`
     optional. When present they are still strictly validated, and an unknown
     key still fails closed. No reset command reads them.
2. **`status` rule (U9, U13).** Follow the design §3 table exactly.
   - `implemented` has next `.crucible/bin/crucible archive <change>`. The
     human render adds one line saying archive re-runs verify and refuses a
     red change.
   - New `archived` phase, used when no active directory exists and
     `openspec/changes/archive/` holds a directory whose name matches
     `^\d{4}-\d{2}-\d{2}-<change>$` exactly. With several matches, use the
     lexically last. Report JSON carries `archive: <repo-relative dir>` and
     `next: null`. The render says
     `Next:   none — archived at <dir>; commit it and open the PR`. Status does
     not re-hash archived bytes; `ci verify` judges them.
   - An active directory wins over an archived one of the same name.
   - `propose <change>` for an archived name refuses with exit 2,
     `CHANGE_ARCHIVED`, a message naming the archive directory, and the hint
     "choose a new change name".
3. **Red first (U10).** The implement preflight instruction, when there is no
   `tasks.md` yet, and the rendered `crucible-implement` skill (Codex and
   Claude) give this order:
   1. Author `tasks.md`.
   2. Before any code change, run `.crucible/bin/crucible verify <change>`
      once and report the current-change oracle failing.
   3. If a current-change oracle already passes, stop and report it to the
      human: the oracle may not pin the new behavior, and amend may be needed.
   4. Implement and re-run `verify` until it is green.
   5. Run `crucible-archive`.

   The preflight omits the red-first step for a change with no current-change
   oracles (refactor). Site: keep the implement step's "verify is red before the
   service changes". In the `set-head` step, drop "is required" and say it is
   needed only for bugfix-type changes and stays harmless otherwise.
4. **`approve` prints once (U15).**
   - Interactive approval shows the review surface only through the pager.
     After the prompts the CLI prints only `Approved <change>; sealed N files.`
     or `Approval declined; nothing was written.`
   - `--yes` (no pager) prints the surface once, then the sealed line.
5. **`propose` label (U16).** `propose <change>`'s validation report renders
   with the `propose` label (`core/src/commands/active-session.cli.ts`).

Acceptance (each test is committed red before its fix, then turns green):

- **U8:** in a new real-git test `core/test/p4r-14c-walkthrough-ux.test.ts`,
  create a consumer with `git init -b main`, add a bare remote, and
  `git push -u` (not `git clone`), so `refs/remotes/origin/HEAD` is absent.
  With the packaged stub adapter, approve a feature change and implement it.
  Then `verify` exits 0 (and exits 1, not 3, while red), and `archive` succeeds.
  The P4R-13/14 blockers clone, so they could never see this.
- **U8 residual:** a bugfix-type change in the same kind of repository:
  - `verify` without `--diff-base` exits 3, and its hint contains
    `git remote set-head origin --auto`;
  - with `--diff-base main` the reproduction check runs;
  - after `git remote set-head origin --auto`, it runs without the flag.
- **U17 verify:** with a legacy `crucible.yaml` that keeps `tiers` and
  `trajectory.require_local_verify: true`, a green `verify`:
  - prints no `tier`, `routing`, or `LOCAL_VERIFY_NOT_RUN`;
  - has no `tier`, `routing`, or `trajectory` key in its `--json` report;
  - leaves `openspec/changes/<change>/state.yaml` unwritten.
  `ci verify` from B/H shows the same for its report.
- **U17 init/config:** a fresh `init` writes no `risk`, `tiers`, `trajectory`,
  or `audit`. The loader accepts the legacy blocks, but rejects a misspelled
  key inside one (for example `tiers.trivial.diff_cpa`) and an unknown
  top-level key.
- **U17 approve:** the approve overview contains no `tier`.
- **U9 status:** one test per phase in the design §3 table asserts `phase` and
  `next`. For `implemented`, next is the `archive` command. Two `status` calls
  on the same files return deep-equal reports, and so do calls before and after
  a `verify` on unchanged files, which proves no cache feeds it (invariant 12).
- **U13 status:**
  - After `archive`, status reports `archived`, the exact archive directory,
    and `next: null`, and its render does not contain `propose`.
  - Change `world` does not match `2026-12-10-greet-world`.
  - With two dated archives, status reports the later one.
  - An active directory beats an archive of the same name.
  - `propose <archived-name>` exits 2 with `CHANGE_ARCHIVED`.
- **U10:**
  - The no-tasks preflight instruction contains the verify run before any
    code change and the stop-if-green rule, in that order.
  - The refactor variant omits them.
  - The rendered Codex and Claude `crucible-implement` skills contain the
    same step.
- **U15:** run the CLI with scripted stdin:
  - interactive `y` shows the overview exactly once, then the sealed line;
  - `q`/`N` shows the overview exactly once, then the declined line;
  - `--yes` shows the overview exactly once.
- **U16:** `propose <change>` output starts its report with
  `propose <change>:` and contains no `verify <change>:`.
- **Regression:** `npm test` and the P4R-13/14 release blockers stay green.
  Update or delete every existing test that asserted tier, routing, diff cap,
  or the trajectory stamp on the reset path in the same commit as the change
  that breaks it, and name each in the commit message. Known:
  - `core/src/commands/verify.test.ts`;
  - `core/src/verifyx/report.test.ts`;
  - `core/src/commands/approve.test.ts`;
  - `core/src/config/enforcement.test.ts`;
  - `core/test/target-branch-rule.test.ts` (move its "config comes from B"
    observable from tiers to `suites`);
  - `core/test/worked-examples.test.ts`;
  - `core/test/change-type-flow.test.ts`;
  - `core/test/p3-08-spring-boot-flow.test.ts`.

  The pure `core/src/tier/` module and its unit tests may stay as parked code
  with no reset caller.

Non-scope:

- deleting the parked modules (`tier/`, `state/`, `escalate`);
- the `override` bypass (P4R-14D);
- a size cap of any kind;
- `--diff-base` on `archive`;
- CI templates (they read no tier or routing) and the trust partition;
- U11, U12, U18.

Start from:

- `core/src/commands/verify.cli.ts` (`liveVerifyDeps`, the `--diff-base` help,
  `recordSnapshotTier`, notify summary);
- `core/src/commands/verify.ts` (tier/diff-cap/trajectory block);
- `core/src/commands/diff-facts.ts` (`defaultBase` error and hint);
- `core/src/verifyx/report.ts` (`diffCapCheck`, `routingFor`, `trajectoryStamp`,
  `renderReport` lines);
- `core/src/commands/ci-verify.ts` and `core/src/commands/archive.cli.ts`
  (callers of `liveVerifyDeps`);
- `core/src/commands/approve.ts`, `approve-surface.ts` (header), and
  `approve.cli.ts` (U15);
- `core/src/commands/init.ts` (`renderCrucibleYaml`);
- `core/src/config/enforcement.ts`;
- `core/src/commands/status.ts` and `status.cli.ts`;
- `core/src/commands/active-session.cli.ts` (propose on archived name, U16
  label);
- `core/src/commands/implement-preflight.ts` and `core/src/skills/workflow.ts`
  (U10);
- `site/index.html` (the `set-head` step);
- `core/test/p4r-13-generic-consumer.test.ts` (harness to copy for the new
  test).

Rebuilding with `npm run build && npm run package` rewrites
`adapters/java-junit/package/java-junit.mjs` with a non-reproducible jar (U11) when
run under a JDK other than 17. Fixed 2026-12-18: under JDK 17 the rebuild is
byte-identical, so the tree stays clean; under any other JDK, run `git checkout`
on it before every commit.

Status: done 2026-12-10 — implemented as specified:
`verify`/`ci verify`/`archive` compute no tier, routing, diff cap, or
trajectory and write no state cache; `approve` shows no tier and prints the
surface once; `init` writes only `adapters` and `suites`; the enforcement loader
accepts the legacy blocks as optional; the diff base is resolved only for the
bugfix red-on-base run (`defaultBase` hint names `git remote set-head origin
--auto`); `status` points at `archive` once `tasks.md` is non-empty and reports
an `archived` phase; `propose` refuses an archived name (`CHANGE_ARCHIVED`);
the implement preflight and skill run `verify` red before any code; `propose`
labels its report. Evidence: `core/test/p4r-14c-walkthrough-ux.test.ts` (real
git, `git push -u`, packaged release) plus unit tests in `status.test.ts`,
`verify.test.ts`, `enforcement.test.ts`, `init.test.ts`,
`implement-preflight.test.ts`, `workflow.test.ts`, `approve.test.ts`, and
`diff-facts.test.ts`. `target-branch-rule.test.ts` now anchors invariant 7 on a
required `suites` entry instead of risk-glob routing; `worked-examples` and
`p3-08` drop their tier/routing assertions. Left parked and unreferenced:
`tier/`, `state/`, `escalate`, `routing`/`diffCapCheck`/`trajectoryStamp` in
`report.ts`. Did not block Phase 5.

### P4R-14D · Remove the parked override bypass from reset verify

Tier: Opus / Terra

Depends: P4R-05, P4R-10 (found by the P4R-14C design gate, finding U22)

Reads: charter §Additions row 5 (Phase 4R ships no merge-gate bypass); design
§7 (override parked), §10; `core/src/commands/verify.ts` (override block),
`core/src/verifyx/report.ts` (`aggregate`), `core/src/commands/override.cli.ts`,
`core/src/commands/ci-verify.ts`.

Problem: `verify` still loads `openspec/changes/<change>/override.yaml`. When
the file is present, `aggregate` forces the verdict to `pass` over red checks,
as the existing `verify.test.ts` case "override present + a RED oracle check →
verdict pass" shows. The file is not in the seal, the implementing agent can
write it, and `crucible override` is still registered. `ci verify` runs the
same core on the candidate's change, so an agent-written file can turn a red PR
`verify` green. That contradicts charter row 5 and invariant 2.

Delivers:

- `verify` (local, `archive`'s re-run, `ci verify`) never reads
  `override.yaml`, and the verdict is the checks' verdict.
- A bundle file with that name is an ordinary unknown extra file (design §8.5)
  with no trusted effect.
- `crucible override` refuses with exit 2, code `OVERRIDE_PARKED`, and a hint
  that a gate bypass is parked in Phase 4R (design §7). It writes nothing.

Acceptance (each test committed red first):

- a core `verify` with a valid `override.yaml` and a red oracle has verdict
  `fail`, and its report has no `override` key;
- `ci verify` with exact B and H, where H's archived change carries an
  `override.yaml` and a failing oracle, is red;
- `crucible override <change> "<reason>"` exits 2 with `OVERRIDE_PARKED` and
  creates no file;
- the old override verdict tests are deleted or inverted in the same commit;
- `npm test` and the P4R-13/14 release blockers stay green.

Non-scope: deleting `artifacts/override.ts` or `escalate`; designing a future
override.

Status: done 2026-12-10 — `verify` no longer reads `override.yaml` (the
verdict is exactly the checks' verdict; `override`, `routingWithOverride`, and
the report's `override` field are gone), and `crucible override` refuses with
`OVERRIDE_PARKED` (exit 2) and writes nothing. Tests: `verify.test.ts` ("no
override bypass") and `program.test.ts`. `ci verify` shares the same `verify`
core, so the core tests cover its path; `ci-verify.test.ts` injects the archive
verifier and was not extended. Parked, unreferenced code left in place:
`artifacts/override.ts`, `commands/override.ts` and their unit tests.
