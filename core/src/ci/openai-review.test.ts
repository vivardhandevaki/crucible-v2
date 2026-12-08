import { describe, expect, it, vi } from 'vitest';
import { requestOpenAiReview } from './openai-review.js';
import type { ReviewRequest } from '../review/independent.js';

const request: ReviewRequest = {
  repository: 'acme/widget',
  base_sha: 'a'.repeat(40),
  reviewed_sha: 'b'.repeat(40),
  rubric_hash: 'c'.repeat(64),
  rubric: {
    version: 1,
    lines: [{ id: 'R-001', severity: 'block', criterion: 'Errors', evidence: 'Swallowed' }],
  },
  diff: 'diff',
  artifacts: [],
};
describe('P4R-11 OpenAI transport wire boundary', () => {
  it('uses one stateless structured request, a fixed destination, no tools, and no redirects', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: '{"verdict":"pass"}' }],
              },
            ],
          }),
        ),
    );
    expect(await requestOpenAiReview(request, 'explicit-model', 'secret', fetcher)).toBe(
      '{"verdict":"pass"}',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = (fetcher.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init.redirect).toBe('error');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      model: 'explicit-model',
      store: false,
      text: { format: { type: 'json_schema', strict: true } },
    });
    expect(body.tools).toBeUndefined();
    expect(body.previous_response_id).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('secret');
  });
  it.each([
    {},
    { status: 'incomplete', output: [] },
    { status: 'completed', output: [] },
    { status: 'completed', output: [{ type: 'function_call', name: 'exec' }] },
    {
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'refusal', refusal: 'no' }],
        },
      ],
    },
    {
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          status: 'incomplete',
          content: [{ type: 'output_text', text: '{}' }],
        },
      ],
    },
  ])('rejects missing, incomplete, refused, or tool-bearing responses: %j', async (body) => {
    await expect(
      requestOpenAiReview(
        request,
        'model',
        'secret',
        async () => new Response(JSON.stringify(body)),
      ),
    ).rejects.toThrow();
  });
  it('rejects HTTP failures and malformed JSON without propagating response bodies', async () => {
    for (const response of [new Response('secret', { status: 401 }), new Response('not JSON')]) {
      await expect(
        requestOpenAiReview(request, 'model', 'secret', async () => response),
      ).rejects.toThrow();
    }
  });
});
