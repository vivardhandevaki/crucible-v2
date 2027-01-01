# Release blockers

A Crucible release is not cut unless every command below exits 0 on the exact
release candidate. Each is executable consumer evidence, not a unit suite.
`scripts/release-blockers.mjs` fails if any named test is missing, skipped,
todo, or the file collects zero tests — missing evidence is red (Phase 4R §14).

| Blocker | Exact command | Evidence |
| --- | --- | --- |
| P4R-13 generic consumer lifecycle | `npm run test:release-blockers` | `core/test/p4r-13-generic-consumer.test.ts` |
| P4R-14 Spring Boot/JUnit consumer lifecycle | `npm run test:release-blockers` | `core/test/p4r-14-spring-consumer.test.ts` |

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

## P4R-14 Spring Boot/JUnit consumer lifecycle

The same single-branch lifecycle and process discipline as P4R-13, on a
disposable real-Git copy of `fixtures/spring-hello-world` (Spring Boot 3.4 /
Maven / JDK 17). It requires `java` and `mvn` on PATH; framework CI provisions
Temurin 17 and the Maven cache. The isolated `HOME` carries only a Maven
`settings.xml` that reuses the host's local artifact repository (override with
`CRUCIBLE_MAVEN_REPO`); no other user configuration leaks in.

1. `init --yes` discovers `pom.xml`, selects the first-party `java-junit`
   adapter, pins the release's packaged adapter bytes, and defaults the unit
   command to `mvn test`; init's next step and the managed `AGENTS.md` block
   name only project-local launcher commands. The project adds a `decisions`
   schema extension.
2. Feature branch: `propose` scaffold → author artifacts, custom artifact, and a
   dependency-backed `@SpringBootTest` JUnit oracle → `propose` validates.
3. Human `approve`; `implement` preflight; `verify` is **red** because the
   adapter executed the oracle against the unimplemented service
   (`<target>=fail`); implement service + ordinary JUnit test; `verify` green
   (suites, oracles, approval, traceability); `archive` moves the complete
   change byte-for-byte.
4. PR-shaped `ci verify` from exact base B judges exact candidate H green.
5. Merge; a second change (`greet-by-name`) is red on base, green after
   implementation, and goes red on the **regression** check when the first
   change's archived Spring oracle is broken, also when its approved test file is
   edited to match (locally, and in PR verify with the archived `approval.yaml`
   rewritten too); archive; PR verify green.

Independently red and attributable: missing approval; a `@Disabled` oracle
(executed `skip`, plus the broken seal); a Java compile error (exit 3,
`ADAPTER_TRANSPORT` naming `mvn test-compile` and the source file, no report);
an ordinary JUnit failure (`suites` only); `mvn` absent from PATH (fails closed,
names the tool); and in PR verify, sealed-oracle drift, a missing archive, and a
candidate that weakens its unit command and swaps adapter bytes while broken
(exact B's config and pinned adapter still judge it red).
