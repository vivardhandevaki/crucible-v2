// P4R-14 (validation report U3): every command a CLI message tells an operator
// or agent to run names the project-local pinned launcher, never an ambient
// `crucible`, and never an argument form the command does not accept. Comments
// are free prose; runtime strings are what users see.
//
// Allowed bare forms: `crucible init` and `crucible adapter …` are first-contact
// commands run before the launcher exists, and three report/issue headings name
// the command that produced them rather than telling anyone to run it.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));

const HEADINGS = [/`crucible ci verify: /, /`crucible doctor --ci: /, /`crucible override: /];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function runtimeLines(): { where: string; line: string }[] {
  return sources(SRC).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .map((line, index) => ({ where: `${relative(SRC, file)}:${index + 1}`, line }))
      .filter(({ line }) => !/^\s*(\/\/|\*|\/\*)/.test(line)),
  );
}

describe('CLI hints name the project-local launcher (U3)', () => {
  it('no runtime string tells anyone to run a bare `crucible <verb>`', () => {
    const offenders = runtimeLines()
      .filter(({ line }) => /`crucible (?!init\b|adapter\b)[a-z]/.test(line))
      .filter(({ line }) => !HEADINGS.some((heading) => heading.test(line)))
      .map(({ where, line }) => `${where}: ${line.trim()}`);
    expect(offenders).toEqual([]);
  });

  it('no runtime string advertises a propose/amend argument the CLI does not accept', () => {
    const offenders = runtimeLines()
      .filter(({ line }) =>
        /crucible (propose|amend) (\$\{[^}]+\}|<change>) ("|--revise)|crucible propose --revise/.test(
          line,
        ),
      )
      .map(({ where, line }) => `${where}: ${line.trim()}`);
    expect(offenders).toEqual([]);
  });
});
