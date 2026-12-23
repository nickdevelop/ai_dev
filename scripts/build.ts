import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const TARGETS = {
  "linux-x64": { bunTarget: "bun-linux-x64", outfile: "dist/bin/platform-linux-x64" },
  "linux-arm64": { bunTarget: "bun-linux-arm64", outfile: "dist/bin/platform-linux-arm64" },
  "windows-x64": { bunTarget: "bun-windows-x64", outfile: "dist/bin/platform-windows-x64.exe" },
} as const;

type TargetKey = keyof typeof TARGETS;

// Build-time frontend/electron tooling that is NEVER bundled into apps/server binary
const BUILD_ONLY_PREFIXES = [
  "esbuild",
  "@esbuild",
  "rollup",
  "@rollup",
  "rolldown",
  "@rolldown",
  "@tailwindcss",
  "vite",
  "lightningcss",
  "lightningcss-",
  "@one-ini",
  "editorconfig",
  "@vscode",
  "monaco-editor",
  "electron",
  "fsevents",
  "@parcel",
  "@swc",
  "napi-windows-process-start-time",
];

// Optional codec artifacts pulled by @tencent-weclaw/weclaw-channel-sdk's
// optionalDependencies (silk-wasm) — never loaded for text-only bot channels.
// Controlled .wasm artifacts required by @earendil-works/pi-coding-agent
// (cross-platform bytecode, zero ABI-bound .node addons loaded by server SDK).
const OPTIONAL_RUNTIME_PREFIXES = [
  "silk-wasm",
  "quickjs-wasi",
  "@silvia-odwyer/photon-node",
  "@earendil-works/pi-coding-agent/examples",
  "@earendil-works/pi-tui/native",
];

function isBuildOnlyPackage(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  return [...BUILD_ONLY_PREFIXES, ...OPTIONAL_RUNTIME_PREFIXES].some(
    (prefix) =>
      normalized.includes(`/node_modules/${prefix}`) ||
      normalized.includes(`/.bun/${prefix.replace("/", "+")}`)
  );
}

function scanForServerNativeArtifacts(dir: string, hits: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return hits;
  }
  for (const name of entries) {
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      scanForServerNativeArtifacts(full, hits);
    } else if ((name.endsWith(".node") || name.endsWith(".wasm")) && !isBuildOnlyPackage(full)) {
      hits.push(full);
    }
  }
  return hits;
}

function resolveRequestedTargets(): TargetKey[] {
  const arg = process.argv.find((a) => a.startsWith("--target="))?.split("=")[1] ?? "current";
  if (arg === "all") return ["linux-x64", "linux-arm64", "windows-x64"];
  if (arg === "current") {
    if (process.platform === "win32") return ["windows-x64"];
    return process.arch === "arm64" ? ["linux-arm64"] : ["linux-x64"];
  }
  if (arg in TARGETS) return [arg as TargetKey];
  throw new Error(`Unsupported target: ${arg}. Use current | all | linux-x64 | linux-arm64 | windows-x64`);
}

async function runStep(cmd: string[], cwd?: string) {
  const proc = Bun.spawn(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`Command failed (${code}): ${cmd.join(" ")}`);
  }
}

// Gate 1: Zero native addon check for server runtime dependencies
const nativeHits = scanForServerNativeArtifacts("node_modules");
if (nativeHits.length > 0) {
  console.error("[build] Server native addon gate FAILED. Found disallowed .node/.wasm artifacts:");
  for (const h of nativeHits) console.error("  -", h);
  process.exit(1);
}
console.log("[build] Server native addon gate PASS (0 .node / 0 .wasm files in server runtime deps).");

// Gate 2: Full-workspace TypeScript check (unless --skip-typecheck)
if (!process.argv.includes("--skip-typecheck")) {
  console.log("[build] Running workspace typecheck (server + web + desktop)...");
  await runStep([process.execPath, "run", "typecheck"]);
}

// Step 2: Build apps/web SPA via Bun runtime (unless --skip-web)
if (!process.argv.includes("--skip-web") && existsSync("apps/web/package.json")) {
  console.log("[build] Building apps/web -> apps/web/dist");
  const viteJs = existsSync("apps/web/node_modules/vite/bin/vite.js")
    ? join(process.cwd(), "apps/web/node_modules/vite/bin/vite.js")
    : join(process.cwd(), "node_modules/vite/bin/vite.js");
  await runStep([process.execPath, viteJs, "build"], "apps/web");
}

// Step 3: Build apps/desktop TypeScript (unless --skip-desktop)
if (!process.argv.includes("--skip-desktop") && existsSync("apps/desktop/tsconfig.json")) {
  console.log("[build] Compiling apps/desktop -> apps/desktop/dist");
  await runStep([join(process.cwd(), "node_modules/.bin/tsc"), "-p", "apps/desktop/tsconfig.json"]);
  console.log("[build] Bundling slim desktop backend -> apps/desktop/dist/server.mjs");
  await runStep([process.execPath, "run", "scripts/build-desktop-server.ts"]);
}

// Step 4: Cross-compile apps/server single-file binaries
mkdirSync("dist/bin", { recursive: true });
const targets = resolveRequestedTargets();

for (const key of targets) {
  const { bunTarget, outfile } = TARGETS[key];
  console.log(`[build] Compiling ${key} (${bunTarget}) -> ${outfile}`);
  await runStep([
    process.execPath,
    "build",
    "--compile",
    "--minify",
    `--target=${bunTarget}`,
    "apps/server/src/index.ts",
    "--outfile",
    outfile,
  ]);
}

const serverPkg = JSON.parse(readFileSync("apps/server/package.json", "utf8")) as { version: string };
console.log(`[build] Done v${serverPkg.version}: web + desktop + ${targets.length} server target(s) (${targets.join(", ")}).`);
