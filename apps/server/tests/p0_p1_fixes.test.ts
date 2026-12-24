import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app.ts";
import { LATEST_SCHEMA_VERSION, setAppConfig } from "../src/db/index.ts";
import { resolveSafeProjectPath, resolveSafeReadablePath } from "../src/infra/fs-guard.ts";
import { UnifiedEventBus } from "../src/modules/events/bus.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "dev-platform-p0p1-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

async function loginCookie(app: ReturnType<typeof createApp>["app"], password = "test-password") {
  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as { csrfToken: string };
  const setCookies = res.headers.getSetCookie();
  const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");
  return { cookieHeader, csrfToken: json.csrfToken };
}

describe("P0/P1 architecture review regression suite", () => {
  test("C-01: EventBus isolates flow_runs and tasks channels with identical numeric IDs", async () => {
    const bus = new UnifiedEventBus();
    const flowEvents: unknown[] = [];
    const taskEvents: unknown[] = [];

    bus.attach("bus-flow", (chunk) => flowEvents.push(chunk), () => {});
    bus.attach("bus-task", (chunk) => taskEvents.push(chunk), () => {});

    await bus.subscribe("bus-flow", "flow_runs", "1");
    await bus.subscribe("bus-task", "tasks", "1");

    bus.publish("tasks", "1", "task_run", { source: "task" });
    bus.publish("flow_runs", "1", "status", { source: "flow" });

    // Each client has 1 ready frame + 1 channel-specific event
    expect(flowEvents.length).toBe(2);
    expect(String(flowEvents[1])).toContain('"source":"flow"');
    expect(String(flowEvents[1])).not.toContain('"source":"task"');

    expect(taskEvents.length).toBe(2);
    expect(String(taskEvents[1])).toContain('"source":"task"');
    expect(String(taskEvents[1])).not.toContain('"source":"flow"');
  });

  test("C-02: MCP gateway fails closed when tokenEnc cannot be decrypted", async () => {
    const dataDir = makeTempDir();
    const runtime = createApp({ dataDir, adminPassword: "pw" });
    try {
      // Corrupt gateway tokenEnc to simulate master key mismatch
      setAppConfig(runtime.appDb, "mcp.gateway", {
        enabled: true,
        autoSyncAgents: false,
        tokenEnc: "v1:broken:ciphertext:payload",
        syncedAgents: {},
      });

      const res = await runtime.app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(res.status).toBe(503);
    } finally {
      runtime.close();
    }
  });

  test("C-03: resolveSafeProjectPath blocks symlink, symlinked-parent, and broken-symlink escapes", () => {
    const root = makeTempDir("proj-root-");
    const outside = makeTempDir("outside-");
    const secretFile = join(outside, "secret.txt");
    writeFileSync(secretFile, "top-secret", "utf8");

    symlinkSync(secretFile, join(root, "link-file.txt"));
    symlinkSync(outside, join(root, "link-dir"));
    symlinkSync(join(outside, "non-existent.txt"), join(root, "dangling.txt"));

    expect(() => resolveSafeProjectPath(root, "link-file.txt")).toThrow();
    expect(() => resolveSafeProjectPath(root, "link-dir/new-file.txt")).toThrow();
    expect(() => resolveSafeProjectPath(root, "dangling.txt")).toThrow();

    // Legitimate new file inside existing root remains allowed
    expect(resolveSafeProjectPath(root, "src/new-file.ts")).toBe(join(root, "src/new-file.ts"));
  });

  test("read-only file endpoints allow absolute paths outside root while keeping relative escapes and writes blocked", async () => {
    const root = makeTempDir("proj-ro-");
    const outside = makeTempDir("outside-ro-");
    const reportFile = join(outside, "report.md");
    writeFileSync(reportFile, "# External Report\nhello", "utf8");
    symlinkSync(reportFile, join(root, "escape-link.md"));

    // Unit level checks on resolveSafeReadablePath
    expect(resolveSafeReadablePath(root, reportFile)).toBe(reportFile);
    expect(() => resolveSafeReadablePath(root, "../secret.txt")).toThrow();
    expect(() => resolveSafeReadablePath(root, "escape-link.md")).toThrow();

    const dataDir = makeTempDir("data-ro-");
    const runtime = createApp({ dataDir, adminPassword: "pw" });
    try {
      const { cookieHeader, csrfToken } = await loginCookie(runtime.app, "pw");
      const headers = { Cookie: cookieHeader, "X-CSRF-Token": csrfToken };

      const createRes = await runtime.app.request("/api/projects", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ path: root }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: number };
      const encodedAbs = encodeURIComponent(reportFile);

      // GET content/raw/download allow absolute paths outside project root
      const contentRes = await runtime.app.request(`/api/projects/${created.id}/files/content?path=${encodedAbs}`, {
        headers,
      });
      expect(contentRes.status).toBe(200);
      const contentJson = (await contentRes.json()) as { content: string };
      expect(contentJson.content).toContain("# External Report");

      const rawRes = await runtime.app.request(`/api/projects/${created.id}/files/raw?path=${encodedAbs}`, {
        headers,
      });
      expect(rawRes.status).toBe(200);
      expect(await rawRes.text()).toContain("# External Report");

      const dlRes = await runtime.app.request(`/api/projects/${created.id}/files/download?path=${encodedAbs}`, {
        headers,
      });
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get("Content-Disposition")).toContain("attachment;");

      // Relative traversal is still blocked with 403 and normalized error code
      const relEscapeRes = await runtime.app.request(
        `/api/projects/${created.id}/files/content?path=${encodeURIComponent("../secret.txt")}`,
        { headers },
      );
      expect(relEscapeRes.status).toBe(403);
      const relEscapeJson = (await relEscapeRes.json()) as { code: string };
      expect(relEscapeJson.code).toBe("path_escapes_project_root");

      // Write and delete operations remain strictly confined to project root
      const writeRes = await runtime.app.request(`/api/projects/${created.id}/files/content`, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ path: reportFile, content: "tampered" }),
      });
      expect(writeRes.status).toBe(400);

      const delRes = await runtime.app.request(`/api/projects/${created.id}/files?path=${encodedAbs}`, {
        method: "DELETE",
        headers,
      });
      expect(delRes.status).toBe(400);
    } finally {
      runtime.close();
    }
  });

  test("C-03: static SPA fallback prevents sibling prefix directory leak", async () => {
    const base = makeTempDir("spa-");
    const distDir = join(base, "dist");
    const siblingDir = join(base, "dist-secret");
    mkdirSync(distDir, { recursive: true });
    mkdirSync(siblingDir, { recursive: true });
    writeFileSync(join(distDir, "index.html"), "<html>ok</html>", "utf8");
    writeFileSync(join(siblingDir, "leak.txt"), "SHOULD_NOT_LEAK", "utf8");

    const dataDir = makeTempDir("data-");
    const runtime = createApp({ dataDir, adminPassword: "pw", webDistDir: distDir });
    try {
      const res = await runtime.app.request("/../dist-secret/leak.txt");
      const text = await res.text();
      expect(text).not.toContain("SHOULD_NOT_LEAK");
    } finally {
      runtime.close();
    }
  });

  test("C-04: preview exemption is anchored, CSRF is session-bound, CORS blocks cross-origin, login is rate-limited", async () => {
    const dataDir = makeTempDir();
    const runtime = createApp({ dataDir, adminPassword: "correct-password" });
    try {
      // Unrelated route containing "/files/preview/" must still require auth
      const spoofed = await runtime.app.request("/api/projects/1/other/files/preview/abc");
      expect(spoofed.status).toBe(401);

      // Cross-origin CORS header must NOT reflect evil origin
      const corsRes = await runtime.app.request("/api/health", {
        headers: { Origin: "https://evil.example", Host: "127.0.0.1:8080" },
      });
      expect(corsRes.headers.get("access-control-allow-origin")).toBeNull();

      // Same-origin CORS works
      const sameOriginRes = await runtime.app.request("/api/health", {
        headers: { Origin: "http://127.0.0.1:8080", Host: "127.0.0.1:8080" },
      });
      expect(sameOriginRes.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:8080");

      // Valid login + forged matching CSRF cookie/header must fail because it doesn't match session.csrfToken
      const { cookieHeader } = await loginCookie(runtime.app, "correct-password");
      const sidPart = cookieHeader.split("; ").find((p) => p.startsWith("platform_session="))!;
      const forgedCsrf = await runtime.app.request("/api/settings/quick-assistant", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${sidPart}; platform_csrf=forged-token`,
          "X-CSRF-Token": "forged-token",
        },
        body: JSON.stringify({ enabled: false }),
      });
      expect(forgedCsrf.status).toBe(403);

      // Rate limit login after 10 consecutive failures
      for (let i = 0; i < 10; i++) {
        const fail = await runtime.app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Real-IP": "10.0.0.99" },
          body: JSON.stringify({ password: "wrong" }),
        });
        expect(fail.status).toBe(401);
      }
      const blocked = await runtime.app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Real-IP": "10.0.0.99" },
        body: JSON.stringify({ password: "correct-password" }),
      });
      expect(blocked.status).toBe(429);
    } finally {
      runtime.close();
    }
  });

  test("C-06: bounded file read truncates >2MB files and malformed preview URL returns 400", async () => {
    const dataDir = makeTempDir();
    const projDir = makeTempDir("bigproj-");
    const bigContent = "A".repeat(2 * 1024 * 1024 + 12345);
    writeFileSync(join(projDir, "big.txt"), bigContent, "utf8");

    const runtime = createApp({ dataDir, adminPassword: "pw" });
    try {
      const proj = runtime.projects.registerProject(projDir);
      const file = runtime.projects.getFileContent(proj.id, "big.txt");
      expect(file.truncated).toBe(true);
      expect(file.isBinary).toBe(false);
      expect(file.content?.length).toBe(2 * 1024 * 1024);

      const ticket = runtime.projects.createPreviewTicket(proj.id, 0);
      const badRes = await runtime.app.request(`/api/projects/${proj.id}/files/preview/${ticket}/%E0%A4%A`);
      expect(badRes.status).toBe(400);
    } finally {
      runtime.close();
    }
  });

  test("C-09 & R-01: EventBus detach with stale ref preserves newer client", () => {
    const bus = new UnifiedEventBus();
    const ref1 = bus.attach("same-bus", () => {}, () => {});
    const ref2 = bus.attach("same-bus", () => {}, () => {});

    // Late cancel from superseded stream must NOT evict ref2
    bus.detach("same-bus", ref1);
    expect(bus.getClientCount()).toBe(1);

    // Detaching active ref removes it
    bus.detach("same-bus", ref2);
    expect(bus.getClientCount()).toBe(0);
  });

  test("C-12 & C-13: legacy routes return 404 and DB migration upgrades v0 schema cleanly", async () => {
    const dataDir = makeTempDir("migrate-");
    // Seed a legacy v0 DB containing coder_plugins & messages_fts
    const raw = new DatabaseSync(join(dataDir, "platform.db"));
    raw.exec(`
      CREATE TABLE coder_plugins (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE VIRTUAL TABLE messages_fts USING fts5(entity_type UNINDEXED, entity_id UNINDEXED, content);
      PRAGMA user_version = 0;
    `);
    raw.close();

    const runtime = createApp({ dataDir, adminPassword: "pw" });
    try {
      const ver = runtime.appDb.sqlite.query<{ user_version: number }, []>("PRAGMA user_version;").get();
      expect(ver?.user_version).toBe(LATEST_SCHEMA_VERSION);

      const legacyTables = runtime.appDb.sqlite
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('coder_plugins', 'messages_fts')",
        )
        .all();
      expect(legacyTables.length).toBe(0);

      const { cookieHeader, csrfToken } = await loginCookie(runtime.app, "pw");
      const r1 = await runtime.app.request("/api/settings/engines", {
        headers: { Cookie: cookieHeader, "X-CSRF-Token": csrfToken },
      });
      const r2 = await runtime.app.request("/api/settings/engines/coder/plugins", {
        headers: { Cookie: cookieHeader, "X-CSRF-Token": csrfToken },
      });
      expect(r1.status).toBe(404);
      expect(r2.status).toBe(404);
    } finally {
      runtime.close();
    }
  });
});
