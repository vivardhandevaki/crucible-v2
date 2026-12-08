// Human-only terminal wiring for the P4R-12 framework maintenance transaction.
// It is deliberately absent from the generated agent workflows and has no
// non-interactive bypass: changing the judge needs a person at a terminal.

import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { updateFramework, type FrameworkUpdatePlan } from '../framework/maintenance.js';
import { preconditionError } from '../util/errors.js';

interface FrameworkUpdateCliOptions {
  from: string;
  release: string;
  sha256: string;
}

export interface ConfirmIo {
  isTTY: boolean;
  ask: (question: string) => Promise<string>;
  write: (text: string) => void;
}

/** Render the exact plan and require the target release typed back at a TTY. */
export async function confirmFrameworkTransition(
  plan: FrameworkUpdatePlan,
  io: ConfirmIo,
): Promise<boolean> {
  if (!io.isTTY) {
    throw preconditionError(
      'FRAMEWORK_UPDATE_CONFIRMATION_REQUIRED',
      'A framework transition needs explicit confirmation from an interactive terminal.',
      'Run `.crucible/bin/crucible framework update` yourself in a terminal; it has no --yes.',
    );
  }
  io.write(plan.text);
  const answer = await io.ask(
    `Type the target release ${plan.to.release} to stage this framework transition: `,
  );
  return answer.trim() === plan.to.release;
}

export function registerFramework(program: Command): void {
  const framework = program
    .command('framework')
    .description('Framework maintenance (human-only; separate from product changes)');
  framework
    .command('update')
    .description('Stage a new immutable framework pin and its managed bytes after confirmation')
    .requiredOption('--from <dir>', 'packaged @crucible/core release directory')
    .requiredOption('--release <version>', 'exact release you expect to adopt')
    .requiredOption('--sha256 <hash>', 'full package content hash you expect to adopt')
    .action(async (options: FrameworkUpdateCliOptions) => {
      const report = await updateFramework(
        {
          root: process.cwd(),
          source: resolve(options.from),
          release: options.release,
          contentHash: options.sha256,
        },
        {
          confirm: (plan) =>
            confirmFrameworkTransition(plan, {
              isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
              ask,
              write: (text) => process.stdout.write(text),
            }),
        },
      );
      if (report.status === 'unchanged') {
        process.stdout.write(`Already pinned to ${report.to.release}; nothing to do.\n`);
      } else if (report.status === 'declined') {
        process.stdout.write('Framework transition declined; nothing was written.\n');
      } else {
        process.stdout.write(
          `Staged framework ${report.from.release} -> ${report.to.release} in the working tree.\n` +
            'Commit only these managed paths as a standalone maintenance PR.\n',
        );
      }
    });
}

async function ask(question: string): Promise<string> {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await readline.question(question);
  } finally {
    readline.close();
  }
}
