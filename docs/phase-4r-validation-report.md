# Phase 4R validation report (P4R-14)

**Status: executable evidence GREEN; manual Codex walkthrough GREEN (attempt 2, 2026-12-10).**
Phase 4R exit criteria are met (design `phase-4r-reset.md` §1, §14).

## 1. Executable consumer evidence

Both consumer flows are named release blockers (`docs/release-blockers.md`) and
run with `npm run test:release-blockers`, which builds and packages the exact
candidate and fails on any missing, skipped, todo, or zero-test file.

| Flow | Evidence | Judge | Result |
| --- | --- | --- | --- |
| Generic consumer (P4R-13) | `core/test/p4r-13-generic-consumer.test.ts` | certified stub adapter via `adapter add` | green |
| Spring Boot/Maven/JUnit consumer (P4R-14) | `core/test/p4r-14-spring-consumer.test.ts` | packaged first-party `java-junit`, discovered by `init` | green |

P4R-14 acceptance mapping:

| Acceptance item | Where it is proven |
| --- | --- |
| Same single-branch lifecycle as P4R-13 | lifecycle test: init → propose → approve → implement → verify → archive → PR verify, then a second change |
| Real red-on-base / green-on-implementation oracle | `verify` after approval reports `<target>=fail` from Surefire execution of a `@SpringBootTest` oracle; green after the service is implemented; same for the second change |
| Full archived regression on the next change | second change's `regression` check executes the first change's archived Spring oracle and turns red (`ORC-greeting-001`) when that behavior breaks |
| Adapter discovery and packaging from exact bytes | `init` selects `java-junit` from `pom.xml`; the adapter pin's hash equals the release's packaged adapter; framework lock equals the packaged release; the installed framework bytes are re-hashed at the end |
| Target-owned PR verify | `ci verify` from exact base B against exact candidate H (separate checkouts) for both changes |
| Archive of all custom artifacts | project `decisions` schema extension is archived byte-for-byte with every schema artifact and the approval |
| No-API-key mode | the child environment is built from nothing; no `OPENAI_API_KEY`/`ANTHROPIC_API_KEY`; poisoned `crucible`, `openspec`, `npx`, `codex`, `claude` shims are never invoked |
| JVM/tool/CI negatives attributable and fail-closed | `@Disabled` oracle → `oracles` fail with `=skip`; compile error → exit 3 `ADAPTER_TRANSPORT` naming `mvn test-compile` and the file; ordinary JUnit failure → `suites` only; `mvn` absent → non-zero, names `mvn`; PR oracle drift, missing archive (`CI_CHANGE_MISSING`), and candidate trust edits (unit command + adapter bytes) → red under exact B's judge |

The Spring flow uses Spring Boot 3.4.2 on JDK 17 / Maven 3. The lifecycle test
takes roughly four minutes locally; the whole file roughly six.

## 2. UX findings

