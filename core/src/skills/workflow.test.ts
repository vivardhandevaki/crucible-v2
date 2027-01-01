import { describe, expect, it } from 'vitest';
import { renderWorkflow } from './workflow.js';

describe('P4R-02 generated active-session workflow', () => {
  it('renders the complete provider-neutral workflow for Codex and Claude Code', () => {
    const workflow = renderWorkflow();

    expect(Object.keys(workflow.codex)).toEqual([
      'crucible-propose',
      'crucible-implement',
      'crucible-verify',
      'crucible-amend',
      'crucible-archive',
      'crucible-submit',
      'crucible-status',
    ]);
    expect(Object.keys(workflow.claude)).toEqual(Object.keys(workflow.codex));
    for (const body of [...Object.values(workflow.codex), ...Object.values(workflow.claude)]) {
      expect(body).toContain('.crucible/bin/crucible');
      expect(body).not.toMatch(/codex exec|claude -p|AgentSubstrate/i);
      expect(body).toContain('active agent session');
    }
  });

  it('gives the Codex skills name/description frontmatter and leaves Claude commands untouched', () => {
    const workflow = renderWorkflow();
    for (const name of Object.keys(workflow.codex) as (keyof typeof workflow.codex)[]) {
      expect(workflow.codex[name]).toMatch(
        new RegExp(`^---\\nname: ${name}\\ndescription: [^\\n]+\\n---\\n# ${name}\\n`),
      );
      expect(workflow.claude[name].startsWith(`# ${name}\n`)).toBe(true);
      expect(workflow.codex[name].endsWith(workflow.claude[name])).toBe(true);
    }
  });

  it('the implement skill runs verify red before editing code (U10, design §6)', () => {
    const workflow = renderWorkflow();
    for (const body of [
      workflow.codex['crucible-implement'],
      workflow.claude['crucible-implement'],
    ]) {
      const tasks = body.indexOf('author `tasks.md`');
      const red = body.indexOf(
        '`.crucible/bin/crucible verify <change>` once BEFORE editing any code',
      );
      const green = body.indexOf('already passes');
      const code = body.indexOf('then implement');
      expect(tasks).toBeGreaterThan(-1);
      expect(red).toBeGreaterThan(tasks);
      expect(green).toBeGreaterThan(red);
      expect(code).toBeGreaterThan(green);
    }
  });

  it('the propose skill explains how to choose the kind of change (#77)', () => {
    const workflow = renderWorkflow();
    for (const body of [workflow.codex['crucible-propose'], workflow.claude['crucible-propose']]) {
      for (const type of ['feature', 'bugfix', 'refactor']) {
        expect(body).toContain(`--type ${type}\``);
      }
    }
  });

  it('the propose skill sends the agent to the installed writing guide (#88)', () => {
    const workflow = renderWorkflow();
    for (const body of [workflow.codex['crucible-propose'], workflow.claude['crucible-propose']]) {
      expect(body).toContain('`.crucible/context/propose.md`');
    }
  });

  it('the archive skill says the archive directory date is UTC (U18)', () => {
    const workflow = renderWorkflow();
    for (const body of [workflow.codex['crucible-archive'], workflow.claude['crucible-archive']]) {
      expect(body).toContain('UTC');
      expect(body).toContain('<YYYY-MM-DD>-<change>');
    }
  });
});
