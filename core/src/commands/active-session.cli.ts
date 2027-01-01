import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { loadPinnedAdapterClient } from '../adapters/runtime.js';
import {
  CHANGE_TYPES,
  DEFAULT_CHANGE_TYPE,
  parseTypeName,
  readChangeType,
  schemaForType,
  type ChangeType,
} from '../changetype/changetype.js';
import { loadSchemaBundle } from '../changetype/schema-bundle.js';
import { collectArchivedRequirementIds } from '../regression/regression.js';
import {
  CheckFailure,
  invalidInputError,
  isCrucibleError,
  preconditionError,
} from '../util/errors.js';
import { PROPOSE_GUIDE_RELPATH } from '../skills/workflow.js';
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
    .option(
      '--type <type>',
      `the kind of change for a new change: ${CHANGE_TYPES.join(', ')} (default: ${DEFAULT_CHANGE_TYPE})`,
    )
    .action(async (change: string, options: { type?: string }) =>
      writeProposalInstructions(program, change, options.type),
    );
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

function writeScaffold(program: Command, change: string, type: ChangeType): void {
  const report = status({ root: process.cwd(), change }, { readMergeBaseConfig: () => undefined });
  const scaffold = proposalScaffold(process.cwd(), change, type);
  const author =
    type === 'refactor'
      ? 'author every listed pre-approval artifact (a refactor adds no requirement and no approved test)'
      : 'author every listed pre-approval artifact and the real oracle tests its bindings name';
  const instructions = {
    action: 'propose',
    change,
    phase: report.phase,
    next: report.next,
    guide: PROPOSE_GUIDE_RELPATH,
    instruction: `Read ${PROPOSE_GUIDE_RELPATH} first: it explains how to write these files and the tests. Create ${scaffold.metadata.path} exactly as given, ${author}, then run \`.crucible/bin/crucible propose ${change}\` again to validate.`,
    scaffold,
  };
  if (program.opts().json === true) process.stdout.write(JSON.stringify(instructions) + '\n');
  else {
    process.stdout.write(`${renderStatus(report)}\n${instructions.instruction}\n`);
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

/**
 * P4R-13: the deterministic scaffold an active session needs to start a change.
 * Derived only from the installed schema for the change's type; it names files to
 * author and writes none of them.
 */
function proposalScaffold(root: string, change: string, type: ChangeType) {
  const schemaName = schemaForType(type);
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
 * A new test often names code that does not exist yet, so the build breaks before
 * the adapter can find the test. Only propose says so: later, code is expected.
 */
function withPlaceholderHint(err: unknown): unknown {
  if (!isCrucibleError(err) || err.code !== 'ADAPTER_TRANSPORT' || !/compil/i.test(err.message)) {
    return err;
  }
  return invalidInputError(
    err.code,
    err.message,
    'If a test uses a class or method that does not exist yet, add an empty placeholder for it (the real signature, no behavior) so the tests compile, then run propose again. ' +
      err.hint,
  );
}

/**
 * P4R-03: after the active session authors its files, `propose` judges the
 * schema-complete proposal and real adapter-grounded tests. It never asks where
 * a test may be created; that choice belongs to the agent and is validated only
 * after the fact by resolve.
 */
async function writeProposalInstructions(
  program: Command,
  change: string,
  typeName: string | undefined,
): Promise<void> {
  const root = process.cwd();
  const requested = typeName === undefined ? undefined : parseTypeName(typeName);
  const changeRel = join('openspec', 'changes', change);
  if (requested !== undefined && existsSync(join(root, changeRel))) {
    const pinned = readChangeType(join(root, changeRel));
    if (pinned !== requested) {
      throw preconditionError(
        'TYPE_MISMATCH',
        `Change ${change} is a ${pinned} change; --type ${requested} does not match it.`,
        `Run \`.crucible/bin/crucible propose ${change}\` without --type, or change the schema in ${join(changeRel, '.openspec.yaml')} and revise the artifacts to match.`,
      );
    }
  }
  const current = status({ root, change }, { readMergeBaseConfig: () => undefined });
  if (current.phase === 'absent') {
    writeScaffold(program, change, requested ?? DEFAULT_CHANGE_TYPE);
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
    { root, change, archivedRequirementIds: collectArchivedRequirementIds(root) },
    {
      resolve: async (targets) => {
        try {
          return await adapter.resolve(targets);
        } catch (err) {
          throw withPlaceholderHint(err);
        }
      },
    },
  );
  if (program.opts().json === true) process.stdout.write(JSON.stringify(result) + '\n');
  else
    process.stdout.write(
      `${renderReport(result.report, 'propose')}\n${result.reviseInstruction}\n`,
    );
  if (result.report.verdict === 'fail') throw new CheckFailure();
}
