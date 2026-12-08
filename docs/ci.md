# Crucible CI protection

Crucible has two GitHub offerings. They run the same credential-free
deterministic verifier but have different trust grades.

## Organization/enterprise enforcement

For enforcement-grade protection, put the shipped
`ci-templates/crucible-required.yml` at
`.github/workflows/crucible-required.yml` in a separately trusted workflow
repository. In an active organization or enterprise branch ruleset, select
**Require workflows to pass before merging** and bind the exact source
repository, path, ref, and commit SHA. Target protected branches that merge only
through pull requests. Make the workflow repository accessible to the target
repositories.

Do not configure a same-named required status check from “any source.” The
workflow rule's source repository/path/SHA is what prevents a candidate job
with the same display name from satisfying the rule. The template covers both
`pull_request` and `merge_group`; a missing, cancelled, stale, or failed run
therefore remains blocking.

GitHub setup references:

- [Create organization rulesets](https://docs.github.com/en/organizations/managing-organization-settings/creating-rulesets-for-repositories-in-your-organization)
- [Troubleshoot required workflows](https://docs.github.com/en/enterprise-cloud@latest/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/troubleshooting-rules)
- [Rules API workflow fields](https://docs.github.com/en/rest/orgs/rules)

## Repository-local advisory feedback

`crucible init` installs `.github/workflows/crucible.yml`. This is the supported
offering when organization required workflows are unavailable. It is always
**advisory** because a candidate can edit repository-local workflow bytes. A
green check is useful feedback, not merge authority.

The workflow and job names say this explicitly. If it is missing or modified,
ordinary `crucible doctor` offers the shipped bytes as a reviewed fix.

## Diagnose the installed grade

Inspect locally provable protection:

```sh
.crucible/bin/crucible doctor --ci
.crucible/bin/crucible --json doctor --ci
```

This reports an exact local installation as `advisory`, never enforcement.

To diagnose remote ruleset evidence, collect a snapshot from GitHub's active
rules/ruleset APIs and pass it explicitly:

```sh
.crucible/bin/crucible --json doctor --ci \
  --ci-observation /path/to/github-ci-observation.json
```

The strict version-1 JSON shape is:

```json
{
  "version": 1,
  "access": "ok",
  "repository": "acme/widget",
  "target_branch": "main",
  "target_sha": "<40-hex target SHA>",
  "observed_sha": "<same freshly observed SHA>",
  "installation": {
    "kind": "required_workflow",
    "ruleset_source": "organization",
    "enforcement": "active",
    "bypass_actors": 0,
    "target_repository_id": 100,
    "source_repository_id": 200,
    "workflow_path": ".github/workflows/crucible-required.yml",
    "workflow_ref": "refs/heads/main",
    "workflow_sha": "<40-hex trusted workflow commit>",
    "workflow_content_sha256": "<sha256 of the fetched workflow bytes>",
    "events": ["merge_group", "pull_request"],
    "check_name": "Crucible deterministic verify"
  }
}
```

Unknown fields, stale SHAs, inaccessible evidence, partial rules, repository-
controlled sources, bypasses, changed workflow bytes, wrong events, and wrong
check names all fail closed. The command is diagnostic only; it never repairs
remote rules without explicit administrator action.

## No `pull_request_target` candidate execution

Supported templates do not use `pull_request_target`. Crucible's workflow
inspector rejects candidate head/fork checkout, indirect `git`/`gh` fetching,
candidate-selected remote scripts, downloaded artifact reuse, and shell/local-
action execution after candidate material enters a privileged job.

There is no approved exception. A future exception requires a separately
ratified bounded threat model and executable guard tests before any supported
template or installation path may use it.

## Optional independent AI review

The ordinary lifecycle and deterministic verifier need no model credential.
Review defaults to off, including when an API key happens to exist. Enable it
explicitly in the target branch's `crucible.yaml`:

```yaml
ai_review:
  mode: advisory # off | advisory | required
  model: <explicit-compatible-model-id>
```

The initial transport supports the OpenAI Responses API with structured output.
There is no model default, endpoint override, routing, tool use, or retry loop.
An enabled, credentialed review without a model is unavailable: required fails
and advisory reports a non-blocking failure. Unknown config keys or modes are
configuration errors.

For independent required review, an administrator installs the additional
`ci-templates/crucible-ai-review.yml` in the separately trusted workflow
repository and selects its exact source path/ref/SHA in the organization or
enterprise ruleset. Keep the deterministic required workflow selected as well.
Do not substitute a same-named repository-local check. This optional template
is shipped as framework data; `init` does not install or enable it locally.

The policy job reads the exact base commit's mode without accessing a model
credential. Off starts no review execution. The conditional review job uses a
fresh hosted runner, reads candidate Git objects as data, and invokes the
base-owned `.crucible/bin/ci-ai-review` executable. It does not run candidate
code, dependency installation, tests, local actions, or candidate verdict files.
Only its final invocation receives `OPENAI_API_KEY`. The separate executable
checks the immutable package hash before use; the CLI never launches a model.

Advisory makes no call without credentials and never gates merge, including
setup and transport failures. Required fails on missing credentials, unavailable
transport, malformed/stale verdicts, unknown rubric IDs, and valid blocking
findings. Forks and Dependabot may receive no secret from GitHub; no privileged
fallback is provided. GitHub may show the off-mode conditional job as skipped;
that is not a model verdict. All modes leave deterministic verification bytes
and results unchanged.

The model sees the exact B/H diff, B's canonical specs and rubric, and H's newly
archived artifacts. Input and output are bounded to 1 MiB each; no truncation is
accepted. A fresh verdict must match B, H, the repository, and the exact rubric
hash. The JSON report identifies errors with stable codes; valid findings retain
their rubric IDs, evidence, and remediation. Raw network errors and credentials
are not reported. See the [P4R-11 design](design/p4r-11-independent-ai-review.md)
for the threat boundary and acceptance evidence.

Secret administration remains outside Crucible. A repository-level key can be
referenced by other workflows in that repository; this template does not narrow
GitHub's secret scope. Administrators must prevent candidate-controlled
workflows outside this template from receiving the review key. Do not treat an
unrestricted repository secret as proof of isolation across the whole CI setup.

## Framework maintenance transitions

Updating Crucible changes the judge, so it never rides along with a product
change. From the repository root, with a clean tracked tree, a person at an
interactive terminal runs the currently pinned launcher:

```bash
.crucible/bin/crucible framework update --from <packaged-release-dir> --release <x.y.z> --sha256 <package-hash>
```

The accepted framework validates the packaged release against the exact release
and hash you typed, renders every managed-path change with full SHA-256 values
plus the lock diff, and stages nothing until you type the target release back.
It writes only `.crucible/framework.lock.json`, `.crucible/framework/**`, and
`.crucible/bin/**`, rolls back on any failure, and never commits or creates an
OpenSpec change. There is no `--yes` and no agent skill for it.

Commit the result alone. The required `Crucible deterministic verify` check,
running B's verifier, recomputes the managed bytes for H's pin without executing
H. A transition mixed with any other path, managed bytes without a pin change,
or bytes that are not exactly the packaged release are red with stable codes.
A well-formed transition is also red, with `FRAMEWORK_MAINTENANCE_HUMAN_GATE`:
the new framework cannot authorize itself, so merging requires an explicit
bypass by a human who holds that authority on the organization ruleset (or App)
root. Later PRs are then judged by the new pin from B. See the
[P4R-12 design](design/p4r-12-framework-maintenance.md).
