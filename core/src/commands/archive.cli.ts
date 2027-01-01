// CLI wiring for `crucible archive` — binds the deterministic core (`archive`) to
// its two real, non-deterministic edges: the pinned OpenSpec CLI's `validate` and
// `archive` verbs. The core stays testable and reproducible (invariant 12); this
// file is the thin shim that spawns OpenSpec and maps its output back.
//
// The `validate` edge is the one place spike D4 bites: `openspec validate --json`
// exits 0 EVEN WHEN INVALID, so this parses the JSON `items[0].valid` verdict and
// never trusts the exit code (fail-closed, invariant 3). A JSON shape we cannot
// read is treated as invalid — the safe direction.
//
// A precondition failure (unapproved, void seal, malformed bundle, OpenSpec-
// invalid) throws a `CrucibleError` (exit 2/3) from the core BEFORE anything is
// moved; the runner formats it. On success the one-line confirmation is printed.

import { spawn } from 'node:child_process';
import type { Command } from 'commander';
import { archive, type ArchiveDeps, type OpenSpecValidation } from './archive.js';
import { invalidInputError } from '../util/errors.js';
import { openspecEnvironment, openspecExecutable } from './openspec-runner.js';
import { loadPinnedAdapterClient } from '../adapters/runtime.js';
import {
  loadEnforcementConfig,
  resolveEnforcementRoot,
  type EnforcementConfig,
} from '../config/enforcement.js';
import { verify } from './verify.js';
import { liveVerifyDeps } from './verify.cli.js';
import { renderReport } from '../verifyx/report.js';

/** Register the real `archive` subcommand on the program. */
export function registerArchive(program: Command): void {
  program
    .command('archive')
    .description(
      'Retire an approved change into the regression set (archiving is registration). ' +
        'The archive directory is openspec/changes/archive/<YYYY-MM-DD>-<change>, dated by the UTC calendar date, not local time.',
    )
    .argument('<change>', 'the approved change to archive (openspec/changes/<change>/)')
    .action(async (change: string) => {
      const root = process.cwd();
      const configRoot = resolveEnforcementRoot(program.opts().configFrom, root);
      const config = loadEnforcementConfig(configRoot);
      const result = await archive({ root, change }, liveDeps(root, config));
      process.stdout.write(result.render + '\n');
    });
}

/** The live dependencies for a real archive invocation. */
function liveDeps(root: string, config: EnforcementConfig): ArchiveDeps {
  const adapter = loadPinnedAdapterClient(root);
  return {
    now: () => new Date().toISOString(),
    validate: (change) => validateViaOpenSpec(root, change),
    resolve: (targets) => adapter.resolve(targets),
    verify: async (change) => {
      const report = await verify({ root, change, config }, liveVerifyDeps(root, undefined));
      return { verdict: report.verdict, detail: renderReport(report) };
    },
    syncAndArchive: (change, { skipSpecs }) => archiveViaOpenSpec(root, change, skipSpecs),
  };
}

/**
 * Run `openspec validate <change> --strict --json` and parse the JSON verdict.
 * Spike D4: the exit code is 0 even when invalid, so we read `items[0].valid`
 * from the structured report. A missing/unparseable report → invalid (fail-closed).
 */
function validateViaOpenSpec(root: string, change: string): Promise<OpenSpecValidation> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      process.execPath,
      [openspecExecutable(), 'validate', change, '--strict', '--json'],
      {
        cwd: root,
        env: openspecEnvironment(),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', (cause) =>
      reject(
        invalidInputError(
          'OPENSPEC_UNAVAILABLE',
          `Could not spawn the OpenSpec CLI to validate ${change}: ${cause.message}`,
          'Restore the exact project-local framework distribution recorded by the lock.',
        ),
      ),
    );
    child.on('close', () => resolvePromise(parseValidation(stdout, stderr)));
  });
}

/** Parse `openspec validate --json` output into the verdict the core consumes. */
function parseValidation(stdout: string, stderr: string): OpenSpecValidation {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    // No parseable JSON verdict → invalid (fail-closed). Surface any stderr.
    return { valid: false, issues: [stderr.trim() || 'openspec produced no JSON verdict'] };
  }
  const obj = data as {
    items?: { valid?: boolean; issues?: { message?: string }[] }[];
    status?: { message?: string }[];
  };
  const item = obj.items?.[0];
  if (item === undefined) {
    // e.g. `{ status: [{ severity, code, message }] }` for an unknown item.
    const issues = (obj.status ?? []).map((s) => s.message ?? String(s));
    return {
      valid: false,
      issues: issues.length > 0 ? issues : ['openspec could not validate the change'],
    };
  }
  const issues = (item.issues ?? []).map((i) => i.message ?? String(i));
  return { valid: item.valid === true, issues };
}

/**
 * Run `openspec archive <change> --yes`, with `--skip-specs` for a change that has
 * no spec delta to sync. A non-zero exit fails closed (invariant
 * 3); the core additionally verifies the change dir actually moved afterward.
 */
function archiveViaOpenSpec(root: string, change: string, skipSpecs: boolean): Promise<void> {
  const args = ['archive', change, '--yes', ...(skipSpecs ? ['--skip-specs'] : [])];
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [openspecExecutable(), ...args], {
      cwd: root,
      env: openspecEnvironment(),
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', (cause) =>
      reject(
        invalidInputError(
          'OPENSPEC_UNAVAILABLE',
          `Could not spawn the OpenSpec CLI to archive ${change}: ${cause.message}`,
          'Restore the exact project-local framework distribution recorded by the lock.',
        ),
      ),
    );
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else
        reject(
          invalidInputError(
            'ARCHIVE_FAILED',
            `\`openspec ${args.join(' ')}\` exited ${code ?? 'by signal'}${stderr ? ` — ${stderr.trim()}` : ''}.`,
            'Check the OpenSpec CLI output; the change was not archived.',
          ),
        );
    });
  });
}
