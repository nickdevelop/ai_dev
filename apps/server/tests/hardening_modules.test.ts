import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createApp, type AppRuntime } from "../src/app.ts";
import { taskRuns } from "../src/db/schema.ts";
import { ApiError, get, installCSRF, mutate, setOnUnauthorized } from "../../web/src/api/client.ts";

function makeEchoStreamFn(replyPrefix: string): StreamFn {
  return (_model, context) => {
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      const lastUser = [...context.messages].reverse().find((m) => m.role === "user");
      const userText =
        typeof lastUser?.content === "string"
          ? lastUser.content
          : Array.isArray(lastUser?.content)
            ? lastUser.content
                .map((c) => (c.type === "text" ? c.text : ""))
                .join("")
            : "ok";
      const replyText = `${replyPrefix}:${userText}`;
      const msg = {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: replyText }],
        api: "openai-completions" as const,
        provider: "openai-compatible",
        model: "mock-model",
        usage: {
          input: 5,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 10,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop" as const,
        timestamp: Date.now(),
      };
      stream.push({ type: "start", partial: { ...msg, content: [] } });
      stream.push({ type: "text_start", contentIndex: 0, partial: msg });
      stream.push({ type: "text_delta", contentIndex: 0, delta: replyText, partial: msg });
      stream.push({ type: "text_end", contentIndex: 0, content: replyText, partial: msg });
      stream.push({ type: "done", reason: "stop", message: msg });
    });
    return stream;
  };
}

