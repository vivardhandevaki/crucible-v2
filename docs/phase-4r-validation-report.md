# Phase 4R validation report (P4R-14)

**Status: executable evidence GREEN; manual Codex walkthrough PENDING.**
Phase 4R does not exit, and Phase 5 stays blocked, until §3 is performed by a
human operator and recorded green (design `phase-4r-reset.md` §1, §14).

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
| U5 | Each JVM `verify` re-runs Maven for resolve, oracle run, and the unit suite (~10–15 s per Spring verify). | Recorded; acceptable for the reset, a candidate for later optimization. |
| U6 | No documented way for a human to run the very first `crucible init` from a release (no ambient CLI by design). | The walkthrough below documents the release entrypoint; a user-facing install doc is a follow-up. |
| U7 | Manual walkthrough: Codex CLI 0.175.0 could not invoke `crucible-propose`. Generated skills are written to `.codex/skills/` (Codex discovers repository skills in `.agents/skills/`) and lack the required `name`/`description` frontmatter. Claude Code commands load. | Open — task **P4R-14A**; blocks the Codex walkthrough. |
| U8 | Manual walkthrough (Claude Code): `verify` exited 3 because `git merge-base HEAD origin/HEAD` failed. A repository created with `gh repo create --source . --push` or `git push -u` has no `origin/HEAD` (only `git clone` sets it). The `--diff-base <ref>` hint works, and `git remote set-head origin --auto` fixes it permanently. | Open — task **P4R-14C**: fall back to the upstream or default branch, or have `init` check and set `origin/HEAD`; at minimum mention `git remote set-head origin --auto` in the hint. |
| U9 | Manual walkthrough: after a green `verify`, it still warns `LOCAL_VERIFY_NOT_RUN` (from the parked trajectory check, which reads a local-verify record the reset `verify` never writes), and `status` still reports `Next: verify` because green verify leaves no artifact evidence. | Open — task **P4R-14C**: drop or gate the parked trajectory warning; make `status` advance to `archive` after a green verify without trusting a cache (invariant 1). |
| U10 | Manual walkthrough: the implement skill ran `verify` only after changing code, so the operator never saw the sealed oracle red before implementation, though the site's walkthrough says to expect it. | Open — task **P4R-14C**: have the implement skill run `verify` once before editing code, or reword the site step as an optional check. |
| U11 | Rebuilding `adapters/java-junit/package/java-junit.mjs` on a different local JDK (17.0.21) produced a different embedded resolve-helper jar (SHA-256 changed) than the committed bytes, so the adapter package may not be byte-reproducible across JDK builds. The committed bytes were restored. | Open — follow-up: pin the build JDK or normalize the jar (timestamps, ordering) and add a cross-JDK reproducibility check before release. |
| U12 | The legacy `approve` staleness path (`BUNDLE_STALE`) still suggests `--confirm-consistency`, which the reset `approve` CLI no longer accepts. It is reachable only through the legacy generation ledger. | Open — follow-up: remove the stale suggestion or the legacy path. |
| U13 | Manual walkthrough: after `archive`, `crucible status greet-world` reports phase `absent` and suggests `propose`, as if the change never existed. | Open — task **P4R-14C**: when an archived change of that name exists, `status` reports it as archived, names the archive directory, and suggests no further step for it. |
| U14 | Manual walkthrough: on the first real GitHub PR (greeting-app #1), the installed **Crucible Advisory** workflow failed in its first step before any verification: `EVENT_PATH: ${{ github.event_path }}` evaluated empty, so reading the event file threw `ENOENT … open ''`. The same pattern is in `ci-templates/crucible.yml`, `crucible-required.yml`, and `crucible-ai-review.yml`. Release blockers call `ci verify` directly and never execute the workflow steps, so this was not caught. | Open — task **P4R-14B**; blocks the walkthrough's PR-verify check. |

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

| Check | Result |
| --- | --- |
| Started with `crucible init`; no undocumented command used | pending |
| Generated Codex skills drove propose/implement/verify/archive | pending |
| Approval performed only in a separate terminal | pending |
| No Crucible-byte edits | pending |
| One branch, one archived change, one PR, verify green | pending |
| Felt like OpenSpec plus one explicit approval gate | pending |
| Operator, date, Codex version, notes | pending |

## 4. Exit decision

Phase 4R exit requires every P4R-14 acceptance item green. Items in §1 are
green; §3 is pending. **PHASES keeps Phase 4R active and Phase 5 blocked** until
§3 is recorded green, at which point PHASES marks Phase 4R done.
