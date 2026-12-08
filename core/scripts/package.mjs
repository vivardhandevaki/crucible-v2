// Create the self-contained project-local Crucible release directory. The
// inputs are built workspace JavaScript; TypeScript/source-only trees are
// intentionally rejected by packageFrameworkDistribution.

import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { packageFrameworkDistribution } from '../dist/framework/distribution.js';

const coreRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = dirname(coreRoot);
const prepared = mkdtempSync(join(tmpdir(), 'crucible-framework-release-'));

/** Replace OpenSpec's runtime package.json version reads with the pinned literal. */
function embedOpenSpecVersion() {
  const packageRoot = join(repositoryRoot, 'node_modules', '@fission-ai', 'openspec');
  const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  const lookup = /require\(\s*['"]\.\.\/\.\.\/package\.json['"]\s*\)/g;
  return {
    name: 'crucible-embed-openspec-version',
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /@fission-ai[\\/]openspec[\\/]dist[\\/].*\.js$/ }, (args) => ({
        contents: readFileSync(args.path, 'utf8').replace(
          lookup,
          `(${JSON.stringify({ version })})`,
        ),
        loader: 'js',
      }));
    },
  };
}

try {
  mkdirSync(join(prepared, 'dist', 'cli'), { recursive: true });
  await build({
    entryPoints: [join(coreRoot, 'dist', 'cli', 'bin.js')],
    outfile: join(prepared, 'dist', 'cli', 'bin.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    legalComments: 'none',
    sourcemap: false,
    banner: {
      js: 'import { createRequire as __crucibleCreateRequire } from "node:module"; const require = __crucibleCreateRequire(import.meta.url);',
    },
  });
  await build({
    entryPoints: [join(coreRoot, 'dist', 'ci', 'ai-review-entry.js')],
    outfile: join(prepared, 'ai-review.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    legalComments: 'none',
    sourcemap: false,
    banner: {
      js: 'import { createRequire as __crucibleCreateRequire } from "node:module"; const require = __crucibleCreateRequire(import.meta.url);',
    },
  });
  await build({
    entryPoints: [
      join(repositoryRoot, 'node_modules', '@fission-ai', 'openspec', 'bin', 'openspec.js'),
    ],
    outfile: join(prepared, 'openspec.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    legalComments: 'none',
    sourcemap: false,
    // OpenSpec is ESM and calls createRequire(import.meta.url) at module load.
    // A CJS bundle has no import.meta, so esbuild would leave it `{}` and the
    // packaged runtime would crash before validate/archive (found by P4R-13).
    // Its runtime `require('../../package.json')` version lookups would also
    // resolve beside the installed bundle, i.e. the consumer's own package.json:
    // an ambient input. Embed the exact pinned OpenSpec version instead.
    // The module URL is a sibling path, not __filename: cli/index.js runs main()
    // when argv[1] equals its own module path, and bin/openspec.js runs it too,
    // so __filename would execute every OpenSpec command twice.
    define: { 'import.meta.url': '__crucibleImportMetaUrl' },
    banner: {
      js: 'var __crucibleImportMetaUrl = require("node:url").pathToFileURL(require("node:path").join(__dirname, "openspec-module.cjs")).href;',
    },
    plugins: [embedOpenSpecVersion()],
  });
  cpSync(join(coreRoot, 'assets'), join(prepared, 'assets'), { recursive: true });
  cpSync(join(repositoryRoot, 'schemas'), join(prepared, 'assets', 'schemas'), {
    recursive: true,
    filter: (path) =>
      !path.includes('/dist') && !path.endsWith('.ts') && !path.endsWith('vitest.config.ts'),
  });
  mkdirSync(join(prepared, 'assets', 'ci-templates'), { recursive: true });
  for (const name of ['crucible.yml', 'crucible-required.yml', 'crucible-ai-review.yml']) {
    copyFileSync(
      join(repositoryRoot, 'ci-templates', name),
      join(prepared, 'assets', 'ci-templates', name),
    );
  }
  cpSync(
    join(repositoryRoot, 'adapters', 'java-junit', 'package'),
    join(prepared, 'adapters', 'java-junit'),
    {
      recursive: true,
    },
  );
  cpSync(join(coreRoot, 'package.json'), join(prepared, 'package.json'));
  packageFrameworkDistribution({ source: prepared, output: join(coreRoot, 'package') });
} finally {
  rmSync(prepared, { recursive: true, force: true });
}
