import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TARGETS = [
  { key: "linux-x64", bin: "platform-linux-x64", outBin: "platform" },
  { key: "linux-arm64", bin: "platform-linux-arm64", outBin: "platform" },
  { key: "windows-x64", bin: "platform-windows-x64.exe", outBin: "platform.exe" },
] as const;

const webDist = join(process.cwd(), "apps/web/dist");
if (!existsSync(webDist)) {
  console.error("[release] apps/web/dist not found. Run `bun scripts/build.ts --target=all` first.");
  process.exit(1);
}

const releaseRoot = join(process.cwd(), "dist/release");
mkdirSync(releaseRoot, { recursive: true });

for (const t of TARGETS) {
  const srcBin = join(process.cwd(), "dist/bin", t.bin);
  if (!existsSync(srcBin)) {
    console.warn(`[release] Skipping ${t.key}: ${srcBin} not found.`);
    continue;
  }

  const stageDir = join(releaseRoot, `dev-platform-${t.key}`);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(join(stageDir, "web"), { recursive: true });

  cpSync(srcBin, join(stageDir, t.outBin));
  cpSync(webDist, join(stageDir, "web/dist"), { recursive: true });
  writeFileSync(
    join(stageDir, "README.txt"),
    [
      `dev_platform standalone bundle (${t.key})`,
      "",
      "Zero external runtime dependencies (no Node.js / Bun / Go required).",
      "",
      "Quick start:",
      `  1. Run ./${t.outBin} (or .\\${t.outBin} on Windows)`,
      "  2. Open http://127.0.0.1:8080 in your browser (override with --host / --port)",
      "  3. On first visit, set the admin password via the setup page (/api/auth/setup)",
      "     (or preset it via the ADMIN_PASSWORD environment variable)",
      "",
    ].join("\n"),
    "utf8"
  );

  console.log(`[release] Staged standalone bundle -> dist/release/dev-platform-${t.key}/`);
}
