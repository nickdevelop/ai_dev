import { resolve, sep } from "node:path";

/**
 * Ensures a relative or sub-path never escapes the project root directory.
 */
export function resolveSafeProjectPath(rootPath: string, targetPath: string): string {
  const normalizedRoot = resolve(rootPath);
  const resolved = resolve(normalizedRoot, targetPath);
  if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}${sep}`)) {
    throw new Error(`Path escapes project root: ${targetPath}`);
  }
  return resolved;
}
