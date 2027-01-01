// P4R-12 acceptance: a framework (judge) transition is a separate, human-
// confirmed maintenance transaction over a closed managed set, and B's trusted
// CI human-gates it instead of letting the new judge authorize itself.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildProgram } from '../src/cli/program.js';
import {
  confirmFrameworkTransition,
  renderFrameworkUpdate,
} from '../src/commands/framework.cli.js';
import { runCiVerification } from '../src/commands/ci-verify.js';
import type { CiTrustPartition } from '../src/ci/trust.js';
import {
  installFrameworkDistribution,
  packageFrameworkDistribution,
  resolveFrameworkEntrypoint,
} from '../src/framework/distribution.js';
import {
  FRAMEWORK_MANAGED_PATHS,
  classifyFrameworkTransition,
  isFrameworkManagedPath,
  updateFramework,
  type FrameworkUpdatePlan,
} from '../src/framework/maintenance.js';
import { loadFrameworkPin } from '../src/framework/pin.js';
import { renderWorkflow } from '../src/skills/workflow.js';
import { isCrucibleError } from '../src/util/errors.js';

let scratch: string;
let consumer: string;
let current: { release: string; content_hash: string };
let next: { release: string; content_hash: string; dir: string };

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.test',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.test',
    },
  }).trim();
}

