import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";
import { getRuntimeName, getRuntimeVersion, serveApp } from "./infra/runtime.ts";

function parseArgs(argv: string[]) {
  const out: Record<string, string | boolean> = {};
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq > 0) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      out[arg.slice(2)] = true;
    }
  }
  return out;
}

function resolveWebDistDir(explicit?: string): string | undefined {
  const candidates = [
    explicit,
    process.env.WEB_DIST_DIR,
    join(dirname(process.execPath), "web", "dist"),
    join(process.cwd(), "web", "dist"),
    join(process.cwd(), "apps", "web", "dist"),
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist"),
  ].filter((x): x is string => Boolean(x && x.trim()));

  for (const dir of candidates) {
    const abs = resolve(dir);
    if (existsSync(join(abs, "index.html"))) {
      return abs;
    }
  }
  return undefined;
}

async function runSelfTest() {
  const tempDir = mkdtempSync(join(tmpdir(), "dev-platform-selftest-"));
  try {
    const runtime = createApp({ dataDir: tempDir, adminPassword: "selftest-password" });
    const res = await runtime.app.request("/api/health");
    if (res.status !== 200) throw new Error(`Health check failed: ${res.status}`);

    const wal = runtime.appDb.sqlite.query<{ journal_mode: string }, []>("PRAGMA journal_mode;").get();
    if (wal?.journal_mode?.toLowerCase() !== "wal") {
      throw new Error(`Expected WAL mode, got ${wal?.journal_mode}`);
    }

    const sessionRes = await runtime.app.request("/api/auth/session");
    const sessionJson = (await sessionRes.json()) as { authenticated: boolean; csrfToken: string };
    if (!sessionJson.csrfToken) throw new Error("Missing CSRF token from /api/auth/session");

    const backends = runtime.agents.listBackends();
    if (backends.length < 3) throw new Error("Expected builtin, opencode, agy backends");

    runtime.close();
    console.log(
      JSON.stringify({
        ok: true,
        runtime: getRuntimeName(),
        runtimeVersion: getRuntimeVersion(),
        wal: true,
        backends: backends.map((b) => b.backend),
      }),
    );
    process.exit(0);
  } catch (err) {
    console.error("SELF-TEST FAILED:", err);
    process.exit(1);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const args = parseArgs(process.argv.slice(2));

if (args["self-test"]) {
  await runSelfTest();
}

const host = String(args.host || process.env.HOST || "127.0.0.1");
const port = Number(args.port || process.env.PORT || 8080);
const dataDir = resolve(
  String(args["data-dir"] || process.env.DATA_DIR || join(homedir(), ".dev-platform")),
);
const webDistDir = resolveWebDistDir(
  typeof args["web-dist"] === "string" ? args["web-dist"] : undefined,
);

const runtime = createApp({
  dataDir,
  webDistDir,
  adminPassword: process.env.ADMIN_PASSWORD,
});

const server = await serveApp(runtime.app.fetch, {
  hostname: host,
  port,
  idleTimeout: 255,
});

console.log(`dev_platform server listening on http://${server.hostname}:${server.port}`);
console.log(`  dataDir : ${dataDir}`);
console.log(`  webDist : ${webDistDir ?? "(not found — API only)"}`);

const shutdown = () => {
  server.stop();
  runtime.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
