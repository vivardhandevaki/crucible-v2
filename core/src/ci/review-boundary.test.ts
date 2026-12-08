import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const transport = resolve(root, 'ci/openai-review.ts');
function reachesTransport(file: string, seen = new Set<string>()): boolean {
  if (file === transport) return true;
  if (seen.has(file)) return false;
  seen.add(file);
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(
    /(?:import|export)\s+(?!type\s)[^;]*?from\s*['"](\.[^'"]+)['"]/g,
  )) {
    const target = resolve(dirname(file), match[1]!.replace(/\.js$/, '.ts'));
    if (existsSync(target) && reachesTransport(target, seen)) return true;
  }
  return false;
}
describe('P4R-11 model transport dependency boundary', () => {
  it('is unreachable from the ordinary CLI and deterministic verification', () => {
    expect(reachesTransport(resolve(root, 'cli/program.ts'))).toBe(false);
    expect(reachesTransport(resolve(root, 'commands/verify.ts'))).toBe(false);
  });
  it('is reachable from the separate review entry point (positive control)', () => {
    expect(reachesTransport(resolve(root, 'ci/ai-review-entry.ts'))).toBe(true);
  });
});
