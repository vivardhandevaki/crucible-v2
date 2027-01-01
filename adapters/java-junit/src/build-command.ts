// Which command drives the build (issue #86). A project's own wrapper pins the exact
// Maven or Gradle version it is built with, so it always wins over an installed tool.
// A wrapper that cannot be executed is an error: falling back to the installed tool
// would quietly judge the project with another version (fail closed, invariant 3).

import { accessSync, constants, existsSync } from 'node:fs';
import { join } from 'node:path';

import type { BuildTool } from './detect.js';
import { WireError } from './wire.js';

const COMMANDS = {
  maven: { installed: 'mvn', wrapper: 'mvnw' },
  gradle: { installed: 'gradle', wrapper: 'gradlew' },
} as const;

/** The command for every call in `cwd`; a wrapper is run from there as `./mvnw`. */
export function buildCommand(tool: BuildTool, cwd: string): string {
  const { installed, wrapper } = COMMANDS[tool];
  const path = join(cwd, wrapper);
  if (!existsSync(path)) return installed;
  try {
    accessSync(path, constants.X_OK);
  } catch {
    throw new WireError(
      `the project has ./${wrapper}, but it cannot be executed. Run \`chmod +x ${wrapper}\` and commit it ` +
        `(\`git update-index --chmod=+x ${wrapper}\`); the installed \`${installed}\` is not used instead, because its version can differ`,
    );
  }
  return `./${wrapper}`;
}