function extractCookies(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

describe("hardening regression & coverage suite", () => {
  let tmpDir: string;
  let projDir: string;
  let runtime: AppRuntime;
  let authCookie = "";
  let csrfToken = "";
  let projectId = 0;

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "dev-platform-hardening-"));
    projDir = join(tmpDir, "proj");
    Bun.spawnSync(["mkdir", "-p", projDir]);
    writeFileSync(join(projDir, "index.ts"), "export const x = 1;\n");

    runtime = createApp({
      dataDir: join(tmpDir, "data"),
      adminPassword: "test-password",
      customStreamFn: makeEchoStreamFn("REPLY"),
    });

    const loginRes = await runtime.app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "test-password" }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = extractCookies(loginRes);
    const json = (await loginRes.json()) as { csrfToken: string };
    csrfToken = json.csrfToken;

    const projRes = await authedReq("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: projDir }),
    });
    expect(projRes.status).toBe(201);
    projectId = ((await projRes.json()) as { id: number }).id;
  });

  afterAll(() => {
    runtime.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function authedReq(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (authCookie) headers.set("Cookie", authCookie);
    if (csrfToken && init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method)) {
      headers.set("X-CSRF-Token", csrfToken);
    }
    return runtime.app.request(path, { ...init, headers });
  }

  test("1. /mcp gateway enforces encrypted Bearer token and exposes builtin tools", async () => {
    const unauth = await runtime.app.request("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);

    const wrongToken = await runtime.app.request("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer invalid_token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(wrongToken.status).toBe(401);

    const tokenRes = await authedReq("/api/mcp/gateway/token", { method: "POST" });
    expect(tokenRes.status).toBe(200);
    const { token } = (await tokenRes.json()) as { token: string };
    expect(token.startsWith("mcp_")).toBe(true);

    // ACP injection includes Authorization header with decrypted gateway token
    const acpSpecs = runtime.mcp.getAcpMcpServers("http://127.0.0.1:8080");
    expect(acpSpecs[0]?.headers?.[0]).toEqual({
      name: "Authorization",
      value: `Bearer ${token}`,
    });

    // Valid Bearer token succeeds and lists builtin knowledge & memory tools
    const listRes = await runtime.app.request("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listJson.result.tools.some((t) => t.name === "knowledge_list_bases")).toBe(true);
    expect(listJson.result.tools.some((t) => t.name === "memory_save")).toBe(true);

    // Builtin tool config alias & toggle works
    const patchBuiltin = await authedReq("/api/mcp/server-tools/knowledge", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rawName: "knowledge_list_bases", alias: "kb_bases", enabled: true }),
    });
    expect(patchBuiltin.status).toBe(200);

    const callRes = await runtime.app.request("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "kb_bases", arguments: {} },
      }),
    });
    expect(callRes.status).toBe(200);
    const callJson = (await callRes.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(callJson.result.isError).toBe(false);
    expect(callJson.result.content[0]?.text).toContain("inbox");
  });

  test("2. Knowledge & Memory CRUD and path traversal protection", async () => {
    const writeDoc = await authedReq("/api/knowledge/bases/inbox/doc", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "notes/arch.md", content: "# Arch\nhello memory" }),
    });
    expect(writeDoc.status).toBe(200);

    const escapeDoc = await authedReq("/api/knowledge/bases/inbox/doc?path=../../secret.md");
    expect(escapeDoc.status).toBe(400);

    const createMem = await authedReq("/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Use Bun test",
        content: "Always run bun test after edits",
        tags: ["testing"],
        importance: 4,
      }),
    });
    expect(createMem.status).toBe(201);

    const searchMem = await authedReq("/api/memories/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "bun test" }),
    });
    expect(searchMem.status).toBe(200);
    const searchJson = (await searchMem.json()) as { results: Array<{ memory: { title: string } }> };
    expect(searchJson.results[0]?.memory.title).toBe("Use Bun test");
  });

  test("3. TaskService tracks asynchronous run status and reconciles orphans", async () => {
    const createTask = await authedReq("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Check repo",
        projectId,
        backend: "builtin",
        promptTemplate: "Run health check",
        scheduleType: "manual",
      }),
    });
    expect(createTask.status).toBe(201);
    const task = (await createTask.json()) as { id: number };

    const trigRes = await authedReq(`/api/tasks/${task.id}/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(trigRes.status).toBe(200);
    const { run } = (await trigRes.json()) as { run: { id: number; status: string; sessionId: string } };
    expect(run.sessionId).toBeTruthy();

    // Poll until background turn finishes
    let latestStatus = run.status;
    for (let i = 0; i < 40; i++) {
      const runsRes = await authedReq(`/api/tasks/${task.id}/runs`);
      const runsJson = (await runsRes.json()) as { runs: Array<{ id: number; status: string }> };
      const match = runsJson.runs.find((r) => r.id === run.id);
      latestStatus = match?.status ?? "";
      if (latestStatus === "success" || latestStatus === "failed") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(latestStatus).toBe("success");

    // Simulate interrupted task run left behind before restart
    const now = new Date().toISOString();
    const stale = runtime.appDb.db
      .insert(taskRuns)
      .values({
        taskId: task.id,
        sessionId: "sess_stale",
        triggerType: "manual",
        status: "running",
        prompt: "orphan",
        error: "",
        triggeredAt: now,
        finishedAt: "",
        createdAt: now,
      })
      .returning()
      .get();

    const fixed = runtime.tasks.reconcileOrphans();
    expect(fixed).toBeGreaterThanOrEqual(1);
    const runsAfter = runtime.tasks.listTaskRuns(task.id);
    expect(runsAfter.find((r) => r.id === stale.id)?.status).toBe("failed");
    expect(runsAfter.find((r) => r.id === stale.id)?.error).toBe("interrupted");
  });

  test("4. PureChatService.sendMessageAndWait awaits real reply & Bot CRUD works", async () => {
    const chat = runtime.chats.createChat({ title: "Bot Channel", modelId: 0 });
    expect(chat.id).toBeGreaterThan(0);

    const reply = await runtime.chats.sendMessageAndWait(chat.id, { text: "ping-bot" });
    expect(reply?.status).toBe("complete");
    expect(reply?.text).toBe("REPLY:ping-bot");

    const createBot = await authedReq("/api/bot/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "My WeChat", channelType: "wechat" }),
    });
    expect(createBot.status).toBe(201);
  });

  test("5. Frontend api client parses nested apiError & retries on csrf_mismatch", async () => {
    const origFetch = globalThis.fetch;
    let currentToken = "stale_csrf";
    let attempts = 0;

    installCSRF({
      get: () => currentToken,
      refresh: async () => {
        currentToken = "fresh_csrf";
        return currentToken;
      },
    });
    setOnUnauthorized(null);

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = new Headers(init?.headers);
      if (hdrs.get("X-CSRF-Token") === "stale_csrf") {
        return new Response(
          JSON.stringify({
            code: "csrf_mismatch",
            detail: "CSRF 校验失败",
            error: { code: "csrf_mismatch", message: "CSRF 校验失败" },
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }
      if (init?.method === "GET") {
        return new Response(
          JSON.stringify({
            code: "not_found",
            detail: "目标不存在",
            error: { code: "not_found", message: "目标不存在" },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const okRes = await mutate<{ ok: boolean }>("POST", "/test", { hello: 1 });
      expect(okRes.ok).toBe(true);
      expect(attempts).toBe(2);
      expect(currentToken).toBe("fresh_csrf");

      let caught: unknown;
      try {
        await get("/missing");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect((caught as ApiError).code).toBe("not_found");
      expect((caught as ApiError).detail).toBe("目标不存在");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