function put(root: string, path: string, text: string): void {
  const file = join(root, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
}

function release(
  version: string,
  marker: string,
): { release: string; content_hash: string; dir: string } {
  const source = join(scratch, `source-${version}`);
  put(source, 'dist/cli/bin.js', `process.stdout.write(${JSON.stringify(marker)} + "\\n");\n`);
  put(source, 'assets/context/propose.md', `# Role: propose (${marker})\n`);
  put(source, 'openspec.cjs', 'process.exitCode = 0;\n');
  put(source, 'package.json', JSON.stringify({ name: '@crucible/core', version }) + '\n');
  if (marker === 'new') put(source, 'assets/context/review.md', '# Role: review\n');
  const dir = join(scratch, `release-${version}`);
  const { pin } = packageFrameworkDistribution({ source, output: dir });
  return { release: pin.release, content_hash: pin.content_hash, dir };
}

/** Byte snapshot of every file under the given roots, for exact no-change proof. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (name === '.git') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) visit(path);
      else
        out[relative(root, path)] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  visit(root);
  return out;
}

function changedPaths(root: string): string[] {
  // Untrimmed -z output: a leading status space is part of each entry.
  return execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(3));
}

async function expectCode(promise: Promise<unknown> | (() => unknown), code: string) {
  let caught: unknown;
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (error) {
    caught = error;
  }
  expect(isCrucibleError(caught), String(caught)).toBe(true);
  expect((caught as { code: string }).code).toBe(code);
}

const accept = async (): Promise<boolean> => true;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'crucible-p4r-12-'));
  const old = release('1.2.3', 'old');
  current = { release: old.release, content_hash: old.content_hash };
  next = release('1.3.0', 'new');
  consumer = join(scratch, 'consumer');
  mkdirSync(consumer);
  git(consumer, 'init', '-q', '-b', 'main');
  installFrameworkDistribution({ root: consumer, source: old.dir });
  put(consumer, 'crucible.yaml', 'version: 1\n');
  put(consumer, 'src/app.txt', 'product\n');
  put(consumer, '.codex/skills/crucible-propose/SKILL.md', '# skill\n');
  git(consumer, 'add', '-A');
  git(consumer, 'commit', '-q', '-m', 'baseline');
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function request(
  overrides: Partial<{ release: string; contentHash: string; source: string }> = {},
) {
  return {
    root: consumer,
    source: next.dir,
    release: next.release,
    contentHash: next.content_hash,
    ...overrides,
  };
}

describe('P4R-12 local maintenance transaction', () => {
  it('stages only the new immutable pin and deterministic managed bytes after confirmation', async () => {
    const confirm = vi.fn(accept);
    const report = await updateFramework(request(), { confirm });

    expect(report.status).toBe('updated');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(loadFrameworkPin(join(consumer, '.crucible', 'framework.lock.json'))).toMatchObject({
      release: '1.3.0',
      content_hash: next.content_hash,
    });
    expect(resolveFrameworkEntrypoint(consumer)).toContain(join('.crucible', 'framework'));
    const changed = changedPaths(consumer);
    expect(changed.length).toBeGreaterThan(0);
    for (const path of changed) expect(isFrameworkManagedPath(path), path).toBe(true);

    // The judge transition invents no product governance artifacts.
    expect(existsSync(join(consumer, 'openspec'))).toBe(false);
    expect(git(consumer, 'rev-list', '--count', 'HEAD')).toBe('1');
  });

  it('renders the exact, byte-stable diff before any write', async () => {
    const plans: FrameworkUpdatePlan[] = [];
    const before = snapshot(consumer);
    for (let i = 0; i < 2; i += 1) {
      const report = await updateFramework(request(), {
        confirm: async (plan) => {
          plans.push(plan);
          expect(snapshot(consumer)).toEqual(before);
          return false;
        },
      });
      expect(report.status).toBe('declined');
    }
    expect(plans[0]!.text).toBe(plans[1]!.text);
    const plan = plans[0]!;
    expect(plan.from).toMatchObject(current);
    expect(plan.to).toMatchObject({ release: next.release, content_hash: next.content_hash });
    expect(plan.authorizes_itself).toBe(false);
    expect(plan.text).toContain(current.content_hash);
    expect(plan.text).toContain(next.content_hash);
    expect(plan.text).toContain('- ');
    expect(plan.text).toContain('+ ');
    expect(plan.text).toMatch(/A \.crucible\/framework\/assets\/context\/review\.md/);
    expect(plan.text).toMatch(/M \.crucible\/framework\.lock\.json/);
    for (const change of plan.changes) {
      expect(isFrameworkManagedPath(change.path), change.path).toBe(true);
      if (change.kind !== 'removed') expect(change.after).toMatch(/^[0-9a-f]{64}$/);
      if (change.kind !== 'added') expect(change.before).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(snapshot(consumer)).toEqual(before);
  });

  it.each(['latest', '^1.3.0', '1.3', 'v1.3.0', 'main'])(
    'rejects a mutable or malformed release %s',
    async (rel) => {
      const before = snapshot(consumer);
      await expectCode(
        updateFramework(request({ release: rel }), { confirm: accept }),
        'INVALID_FRAMEWORK_PIN',
      );
      expect(snapshot(consumer)).toEqual(before);
    },
  );

  it.each(['', 'abc', 'A'.repeat(64), 'main'])(
    'rejects a mutable or malformed hash %j',
    async (hash) => {
      await expectCode(
        updateFramework(request({ contentHash: hash }), { confirm: accept }),
        'INVALID_FRAMEWORK_PIN',
      );
    },
  );

  it('rejects an unreachable source, a drifted package, and a pin/package mismatch', async () => {
    const before = snapshot(consumer);
    await expectCode(
      updateFramework(request({ source: join(scratch, 'missing') }), { confirm: accept }),
      'FRAMEWORK_UNREACHABLE',
    );
    await expectCode(
      updateFramework(request({ contentHash: current.content_hash }), { confirm: accept }),
      'FRAMEWORK_UPDATE_PIN_MISMATCH',
    );
    const drifted = join(scratch, 'drifted');
    cpSync(next.dir, drifted, { recursive: true });
    writeFileSync(join(drifted, 'crucible.mjs'), 'process.exitCode = 0;\n');
    await expectCode(
      updateFramework(request({ source: drifted }), { confirm: accept }),
      'FRAMEWORK_CONTENT_DRIFT',
    );
    expect(snapshot(consumer)).toEqual(before);
  });

  it('refuses dirty tracked input, staged input, and stray managed bytes', async () => {
    put(consumer, 'src/app.txt', 'edited product\n');
    await expectCode(updateFramework(request(), { confirm: accept }), 'FRAMEWORK_UPDATE_DIRTY');
    git(consumer, 'add', 'src/app.txt');
    await expectCode(updateFramework(request(), { confirm: accept }), 'FRAMEWORK_UPDATE_DIRTY');
    git(consumer, 'reset', '-q', '--hard');

    put(consumer, '.crucible/framework/extra.js', 'stray\n');
    await expectCode(updateFramework(request(), { confirm: accept }), 'FRAMEWORK_UPDATE_DIRTY');
  });

  it('runs only from the repository root', async () => {
    await expectCode(
      updateFramework(request({ root: join(consumer, 'src') } as never), { confirm: accept }),
      'FRAMEWORK_UPDATE_NOT_REPOSITORY_ROOT',
    );
  });

  it('writes nothing when the human declines', async () => {
    const before = snapshot(consumer);
    const report = await updateFramework(request(), { confirm: async () => false });
    expect(report.status).toBe('declined');
    expect(snapshot(consumer)).toEqual(before);
    expect(changedPaths(consumer)).toEqual([]);
  });

  it('rolls back every managed byte when a write is interrupted', async () => {
    const before = snapshot(consumer);
    let writes = 0;
    await expectCode(
      updateFramework(request(), {
        confirm: accept,
        afterManagedWrite: () => {
          writes += 1;
          if (writes === 2) throw new Error('disk full');
        },
      }),
      'FRAMEWORK_UPDATE_ROLLED_BACK',
    );
    expect(writes).toBe(2);
    expect(snapshot(consumer)).toEqual(before);
    expect(changedPaths(consumer)).toEqual([]);
    expect(resolveFrameworkEntrypoint(consumer)).toBeTruthy();
  });

  it('reports the current pin as a no-op without asking', async () => {
    const confirm = vi.fn(accept);
    const old = join(scratch, 'release-1.2.3');
    const report = await updateFramework(
      request({ source: old, release: current.release, contentHash: current.content_hash }),
      { confirm },
    );
    expect(report.status).toBe('unchanged');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('owns a closed managed set that excludes product governance surfaces', () => {
    expect([...FRAMEWORK_MANAGED_PATHS]).toEqual([
      '.crucible/framework.lock.json',
      '.crucible/framework',
      '.crucible/bin',
    ]);
    for (const path of [
      'crucible.yaml',
      '.crucible/settings.yaml',
      '.crucible/rubric.yaml',
      '.crucible/adapters.lock.json',
      '.crucible/adapters/java-junit/java-junit.mjs',
      '.crucible/context/propose.md',
      '.crucible/framework-other',
      '.codex/skills/crucible-propose/SKILL.md',
      '.claude/commands/crucible-propose.md',
      'openspec/schemas/crucible/schema.yaml',
      'openspec/changes/archive/2026-01-01-x/oracles.md',
      '.github/workflows/crucible.yml',
      'src/app.txt',
    ]) {
      expect(isFrameworkManagedPath(path), path).toBe(false);
    }
  });
});

describe('P4R-12 human-only terminal edge', () => {
  const plan = { to: { release: '1.3.0' }, text: 'plan\n' } as FrameworkUpdatePlan;

  it('has no non-interactive bypass and is not an agent workflow', () => {
    const framework = buildProgram().commands.find((command) => command.name() === 'framework');
    const update = framework?.commands.find((command) => command.name() === 'update');
    expect(update).toBeDefined();
    const flags = update!.options.map((option) => option.long);
    expect(flags).toEqual(expect.arrayContaining(['--from', '--release', '--sha256']));
    expect(flags).not.toContain('--yes');
    const workflow = renderWorkflow();
    for (const text of [...Object.values(workflow.codex), ...Object.values(workflow.claude)]) {
      expect(text).not.toMatch(/framework update/);
    }
  });

  it('fails closed without a terminal and requires the exact release typed back', async () => {
    const write = vi.fn();
    await expectCode(
      confirmFrameworkTransition(plan, { isTTY: false, ask: async () => '1.3.0', write }),
      'FRAMEWORK_UPDATE_CONFIRMATION_REQUIRED',
    );
    expect(
      await confirmFrameworkTransition(plan, { isTTY: true, ask: async () => 'y', write }),
    ).toBe(false);
    expect(
      await confirmFrameworkTransition(plan, { isTTY: true, ask: async () => '1.3.0', write }),
    ).toBe(true);
    expect(write).toHaveBeenCalledWith('plan\n');
  });
});

describe('P4R-12 trusted CI transition', () => {
  let base: string;
  let candidate: string;

  beforeEach(async () => {
    base = join(scratch, 'base');
    candidate = join(scratch, 'candidate');
    cpSync(consumer, base, { recursive: true });
    await updateFramework(request(), { confirm: accept });
    cpSync(consumer, candidate, { recursive: true });
  });

  const managed = (): string[] => changedPaths(consumer);

  it('human-gates a well-formed transition without executing or trusting H', () => {
    const transition = classifyFrameworkTransition({
      baseRoot: base,
      candidateRoot: candidate,
      changedPaths: managed(),
    });
    expect(transition).toEqual({
      status: 'human-gate-required',
      code: 'FRAMEWORK_MAINTENANCE_HUMAN_GATE',
      from: expect.objectContaining(current),
      to: expect.objectContaining({ release: next.release, content_hash: next.content_hash }),
      authorized_by_candidate: false,
    });
  });

  it('ignores candidates that touch no managed path', () => {
    expect(
      classifyFrameworkTransition({
        baseRoot: base,
        candidateRoot: base,
        changedPaths: ['src/app.txt'],
      }),
    ).toBeUndefined();
  });

  it.each([
    'src/app.txt',
    'test/app.test.txt',
    'crucible.yaml',
    '.crucible/rubric.yaml',
    '.crucible/adapters.lock.json',
    'openspec/schemas/crucible/schema.yaml',
    'openspec/changes/archive/2026-01-01-x/oracles.md',
    '.codex/skills/crucible-propose/SKILL.md',
    '.github/workflows/crucible.yml',
  ])('refuses to mix %s into the maintenance transaction', (extra) => {
    expect(() =>
      classifyFrameworkTransition({
        baseRoot: base,
        candidateRoot: candidate,
        changedPaths: [...managed(), extra],
      }),
    ).toThrowError(expect.objectContaining({ code: 'FRAMEWORK_MAINTENANCE_MIXED' }));
  });

  it('rejects managed byte edits without a pin transition', () => {
    const tampered = join(scratch, 'tampered');
    cpSync(base, tampered, { recursive: true });
    put(tampered, '.crucible/framework/crucible.mjs', 'tampered\n');
    expect(() =>
      classifyFrameworkTransition({
        baseRoot: base,
        candidateRoot: tampered,
        changedPaths: ['.crucible/framework/crucible.mjs'],
      }),
    ).toThrowError(expect.objectContaining({ code: 'FRAMEWORK_MANAGED_BYTES_WITHOUT_PIN' }));
  });

  it('rejects H bytes that are not exactly the staged release', () => {
    put(candidate, '.crucible/framework/crucible.mjs', 'tampered\n');
    expect(() =>
      classifyFrameworkTransition({
        baseRoot: base,
        candidateRoot: candidate,
        changedPaths: managed(),
      }),
    ).toThrowError(expect.objectContaining({ code: 'FRAMEWORK_CONTENT_DRIFT' }));
  });

  it('rejects a launcher that B would not have staged', () => {
    put(candidate, '.crucible/bin/crucible', '#!/bin/sh\nexit 0\n');
    expect(() =>
      classifyFrameworkTransition({
        baseRoot: base,
        candidateRoot: candidate,
        changedPaths: managed(),
      }),
    ).toThrowError(expect.objectContaining({ code: 'FRAMEWORK_LAUNCHER_MISMATCH' }));
  });

  it('rejects a malformed candidate lock', () => {
    put(candidate, '.crucible/framework.lock.json', '{"version":2,"release":"latest"}\n');
    expect(() =>
      classifyFrameworkTransition({
        baseRoot: base,
        candidateRoot: candidate,
        changedPaths: managed(),
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_FRAMEWORK_PIN' }));
  });

  it('reports a red, human-gated CI result and invents no product oracle', async () => {
    const discoverArchives = vi.fn(() => []);
    const partition = {
      version: 1,
      event: 'pull_request',
      repository: 'acme/widget',
      base: { repository: 'acme/widget', ref: 'refs/heads/main', sha: '1'.repeat(40), root: base },
      candidate: { repository: 'acme/widget', sha: '2'.repeat(40), root: candidate },
    } as unknown as CiTrustPartition;
    const report = await runCiVerification(partition, {
      changedPaths: () => managed(),
      discoverArchives,
      verifyArchive: async () => {
        throw new Error('no product verification for a judge transition');
      },
    });
    expect(report.verdict).toBe('fail');
    expect(report.changes).toEqual([]);
    expect(report.framework_transition).toMatchObject({
      code: 'FRAMEWORK_MAINTENANCE_HUMAN_GATE',
      authorized_by_candidate: false,
    });
    expect(discoverArchives).not.toHaveBeenCalled();
  });
});

describe('P4R-12 legacy boundary', () => {
  it('reintroduces no bootstrap, finalization, or archive-recovery classifier', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const offenders: string[] = [];
    const visit = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) visit(path);
        else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) {
          if (/bootstrap|finaliz|archive[-_ ]?recovery/i.test(readFileSync(path, 'utf8')))
            offenders.push(relative(src, path));
        }
      }
    };
    visit(src);
    expect(offenders).toEqual([]);
  });
});

describe('issue #88 — the files init generates follow a framework update', () => {
  const pin = (release: string) => ({
    version: 2 as const,
    package: '@crucible/core' as const,
    release,
    content_hash: 'a'.repeat(64),
  });

  it('the update names the separate step that refreshes the guide, skills and AGENTS.md', () => {
    const text = renderFrameworkUpdate({
      status: 'updated',
      from: pin('1.2.0'),
      to: pin('1.3.0'),
    });
    expect(text).toContain('`.crucible/bin/crucible init`');
    expect(text).toMatch(/after .* merged/i);
    expect(text).toContain('standalone maintenance PR');
    // `--yes` would also replace a customized crucible.yaml.
    expect(text).not.toContain('--yes');
  });
});
