import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOY_REPO_ROOT } from '@crucible/fixtures';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sealBundle, serializeApproval } from '../artifacts/approval.js';
import { CrucibleError, isCrucibleError } from '../util/errors.js';
import { preflightImplementation } from './implement-preflight.js';

const CHANGE = 'add-greeting';
const CHANGE_REL = join('openspec', 'changes', CHANGE);
const SEALED = [
  join(CHANGE_REL, 'proposal.md'),
  join(CHANGE_REL, 'design.md'),
  join(CHANGE_REL, 'oracles.md'),
  join(CHANGE_REL, 'specs', 'greeting', 'spec.md'),
  join('tests', 'greeting.test.ts'),
];

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'crucible-implement-preflight-'));
  cpSync(TOY_REPO_ROOT, root, { recursive: true });
  rmSync(join(root, CHANGE_REL, 'tasks.md'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function seal(): void {
  const approval = sealBundle(root, SEALED, {
    version: 1,
    change: CHANGE,
    approved_by: 'ada@example.com',
    approved_at: '2026-08-31T00:00:00Z',
  });
  writeFileSync(join(root, CHANGE_REL, 'approval.yaml'), serializeApproval(approval));
}

async function thrown(fn: () => unknown): Promise<CrucibleError> {
  try {
    await fn();
  } catch (error) {
    if (isCrucibleError(error)) return error;
    throw error;
  }
  throw new Error('expected a CrucibleError');
}

describe('P4R-05 implement preflight', () => {
  it('blocks before emitting implementation instructions when approval is missing', async () => {
    const error = await thrown(() => preflightImplementation({ root, change: CHANGE }));

    expect(error.exit).toBe(2);
    expect(error.hint).toContain(`crucible approve ${CHANGE}`);
  });

  it('blocks a void seal before emitting implementation instructions', async () => {
    seal();
    writeFileSync(join(root, 'tests', 'greeting.test.ts'), '// sealed oracle test changed\n');

    const error = await thrown(() => preflightImplementation({ root, change: CHANGE }));

    expect(error.exit).toBe(2);
    expect(error.message).toContain(join('tests', 'greeting.test.ts'));
  });

  it('directs the active session to author tasks.md, then run verify red BEFORE any code (U10)', () => {
    seal();
    const result = preflightImplementation({ root, change: CHANGE });
    expect(result).toMatchObject({ action: 'implement', change: CHANGE, phase: 'approved' });
    const text = result.instruction;
    const order = [
      `author ${join(CHANGE_REL, 'tasks.md')}`,
      `\`.crucible/bin/crucible verify ${CHANGE}\` once BEFORE changing any code and report`,
      'If a current-change oracle already passes, stop and report it to the human',
      'then implement code and ordinary tests',
      'Do not edit sealed artifacts or bound oracle tests',
    ].map((fragment) => {
      expect(text, fragment).toContain(fragment);
      return text.indexOf(fragment);
    });
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('omits red-first for a change with no current-change oracle (refactor)', () => {
    writeFileSync(join(root, CHANGE_REL, 'oracles.md'), '# Oracles\n');
    seal();
    const text = preflightImplementation({ root, change: CHANGE }).instruction;
    expect(text).toContain(join(CHANGE_REL, 'tasks.md'));
    expect(text).not.toContain('BEFORE changing any code');
  });
});
