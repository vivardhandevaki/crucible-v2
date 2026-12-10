// `crucible override` is PARKED in Phase 4R (design §7; charter §Additions row 5):
// the reset ships no merge-gate bypass while the ordinary lifecycle is being
// re-qualified. The verb stays registered so it fails with a clear reason instead
// of an unknown-command error, and it writes nothing. `artifacts/override.ts` and
// `commands/override.ts` remain as parked, unreferenced code (P4R-14D non-scope).

import type { Command } from 'commander';
import { preconditionError } from '../util/errors.js';

/** Register the parked `override` subcommand on the program. */
export function registerOverride(program: Command): void {
  program
    .command('override')
    .description('Parked in Phase 4R: no merge-gate bypass exists (always refuses)')
    .argument('<change>', 'the change name')
    .argument('<reason>', 'ignored; recorded nowhere')
    .action(() => {
      throw preconditionError(
        'OVERRIDE_PARKED',
        'crucible override is parked in Phase 4R: the reset lifecycle has no gate bypass, and nothing was written.',
        'Fix the failing check, or amend the change with `.crucible/bin/crucible amend <change>` (design §7).',
      );
    });
}
