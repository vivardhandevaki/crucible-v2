import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// `approve` declares --approved-by as a required option, so any command the CLI
// teaches a human to run must carry it; otherwise the pasted hint fails with
// "required option '--approved-by' not specified" (walkthrough finding U21).

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('U21 approve hints name the required --approved-by option', () => {
  it('every suggested `crucible approve …` command in source includes --approved-by', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (/^\s*(\/\/|\/?\*)/.test(line)) return; // comments are not user-facing
          for (const match of line.matchAll(/crucible approve[^`'"\n]*/g)) {
            if (!match[0].includes('--approved-by')) offenders.push(`${file}:${index + 1}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});
