// U6 — the user-facing getting-started doc must stay true to the CLI. It is the
// only place a human learns how to run the very first `crucible init` from a
// release (there is deliberately no ambient `crucible`), so a command in it that
// the CLI does not accept is a documentation bug this test turns red.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../src/cli/program.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOC = join(REPO_ROOT, 'docs', 'getting-started.md');

/** Every line inside ```bash fences (indented fences inside list items included). */
function bashLines(markdown: string): string[] {
  const lines: string[] = [];
  let inBash = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```bash\s*$/.test(line)) inBash = true;
    else if (/^\s*```/.test(line)) inBash = false;
    else if (inBash) lines.push(line.trim());
  }
  return lines;
}

/** The crucible invocations in a line: those via the release entrypoint or the launcher. */
function crucibleArgs(line: string): string[] | undefined {
  const match = /(?:crucible\.mjs|\.crucible\/bin\/crucible)\s+(.*)$/.exec(line);
  return match ? match[1]!.split(/\s+/).filter(Boolean) : undefined;
}

function findCommand(program: Command, name: string): Command | undefined {
  return program.commands.find((c) => c.name() === name);
}

describe('docs/getting-started.md (U6)', () => {
  it('exists and names the release entrypoint for the first init', () => {
    expect(existsSync(DOC)).toBe(true);
    const doc = readFileSync(DOC, 'utf8');
    expect(doc).toContain('core/package/crucible.mjs init');
    expect(doc).toContain('npm run build && npm run package');
    // The first-run caveat people hit: there is no ambient `crucible` after init.
    expect(doc).toContain('.crucible/bin/crucible');
  });

  it('documents only verbs and flags the CLI really has', () => {
    const doc = readFileSync(DOC, 'utf8');
    const invocations = bashLines(doc)
      .map(crucibleArgs)
      .filter((a): a is string[] => a !== undefined);
    expect(invocations.length).toBeGreaterThan(3);

    const program = buildProgram();
    for (const args of invocations) {
      const verb = args.find((a) => !a.startsWith('-'));
      expect(verb, `no verb in: ${args.join(' ')}`).toBeDefined();
      const command = findCommand(program, verb!);
      expect(command, `unknown verb "${verb}"`).toBeDefined();
      const help = command!.helpInformation();
      const global = program.helpInformation();
      for (const flag of args.filter((a) => a.startsWith('--'))) {
        const name = flag.split('=')[0]!;
        expect(
          help.includes(name) || global.includes(name),
          `"${verb}" does not accept ${name}`,
        ).toBe(true);
      }
    }
  });

  it('is linked from the README so a newcomer can find it', () => {
    expect(readFileSync(join(REPO_ROOT, 'README.md'), 'utf8')).toContain('docs/getting-started.md');
  });
});
