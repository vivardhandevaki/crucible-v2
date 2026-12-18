// P3-06 acceptance — the first-party adapter ships as one executable whose
// bytes include both the TypeScript wrapper and resolve-helper jar. The
// manifest stays beside it, while the executable sha256 must be byte-identical
// across two clean package builds so a committed lockfile pin is reproducible.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ADAPTER_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKAGE_DIR = join(ADAPTER_ROOT, 'package');
const EXECUTABLE = join(PACKAGE_DIR, 'java-junit.mjs');
const MANIFEST = join(PACKAGE_DIR, 'crucible-adapter.yaml');

const MVN_VERSION = spawnSync('mvn', ['-v'], { encoding: 'utf8' });
const HAS_MVN = MVN_VERSION.status === 0;
/** The JDK Maven will compile with (the `Java version:` line of `mvn -v`). */
const BUILD_JDK_MAJOR = Number(/Java version: (\d+)/.exec(MVN_VERSION.stdout ?? '')?.[1] ?? 0);
/** The JDK the committed package is built with: CI and the CI templates use 17 (U11). */
const PINNED_JDK_MAJOR = 17;

function packageAdapter(): void {
  const result = spawnSync('npm', ['run', 'package'], {
    cwd: ADAPTER_ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`package build failed:\n${result.stderr || result.stdout}`);
  }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe.skipIf(!HAS_MVN)('java-junit deterministic package', () => {
  it('emits one executable plus its manifest with byte-stable executable content', () => {
    packageAdapter();
    expect(existsSync(EXECUTABLE)).toBe(true);
    expect(existsSync(MANIFEST)).toBe(true);
    expect(statSync(EXECUTABLE).mode & 0o111).not.toBe(0);
    const first = sha256(EXECUTABLE);

    packageAdapter();
    const second = sha256(EXECUTABLE);

    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
    expect(readFileSync(EXECUTABLE, 'utf8')).toContain('CRUCIBLE_EMBEDDED_HELPER_JAR');
  }, 300_000);
});

describe.skipIf(!HAS_MVN)('java-junit package reproducibility (U11)', () => {
  it('the embedded helper jar manifest names neither the build JDK nor the build tool', () => {
    packageAdapter();
    const source = readFileSync(EXECUTABLE, 'utf8');
    const base64 = /CRUCIBLE_EMBEDDED_HELPER_JAR = "([^"]+)"/.exec(source)?.[1];
    expect(base64).toBeDefined();
    const scratch = mkdtempSync(join(tmpdir(), 'crucible-jar-manifest-'));
    try {
      const jar = join(scratch, 'helper.jar');
      writeFileSync(jar, Buffer.from(base64!, 'base64'));
      const manifest = spawnSync('unzip', ['-p', jar, 'META-INF/MANIFEST.MF'], {
        encoding: 'utf8',
      });
      expect(manifest.status).toBe(0);
      expect(manifest.stdout).toContain('Main-Class: com.crucible.junit.ResolveHelper');
      expect(manifest.stdout).not.toMatch(/Build-Jdk|Created-By|Built-By/);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 300_000);

  it('--check refuses to assert reproducibility on a non-pinned JDK (exit 2, names the pin)', () => {
    if (BUILD_JDK_MAJOR === PINNED_JDK_MAJOR) return; // exercised by the next test instead
    const result = spawnSync('node', ['scripts/package.mjs', '--check'], {
      cwd: ADAPTER_ROOT,
      encoding: 'utf8',
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(`JDK ${String(PINNED_JDK_MAJOR)}`);
  }, 300_000);

  it.skipIf(BUILD_JDK_MAJOR !== PINNED_JDK_MAJOR)(
    '--check passes when the committed package is a clean rebuild and fails when it is not, never writing',
    () => {
      const runCheck = () =>
        spawnSync('node', ['scripts/package.mjs', '--check'], {
          cwd: ADAPTER_ROOT,
          encoding: 'utf8',
          maxBuffer: 20 * 1024 * 1024,
        });
      packageAdapter(); // a known-good committed-shaped package from this JDK
      const good = readFileSync(EXECUTABLE);
      try {
        const ok = runCheck();
        expect(ok.stderr).toBe('');
        expect(ok.status).toBe(0);
        expect(readFileSync(EXECUTABLE).equals(good)).toBe(true);

        // Tamper with the "committed" bytes: --check must report the drift and leave them.
        const tampered = Buffer.concat([good, Buffer.from('\n// drift\n')]);
        writeFileSync(EXECUTABLE, tampered);
        const bad = runCheck();
        expect(bad.status).toBe(1);
        expect(bad.stderr).toContain('not reproducible');
        expect(bad.stderr).toMatch(/[0-9a-f]{64}/);
        expect(readFileSync(EXECUTABLE).equals(tampered)).toBe(true);
      } finally {
        writeFileSync(EXECUTABLE, good);
      }
    },
    300_000,
  );
});
