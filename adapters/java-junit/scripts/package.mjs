// Build the P3-06 single-file java-junit executable deterministically:
//   1. clean-package the shaded Launcher helper;
//   2. bundle the TS wrapper with esbuild;
//   3. alias embedded-helper.ts with the jar's base64 bytes + sha256;
//   4. copy the manifest beside the one executable.
//
// Reproducibility (U11): the helper jar's bytes depend on the compiling JDK major
// (javac emits different class files across majors), so the committed package is
// built with JDK 17 — the version CI and the CI templates run. `--check` rebuilds
// into staging and compares against the committed bytes without writing; it
// refuses (exit 2) on any other JDK major rather than report a false drift.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/** The JDK major the committed package is built with (matches CI + templates). */
const PINNED_JDK_MAJOR = 17;
const checkOnly = process.argv.includes('--check');

const adapterRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const helperRoot = join(adapterRoot, 'resolve-helper');
const buildRoot = mkdtempSync(join(tmpdir(), 'crucible-java-junit-build-'));
cpSync(join(helperRoot, 'pom.xml'), join(buildRoot, 'pom.xml'));
cpSync(join(helperRoot, 'src'), join(buildRoot, 'src'), { recursive: true });
const helperJar = join(buildRoot, 'target', 'resolve-helper.jar');
const packageDir = join(adapterRoot, 'package');
const stagingDir = mkdtempSync(join(tmpdir(), 'crucible-java-junit-package-'));
const stagedExecutable = join(stagingDir, 'java-junit.mjs');
const executable = join(packageDir, 'java-junit.mjs');

// The JDK Maven compiles with, as Maven itself reports it.
const mvnVersion = spawnSync('mvn', ['-v'], { encoding: 'utf8' });
const buildJdkMajor = Number(/Java version: (\d+)/.exec(mvnVersion.stdout ?? '')?.[1] ?? 0);
if (checkOnly && buildJdkMajor !== PINNED_JDK_MAJOR) {
  process.stderr.write(
    `package --check: the committed package is built with JDK ${PINNED_JDK_MAJOR}, but Maven is using JDK ${buildJdkMajor || 'unknown'}. ` +
      `Re-run with JAVA_HOME pointing at a JDK ${PINNED_JDK_MAJOR}; reproducibility is only asserted there.\n`,
  );
  rmSync(buildRoot, { recursive: true, force: true });
  rmSync(stagingDir, { recursive: true, force: true });
  process.exit(2);
}
if (!checkOnly && buildJdkMajor !== PINNED_JDK_MAJOR) {
  process.stderr.write(
    `package: warning — building with JDK ${buildJdkMajor || 'unknown'}; the committed package is built with JDK ${PINNED_JDK_MAJOR}, ` +
      `so these bytes will differ from it (U11). Rebuild under JDK ${PINNED_JDK_MAJOR} before committing the package.\n`,
  );
}

const maven = spawnSync('mvn', ['-q', 'clean', 'package'], {
  cwd: buildRoot,
  encoding: 'utf8',
  maxBuffer: 20 * 1024 * 1024,
});
if (maven.error || maven.status !== 0) {
  process.stderr.write(maven.stderr || maven.stdout || String(maven.error));
  rmSync(buildRoot, { recursive: true, force: true });
  rmSync(stagingDir, { recursive: true, force: true });
  process.exit(1);
}

const jar = readFileSync(helperJar);
const base64 = jar.toString('base64');
const sha256 = createHash('sha256').update(jar).digest('hex');

mkdirSync(packageDir, { recursive: true });

await build({
  absWorkingDir: adapterRoot,
  entryPoints: ['src/cli.ts'],
  outfile: stagedExecutable,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  charset: 'ascii',
  legalComments: 'none',
  sourcemap: false,
  plugins: [
    {
      name: 'embed-resolve-helper',
      setup(buildApi) {
        buildApi.onResolve({ filter: /^\.\/embedded-helper\.js$/ }, () => ({
          path: 'embedded-helper',
          namespace: 'crucible',
        }));
        buildApi.onLoad({ filter: /.*/, namespace: 'crucible' }, () => ({
          contents:
            `export const CRUCIBLE_EMBEDDED_HELPER_JAR = ${JSON.stringify(base64)};\n` +
            `export const CRUCIBLE_EMBEDDED_HELPER_SHA256 = ${JSON.stringify(sha256)};\n`,
          loader: 'js',
        }));
      },
    },
  ],
});

chmodSync(stagedExecutable, 0o755);
if (checkOnly) {
  const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const stagedSha = sha(stagedExecutable);
  const committedSha = existsSync(executable) ? sha(executable) : '(missing)';
  rmSync(buildRoot, { recursive: true, force: true });
  const identical = stagedSha === committedSha;
  rmSync(stagingDir, { recursive: true, force: true });
  if (!identical) {
    process.stderr.write(
      `package --check: the committed package is not reproducible from source on JDK ${PINNED_JDK_MAJOR}.\n` +
        `  committed: ${committedSha}\n  rebuilt:   ${stagedSha}\n` +
        `Run \`npm run package --workspace @crucible/adapter-java-junit\` under JDK ${PINNED_JDK_MAJOR} and commit the result.\n`,
    );
    process.exit(1);
  }
  process.exit(0);
}
const stagedManifest = join(stagingDir, 'crucible-adapter.yaml');
copyFileSync(join(adapterRoot, 'crucible-adapter.yaml'), stagedManifest);
// Atomic file replacement keeps readers on either the old or new complete
// deterministic package even when separate test projects build concurrently.
renameSync(stagedExecutable, executable);
renameSync(stagedManifest, join(packageDir, 'crucible-adapter.yaml'));
rmSync(buildRoot, { recursive: true, force: true });
rmSync(stagingDir, { recursive: true, force: true });
