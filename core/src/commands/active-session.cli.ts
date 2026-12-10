import { join } from 'node:path';
import type { Command } from 'commander';
import { loadPinnedAdapterClient } from '../adapters/runtime.js';
import { DEFAULT_CHANGE_TYPE, schemaForType } from '../changetype/changetype.js';
import { loadSchemaBundle } from '../changetype/schema-bundle.js';
import { CheckFailure, preconditionError } from '../util/errors.js';
import { renderReport } from '../verifyx/report.js';
import { validateProposalBundle } from './bundle.js';
import { preflightAmendment } from './amend-preflight.js';
import { preflightImplementation } from './implement-preflight.js';
import { renderStatus, status } from './status.js';

/**
 * P4R-02 command boundary: these commands never author files or launch an
 * agent. They expose deterministic instructions to the already-active session.
 * Proposal semantics and post-approval task authoring deliberately land in their
 * separately scoped successor tasks.
 */
export function registerActiveSessionCommands(program: Command): void {
  program
    .command('propose')
    .description('Show artifact-derived proposal scaffold instructions')
    .argument('<change>', 'the change name')
    .action(async (change: string) => writeProposalInstructions(program, change));
  program
    .command('implement')
    .description('Preflight the current seal and show active-session implementation instructions')
    .argument('<change>', 'the approved change name')
    .action((change: string) => writeImplementationInstructions(program, change));
  program
    .command('amend')
    .description('Validate an active-session intent/oracle amendment before human re-seal')
    .argument('<change>', 'the approved change name')
    .action(async (change: string) => writeAmendmentInstructions(program, change));
}

/** P4R-05: never issue code-authoring instructions before a current human seal. */
function writeImplementationInstructions(program: Command, change: string): void {
  const preflight = preflightImplementation({ root: process.cwd(), change });
  if (program.opts().json === true) process.stdout.write(JSON.stringify(preflight) + '\n');
  else process.stdout.write(`${preflight.instruction}\n`);
}

async function writeAmendmentInstructions(program: Command, change: string): Promise<void> {
  const root = process.cwd();
  const adapter = loadPinnedAdapterClient(root);
  const result = await preflightAmendment(
    { root, change },
    { resolve: (targets) => adapter.resolve(targets) },
  );
  if (program.opts().json === true) process.stdout.write(JSON.stringify(result) + '\n');
  else {
    if (result.report) process.stdout.write(renderReport(result.report, 'amend') + '\n');
    process.stdout.write(result.instruction + '\n');
  }
  if (result.report?.verdict === 'fail') throw new CheckFailure();
}

function writeInstructions(
  program: Command,
  change: string,
  action: 'propose' | 'implement',
): void {
  const report = status({ root: process.cwd(), change }, { readMergeBaseConfig: () => undefined });
  const scaffold = action === 'propose' ? proposalScaffold(process.cwd(), change) : undefined;
  const instructions = {
    action,
    change,
    phase: report.phase,
    next: report.next,
    instruction:
      action === 'propose'
        ? `Create ${scaffold!.metadata.path} exactly as given, author every listed pre-approval artifact and the real oracle tests its bindings name, then run \`.crucible/bin/crucible propose ${change}\` again to validate.`
        : 'Confirm the current seal and follow the CLI-returned implementation preflight in this active session.',
    ...(scaffold ? { scaffold } : {}),
  };
  if (program.opts().json === true) process.stdout.write(JSON.stringify(instructions) + '\n');
  else {
    process.stdout.write(`${renderStatus(report)}\n${instructions.instruction}\n`);
    if (scaffold) {
      process.stdout.write(
        `  ${scaffold.metadata.path}: ${JSON.stringify(scaffold.metadata.content)}\n`,
      );
      for (const artifact of scaffold.artifacts) {
        process.stdout.write(
          `  ${artifact.path} — ${artifact.description} (template: ${artifact.template})\n`,
        );
      }
    }
  }
}

/**
 * P4R-13: the deterministic scaffold an active session needs to start a change.
 * Derived only from the installed default (feature) schema; it names files to
 * author and writes none of them.
 */
function proposalScaffold(root: string, change: string) {
  const schemaName = schemaForType(DEFAULT_CHANGE_TYPE);
  const schemaDir = join('openspec', 'schemas', schemaName);
  const bundle = loadSchemaBundle(join(root, schemaDir, 'schema.yaml'));
  const changeRel = join('openspec', 'changes', change);
  const postApproval = bundle.apply?.tracks;
  return {
    directory: changeRel,
    metadata: { path: join(changeRel, '.openspec.yaml'), content: `schema: ${schemaName}\n` },
    artifacts: bundle.artifacts
      .filter((artifact) => artifact.generates !== postApproval)
      .map((artifact) => ({
        id: artifact.id,
        path: join(changeRel, artifact.generates),
        description: artifact.description,
        template: join(schemaDir, 'templates', artifact.template),
        requires: artifact.requires,
      })),
  };
}

/**
 * P4R-03: after the active session authors its files, `propose` judges the
 * schema-complete proposal and real adapter-grounded tests. It never asks where
 * a test may be created; that choice belongs to the agent and is validated only
 * after the fact by resolve.
 */
async function writeProposalInstructions(program: Command, change: string): Promise<void> {
  const root = process.cwd();
  const current = status({ root, change }, { readMergeBaseConfig: () => undefined });
  if (current.phase === 'absent') {
    writeInstructions(program, change, 'propose');
    return;
  }
  if (current.phase === 'archived') {
    throw preconditionError(
      'CHANGE_ARCHIVED',
      `Change ${change} is already archived at ${current.archive}; an archived promise is never reopened.`,
      'Choose a new change name for further work, or `.crucible/bin/crucible propose <new-change>`.',
    );
  }
  if (current.phase !== 'proposed') {
    throw preconditionError(
      'PROPOSAL_ALREADY_ADVANCED',
      `Change ${change} is ${current.phase}; proposal authoring is only available before approval.`,
      current.next ?? '',
    );
  }

  const adapter = loadPinnedAdapterClient(root);
  const result = await validateProposalBundle(
    { root, change },
    { resolve: (targets) => adapter.resolve(targets) },
  );
  if (program.opts().json === true) process.stdout.write(JSON.stringify(result) + '\n');
  else
    process.stdout.write(
      `${renderReport(result.report, 'propose')}\n${result.reviseInstruction}\n`,
    );
  if (result.report.verdict === 'fail') throw new CheckFailure();
}
