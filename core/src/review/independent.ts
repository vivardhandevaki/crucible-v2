// Deterministic policy and verdict judgment, independent of verify. The caller
// supplies fresh input and transport; this module never reads a verdict file.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { EnforcementConfig } from '../config/enforcement.js';
import { parseRubric, type Rubric } from './rubric.js';
import { evaluateVerdict, findingSchema, verdictSchema, type VerdictOutcome } from './verdict.js';

export type ReviewPolicy = EnforcementConfig['ai_review'];
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const inputSchema = z.strictObject({
  repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  base_sha: sha,
  candidate_sha: sha,
  rubric_text: z.string().min(1),
  diff: z.string().min(1),
  artifacts: z.array(z.strictObject({ path: z.string().min(1), text: z.string() })),
});
export type ReviewInput = z.infer<typeof inputSchema>;
export interface ReviewRequest {
  repository: string;
  base_sha: string;
  reviewed_sha: string;
  rubric_hash: string;
  rubric: Rubric;
  diff: string;
  artifacts: { path: string; text: string }[];
}
export const ciVerdictSchema = verdictSchema.extend({
  base_sha: sha,
  findings: z.array(
    findingSchema.extend({
      evidence: findingSchema.shape.evidence.extend({ line: z.number().int().positive() }),
    }),
  ),
});
const jsonSchema = z.toJSONSchema(ciVerdictSchema);
delete jsonSchema.$schema;
export const reviewResponseJsonSchema = jsonSchema;
export type ReviewTransport = (
  request: ReviewRequest,
  model: string,
  credential: string,
) => Promise<string | undefined>;

export interface IndependentReviewReport {
  version: 1;
  mode: 'off' | 'advisory' | 'required';
  status: 'off' | 'skipped' | 'pass' | 'fail';
  blocking: boolean;
  code?: string;
  base_sha?: string;
  reviewed_sha?: string;
  rubric_hash?: string;
  outcome?: VerdictOutcome;
}

/** Mode decisions are deterministic; the one nondeterministic request is an edge. */
export async function runIndependentReview(options: {
  policy: ReviewPolicy;
  credential?: string | undefined;
  loadInput: () => ReviewInput;
  transport?: ReviewTransport;
}): Promise<IndependentReviewReport> {
  const mode = options.policy?.mode ?? 'off';
  const common = { version: 1 as const, mode };
  const fail = (code: string): IndependentReviewReport => ({
    ...common,
    status: 'fail',
    blocking: mode === 'required',
    code,
  });
  if (mode === 'off') return { ...common, status: 'off', blocking: false };
  if (!options.credential?.trim()) {
    return {
      ...common,
      status: mode === 'required' ? 'fail' : 'skipped',
      blocking: mode === 'required',
      code: 'NO_CREDENTIAL',
    };
  }
  if (!options.policy?.model || !options.transport) return fail('TRANSPORT_UNAVAILABLE');

  let request: ReviewRequest;
  try {
    const input = inputSchema.parse(options.loadInput());
    const rubric = parseRubric(input.rubric_text, 'B/.crucible/rubric.yaml');
    request = {
      repository: input.repository,
      base_sha: input.base_sha,
      reviewed_sha: input.candidate_sha,
      rubric_hash: createHash('sha256').update(input.rubric_text).digest('hex'),
      rubric,
      diff: input.diff,
      artifacts: input.artifacts,
    };
  } catch {
    return fail('REVIEW_INPUT_INVALID');
  }
  let response: string | undefined;
  try {
    response = await options.transport(request, options.policy.model, options.credential);
  } catch {
    // Provider/OS errors can contain credentials or request data. Never echo them.
    return fail('TRANSPORT_FAILED');
  }
  let data: unknown;
  try {
    data = JSON.parse(response ?? '');
  } catch {
    return fail('MALFORMED_VERDICT');
  }
  const parsed = ciVerdictSchema.safeParse(data);
  if (!parsed.success) return fail('MALFORMED_VERDICT');
  const { base_sha, ...verdict } = parsed.data;
  if (
    base_sha !== request.base_sha ||
    verdict.reviewed_sha !== request.reviewed_sha ||
    verdict.change !== request.repository
  ) {
    return fail('STALE_VERDICT');
  }
  const outcome = evaluateVerdict({
    text: JSON.stringify(verdict),
    rubric: request.rubric,
    expectedRubricHash: request.rubric_hash,
  });
  return {
    ...common,
    status: outcome.status,
    blocking: mode === 'required' && outcome.status === 'fail',
    base_sha: request.base_sha,
    reviewed_sha: request.reviewed_sha,
    rubric_hash: request.rubric_hash,
    ...(outcome.status === 'fail' ? { code: outcome.code } : {}),
    outcome,
  };
}
