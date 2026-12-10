// The P4R implementation boundary. This command deliberately does not author
// tasks or launch an agent: it only proves that the human seal still holds, then
// returns the next active-session instruction.

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadApproval, verifyApproval } from '../artifacts/approval.js';
import { loadOracles } from '../artifacts/oracles.js';
import { preconditionError } from '../util/errors.js';

export interface ImplementationPreflight {
  action: 'implement';
  change: string;
  phase: 'approved' | 'implemented';
  instruction: string;
}

/**
 * Refuse before issuing any implementation guidance unless the human approval
 * exists and every sealed byte remains current. `tasks.md` is intentionally
 * outside the seal: it is the first post-approval artifact the active session
 * writes, before implementation code and ordinary tests.
 */
export function preflightImplementation(options: {
  root: string;
  change: string;
}): ImplementationPreflight {
  const changeRel = join('openspec', 'changes', options.change);
  const changeDir = join(options.root, changeRel);
  if (!existsSync(changeDir)) {
    throw preconditionError(
      'NO_CHANGE',
      `No change bundle found at ${changeRel}.`,
      `Run \`.crucible/bin/crucible propose ${options.change}\` to scaffold the bundle first.`,
    );
  }

  const approvalPath = join(changeDir, 'approval.yaml');
  if (!existsSync(approvalPath)) {
    throw preconditionError(
      'NO_APPROVAL',
      `Cannot implement ${options.change}: no approval.yaml exists in ${changeRel}.`,
      `Run \`.crucible/bin/crucible approve ${options.change} --approved-by <your-email>\` to seal the reviewed bundle before implementing.`,
    );
  }
  const approval = loadApproval(approvalPath);
  const verdict = verifyApproval(options.root, approval);
  if (!verdict.valid) {
    throw preconditionError(
      'APPROVAL_VOID',
      `Cannot implement ${options.change}: the approval is void — these sealed files changed or went missing since approval:\n${verdict.mismatches
        .map((path) => `  ✗ ${path}`)
        .join('\n')}`,
      `Run \`.crucible/bin/crucible amend ${options.change}\` when intent or oracle bytes changed; otherwise restore the sealed bytes, then run \`.crucible/bin/crucible implement ${options.change}\`.`,
    );
  }

  const tasksRel = join(changeRel, 'tasks.md');
  const hasTasks =
    existsSync(join(changeDir, 'tasks.md')) && statSync(join(changeDir, 'tasks.md')).size > 0;
  // U10 (design §6): run verify once BEFORE any code change and report the oracle
  // red. Steering only (invariant 10); omitted when the change has no
  // current-change oracle (refactor), where there is nothing to see red.
  const oraclesPath = join(changeDir, 'oracles.md');
  const hasOracles = existsSync(oraclesPath) && loadOracles(oraclesPath).length > 0;
  const verifyCommand = `\`.crucible/bin/crucible verify ${options.change}\``;
  const first = hasOracles
    ? `Approval is current. First author ${tasksRel}; then run ${verifyCommand} once BEFORE changing any code and report the current-change oracle failing. ` +
      'If a current-change oracle already passes, stop and report it to the human: it may not pin the new behavior and an amendment may be needed. ' +
      'If it is red, then implement code and ordinary tests. '
    : `Approval is current. First author ${tasksRel}; then implement code and ordinary tests. `;
  return {
    action: 'implement',
    change: options.change,
    phase: hasTasks ? 'implemented' : 'approved',
    instruction: hasTasks
      ? `Approval is current. Continue implementation code and ordinary tests without editing sealed artifacts or bound oracle tests. Run ${verifyCommand} after each change.`
      : `${first}Do not edit sealed artifacts or bound oracle tests. Run ${verifyCommand} after each change.`,
  };
}
