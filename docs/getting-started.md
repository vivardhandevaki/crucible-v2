# Getting started with Crucible

Crucible is a framework where **you approve intent artifacts** (a proposal, specs and
executable oracles) and **deterministic machinery verifies** that the code honors them.
The agent writes the artifacts and the code; the CLI decides every transition.

This page takes you from a release of Crucible to your first approved, verified change.
Everything here is checked against the real CLI by `core/test/getting-started-doc.test.ts`.

## 1. What you need

| Need | Why |
| --- | --- |
| Node 22 | runs the Crucible release |
| Git, with a commit on `main` and an upstream remote | changes live on branches; CI judges a PR against its base |
| An agent: Codex or Claude Code | writes the artifacts and the code through the generated skills |
| For Java/JUnit projects: JDK 17+ and Maven (or Gradle) | the `java-junit` adapter drives your build tool; a project with its own `mvnw` or `gradlew` needs no installed one |

Crucible never authenticates or launches your agent. Open it yourself in the project.

## 2. Get a release

A project installs Crucible **from a release**, and there is deliberately **no ambient
`crucible` command** on your `PATH`: the version a project runs is pinned in the repository,
not whatever happens to be installed. So the very first command is run through the release
file by path. In a checkout of the Crucible repository:

```bash
npm ci
npm run build && npm run package
```

That produces the release at `core/package/crucible.mjs` (with the adapters and assets
beside it). Keep this checkout; you use it once per project, for `init`.

## 3. Initialize your project (once)

In the project you want to govern, which must already be a Git repository:

```bash
node <crucible-repo>/core/package/crucible.mjs init
```

`init` is interactive: it detects your build tool and offers the matching adapter and unit
command (for a Maven project, `java-junit` and `./mvnw test`, or `mvn test` without a
wrapper). A project split into modules works the same way, from its root. For a
non-interactive run, accept the detected defaults with `--yes`, or name the unit command
yourself:

```bash
node <crucible-repo>/core/package/crucible.mjs init --yes --unit-command "mvn test"
```

It copies the release into the project and pins it. It writes, among others:

- `.crucible/` — the pinned framework, adapter and launcher (`.crucible/bin/crucible`)
- `crucible.yaml` — your enforcement config (adapters and declared suites)
- `openspec/schemas/` — the artifact schemas for features, bugfixes and refactors
- `.agents/skills/` and `.claude/commands/` — the `crucible-*` skills for Codex and Claude Code
- `.github/workflows/crucible.yml` — the CI check
- `AGENTS.md` and `CLAUDE.md` — the agent rules

Commit all of it and push `main`. From now on the project runs **only** its own pinned copy:

```bash
.crucible/bin/crucible status my-change
```

`init` is idempotent: re-running it shows a diff and asks before overwriting
anything, and it never rewrites an existing `crucible.yaml`.

### One optional step: the base for bugfixes

Only a **bugfix** change needs a base commit (it proves the new test is red there). Crucible
uses the base CI supplies, else `--diff-base <ref>`, else the merge-base with `origin/HEAD`,
and never guesses. If your repository was created without `origin/HEAD` (for example with
`git push -u` on a new repository), set it once:

```bash
git remote set-head origin --auto
```

Feature and refactor changes need none of this.

## 4. Your first change

Create a feature branch, then work with your agent in the project. The agent runs the skills;
you review and approve.

1. **Propose.** Ask the agent to use `crucible-propose` for a change name such as
   `greet-world`, describing the intent. It authors the proposal, specs, design and
   oracles, then validates them through `.crucible/bin/crucible propose greet-world`.
   For a bug fix or a clean-up, the agent starts the change with `--type bugfix` or
   `--type refactor`, which ask for fewer documents.
2. **Approve — you, in a separate terminal.** Read the artifacts, then seal them:

   ```bash
   .crucible/bin/crucible approve greet-world --approved-by you@example.com
   ```

   The agent cannot approve for you and never edits `approval.yaml`. You see the review
   surface once, then confirm.
3. **Implement.** Ask the agent for `crucible-implement`. It runs `verify` **before** writing
   any code and reports the new oracle failing (red). If it is already green, it stops and
   tells you: the oracle may not pin the new behavior and an amendment may be needed.
4. **Verify.** The agent codes until it is green:

   ```bash
   .crucible/bin/crucible verify greet-world
   ```

5. **Archive.** Ask for `crucible-archive`. The change moves to
   `openspec/changes/archive/<YYYY-MM-DD>-greet-world` and its oracles become permanent
   regression checks. The date is the **UTC** calendar date, not your local one, so it can
   differ from yours near midnight.
6. **Open a PR.** Commit, push, and open one pull request. The installed CI check judges it
   from the target branch's rules.

At any point `status` tells you where a change stands and the one command to run next:

```bash
.crucible/bin/crucible status greet-world
```

## 5. If something goes wrong

- **`verify` exits 3 about a diff base** — set it with `git remote set-head origin --auto`,
  or pass `--diff-base <ref>`. (Only bugfixes need one.)
- **`approve` says the bundle is stale** — an upstream artifact was edited after a downstream
  one was generated. Re-run `propose` to regenerate coherently, then approve again.
- **`override`** — there is no merge-gate bypass; the command always refuses.
- **Java builds look slow** — each `verify` runs Maven for resolve, the oracle run and your
  unit suite. That is the current cost of judging from fresh build output.
- **Something else** — run `.crucible/bin/crucible doctor` to check the installed setup
  against the shipped sources.

Deeper reading: [`charter.md`](charter.md) (the founding contract) and
[`design/phase-4r-reset.md`](design/phase-4r-reset.md) (the current lifecycle).
