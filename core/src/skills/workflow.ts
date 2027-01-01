/**
 * P4R-02's single source of truth for agent-facing workflow guidance.  These
 * files steer an agent already running in the user's tool; they deliberately
 * contain no provider launch syntax and carry no authority themselves.
 */
export const WORKFLOW_NAMES = [
  'crucible-propose',
  'crucible-implement',
  'crucible-verify',
  'crucible-amend',
  'crucible-archive',
  'crucible-submit',
  'crucible-status',
] as const;

export type WorkflowName = (typeof WORKFLOW_NAMES)[number];

export interface RenderedWorkflow {
  codex: Record<WorkflowName, string>;
  claude: Record<WorkflowName, string>;
}

const CLI = '.crucible/bin/crucible';

/** The installed guide for writing requirements and tests (issue #88). */
export const PROPOSE_GUIDE_RELPATH = '.crucible/context/propose.md';

/**
 * Codex skill discovery requires `name` (equal to the directory) and a
 * non-empty single-line `description` in SKILL.md frontmatter (P4R-14A).
 */
const DESCRIPTIONS: Record<WorkflowName, string> = {
  'crucible-propose': 'Start a Crucible change by running the project-local CLI propose workflow.',
  'crucible-implement':
    'Implement an approved Crucible change by running the CLI implement workflow.',
  'crucible-verify': 'Verify a Crucible change by running the CLI verify workflow.',
  'crucible-amend': 'Amend an approved Crucible change by running the CLI amend workflow.',
  'crucible-archive': 'Archive a verified Crucible change by running the CLI archive workflow.',
  'crucible-submit':
    'Check a Crucible change is ready to submit by running the CLI status workflow.',
  'crucible-status':
    'Report the artifact-derived state of a Crucible change via the CLI status workflow.',
};

/** Render the same workflow intent into each supported provider surface. */
export function renderWorkflow(): RenderedWorkflow {
  const entries = WORKFLOW_NAMES.map((name) => [name, renderOne(name)] as const);
  return {
    codex: Object.fromEntries(
      entries.map(([name, body]) => [
        name,
        `---\nname: ${name}\ndescription: ${DESCRIPTIONS[name]}\n---\n${body}`,
      ]),
    ) as Record<WorkflowName, string>,
    claude: Object.fromEntries(entries) as Record<WorkflowName, string>,
  };
}

function renderOne(name: WorkflowName): string {
  const verb = name.slice('crucible-'.length);
  const command = verb === 'submit' ? `${CLI} status <change>` : `${CLI} ${verb} <change>`;
  const proposeStep =
    verb === 'propose'
      ? `For propose, read \`${PROPOSE_GUIDE_RELPATH}\` in full before you write anything: it explains how to write the requirements and the tests the human will approve.\n\nChoose the kind of change before the first call and name it: \`${CLI} propose <change> --type feature\` when behavior is added or changed (the default when \`--type\` is left out), \`--type bugfix\` when the code breaks a promise it already made (it needs a test that fails on the old code), or \`--type refactor\` when behavior must stay exactly the same (it adds no requirement and no approved test). If you are unsure, ask the human. The CLI refuses a bundle that does not fit its type.\n`
      : '';
  const implementStep =
    verb === 'implement'
      ? 'For implement, do not author code until its preflight confirms the current seal: author `tasks.md` first, then run `.crucible/bin/crucible verify <change>` once BEFORE editing any code and report the current-change oracle failing (skip this when the preflight omits it, as for a refactor). If a current-change oracle already passes, stop and report it to the human: it may not pin the new behavior and an amendment may be needed. If it is red, then implement code and ordinary tests, re-running verify until it is green.\n'
      : '';
  const archiveStep =
    verb === 'archive'
      ? 'For archive, the change moves to `openspec/changes/archive/<YYYY-MM-DD>-<change>`. That date is the UTC calendar date, not local time, so it can differ from your local date near midnight; report the path the CLI prints and do not rename it.\n'
      : '';
  const amendStep =
    verb === 'amend'
      ? 'For amend, revise the affected approved intent/oracle artifacts and bound tests in this active session, then re-run amend until it validates. A human must then run `.crucible/bin/crucible approve --amend <change> --approved-by <your-email>` in a terminal; do not create or edit approval.yaml.\n'
      : '';
  return `# ${name}\n\nRun this workflow in the active agent session. Do not launch, delegate to, or\nresume another agent. Conversation text and caches have no authority.\n\n1. Inspect artifact-derived state with \`${CLI} status <change> --json\`.\n2. Run only the project-local pinned CLI command appropriate for this workflow:\n   \`${command}\`.\n3. Follow the CLI's returned scaffold or instructions, authoring only files it\n   permits, then call the CLI again for validation.\n\n${proposeStep}${implementStep}${archiveStep}${amendStep}The CLI decides every transition from artifacts, bindings, seals, and verification\nevidence. If it refuses, report the exact instruction it gave; do not work around it.\n`;
}
