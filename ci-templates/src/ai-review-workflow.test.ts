import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

describe('P4R-11 isolated review workflow', () => {
  it('gates the separate review job on B policy with ordinary PR and merge-group events', () => {
    const text = readFileSync(
      fileURLToPath(new URL('../crucible-ai-review.yml', import.meta.url)),
      'utf8',
    );
    const workflow = parse(text);
    expect(Object.keys(workflow.on).sort()).toEqual(['merge_group', 'pull_request']);
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs.policy.outputs.mode).toContain('steps.policy.outputs.mode');
    expect(workflow.jobs.review.if).toContain("needs.policy.outputs.mode != 'off'");
    expect(workflow.jobs.review.needs).toBe('policy');
    expect(workflow.jobs.review['runs-on']).toBe('ubuntu-24.04');
    expect(workflow.jobs.review['continue-on-error']).toBe(
      "${{ needs.policy.outputs.mode == 'advisory' }}",
    );
    expect(text).not.toContain('pull_request_target');
    expect(text).not.toContain('download-artifact');
    const steps = workflow.jobs.review.steps;
    const credentialed = steps.filter(
      (s: { env?: Record<string, string> }) => s.env?.OPENAI_API_KEY,
    );
    expect(credentialed).toHaveLength(1);
    expect(credentialed[0].run).toContain('./.crucible/bin/ci-ai-review');
    expect(credentialed[0]['working-directory']).toBe('base');
    expect(text).not.toMatch(/npm (?:install|ci|test)|\.\/candidate|working-directory: candidate/);
    for (const job of Object.values(workflow.jobs) as {
      steps: { uses?: string; with?: Record<string, unknown> }[];
    }[]) {
      for (const step of job.steps) {
        if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
        if (step.uses?.startsWith('actions/checkout@'))
          expect(step.with?.['persist-credentials']).toBe(false);
      }
    }
  });
});