| # | Finding | Disposition |
| --- | --- | --- |
| U1 | `init` ended with `` Next: `crucible propose <change> "<intent>"` ``: no ambient `crucible` exists after init, and `propose` takes no intent argument. | **Fixed in P4R-14.** init now points to the `crucible-propose` skill and `.crucible/bin/crucible propose <change>`. |
| U2 | The managed `AGENTS.md` block in consumers listed bare `crucible …` commands, the stale `"<intent>"` form, no `archive`, and did not say approval happens in a separate terminal. | **Fixed in P4R-14.** It now lists the launcher form for status/propose/approve/implement/verify/archive and states the separate-terminal approval rule. |
| U3 | Many CLI hints and `status` next-actions said bare `` `crucible <verb>` `` (≈100 runtime strings in 32 files), and several still advertised removed `propose <change> "<intent>"` / `--revise` / `amend <change> "<fix>"` forms. | **Fixed in P4R-14.** Every runtime hint and `status` next-action names `.crucible/bin/crucible <verb> <change>` with only accepted arguments; `core/src/cli/launcher-hints.test.ts` guards it. First-contact `crucible init` / `crucible adapter …` and three report/issue headings stay bare by design. |
| U4 | A product compile error surfaced as `ADAPTER_TRANSPORT` with a hint blaming the adapter binary and pin. | **Fixed in P4R-14.** The hint now sends the reader to the adapter's reported cause (fix a project build/compile failure in the project, otherwise check the adapter binary and pin) and still states the judge failed closed. Exit code and fail-closed behavior are unchanged. |
| U5 | Each JVM `verify` re-runs Maven for resolve, oracle run, and the unit suite (~10–15 s per Spring verify). | **Partly fixed 2026-12-18.** `resolve` now answers with one Maven launch instead of four (`test-compile`, `help:effective-pom`, `dependency:build-classpath` run as a single invocation; one test counts launches). The oracle run and each declared suite stay separate launches: they are independent judgments, not redundant ones. Remaining cost is accepted. |
| U6 | No documented way for a human to run the very first `crucible init` from a release (no ambient CLI by design). | **Fixed 2026-12-18.** `docs/getting-started.md` documents the release entrypoint, the first `init`, the pinned launcher and the first change; `core/test/getting-started-doc.test.ts` checks every documented verb and flag against the real CLI, and the README links it. |
| U7 | Manual walkthrough: Codex CLI 0.175.0 could not invoke `crucible-propose`. Generated skills are written to `.codex/skills/` (Codex discovers repository skills in `.agents/skills/`) and lack the required `name`/`description` frontmatter. Claude Code commands load. | Fixed in code by **P4R-14A**: skills now at `.agents/skills/<name>/SKILL.md` with `name`/`description` frontmatter; legacy `.codex/skills/crucible-*` removed on re-run. Manual check that Codex lists `crucible-propose` still pending (human step). |
| U8 | Manual walkthrough (Claude Code): `verify` exited 3 because `git merge-base HEAD origin/HEAD` failed. A repository created with `gh repo create --source . --push` or `git push -u` has no `origin/HEAD` (only `git clone` sets it). The `--diff-base <ref>` hint works, and `git remote set-head origin --auto` fixes it permanently. | Walkthrough step includes `git remote set-head origin --auto` (site). **Design decided (P4R-14C gate, 2026-12-10; design §6, §12):** the diff-cap is removed, so feature and refactor `verify`/`archive` need no diff base. Only the bugfix red-on-base run needs one: CI's B, else `--diff-base`, else `origin/HEAD`, else exit 3 with a `set-head` hint, never a guess. **Fixed in P4R-14C (2026-12-10).** |
| U9 | Manual walkthrough: after a green `verify`, it still warns `LOCAL_VERIFY_NOT_RUN` (from the parked trajectory check, which reads a local-verify record the reset `verify` never writes), and `status` still reports `Next: verify` because green verify leaves no artifact evidence. | **Design decided (P4R-14C gate; design §3, §12):** the trajectory advisory goes with the parked machinery. `status` reports `Next: archive` once `tasks.md` is non-empty, using no cache, because `archive` re-runs `verify` and refuses red. **Fixed in P4R-14C (2026-12-10).** |
| U10 | Manual walkthrough: the implement skill ran `verify` only after changing code, so the operator never saw the sealed oracle red before implementation, though the site's walkthrough says to expect it. | **Design decided (P4R-14C gate; design §6):** the implement preflight and skill run `verify` once before any code change, report the oracle red, and stop and ask if it is already green. This is steering only; the site wording stays. **Fixed in P4R-14C (2026-12-10).** |
| U11 | Rebuilding `adapters/java-junit/package/java-junit.mjs` on a different local JDK (17.0.21) produced a different embedded resolve-helper jar (SHA-256 changed) than the committed bytes, so the adapter package may not be byte-reproducible across JDK builds. The committed bytes were restored. | **Fixed 2026-12-18.** javac emits different class files per JDK major, which cannot be normalised from Maven, so the build JDK is pinned to 17 (CI and the CI templates use 17). The helper's Maven plugins are pinned and its manifest carries no JDK or tool entries (so a Maven upgrade no longer changes the bytes). `package.mjs --check` rebuilds and compares with the committed bytes without writing (exit 1 on drift, exit 2 on another JDK major), and the package test runs it on JDK 17. The committed package was regenerated under JDK 17; `npm run build && npm run package` now leaves the tree clean. |
| U12 | The legacy `approve` staleness path (`BUNDLE_STALE`) still suggests `--confirm-consistency`, which the reset `approve` CLI no longer accepts. It is reachable only through the legacy generation ledger. | **Fixed 2026-12-18.** The `--confirm-consistency` override is removed from `approve`: a stale bundle only refuses, and the hint points at `propose` (fail-closed, nothing unreachable left). |
| U13 | Manual walkthrough: after `archive`, `crucible status greet-world` reports phase `absent` and suggests `propose`, as if the change never existed. | **Design decided (P4R-14C gate; design §3, §8):** a new `archived` phase names the archive directory with `next: null`, and `propose` refuses an archived name (`CHANGE_ARCHIVED`). **Fixed in P4R-14C (2026-12-10).** |
| U14 | Manual walkthrough: on the first real GitHub PR (greeting-app #1), the installed **Crucible Advisory** workflow failed in its first step before any verification: `EVENT_PATH: ${{ github.event_path }}` evaluated empty, so reading the event file threw `ENOENT … open ''`. The same pattern is in `ci-templates/crucible.yml`, `crucible-required.yml`, and `crucible-ai-review.yml`. Release blockers call `ci verify` directly and never execute the workflow steps, so this was not caught. | Fixed in code by **P4R-14B** (templates read `GITHUB_EVENT_PATH`; release blockers now execute the installed workflow's steps). The first re-run then exposed a second GitHub-only failure (U19): `fetch-depth: 1` checkouts made `git diff B...HEAD` fail with `DIFF_UNCOMPUTABLE`; base and candidate checkouts now use `fetch-depth: 0`, and the test runner honors fetch depth so this stays caught. Verified on GitHub: a fresh project initialized from the fixed release (greeting-app-2 PR #1, run 48457177970) passed the Crucible Advisory check with `ci verify` verdict `pass` (2026-12-10). An in-place `framework update` of the original greeting-app correctly voided that change's approval seal (invariant 6), so the proof used a fresh project. |
| U19 | See U14: the shipped workflows' shallow (`fetch-depth: 1`) B/H checkouts cannot compute the merge-base diff `verify` needs. | Fixed by P4R-14B (`fetch-depth: 0` for base and candidate). |
| U20 | `doctor` run from a packaged framework crashes with `ENOENT … greeting-app/assets/rubric.default.yaml` (`review/rubric.ts` resolves assets only for the source tree; `init` handles the packaged layout). | Fixed — `review/rubric.ts` probes both asset layouts (as `init` does); regression `core/test/u20-packaged-doctor.test.ts` runs packaged `doctor`. |
| U21 | Manual walkthrough (fresh project): every hint that teaches a human to run `crucible approve` (status `Next:`, propose's ready message, amend/implement/archive preflight hints, the managed agent block) omitted the required `--approved-by`, so the pasted command failed. | Fixed — every hint now names `--approved-by <your-email>`; `approve-hints.test.ts` sweeps source so none can regress. |
| U15 | Manual walkthrough: `approve` prints the complete review bundle twice — once through the pager before the prompts, and again after `y` (`approve.cli.ts` writes `result.render` after sealing). | **Fixed in P4R-14C (2026-12-10)** (design §5): interactive approve shows the surface once, through the pager, then only the sealed or declined line; `--yes` prints it once. |
| U16 | Manual walkthrough: `propose` reports its own validation as `verify greet-world: PASS` (`renderReport`'s default label), which reads as a green verify before any code exists and compounds U10. `amend` already passes its own label. | **Fixed in P4R-14C (2026-12-10)** (design §6): `propose` renders its report with the `propose` label (`active-session.cli.ts`). |
| U17 | Manual walkthrough: parked tier, routing, diff-cap, and trajectory machinery is still live in the reset lifecycle (`approve` prints `tier: not computed`; `verify` prints `tier: standard`, `routing: auto`, runs `diff-cap`, and emits the trajectory warning; `init` writes `tiers` and `trajectory` into `crucible.yaml`). Design §12 parks these. `diff-cap` is the only local consumer of the diff base, so this is the root cause of U8 and part of U9. | **Decided 2026-12-10 (design §12, P4R-14C decision):** remove the parked tier, routing, diff-cap, and trajectory machinery from reset `verify`/`ci verify`/`archive`/`approve`/`init`, and ratify no size cap. Legacy `crucible.yaml` blocks still parse and are ignored. **Fixed in P4R-14C (2026-12-10).** |
| U18 | Manual walkthrough: the archive directory is dated by UTC (`2026-12-09-greet-world` for a run at 00:40 IST on 10 December). Deterministic, but surprising. | **Fixed 2026-12-18.** `archive --help`, the `crucible-archive` skill and the confirmation line now say the directory date is the UTC calendar date, not local time. |
| U22 | P4R-14C design gate (code reading): reset `verify` still honours a parked `override.yaml` in the change bundle. `aggregate` forces the verdict to `pass` over red checks. The file is not sealed, `crucible override` is still registered, and `ci verify` runs the same core, so an agent-written file can turn a red PR verify green. This contradicts charter §Additions row 5 (Phase 4R ships no bypass) and invariant 2. | **Fixed (P4R-14D, 2026-12-10):** `verify` never reads `override.yaml`; `crucible override` refuses with `OVERRIDE_PARKED`. |

## 3. Manual Codex walkthrough (human-performed)

A step-by-step version with copyable commands is on the project page:
[Run it yourself](../site/index.html#try).

This step cannot be executed by an automated test or by an agent reporting on
itself (invariant 2). A human operator runs it and records the result below.

**Setup**

1. In the Crucible repository: `npm ci && npm run build && npm run package`.
2. Copy `fixtures/spring-hello-world` (without `canned/`) into a fresh
   directory, `git init -b main`, commit, and add a bare upstream.

**Protocol** — use only the commands named here or by the generated skills; do
not edit anything under `.crucible/`, `crucible.yaml`, or `openspec/schemas/`.

1. `node <crucible-repo>/core/package/crucible.mjs init` (interactive; accept
   `java-junit` and `mvn test`). Commit and push `main`.
2. Create one feature branch. Open Codex in the project. Ask it to use
   `crucible-propose` for change `greet-world` (make `GreetingService.greet()`
   return `Hello, world!`, proven by a `@SpringBootTest` oracle).
3. In a **separate terminal**, review the artifacts and run
   `.crucible/bin/crucible approve greet-world --approved-by <you>` (identity is required).
4. In Codex: `crucible-implement`, then `crucible-verify` (expect red before the
   code change and green after), then `crucible-archive`.
5. Commit, push, and open one PR. Confirm PR-shaped verify is green.

**Record**

| Check | Attempt 1 (2026-12-10, Claude Code) | Attempt 2 / exit record (2026-12-10, Codex) |
| --- | --- | --- |
| Started with `crucible init`; no undocumented command used | Pass with caveat: `verify` needed `--diff-base main` / `git remote set-head origin --auto`, both from CLI hints (U8) | Pass: `init` from the packaged release, then `git remote set-head origin --auto` per the walkthrough; no `--diff-base` needed (greeting-app-3, `main` at `749814c`) |
| Generated Codex skills drove propose/implement/verify/archive | **Fail for Codex**: Codex could not discover the skills (U7); Claude Code commands drove the flow instead | Pass: Codex CLI 0.175.0 listed `crucible-propose` (operator-reported); skills are generated at `.agents/skills/` (P4R-14A) |
| Approval performed only in a separate terminal | Pass: `approve --approved-by` in the operator's terminal; the agent never attempted approval; full bundle and test code reviewed (U15) | Pass: operator confirms approval was done by hand in a separate terminal tab; `approval.yaml` records `approved_by: vivardhandevaki` |
| No Crucible-byte edits | Pass: no edits to `.crucible/`, `crucible.yaml`, or schemas; sealed oracle bytes in PR commit `bb84da0` match the approval hash (`82771bd9…`) | Pass (verified from git): no change under `.crucible/`, `crucible.yaml`, schemas, `.agents/`, `.claude/` between "Adopt Crucible" (`cc89638`) and the PR commit (`645164a`); the sealed oracle verified in CI |
| One branch, one archived change, one PR, verify green | Partial: one branch, complete archive, one PR (greeting-app #1), local verify green; the PR's advisory check failed before verifying (U14); the oracle was never seen red before implementation (U10, U16) | Pass: one branch, one archived change (`2026-12-10-greet-world`), one commit, one PR (greeting-app-3 #1); local verify green; verify seen red before the code change (operator-reported); Crucible Advisory check green, `ci verify` verdict `pass` (run 48467618843) |
| Felt like OpenSpec plus one explicit approval gate | Mostly: the gate was clear, but status/verify noise from parked machinery (U9, U13, U17) confused the flow | Yes: operator reports the flow felt smooth and intuitive; no confusing output recorded this attempt |
| Operator, date, Codex version, notes | vivardhandevaki · 2026-12-10 · Codex CLI 0.175.0 (skills not discovered) · Claude Code used for the run | vivardhandevaki · 2026-12-10 · Codex CLI 0.175.0 · Codex drove the run |

Attempt 1 was **not green**. Attempt 2 (Codex CLI 0.175.0, fresh project, after
P4R-14A and P4R-14B) is **green** on every row.

## 4. Exit decision

Phase 4R exit requires every P4R-14 acceptance item green. §1 is green and §3 was
recorded green on 2026-12-10 (attempt 2, greeting-app-3 PR #1). **PHASES marks
Phase 4R done and unblocks Phase 5.** P4R-14C (walkthrough UX fixes: U8, U9, U10, U13,
U15, U16, U17) and P4R-14D (U22, the parked override bypass) landed on 2026-12-10
after exit. U5 (partly), U6, U11, U12 and U18 were fixed on 2026-12-18. No finding above blocks exit.
