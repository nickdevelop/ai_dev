import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const rootDir = resolve(import.meta.dir, "..");
const entry = join(rootDir, "apps/server/src/index.ts");
const outfile = join(rootDir, "apps/desktop/dist/server.mjs");

if (!existsSync(entry)) {
  throw new Error(`Server entry not found: ${entry}`);
}

mkdirSync(dirname(outfile), { recursive: true });

console.log("[build:desktop-server] Bundling apps/server -> apps/desktop/dist/server.mjs (target=node)");

const proc = Bun.spawn(
  [
    process.execPath,
    "build",
    "--target=node",
    "--minify",
    "--external=bun:sqlite",
    "--external=node:sqlite",
    "--external=drizzle-orm/bun-sqlite",
    entry,
    "--outfile",
    outfile,
  ],
  { cwd: rootDir, stdout: "inherit", stderr: "inherit" },
);

const code = await proc.exited;
if (code !== 0) {
  throw new Error(`Desktop server bundle failed with exit code ${code}`);
}

const bytes = statSync(outfile).size;
console.log(`[build:desktop-server] Done: ${outfile} (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
