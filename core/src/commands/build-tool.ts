// The build command a Java project will be judged with, for `init` and `doctor` to
// show (issue #86). The java-junit adapter makes the same choice for itself and is
// the one that enforces it; core never imports an adapter.

import { accessSync, constants, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface BuildTool {
  /** `./mvnw`, `./gradlew`, or the installed `mvn` / `gradle`. */
  command: string;
  /** Set when the project's wrapper exists but lacks execute permission. */
  blockedWrapper?: string;
}

/** Maven wins when both build files exist, as in the adapter. Undefined: neither does. */
export function detectBuildTool(root: string): BuildTool | undefined {
  if (existsSync(join(root, 'pom.xml'))) return choose(root, 'mvn', 'mvnw');
  const gradle =
    existsSync(root) && readdirSync(root).some((f) => /^(build|settings)\.gradle/.test(f));
  return gradle ? choose(root, 'gradle', 'gradlew') : undefined;
}

function choose(root: string, installed: string, wrapper: string): BuildTool {
  const path = join(root, wrapper);
  if (!existsSync(path)) return { command: installed };
  try {
    accessSync(path, constants.X_OK);
    return { command: `./${wrapper}` };
  } catch {
    return { command: `./${wrapper}`, blockedWrapper: wrapper };
  }
}
