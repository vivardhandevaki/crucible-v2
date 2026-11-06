# P4R-11: optional independent AI review

This bounded refinement implements Phase 4R §11. It reuses P4R-10's exact B/H
trust partition; it introduces no privileged-event exception, hosted service,
agent loop, provider registry, or persisted lifecycle state.

## Plan and acceptance boundary

1. Commit this design and failing acceptance tests before production code.
2. Add strict target-owned review policy and a separate CI entry point; reuse
   rubric/verdict validation and remove the historical review edge from verify.
3. Prove the modes, malformed/stale results, candidate-policy isolation,
   credential isolation, packaging, and byte-identical deterministic verify.
4. Run the full repository gate, update the build ledger and overview, and
   raise one implementation PR. P4R-12 through P4R-14 remain separate tasks.

## Policy and decision

`crucible.yaml` may contain `ai_review: { mode: off|advisory|required, model: ... }`.
Omission means off. Unknown keys and modes fail strict configuration parsing.
The model has no implicit default; an enabled, credentialed review with no model
is an unavailable transport. No convenience setting selects policy or model.

- Off performs no model call, reads no credential, and starts no AI-review job.
- Advisory calls only with configured credentials. Missing credentials, input
  errors, transport errors, invalid verdicts, and findings never block merge.
- Required fails on any missing prerequisite, failed transport, invalid or stale
  verdict, invented rubric ID, or valid blocking finding.

Deterministic verify never imports the reviewer or consumes its result. A
separate deterministic policy-inspection command lets CI decide whether to
start the optional job; it never calls a model. Policy corruption is a hard
configuration error rather than an advisory finding.

## Execution and credentials

Ship `crucible-ai-review.yml` as a separate workflow for the independently
trusted workflow repository used by P4R-10. Its policy job reads B only. Its
conditional review job runs on a fresh GitHub-hosted runner with contents:read,
no cache, no persistent checkout credentials, and no candidate commands. Both
pull_request and merge_group are supported. No pull_request_target or
workflow_run path is added. Repository-local review is not merge authority;
required review needs the independently selected ruleset workflow.

The review job checks out exact B/H and the current target tip, then runs only
B's hash-checked, packaged `ci-ai-review` entry point. Candidate files are never
loaded as code, traversed through symlinks, or used as process configuration.
Git reads use B's repository, disable external diff/text conversion and hooks,
and pass an explicit environment without model credentials to child processes.
Candidate archives and target specs are read as regular Git blobs, not through
the candidate worktree. The bounded full diff includes binary patches; oversized
or unreadable input fails rather than silently truncating it.

Only the review invocation receives OPENAI_API_KEY. The initial transport is a
single stateless HTTPS request to the fixed OpenAI Responses endpoint, with
structured output, no tools or conversation, store:false, a timeout, no retries,
and no redirects. The configured model comes from B. Neither the key nor raw
transport errors are written into reports. Forks receive no privileged fallback:
if GitHub withholds credentials, advisory makes no call and required is red.

## Inputs and verdict

Each invocation derives identities from the GitHub event and checks them using
P4R-10's trust validator. B owns policy and rubric; H supplies the diff and all
newly archived change artifacts. Existing canonical specs come from B. Local
review files, conversation history, caches, and candidate verdict paths are not
accepted as review evidence. There is no verdict-file import option.

One aggregate verdict covers the exact candidate. It uses the existing strict
verdict schema with an additional base_sha. The change field equals the exact
owner/name repository, reviewed_sha equals H, base_sha equals B, and rubric_hash
equals the SHA-256 of B's rubric bytes. Findings must use known rubric IDs and
carry evidence and remediation; only block-severity rubric lines may block.
Malformed, missing, stale, inconsistent, refused, incomplete, or tool-bearing
responses fail required review. Freshness uses immutable identities, not clocks
or timestamps. The caller consumes only the response from its fresh API call.

## Primary guidance

Checked 6 November 2026:

- [GitHub secure use](https://docs.github.com/en/actions/reference/security/secure-use):
  isolate untrusted execution from secrets and use ephemeral hosted runners.
- [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses):
  use text.format with a strict schema; refusals and incomplete output still
  require explicit validation. Structured output does not replace local judging.

## Evidence

The initial acceptance run was red before production code: the deterministic
verify test caught the legacy reviewer invocation, the workflow test found no
review template, and three suites found the missing new modules. Command:

```sh
npx vitest run core/src/review/independent.test.ts core/src/ci/openai-review.test.ts core/test/p4r-11-review.test.ts core/src/commands/verify.test.ts ci-templates/src/ai-review-workflow.test.ts
```

Completion commands and results will be recorded here after implementation.
