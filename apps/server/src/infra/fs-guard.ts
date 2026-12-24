import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

function isWithinRoot(target: string, root: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`);
}

/**
 * Ensures a relative or sub-path never escapes the project root directory,
 * including through symlinks (both existing targets and symlinked parent dirs).
 */
export function resolveSafeProjectPath(rootPath: string, targetPath: string): string {
  const normalizedRoot = resolve(rootPath);
  const resolved = resolve(normalizedRoot, targetPath);
  if (!isWithinRoot(resolved, normalizedRoot)) {
    throw new Error(`Path escapes project root: ${targetPath}`);
  }

  if (!existsSync(normalizedRoot)) {
    return resolved;
  }

  const realRoot = realpathSync(normalizedRoot);
  let cursor = resolved;
  while (true) {
    let isPresent = false;
    try {
      lstatSync(cursor);
      isPresent = true;
    } catch {
      isPresent = false;
    }

    if (isPresent) {
      let realCursor: string;
      try {
        realCursor = realpathSync(cursor);
      } catch {
        throw new Error(`Path escapes project root (broken symlink): ${targetPath}`);
      }
      if (!isWithinRoot(realCursor, realRoot)) {
        throw new Error(`Path escapes project root: ${targetPath}`);
      }
      break;
    }

    const parent = dirname(cursor);
    if (parent === cursor || !isWithinRoot(parent, normalizedRoot)) {
      break;
    }
    cursor = parent;
  }

  return resolved;
}
