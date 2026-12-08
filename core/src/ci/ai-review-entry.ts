// Separate CI executable, deliberately not registered as a CLI command. It is
// launched by the hash-checking ci-ai-review wrapper in the isolated workflow.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readBaseReviewPolicy, reviewGitHead, runLiveCiReview } from './independent-review.js';
import { establishCiTrustPartition } from './trust.js';
import type { IndependentReviewReport } from '../review/independent.js';
import { requestOpenAiReview } from './openai-review.js';

export async function main(): Promise<void> {
  let mode: 'off' | 'advisory' | 'required' = 'required';
  try {
    const root = resolve(process.cwd());
    mode = readBaseReviewPolicy(root)?.mode ?? 'off';
    if (mode === 'off') {
      emit({ version: 1, mode, status: 'off', blocking: false });
      return;
    }
    const credential = process.env.OPENAI_API_KEY;
    if (!credential?.trim()) {
      emit({
        version: 1,
        mode,
        status: mode === 'required' ? 'fail' : 'skipped',
        blocking: mode === 'required',
        code: 'NO_CREDENTIAL',
      });
      return;
    }
    const env = process.env;
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8'));
    const pr = event.pull_request;
    const group = event.merge_group;
    const isPr = env.GITHUB_EVENT_NAME === 'pull_request';
    if ((isPr && !pr) || (!isPr && (env.GITHUB_EVENT_NAME !== 'merge_group' || !group)))
      throw new Error('Missing event identity');
    const candidateRoot = resolve(root, '..', 'candidate');
    const tipRoot = resolve(root, '..', 'target-tip');
    const partition = establishCiTrustPartition({
      version: 1,
      event: env.GITHUB_EVENT_NAME,
      repository: env.GITHUB_REPOSITORY,
      base_repository: isPr ? pr.base?.repo?.full_name : env.GITHUB_REPOSITORY,
      base_ref: isPr ? `refs/heads/${pr.base?.ref ?? ''}` : group.base_ref,
      base_sha: isPr ? pr.base?.sha : group.base_sha,
      candidate_repository: isPr ? pr.head?.repo?.full_name : env.GITHUB_REPOSITORY,
      candidate_sha: isPr ? pr.head?.sha : group.head_sha,
      event_sha: env.GITHUB_SHA,
      observed_target_sha: reviewGitHead(tipRoot),
      base_checkout_sha: reviewGitHead(root),
      candidate_checkout_sha: reviewGitHead(candidateRoot),
      base_root: root,
      candidate_root: candidateRoot,
      target_tip_root: tipRoot,
    });
    emit(await runLiveCiReview(partition, credential, requestOpenAiReview));
  } catch {
    emit({
      version: 1,
      mode,
      status: 'fail',
      blocking: mode === 'required',
      code: 'REVIEW_UNAVAILABLE',
    });
  }
}
function emit(report: IndependentReviewReport): void {
  process.stdout.write(JSON.stringify(report) + '\n');
  process.exitCode = report.blocking ? 1 : 0;
}

await main();
