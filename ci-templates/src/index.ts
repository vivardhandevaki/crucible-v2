// CI templates workspace — the reusable Crucible enforcement workflow, shipped as
// data and validated by tests (P1-15).
//
// The workflow file (../crucible.yml) runs `crucible verify` with enforcement
// config read from the *target* branch (charter §The Target-Branch Rule,
// invariant #7). It is YAML data, not code; this module only exposes its name +
// absolute path so the structural test (crucible-template.test.ts) can assert its
// invariant-#7 shape without hard-coding paths.

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Filename of the reusable Crucible CI workflow shipped from this workspace. */
export const CI_TEMPLATE_FILE = 'crucible.yml';

/** Compatibility alias: the advisory template now provisions supported Node and Java runtimes. */
export const JAVA_JUNIT_CI_TEMPLATE_FILE = CI_TEMPLATE_FILE;

/** Organization/enterprise ruleset workflow; install only in a separately trusted repo. */
export const REQUIRED_CI_TEMPLATE_FILE = 'crucible-required.yml';
/** Optional separate workflow; never installed as local merge authority. */
export const AI_REVIEW_CI_TEMPLATE_FILE = 'crucible-ai-review.yml';

// src/index.ts (or dist/index.js) → workspace root, where crucible.yml lives.
const moduleDir = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = existsSync(join(moduleDir, 'assets', 'ci-templates', CI_TEMPLATE_FILE))
  ? join(moduleDir, 'assets', 'ci-templates')
  : dirname(moduleDir);

/** Absolute path to the reusable Crucible enforcement workflow. */
export const CI_TEMPLATE_PATH = join(workspaceRoot, CI_TEMPLATE_FILE);

/** Absolute path to the JVM/Testcontainers-ready enforcement workflow. */
export const JAVA_JUNIT_CI_TEMPLATE_PATH = CI_TEMPLATE_PATH;

/** Absolute path to the separately trusted required-workflow template. */
export const REQUIRED_CI_TEMPLATE_PATH = join(workspaceRoot, REQUIRED_CI_TEMPLATE_FILE);
export const AI_REVIEW_CI_TEMPLATE_PATH = join(workspaceRoot, AI_REVIEW_CI_TEMPLATE_FILE);

/** Select the shipped workflow from the enforcement adapter, never convenience config. */
export function ciTemplatePathForAdapter(adapter: string): string {
  void adapter;
  return CI_TEMPLATE_PATH;
}
