import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAppDb } from "../src/db/index.ts";
import { DatabaseSync } from "node:sqlite";
import { createApp, type AppRuntime } from "../src/app.ts";
import { ACP_ADAPTERS } from "../src/engines/acp/adapters.ts";
import { probeAcpModels } from "../src/engines/acp/models.ts";
import { PiEngine } from "../src/engines/pi/engine.ts";
import {
  buildPiModelFromSpec,
  getSelectableThinkingLevels,
  resolveEffectiveThinkingLevel,
} from "../src/engines/pi/model-config.ts";

function makeMockStreamFn(replyText: string): StreamFn {
  return () => {
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      const msg = {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: replyText }],
        api: "openai-completions" as const,
        provider: "openai-compatible",
        model: "mock-model",
        usage: {
          input: 12,
          output: 8,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 20,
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

describe("dev_platform v2 aligned end-to-end suite", () => {
  let tmpDir: string;
  let projDir: string;
  let mockAcpScript: string;
  let mockAcpLogPath: string;
  let mockLlmServer: ReturnType<typeof Bun.serve>;
  let mockLlmUrl: string;
  let runtime: AppRuntime;
  let authCookie = "";
  let csrfToken = "";

  const webDistDir = resolve(import.meta.dir, "..", "..", "web", "dist");

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "dev-platform-v2-test-"));
    projDir = join(tmpDir, "demo-repo");
    Bun.spawnSync(["mkdir", "-p", projDir]);
    writeFileSync(join(projDir, "README.md"), "# Demo Repo\nHello world\n");

    // Initialize a real git repo for git route testing
    Bun.spawnSync(["git", "init"], { cwd: projDir });
    Bun.spawnSync(["git", "config", "user.email", "test@example.com"], { cwd: projDir });
    Bun.spawnSync(["git", "config", "user.name", "Test User"], { cwd: projDir });
    Bun.spawnSync(["git", "add", "."], { cwd: projDir });
    Bun.spawnSync(["git", "commit", "-m", "init"], { cwd: projDir });

    // Mock OpenAI-compatible HTTP server for fetch-models & models/test
    mockLlmServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/models")) {
          return Response.json({
            data: [
              { id: "gpt-4o-mini", name: "GPT-4o Mini" },
              { id: "deepseek-chat", name: "DeepSeek Chat" },
            ],
          });
        }
        if (u.pathname.endsWith("/chat/completions")) {
          return Response.json({
            id: "chatcmpl-test",
            choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    mockLlmUrl = `http://127.0.0.1:${mockLlmServer.port}/v1`;

    // Mock ACP NDJSON agent script (implements initialize, session/new, session/load, session/close, session/cancel, set_config_option, prompt)
    mockAcpScript = join(tmpDir, "mock-acp-agent.mjs");
    mockAcpLogPath = join(tmpDir, "mock-acp-rpc.jsonl");
    writeFileSync(
      mockAcpScript,
      `
import { appendFileSync } from "node:fs";
import readline from "node:readline";
const logPath = ${JSON.stringify(mockAcpLogPath)};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextSeq = 1;
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function log(method, sessionId) {
  appendFileSync(logPath, JSON.stringify({ pid: process.pid, method, sessionId: sessionId || "" }) + "\\n");
}
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    log("initialize");
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } }
      }
    });
  } else if (msg.method === "session/new") {
    const sid = "acp_native_" + String(nextSeq++).padStart(3, "0");
    log("session/new", sid);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: sid,
        configOptions: [
          {
            id: "model",
            category: "model",
            name: "Model",
            currentValue: "anthropic/claude-sonnet-4",
            options: [
              { value: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4" },
              { value: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro" }
            ]
          },
          {
            id: "thought_level",
            category: "thought_level",
            name: "Thinking",
            currentValue: "medium",
            options: [
              { value: "low", name: "Low" },
              { value: "high", name: "High" }
            ]
          }
        ]
      }
    });
  } else if (msg.method === "session/load") {
    const sid = msg.params?.sessionId || "";
    log("session/load", sid);
    // Emit a historical replay chunk that the host MUST suppress
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "REPLAYED_OLD_MSG" }
        }
      }
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
  } else if (msg.method === "session/close") {
    log("session/close", msg.params?.sessionId);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/cancel") {
    log("session/cancel", msg.params?.sessionId);
  } else if (msg.method === "session/set_config_option") {
    log("session/set_config_option", msg.params?.sessionId);
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
  } else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId || "";
    const promptText = msg.params.prompt?.[0]?.text ?? "";
    log("session/prompt", sid);
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "THINK:" }
        }
      }
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: promptText }
        }
      }
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "ACP_OK:" + promptText }
        }
      }
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
      "utf8",
    );

    runtime = createApp({
      dataDir: join(tmpDir, "data"),
      webDistDir,
      customStreamFn: makeMockStreamFn("PI_OK_RESPONSE"),
    });
  });

  afterAll(() => {
    runtime?.close();
    mockLlmServer?.stop();
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function authedReq(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (authCookie) headers.set("Cookie", authCookie);
    if (csrfToken && init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
      headers.set("X-CSRF-Token", csrfToken);
    }
    return runtime.app.request(path, { ...init, headers });
  }

  test("1. Auth setup persists password across restart & enforces Cookie + CSRF", async () => {
    const s0 = await runtime.app.request("/api/auth/session");
    expect(s0.status).toBe(200);
    const j0 = (await s0.json()) as { authenticated: boolean; needsSetup: boolean; csrfToken: string };
    expect(j0.authenticated).toBe(false);
    expect(j0.needsSetup).toBe(true);
    expect(j0.csrfToken.length).toBeGreaterThan(10);

    // Setup password
    const setupRes = await runtime.app.request("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "my-secret-pass" }),
    });
    expect(setupRes.status).toBe(200);
    const setupJson = (await setupRes.json()) as { authenticated: boolean; csrfToken: string; needsSetup: boolean };
    expect(setupJson.authenticated).toBe(true);
    expect(setupJson.needsSetup).toBe(false);
    authCookie = extractCookies(setupRes);
    csrfToken = setupJson.csrfToken;

    // CSRF mismatch rejected on mutating endpoint
    const badCsrf = await runtime.app.request("/api/prompts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: authCookie,
        "X-CSRF-Token": "wrong-token",
      },
      body: JSON.stringify({ name: "x", content: "y" }),
    });
    expect(badCsrf.status).toBe(403);

    // Verify persistence across restart
    const runtime2 = createApp({ dataDir: join(tmpDir, "data") });
    const s2 = await runtime2.app.request("/api/auth/session");
    const j2 = (await s2.json()) as { needsSetup: boolean };
    expect(j2.needsSetup).toBe(false);
    const login2 = await runtime2.app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "my-secret-pass" }),
    });
    expect(login2.status).toBe(200);
    runtime2.close();
  });

  test("2. Model services CRUD + remote fetch-models + live models/test", async () => {
    const fetchRes = await authedReq("/api/model-services/fetch-models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: mockLlmUrl, apiKey: "sk-test" }),
    });
    expect(fetchRes.status).toBe(200);
    const fetchJson = (await fetchRes.json()) as { models: Array<{ id: string }> };
    expect(fetchJson.models.length).toBe(2);

    const createSvc = await authedReq("/api/model-services", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "MockOpenAI",
        baseUrl: mockLlmUrl,
        apiKey: "sk-test",
        enabled: true,
      }),
    });
    expect(createSvc.status).toBe(201);
    const svc = (await createSvc.json()) as { id: number; hasKey: boolean; secretRef: string };
    expect(svc.hasKey).toBe(true);
    expect(svc.secretRef.startsWith("svc_")).toBe(true);

    const addM = await authedReq(`/api/model-services/${svc.id}/models`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        modelId: "gpt-4o-mini",
        name: "GPT-4o Mini",
        modelType: "llm",
        supportsText: true,
        supportsImage: true,
        supportsTools: true,
        contextTokens: 128000,
        outputTokens: 4096,
        dimensions: 0,
        enabled: true,
      }),
    });
    expect(addM.status).toBe(201);

    const testRes = await authedReq("/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: mockLlmUrl,
        secretRef: svc.secretRef,
        modelId: "gpt-4o-mini",
        modelType: "llm",
      }),
    });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as { modelId: string; latencyMs: number };
    expect(testJson.modelId).toBe("gpt-4o-mini");

    // Builtin backend models should immediately reflect this model
    const builtinModels = await authedReq("/api/agent-backends/builtin/models");
    const bmJson = (await builtinModels.json()) as { models: Array<{ id: string }> };
    expect(bmJson.models.some((m) => m.id === "MockOpenAI/gpt-4o-mini")).toBe(true);

    // Builtin model mutations are managed in Model Management, not Agent model catalog
    const builtinPatch = await authedReq("/api/agent-backends/builtin/models", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "MockOpenAI/gpt-4o-mini", enabled: false }),
    });
    expect(builtinPatch.status).toBe(400);
    const builtinPatchJson = (await builtinPatch.json()) as { code: string };
    expect(builtinPatchJson.code).toBe("managed_in_models");

    const builtinBulk = await authedReq("/api/agent-backends/builtin/models/enabled", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(builtinBulk.status).toBe(400);
    const builtinBulkJson = (await builtinBulk.json()) as { code: string };
    expect(builtinBulkJson.code).toBe("managed_in_models");
  });

  test("3. External Agent (agy & opencode) args + ACP model sync + ACP turn execution", async () => {
    expect(ACP_ADAPTERS.agy.acpArgs).toEqual(["acp", "--stdio"]);
    expect(ACP_ADAPTERS.opencode.acpArgs).toEqual(["acp"]);

    // Probe models via real ACP NDJSON subprocess
    const probed = await probeAcpModels("agy", {
      cwd: projDir,
      commandOverride: { command: process.execPath, args: [mockAcpScript] },
    });
    expect(probed.length).toBe(2);
    expect(probed[0].id).toBe("anthropic/claude-sonnet-4");
    expect(probed[0].variants).toEqual(["low", "high"]);

    // Persist via refreshBackendModels and verify API read + patch
    const refreshed = await runtime.agents.refreshBackendModels("agy", async () => probed);
    expect(refreshed.models.length).toBe(2);

    const patchRes = await authedReq("/api/agent-backends/agy/models", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "google/gemini-2.5-pro", enabled: false }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { enabled: boolean };
    expect(patched.enabled).toBe(false);

    // Register project and run a real ACP session turn
    const regRes = await authedReq("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: projDir }),
    });
    expect(regRes.status).toBe(201);
    const proj = (await regRes.json()) as { id: number; isGit: boolean };
    expect(proj.isGit).toBe(true);

    runtime.sessions.setAcpCommandOverride((b) =>
      b === "agy" ? { command: process.execPath, args: [mockAcpScript] } : undefined,
    );

    // Clear probe logs before testing multi-turn session reuse
    writeFileSync(mockAcpLogPath, "", "utf8");
    const readRpcLog = () =>
      readFileSync(mockAcpLogPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { pid: number; method: string; sessionId: string });

    const waitForAssistantCount = async (sessionId: string, expected: number) => {
      for (let i = 0; i < 40; i++) {
        const res = await authedReq(`/api/projects/${proj.id}/sessions/${sessionId}/history`);
        expect(res.status).toBe(200);
        const data = (await res.json()) as {
          events: Array<{
            type: string;
            message?: {
              text: string;
              role: string;
              model?: { id: string; provider: string; variant?: string };
            };
            thinking?: { text: string; final: boolean; durationMs?: number };
          }>;
        };
        const msgs = data.events.filter((e) => e.type === "message" && e.message?.role === "assistant");
        if (msgs.length >= expected) return { msgs, events: data.events };
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`Timed out waiting for ${expected} assistant messages`);
    };

    const createSess = await authedReq(`/api/projects/${proj.id}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        backend: "agy",
        model: "anthropic/claude-sonnet-4#high",
        message: "hello-acp",
      }),
    });
    expect(createSess.status).toBe(201);
    const { session } = (await createSess.json()) as { session: { id: string } };

    // Turn 1: creates native session once and binds it; model & thinking are persisted in order
    const turn1 = await waitForAssistantCount(session.id, 1);
    const msgs1 = turn1.msgs;
    expect(msgs1[0]?.message?.text).toContain("ACP_OK:hello-acp");
    expect(msgs1[0]?.message?.model).toEqual({
      id: "anthropic/claude-sonnet-4",
      provider: "agy",
      variant: "high",
    });
    const thinkIdx1 = turn1.events.findIndex(
      (e) => e.type === "thinking" && e.thinking?.final && e.thinking.text === "THINK:hello-acp",
    );
    const msgIdx1 = turn1.events.findIndex(
      (e) => e.type === "message" && e.message?.role === "assistant",
    );
    expect(thinkIdx1).toBeGreaterThanOrEqual(0);
    expect(thinkIdx1).toBeLessThan(msgIdx1);

    const logAfterTurn1 = readRpcLog();
    const newCalls1 = logAfterTurn1.filter((e) => e.method === "session/new");
    expect(newCalls1.length).toBe(1);
    const boundNativeId = newCalls1[0].sessionId;
    const pid1 = newCalls1[0].pid;
    expect(runtime.sessions.getSession(proj.id, session.id)?.nativeSessionId).toBe(boundNativeId);

    // Turn 2: reuses the SAME long-lived host process and native session (no session/new, no session/load)
    const send2 = await authedReq(`/api/projects/${proj.id}/sessions/${session.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "second-acp" }),
    });
    expect(send2.status).toBe(200);
    const turn2 = await waitForAssistantCount(session.id, 2);
    const msgs2 = turn2.msgs;
    expect(msgs2[1]?.message?.text).toContain("ACP_OK:second-acp");
    expect(msgs2[1]?.message?.model).toEqual({
      id: "anthropic/claude-sonnet-4",
      provider: "agy",
      variant: "high",
    });

    const logAfterTurn2 = readRpcLog();
    expect(logAfterTurn2.filter((e) => e.method === "session/new").length).toBe(1);
    expect(logAfterTurn2.filter((e) => e.method === "session/load").length).toBe(0);
    const prompts2 = logAfterTurn2.filter((e) => e.method === "session/prompt");
    expect(prompts2.length).toBe(2);
    expect(prompts2[0].sessionId).toBe(boundNativeId);
    expect(prompts2[1].sessionId).toBe(boundNativeId);
    expect(prompts2[0].pid).toBe(pid1);
    expect(prompts2[1].pid).toBe(pid1);

    // Simulate host restart / idle recycle: next turn must spawn a new process and call session/load (NOT session/new),
    // and replay chunks emitted during session/load must be suppressed.
    await runtime.sessions.getAcpHostManager().closeAll();
    const send3 = await authedReq(`/api/projects/${proj.id}/sessions/${session.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "after-restart" }),
    });
    expect(send3.status).toBe(200);
    const turn3 = await waitForAssistantCount(session.id, 3);
    const msgs3 = turn3.msgs;
    expect(msgs3[2]?.message?.text).toContain("ACP_OK:after-restart");
    expect(msgs3[2]?.message?.model).toEqual({
      id: "anthropic/claude-sonnet-4",
      provider: "agy",
      variant: "high",
    });
    expect(msgs3.some((m) => m.message?.text?.includes("REPLAYED_OLD_MSG"))).toBe(false);

    const logAfterTurn3 = readRpcLog();
    expect(logAfterTurn3.filter((e) => e.method === "session/new").length).toBe(1);
    const loadCalls = logAfterTurn3.filter((e) => e.method === "session/load");
    expect(loadCalls.length).toBe(1);
    expect(loadCalls[0].sessionId).toBe(boundNativeId);
    expect(loadCalls[0].pid).not.toBe(pid1);
    const prompts3 = logAfterTurn3.filter((e) => e.method === "session/prompt");
    expect(prompts3.length).toBe(3);
    expect(prompts3[2].sessionId).toBe(boundNativeId);
    expect(prompts3[2].pid).toBe(loadCalls[0].pid);
  });

  test("4. Builtin Pi SDK session + Pure Chat + Chat Groups + Event Bus", async () => {
    const projs = (await (await authedReq("/api/projects")).json()) as { projects: Array<{ id: number }> };
    const projId = projs.projects[0].id;

    // Builtin coding session
    const createSess = await authedReq(`/api/projects/${projId}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backend: "builtin", message: "hi pi" }),
    });
    expect(createSess.status).toBe(201);
    const { session } = (await createSess.json()) as { session: { id: string } };
    await new Promise((r) => setTimeout(r, 250));
    const hist = (await (
      await authedReq(`/api/projects/${projId}/sessions/${session.id}/history`)
    ).json()) as {
      events: Array<{
        type: string;
        message?: { text: string; role: string; model?: { id: string; provider: string } };
      }>;
    };
    const piReply = hist.events.find(
      (e) => e.message?.role === "assistant" && e.message.text === "PI_OK_RESPONSE",
    );
    expect(piReply).toBeTruthy();
    expect(piReply?.message?.model?.id).toBe("test-model");

    // Pure chat + group
    const grpRes = await authedReq("/api/chat-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "默认助手", systemPrompt: "Be helpful" }),
    });
    expect(grpRes.status).toBe(201);
    const grp = (await grpRes.json()) as { id: number };

    const chatRes = await authedReq("/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupId: grp.id, modelId: 1, text: "hello pure chat" }),
    });
    expect(chatRes.status).toBe(201);
    const chat = (await chatRes.json()) as { id: number };
    await new Promise((r) => setTimeout(r, 250));

    // Subscribe via Event Bus and verify snapshot returns completed messages
    const subRes = await authedReq("/api/events/bus/test-bus-1/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "chat", targetId: String(chat.id) }),
    });
    expect(subRes.status).toBe(200);
    const subJson = (await subRes.json()) as { snapshot: { messages: Array<{ role: string; text: string }> } };
    expect(subJson.snapshot.messages.some((m) => m.role === "assistant" && m.text === "PI_OK_RESPONSE")).toBe(true);
  });

  test("5. Projects Files, Git, Settings, MCP, Prompts & Static Web UI hosting", async () => {
    const projs = (await (await authedReq("/api/projects")).json()) as { projects: Array<{ id: number }> };
    const projId = projs.projects[0].id;

    // Browse FS
    const browse = await authedReq(`/api/fs/browse?path=${encodeURIComponent(tmpDir)}`);
    expect(browse.status).toBe(200);

    // File tree + write + git status + stage + commit
    const writeRes = await authedReq(`/api/projects/${projId}/files/content`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "hello.txt", content: "line1\nline2\n" }),
    });
    expect(writeRes.status).toBe(200);

    const gitStatus = (await (await authedReq(`/api/projects/${projId}/git/status`)).json()) as {
      changes: Array<{ path: string }>;
    };
    expect(gitStatus.changes.some((c) => c.path === "hello.txt")).toBe(true);

    const stageRes = await authedReq(`/api/projects/${projId}/git/stage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths: ["hello.txt"] }),
    });
    expect(stageRes.status).toBe(200);

    const commitRes = await authedReq(`/api/projects/${projId}/git/commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "add hello.txt" }),
    });
    expect(commitRes.status).toBe(200);

    // Settings, MCP, Prompts
    const mcpOv = await authedReq("/api/mcp/overview");
    expect(mcpOv.status).toBe(200);
    const mcpJson = (await mcpOv.json()) as { gatewayEnabled: boolean; agents: unknown[] };
    expect(mcpJson.gatewayEnabled).toBe(true);
    expect(mcpJson.agents.length).toBe(3);

    const promptRes = await authedReq("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Code Reviewer", type: "role", content: "Review carefully" }),
    });
    expect(promptRes.status).toBe(201);

    // Static frontend hosting
    if (existsSync(join(webDistDir, "index.html"))) {
      const uiRes = await runtime.app.request("/");
      expect(uiRes.status).toBe(200);
      const html = await uiRes.text();
      expect(html).toContain("<div id=\"app\">");
    }
  });

  test("6. PiEngine pi-code uses Pi default prompt & 4 default tools and sends tools in HTTP payload", async () => {
    const capturedBodies: Array<Record<string, any>> = [];
    let callCount = 0;

    const fakeFetcher: typeof fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      capturedBodies.push(parsed);

      const sseChunks =
        callCount === 1
          ? [
              `data: ${JSON.stringify({
                choices: [{ delta: { reasoning_content: "Let me read README.md first." } }],
              })}\n\n`,
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_read_1",
                          type: "function",
                          function: { name: "read", arguments: JSON.stringify({ path: "README.md" }) },
                        },
                      ],
                    },
                  },
                ],
              })}\n\n`,
              "data: [DONE]\n\n",
            ]
          : [
              `data: ${JSON.stringify({
                choices: [{ delta: { content: "README checked via Pi read tool." } }],
              })}\n\n`,
              "data: [DONE]\n\n",
            ];

      return new Response(sseChunks.join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;

    const piEngine = new PiEngine({
      dataDir: join(tmpDir, "data"),
      modelConfig: runtime.models,
      blobs: runtime.appDb.blobs,
      fetcher: fakeFetcher,
    });

    const events: Array<{
      type: string;
      text?: string;
      final?: boolean;
      name?: string;
      output?: string;
      model?: { id: string; provider: string };
    }> = [];
    const res = await piEngine.runTurn({
      mode: "pi-code",
      sessionId: "sess_pi_default_tools",
      cwd: projDir,
      prompt: "Read README.md",
      history: [],
      signal: new AbortController().signal,
      onEvent: (ev) =>
        events.push({
          type: ev.type,
          text: ev.text,
          final: ev.final,
          name: ev.name,
          output: ev.output,
          model: ev.model,
        }),
    });

    expect(callCount).toBe(2);
    expect(res.text).toBe("README checked via Pi read tool.");

    const firstReq = capturedBodies[0];
    const toolNames = (firstReq.tools ?? []).map((t: any) => t.function?.name);
    expect(toolNames).toEqual(["read", "bash", "edit", "write"]);

    const sysMsg = (firstReq.messages ?? []).find((m: any) => m.role === "system");
    expect(sysMsg?.content).toContain("You are a coding assistant running inside pi, a coding agent harness.");
    expect(sysMsg?.content).toContain("<tools>");
    expect(sysMsg?.content).toContain("<rules>");
    expect(sysMsg?.content).toContain("<cwd>");

    // Verify thinking was flushed with final=true before tool_call, and final message carries model
    const piThinkIdx = events.findIndex(
      (e) => e.type === "thinking" && e.final === true && e.text === "Let me read README.md first.",
    );
    const piToolIdx = events.findIndex((e) => e.type === "tool_call" && e.name === "read");
    expect(piThinkIdx).toBeGreaterThanOrEqual(0);
    expect(piThinkIdx).toBeLessThan(piToolIdx);
    const piFinalMsg = events.find((e) => e.type === "message" && e.final === true);
    expect(piFinalMsg?.model?.id).toBeTruthy();

    // Verify tool execution actually ran and fed tool result back to the second LLM call
    expect(events.some((e) => e.type === "tool_call" && e.name === "read")).toBe(true);
    expect(events.some((e) => e.type === "tool_result" && e.output?.includes("# Demo Repo"))).toBe(true);

    const secondReq = capturedBodies[1];
    const toolResultMsg = (secondReq.messages ?? []).find((m: any) => m.role === "tool");
    expect(toolResultMsg?.content).toContain("# Demo Repo");
  });

  test("7. Built-in prompt-polish assistant, settings sync, reset-prompt & ephemeral stream", async () => {
    // 1. Built-in prompt-polish assistant is seeded automatically
    const listRes = await authedReq("/api/chat-groups");
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { groups: Array<{ id: number; name: string; systemKey?: string; defaultModelId?: number; systemPrompt?: string }> };
    const polishGroup = listJson.groups.find((g) => g.systemKey === "prompt-polish");
    expect(polishGroup).toBeDefined();
    expect(polishGroup!.name).toBe("提示词润色助手");
    expect(polishGroup!.systemPrompt).toContain("<raw_prompt>");

    // 2. Built-in assistant cannot be deleted (409 group_locked)
    const delBuiltIn = await authedReq(`/api/chat-groups/${polishGroup!.id}`, { method: "DELETE" });
    expect(delBuiltIn.status).toBe(409);

    // 3. Find created model from test 2
    const modelsRes = await authedReq("/api/model-services");
    const modelsJson = (await modelsRes.json()) as { services: Array<{ models: Array<{ id: number }> }> };
    const modelId = modelsJson.services[0]?.models[0]?.id;
    expect(modelId).toBeGreaterThan(0);

    // 4. Disabled prompt-polish rejects ephemeral stream with groupId=0
    const disabledStream = await authedReq("/api/chats/ephemeral/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupId: 0, messages: [{ role: "user", text: "帮我优化这段提示词" }] }),
    });
    expect(disabledStream.status).toBe(403);

    // 5. PUT /api/settings/prompt-polish syncs defaultModelId to built-in assistant
    const putSettings = await authedReq("/api/settings/prompt-polish", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, modelId }),
    });
    expect(putSettings.status).toBe(200);
    const putJson = (await putSettings.json()) as { enabled: boolean; modelId: number };
    expect(putJson.enabled).toBe(true);
    expect(putJson.modelId).toBe(modelId);

    const listAfterSync = await authedReq("/api/chat-groups");
    const syncedGroup = ((await listAfterSync.json()) as { groups: Array<{ id: number; systemKey?: string; defaultModelId?: number }> }).groups.find(
      (g) => g.systemKey === "prompt-polish",
    );
    expect(syncedGroup?.defaultModelId).toBe(modelId);

    // 6. Edit systemPrompt and reset back to default via reset-prompt
    const editRes = await authedReq(`/api/chat-groups/${polishGroup!.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "提示词润色助手",
        defaultModelId: modelId,
        systemPrompt: "CUSTOM_POLISH_PROMPT",
      }),
    });
    expect(editRes.status).toBe(200);
    const edited = (await editRes.json()) as { systemPrompt?: string };
    expect(edited.systemPrompt).toBe("CUSTOM_POLISH_PROMPT");

    const resetRes = await authedReq(`/api/chat-groups/${polishGroup!.id}/reset-prompt`, {
      method: "POST",
    });
    expect(resetRes.status).toBe(200);
    const resetGroup = (await resetRes.json()) as { systemPrompt?: string };
    expect(resetGroup.systemPrompt).toContain("指令优化助手");

    // 7. Ephemeral stream with groupId=0 (Prompt Polish) streams SSE delta & done
    const polishStream = await authedReq("/api/chats/ephemeral/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        groupId: 0,
        messages: [{ role: "user", text: "写个快排" }],
        context: "当前正在开发 TypeScript 项目",
      }),
    });
    expect(polishStream.status).toBe(200);
    const sseText = await polishStream.text();
    expect(sseText).toContain('"text":"PI_OK_RESPONSE"');
    expect(sseText).toContain('"done":true');

    // 8. Custom assistant linked to a promptId resolves prompt content & can be deleted
    const promptRes = await authedReq("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "代码评审专家", type: "role", content: "You are a strict code reviewer." }),
    });
    expect(promptRes.status).toBe(201);
    const createdPrompt = (await promptRes.json()) as { id: number };

    const createCustom = await authedReq("/api/chat-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "评审助手",
        defaultModelId: modelId,
        promptId: createdPrompt.id,
        showInFloat: true,
      }),
    });
    expect(createCustom.status).toBe(201);
    const customGroup = (await createCustom.json()) as { id: number; systemPrompt?: string; showInFloat?: boolean };
    expect(customGroup.systemPrompt).toBe("You are a strict code reviewer.");
    expect(customGroup.showInFloat).toBe(true);

    const delCustom = await authedReq(`/api/chat-groups/${customGroup.id}`, { method: "DELETE" });
    expect(delCustom.status).toBe(204);
  });

  test("8. AI Teams (groups) CRUD + collaborative task flow orchestration end-to-end", async () => {
    // 1. Mock 2-step OpenAI-compatible orchestrator SSE server
    let orchStep = 0;
    const mockOrchServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const u = new URL(req.url);
        if (!u.pathname.endsWith("/chat/completions")) {
          return new Response("Not Found", { status: 404 });
        }
        orchStep += 1;
        const sse =
          orchStep === 1
            ? [
                `data: ${JSON.stringify({ choices: [{ delta: { content: "我来指派开发工程师执行。" } }] })}\n\n`,
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_orch_1",
                            function: {
                              name: "flow_dispatch_role",
                              arguments: JSON.stringify({
                                role_name: "开发工程师",
                                instruction: "请输出完成信号",
                              }),
                            },
                          },
                        ],
                      },
                    },
                  ],
                })}\n\n`,
                "data: [DONE]\n\n",
              ]
            : [
                `data: ${JSON.stringify({ choices: [{ delta: { content: "结果已验收通过。" } }] })}\n\n`,
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_orch_2",
                            function: {
                              name: "flow_complete_task",
                              arguments: JSON.stringify({ summary: "协同任务全部完成" }),
                            },
                          },
                        ],
                      },
                    },
                  ],
                })}\n\n`,
                "data: [DONE]\n\n",
              ];
        return new Response(sse.join(""), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    try {
      // 2. Register orchestrator model service + model
      const svcRes = await authedReq("/api/model-services", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "MockOrch",
          baseUrl: `http://127.0.0.1:${mockOrchServer.port}/v1`,
          apiKey: "sk-orch",
          enabled: true,
        }),
      });
      expect(svcRes.status).toBe(201);
      const svc = (await svcRes.json()) as { id: number };

      const addModelRes = await authedReq(`/api/model-services/${svc.id}/models`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modelId: "orch-brain-1",
          name: "Orch Brain 1",
          modelType: "llm",
          supportsTools: true,
          enabled: true,
        }),
      });
      expect(addModelRes.status).toBe(201);

      // 3. Create AI employee (role)
      const roleRes = await authedReq("/api/roles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "开发工程师",
          description: "负责实现功能",
          backend: "builtin",
          model: "test-model",
          systemPrompt: "你是资深全栈工程师",
        }),
      });
      expect(roleRes.status).toBe(201);
      const role = (await roleRes.json()) as { id: number };

      // 4. Create AI team (group) with member
      const createGroupRes = await authedReq("/api/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "全栈协同战队",
          description: "自动化研发团队",
          orchestratorModel: "orch-brain-1",
          orchestratorPrompt: "严格按步骤调度",
          roleIds: [role.id],
        }),
      });
      expect(createGroupRes.status).toBe(201);
      const group = (await createGroupRes.json()) as {
        id: number;
        memberCount: number;
        members: Array<{ roleId: number; name: string }>;
      };
      expect(group.memberCount).toBe(1);
      expect(group.members[0]?.name).toBe("开发工程师");

      const listGroupsRes = await authedReq("/api/groups");
      expect(listGroupsRes.status).toBe(200);
      const listGroupsJson = (await listGroupsRes.json()) as { groups: Array<{ id: number }> };
      expect(listGroupsJson.groups.some((g) => g.id === group.id)).toBe(true);

      // 5. Create collaborative session in project
      const projs = (await (await authedReq("/api/projects")).json()) as {
        projects: Array<{ id: number }>;
      };
      const projectId = projs.projects[0].id;

      const collabRes = await authedReq(`/api/groups/${group.id}/collab-sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          prompt: "完成一个协同测试任务",
        }),
      });
      expect(collabRes.status).toBe(201);
      const collab = (await collabRes.json()) as {
        session: { id: string; kind: string };
        task: { id: number };
        run: { id: number; status: string };
      };
      expect(collab.session.kind).toBe("collab");
      expect(collab.run.id).toBeGreaterThan(0);

      // 6. Wait for 2-step orchestrator flow run to complete
      let finalRunStatus = "";
      for (let i = 0; i < 60; i++) {
        const ctxRes = await authedReq(`/api/groups/collab-sessions/${collab.session.id}`);
        expect(ctxRes.status).toBe(200);
        const ctx = (await ctxRes.json()) as {
          activeRun?: { status: string; currentStep: number };
        };
        finalRunStatus = ctx.activeRun?.status ?? "";
        if (finalRunStatus === "completed" || finalRunStatus === "failed") break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(finalRunStatus).toBe("completed");
      expect(orchStep).toBe(2);

      // 7. Verify persisted flow messages
      const msgsRes = await authedReq(`/api/groups/runs/${collab.run.id}/messages`);
      expect(msgsRes.status).toBe(200);
      const { messages } = (await msgsRes.json()) as {
        messages: Array<{
          senderType: string;
          senderName: string;
          content: string;
          sessionId?: string;
          status: string;
        }>;
      };
      expect(messages.some((m) => m.senderType === "user" && m.content.includes("完成一个协同测试任务"))).toBe(true);
      expect(messages.some((m) => m.senderType === "orchestrator" && m.content.includes("指派开发工程师"))).toBe(true);
      const agentMsg = messages.find((m) => m.senderType === "agent" && m.senderName === "开发工程师");
      expect(agentMsg?.status).toBe("complete");
      expect(agentMsg?.sessionId).toBeTruthy();
      expect(agentMsg?.content).toContain("PI_OK_RESPONSE");
      expect(messages.some((m) => m.senderType === "system" && m.content.includes("协同任务全部完成"))).toBe(true);

      // 8. Cancel + update + delete group
      const cancelRes = await authedReq(`/api/groups/runs/${collab.run.id}/cancel`, {
        method: "POST",
      });
      expect(cancelRes.status).toBe(200);

      const updateRes = await authedReq(`/api/groups/${group.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "全栈协同战队-已更新" }),
      });
      expect(updateRes.status).toBe(200);
      expect(((await updateRes.json()) as { name: string }).name).toBe("全栈协同战队-已更新");

      const delRes = await authedReq(`/api/groups/${group.id}`, { method: "DELETE" });
      expect(delRes.status).toBe(200);
    } finally {
      mockOrchServer.stop();
    }
  });

  test("9. Native pi-coding model reasoning, thinkingLevelMap, compat, global default & streamSimple", async () => {
    // 1. Global default thinking level starts at "medium" and can be updated
    const defRes = await authedReq("/api/settings/model-defaults");
    expect(defRes.status).toBe(200);
    expect(((await defRes.json()) as { defaultThinkingLevel: string }).defaultThinkingLevel).toBe("medium");

    const badPut = await authedReq("/api/settings/model-defaults", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultThinkingLevel: "turbo" }),
    });
    expect(badPut.status).toBe(400);

    const putDef = await authedReq("/api/settings/model-defaults", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultThinkingLevel: "low" }),
    });
    expect(putDef.status).toBe(200);
    expect(((await putDef.json()) as { defaultThinkingLevel: string }).defaultThinkingLevel).toBe("low");

    // 2. Mock OpenAI-compatible SSE server capturing real streamSimple payloads
    const captured: Array<Record<string, any>> = [];
    const mockThinkServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (!u.pathname.endsWith("/chat/completions")) {
          return new Response("Not Found", { status: 404 });
        }
        const body = (await req.json()) as Record<string, any>;
        captured.push(body);
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "think step" } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: "THINK_TEST_OK" } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(sse, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });

    try {
      const svcRes = await authedReq("/api/model-services", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "CustomRelay",
          baseUrl: `http://127.0.0.1:${mockThinkServer.port}/v1`,
          apiKey: "sk-relay-test",
          enabled: true,
        }),
      });
      expect(svcRes.status).toBe(201);
      const svc = (await svcRes.json()) as { id: number };

      // Model A: reasoning=false (default)
      const mOffRes = await authedReq(`/api/model-services/${svc.id}/models`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modelId: "plain-chat",
          name: "Plain Chat",
          modelType: "llm",
          supportsText: true,
          supportsTools: true,
          reasoning: false,
          enabled: true,
        }),
      });
      expect(mOffRes.status).toBe(201);
      const mOff = (await mOffRes.json()) as { id: number; reasoning: boolean };
      expect(mOff.reasoning).toBe(false);

      // Model B: reasoning=true with DeepSeek compat & thinkingLevelMap
      const mOnRes = await authedReq(`/api/model-services/${svc.id}/models`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modelId: "deepseek-r1-relay",
          name: "DeepSeek R1 Relay",
          modelType: "llm",
          supportsText: true,
          supportsTools: true,
          reasoning: true,
          defaultThinkingLevel: "high",
          api: "openai-completions",
          thinkingLevelMap: { minimal: null, xhigh: "xhigh" },
          compat: { thinkingFormat: "deepseek", supportsReasoningEffort: true },
          enabled: true,
        }),
      });
      expect(mOnRes.status).toBe(201);
      const mOn = (await mOnRes.json()) as {
        id: number;
        reasoning: boolean;
        defaultThinkingLevel?: string;
        compat?: { thinkingFormat?: string };
      };
      expect(mOn.reasoning).toBe(true);
      expect(mOn.defaultThinkingLevel).toBe("high");
      expect(mOn.compat?.thinkingFormat).toBe("deepseek");

      // 3. Verify GET /api/agent-backends/builtin/models exposes exact selectable levels
      const backendModelsRes = await authedReq("/api/agent-backends/builtin/models");
      expect(backendModelsRes.status).toBe(200);
      const backendModels = ((await backendModelsRes.json()) as {
        models: Array<{
          id: string;
          reasoning?: boolean;
          thinkingLevels?: string[];
          variants?: string[];
          defaultThinkingLevel?: string;
        }>;
      }).models;

      const plainEntry = backendModels.find((m) => m.id === "CustomRelay/plain-chat");
      expect(plainEntry?.reasoning).toBe(false);
      expect(plainEntry?.thinkingLevels).toBeUndefined();
      expect(plainEntry?.variants).toBeUndefined();

      const thinkEntry = backendModels.find((m) => m.id === "CustomRelay/deepseek-r1-relay");
      expect(thinkEntry?.reasoning).toBe(true);
      expect(thinkEntry?.thinkingLevels).toEqual(["off", "low", "medium", "high", "xhigh"]);
      expect(thinkEntry?.variants).toEqual(["off", "low", "medium", "high", "xhigh"]);
      expect(thinkEntry?.defaultThinkingLevel).toBe("high");

      // 4. Verify 4-layer priority & clamping helper
      const piModel = buildPiModelFromSpec({
        id: "deepseek-r1-relay",
        name: "DeepSeek R1 Relay",
        provider: "CustomRelay",
        baseUrl: `http://127.0.0.1:${mockThinkServer.port}/v1`,
        api: "openai-completions",
        reasoning: true,
        thinkingLevelMap: { minimal: null, xhigh: "xhigh" },
        compat: { thinkingFormat: "deepseek", supportsReasoningEffort: true },
      });
      expect(getSelectableThinkingLevels(piModel)).toEqual(["off", "low", "medium", "high", "xhigh"]);
      expect(
        resolveEffectiveThinkingLevel({
          model: piModel,
          explicitLevel: "max",
          sessionEntryLevel: "low",
          modelDefaultLevel: "medium",
          globalDefaultLevel: "off",
        }),
      ).toBe("xhigh");
      expect(
        resolveEffectiveThinkingLevel({
          model: piModel,
          sessionEntryLevel: "low",
          modelDefaultLevel: "high",
          globalDefaultLevel: "medium",
        }),
      ).toBe("low");
      expect(
        resolveEffectiveThinkingLevel({
          model: piModel,
          modelDefaultLevel: "high",
          globalDefaultLevel: "low",
        }),
      ).toBe("high");
      expect(
        resolveEffectiveThinkingLevel({
          model: piModel,
          globalDefaultLevel: "low",
        }),
      ).toBe("low");

      // 5. Verify resolveModel strips "#variant" instead of silently falling back
      const resolvedWithHash = runtime.models.resolveModel("CustomRelay/deepseek-r1-relay#xhigh");
      expect(resolvedWithHash?.modelId).toBe("deepseek-r1-relay");
      expect(resolvedWithHash?.reasoning).toBe(true);

      // 6. Verify real streamSimple path on pi-chat forwards DeepSeek thinkingFormat
      const engine = new PiEngine({
        dataDir: join(tmpDir, "data"),
        appDb: runtime.appDb,
        modelConfig: runtime.models,
        blobs: runtime.appDb.blobs,
      });

      const chatResOn = await engine.runTurn({
        mode: "pi-chat",
        sessionId: "think_chat_on",
        prompt: "hi",
        modelSelector: mOn.id,
        thinkingLevel: "high",
        history: [],
        signal: new AbortController().signal,
        onEvent: () => {},
      });
      expect(chatResOn.text).toContain("THINK_TEST_OK");
      expect(chatResOn.thinkingLevel).toBe("high");
      expect(captured[0]?.thinking).toEqual({ type: "enabled" });
      expect(captured[0]?.reasoning_effort).toBe("high");

      const chatResOff = await engine.runTurn({
        mode: "pi-chat",
        sessionId: "think_chat_off",
        prompt: "hi",
        modelSelector: mOff.id,
        thinkingLevel: "high",
        history: [],
        signal: new AbortController().signal,
        onEvent: () => {},
      });
      expect(chatResOff.text).toContain("THINK_TEST_OK");
      expect(chatResOff.thinkingLevel).toBeUndefined();
      expect(captured[1]?.thinking).toBeUndefined();
      expect(captured[1]?.reasoning_effort).toBeUndefined();

      // Restore default back to "medium"
      await authedReq("/api/settings/model-defaults", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultThinkingLevel: "medium" }),
      });
    } finally {
      mockThinkServer.stop();
    }
  });

  test("17. Image attachments are forwarded to Pi engine (pi-code & pi-chat) and persisted in session history", async () => {
    const sampleBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const sampleImage = {
      id: "img-test-1",
      name: "pixel.png",
      mediaType: "image/png",
      data: `data:image/png;base64,${sampleBase64}`,
      size: 68,
    };

    const capturedPayloads: Array<any> = [];
    const mockFetcher = async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.body) {
        capturedPayloads.push(JSON.parse(String(init.body)));
      }
      const sse =
        `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "IMAGE_OK" }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
        "data: [DONE]\n\n";
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };

    const { PiEngine } = await import("../src/engines/pi/engine.ts");

    const imgSvcRes = await authedReq("/api/model-services", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Mock Vision Service",
        apiType: "openai-compatible",
        baseUrl: "http://mock-vision.local/v1",
        apiKey: "sk-vision-test",
        enabled: true,
      }),
    });
    expect(imgSvcRes.status).toBe(201);
    const imgSvc = (await imgSvcRes.json()) as any;

    const imgModelRes = await authedReq(`/api/model-services/${imgSvc.id}/models`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        modelId: "vision-model",
        name: "Vision Model",
        supportsImage: true,
        supportsText: true,
        enabled: true,
      }),
    });
    expect(imgModelRes.status).toBe(201);
    const imgModel = (await imgModelRes.json()) as any;

    const engine = new PiEngine({
      dataDir: join(tmpDir, "data"),
      appDb: runtime.appDb,
      modelConfig: runtime.models,
      blobs: runtime.appDb.blobs,
      fetcher: mockFetcher as unknown as typeof fetch,
    });

    // pi-code forwarding
    const codeRes = await engine.runTurn({
      mode: "pi-code",
      sessionId: "img_code_test",
      cwd: tmpDir,
      prompt: "describe this image",
      images: [sampleImage],
      modelSelector: imgModel.id,
      history: [],
      signal: new AbortController().signal,
      onEvent: () => {},
    });
    expect(codeRes.text).toContain("IMAGE_OK");
    const codeUserMsg = capturedPayloads[0]?.messages?.find((m: any) => m.role === "user");
    expect(Array.isArray(codeUserMsg?.content)).toBe(true);
    expect(codeUserMsg.content.some((p: any) => p.type === "image_url" && p.image_url?.url === `data:image/png;base64,${sampleBase64}`)).toBe(true);

    // pi-chat forwarding
    const chatRes = await engine.runTurn({
      mode: "pi-chat",
      sessionId: "img_chat_test",
      prompt: "what is in this picture",
      images: [sampleImage],
      modelSelector: imgModel.id,
      history: [],
      signal: new AbortController().signal,
      onEvent: () => {},
    });
    expect(chatRes.text).toContain("IMAGE_OK");
    const chatUserMsg = capturedPayloads[1]?.messages?.find((m: any) => m.role === "user");
    expect(Array.isArray(chatUserMsg?.content)).toBe(true);
    expect(chatUserMsg.content.some((p: any) => p.type === "image_url" && p.image_url?.url === `data:image/png;base64,${sampleBase64}`)).toBe(true);

    // Session HTTP API persists normalized images in user message event
    const projectsRes = await authedReq("/api/projects");
    const projectsData = (await projectsRes.json()) as any;
    const projectId = projectsData.projects[0]?.id;
    const createSessRes = await authedReq(`/api/projects/${projectId}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        backend: "builtin",
        title: "image session",
      }),
    });
    expect(createSessRes.status).toBe(201);
    const createdSess = ((await createSessRes.json()) as any).session;

    const sendRes = await authedReq(`/api/projects/${projectId}/sessions/${createdSess.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "check image",
        images: [sampleImage],
      }),
    });
    expect(sendRes.status).toBe(200);

    const histRes = await authedReq(`/api/projects/${projectId}/sessions/${createdSess.id}/history`);
    expect(histRes.status).toBe(200);
    const hist = (await histRes.json()) as any;
    const userEvent = hist.events.find((e: any) => e.type === "message" && e.message?.role === "user");
    expect(userEvent).toBeTruthy();
    expect(userEvent.message.images?.length).toBe(1);
    expect(userEvent.message.images[0].mediaType).toBe("image/png");
    expect(userEvent.message.images[0].data).toBe(sampleBase64);
  });

  test("18. Employee MCP capability: dynamic mapping, multi-tag scoped gateway, anti-recursion, read-only child sessions & summoned roster", async () => {
    const empDataDir = join(tmpDir, "emp_mcp_data");
    const empProjDir = join(tmpDir, "emp_mcp_proj");
    mkdirSync(empProjDir, { recursive: true });
    writeFileSync(join(empProjDir, "README.md"), "# Employee MCP Test Repo\n");

    let childTurnCallCount = 0;
    const empRuntime = createApp({
      dataDir: empDataDir,
      adminPassword: "emp-password-123",
      webDistDir,
      customStreamFn: (() => {
        childTurnCallCount++;
        const reply = `EXPLORE_RESULT_ROUND_${childTurnCallCount}`;
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const msg = {
            role: "assistant" as const,
            content: [{ type: "text" as const, text: reply }],
            api: "openai-completions" as const,
            provider: "openai-compatible",
            model: "cheap-model",
            usage: {
              input: 10,
              output: 5,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 15,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop" as const,
            timestamp: Date.now(),
          };
          stream.push({ type: "start", partial: { ...msg, content: [] } });
          stream.push({ type: "text_start", contentIndex: 0, partial: msg });
          stream.push({ type: "text_delta", contentIndex: 0, delta: reply, partial: msg });
          stream.push({ type: "text_end", contentIndex: 0, content: reply, partial: msg });
          stream.push({ type: "done", reason: "stop", message: msg });
        });
        return stream;
      }) as StreamFn,
    });

    try {
      const loginRes = await empRuntime.app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "emp-password-123" }),
      });
      expect(loginRes.status).toBe(200);
      const cookies = loginRes.headers.getSetCookie?.() ?? [];
      const cookieHeader = cookies.length > 0
        ? cookies.map((c) => c.split(";")[0]).join("; ")
        : (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const csrfToken = ((await loginRes.json()) as { csrfToken: string }).csrfToken;

      const req = (path: string, init: RequestInit = {}) =>
        empRuntime.app.request(path, {
          ...init,
          headers: {
            Cookie: cookieHeader,
            "X-CSRF-Token": csrfToken,
            ...(init.headers as Record<string, string> | undefined),
          },
        });

      // 1. Default employees MCP capability exists and is EMPTY
      const ovRes = await req("/api/mcp/overview");
      expect(ovRes.status).toBe(200);
      const ovJson = (await ovRes.json()) as { servers: Array<{ slug: string; toolCount: number; tools: unknown[] }> };
      const empSrv = ovJson.servers.find((s) => s.slug === "employees");
      expect(empSrv).toBeTruthy();
      expect(empSrv!.toolCount).toBe(0);
      expect(empSrv!.tools.length).toBe(0);

      // 2. Register project + AI employee role + dynamic employee MCP tool with multi-tags
      const projRes = await req("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "emp-proj", path: empProjDir }),
      });
      expect(projRes.status).toBe(201);
      const projId = ((await projRes.json()) as { id: number }).id;

      const roleRes = await req("/api/roles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "代码探索",
          description: "快速只读搜索代码",
          backend: "builtin",
          model: "cheap-model",
          systemPrompt: "你是代码探索专家，负责定位关键文件与调用链。",
        }),
      });
      expect(roleRes.status).toBe(201);
      const roleId = ((await roleRes.json()) as { id: number }).id;

      // Create independent MCP tags first
      const createCodingTagRes = await req("/api/mcp/tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "coding", name: "编码类", color: "#3b82f6" }),
      });
      expect(createCodingTagRes.status).toBe(201);
      const createReadonlyTagRes = await req("/api/mcp/tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "只读", color: "#10b981" }),
      });
      expect(createReadonlyTagRes.status).toBe(201);
      const readonlyTag = (await createReadonlyTagRes.json()) as { code: string; name: string };
      expect(readonlyTag.code.length).toBeGreaterThan(0);

      const toolCreateRes = await req("/api/mcp/employee-tools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toolName: "explore",
          roleId,
          description: "跨多文件搜索代码时使用；读单个已知文件时不要使用。",
          tags: ["编码类", "只读"],
          // omit timeoutSeconds to verify default 900s (15 min)
        }),
      });
      expect(toolCreateRes.status).toBe(201);
      const createdTool = (await toolCreateRes.json()) as {
        id: number;
        toolName: string;
        tags: string[];
        timeoutSeconds: number;
      };
      expect(createdTool.toolName).toBe("explore");
      expect(createdTool.tags).toEqual(["编码类", "只读"]);
      expect(createdTool.timeoutSeconds).toBe(900);

      const tagsRes = await req("/api/mcp/tags");
      const tagsJson = (await tagsRes.json()) as { tags: string[]; items: Array<{ code: string; name: string; kind: string }> };
      expect(tagsJson.tags).toContain("global");
      expect(tagsJson.tags).toContain("coding");
      expect(tagsJson.tags).toContain(readonlyTag.code);
      // Hidden employee tag must NOT appear in visible /api/mcp/tags
      expect(tagsJson.tags.some((t) => t.startsWith("emp_role_"))).toBe(false);

      // 3. Create parent session with coding tag
      const parentRes = await req(`/api/projects/${projId}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          backend: "builtin",
          title: "Parent Coding Session",
          mcpTags: ["编码类"],
        }),
      });
      expect(parentRes.status).toBe(201);
      const parentSess = ((await parentRes.json()) as { session: { id: string; mcpTags: string[] } }).session;
      expect(parentSess.mcpTags).toEqual(["编码类"]);

      // 4. Unified /mcp gateway scoping & hard anti-recursion checks
      const { token: globalToken } = empRuntime.mcp.revealGatewayToken();
      const mcpList = async (bearer: string) => {
        const r = await empRuntime.app.request("/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        expect(r.status).toBe(200);
        return ((await r.json()) as { result: { tools: Array<{ name: string; inputSchema: any }> } }).result.tools;
      };

      // Global token hides employee tools
      const globalTools = await mcpList(globalToken);
      expect(globalTools.some((t) => t.name === "explore")).toBe(false);

      // Empty mcpTags returns empty list
      const emptyScopedToken = empRuntime.mcp.createScopedToken({
        sessionId: parentSess.id,
        projectId: projId,
        mcpTags: [],
        isEmployeeChild: false,
      });
      expect((await mcpList(emptyScopedToken)).length).toBe(0);

      // Non-matching tag hides explore
      const officeScopedToken = empRuntime.mcp.createScopedToken({
        sessionId: parentSess.id,
        projectId: projId,
        mcpTags: ["办公类"],
        isEmployeeChild: false,
      });
      expect((await mcpList(officeScopedToken)).some((t) => t.name === "explore")).toBe(false);

      // Matching tag exposes explore with minimal prompt + child_session_id schema
      const codingScopedToken = empRuntime.mcp.createScopedToken({
        sessionId: parentSess.id,
        projectId: projId,
        mcpTags: ["编码类"],
        isEmployeeChild: false,
      });
      const codingTools = await mcpList(codingScopedToken);
      const exploreSpec = codingTools.find((t) => t.name === "explore");
      expect(exploreSpec).toBeTruthy();
      expect(Object.keys(exploreSpec!.inputSchema.properties)).toEqual(["prompt", "child_session_id"]);

      // Employee child scoped token STRICTLY hides explore (anti-recursion)
      const childScopedToken = empRuntime.mcp.createScopedToken({
        sessionId: "sess_fake_child",
        projectId: projId,
        mcpTags: ["编码类"],
        isEmployeeChild: true,
      });
      expect((await mcpList(childScopedToken)).some((t) => t.name === "explore")).toBe(false);

      // 5. Execute explore tool via /mcp gateway (round 1: new child session)
      const call1Res = await empRuntime.app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${codingScopedToken}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "explore", arguments: { prompt: "搜索登录鉴权代码" } },
        }),
      });
      expect(call1Res.status).toBe(200);
      const call1Json = (await call1Res.json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
      expect(call1Json.result.isError).toBe(false);
      const payload1 = JSON.parse(call1Json.result.content[0]!.text) as {
        child_session_id: string;
        tool_name: string;
        employee_name: string;
        status: string;
        summary: string;
      };
      expect(payload1.child_session_id).toMatch(/^sess_emp_/);
      expect(payload1.tool_name).toBe("explore");
      expect(payload1.employee_name).toBe("代码探索");
      expect(payload1.status).toBe("completed");
      expect(payload1.summary).toContain("EXPLORE_RESULT_ROUND_1");

      // 6. Follow-up on same child session (round 2)
      const call2Res = await empRuntime.app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${codingScopedToken}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "explore",
            arguments: { prompt: "再看看 CSRF 校验逻辑", child_session_id: payload1.child_session_id },
          },
        }),
      });
      expect(call2Res.status).toBe(200);
      const call2Json = (await call2Res.json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
      const payload2 = JSON.parse(call2Json.result.content[0]!.text) as { child_session_id: string; summary: string };
      expect(payload2.child_session_id).toBe(payload1.child_session_id);
      expect(payload2.summary).toContain("EXPLORE_RESULT_ROUND_2");

      // 7. Reject child-to-child recursion call via gateway
      const recursiveCallRes = await empRuntime.app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${childScopedToken}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "explore", arguments: { prompt: "尝试套娃" } },
        }),
      });
      expect(recursiveCallRes.status).toBe(200);
      const recursiveJson = (await recursiveCallRes.json()) as { result: { isError: boolean } };
      expect(recursiveJson.result.isError).toBe(true);

      // 8. Child session is hidden from main/recent session lists & blocks manual follow-up
      const listRes = await req(`/api/projects/${projId}/sessions`);
      const listJson = (await listRes.json()) as { sessions: Array<{ id: string }> };
      expect(listJson.sessions.some((s) => s.id === payload1.child_session_id)).toBe(false);

      const recentRes = await req("/api/sessions/recent");
      const recentJson = (await recentRes.json()) as { sessions: Array<{ id: string }> };
      expect(recentJson.sessions.some((s) => s.id === payload1.child_session_id)).toBe(false);

      const manualMsgRes = await req(`/api/projects/${projId}/sessions/${payload1.child_session_id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "人工追问应该被拒绝" }),
      });
      expect(manualMsgRes.status).toBe(403);
      const manualMsgErr = (await manualMsgRes.json()) as { code: string };
      expect(manualMsgErr.code).toBe("child_session_read_only");

      // 9. Summoned employee roster & read-only child history
      const childrenRes = await req(`/api/projects/${projId}/sessions/${parentSess.id}/children`);
      expect(childrenRes.status).toBe(200);
      const childrenJson = (await childrenRes.json()) as {
        children: Array<{ id: string; createdByTool: string; roleName: string; firstPrompt: string }>;
        summonedEmployees: Array<{ toolName: string; roleName: string; sessionCount: number }>;
      };
      expect(childrenJson.children.length).toBe(1);
      expect(childrenJson.children[0]!.id).toBe(payload1.child_session_id);
      expect(childrenJson.children[0]!.firstPrompt).toContain("搜索登录鉴权代码");
      expect(childrenJson.summonedEmployees.length).toBe(1);
      expect(childrenJson.summonedEmployees[0]!.toolName).toBe("explore");
      expect(childrenJson.summonedEmployees[0]!.roleName).toBe("代码探索");
      expect(childrenJson.summonedEmployees[0]!.sessionCount).toBe(1);

      const histRes = await req(
        `/api/projects/${projId}/sessions/${parentSess.id}/children/${payload1.child_session_id}/history`,
      );
      expect(histRes.status).toBe(200);
      const histJson = (await histRes.json()) as { events: Array<{ type: string; message?: { text: string } }> };
      const texts = histJson.events
        .filter((e) => e.type === "message" && e.message?.text)
        .map((e) => e.message!.text);
      expect(texts.some((t) => t.includes("EXPLORE_RESULT_ROUND_1"))).toBe(true);
      expect(texts.some((t) => t.includes("EXPLORE_RESULT_ROUND_2"))).toBe(true);
    } finally {
      empRuntime.close();
    }
  });

  test("19. Upgrading legacy v3 database without parent_session_id succeeds cleanly to v4", () => {
    const legacyDir = join(tmpDir, "legacy_v3_db");
    mkdirSync(legacyDir, { recursive: true });
    const legacyDbPath = join(legacyDir, "platform.db");
    const raw = new DatabaseSync(legacyDbPath);
    raw.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        project_id INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'agent',
        backend TEXT NOT NULL,
        instance_id TEXT NOT NULL DEFAULT '',
        native_session_id TEXT NOT NULL DEFAULT '',
        worktree_id INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        thinking_level TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        permission_mode TEXT NOT NULL DEFAULT 'default',
        execution_mode TEXT NOT NULL DEFAULT 'build',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE mcp_tool_configs (
        server_slug TEXT NOT NULL,
        raw_name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        alias TEXT NOT NULL DEFAULT '',
        custom_description TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (server_slug, raw_name)
      );
      PRAGMA user_version = 3;
    `);
    raw.close();

    const upgraded = createAppDb(legacyDir);
    try {
      const versionRow = upgraded.sqlite
        .query<{ user_version: number }, []>("PRAGMA user_version;")
        .get();
      expect(Number(versionRow?.user_version)).toBe(7);

      const sessionCols = upgraded.sqlite
        .query<{ name: string }, []>("PRAGMA table_info(sessions);")
        .all()
        .map((c) => c.name);
      expect(sessionCols).toContain("parent_session_id");
      expect(sessionCols).toContain("session_kind");
      expect(sessionCols).toContain("created_by_tool");
      expect(sessionCols).toContain("role_id");
      expect(sessionCols).toContain("mcp_tags_json");
      expect(sessionCols).toContain("usage_snapshot_json");

      const groupTaskCols = upgraded.sqlite
        .query<{ name: string }, []>("PRAGMA table_info(group_tasks);")
        .all()
        .map((c) => c.name);
      expect(groupTaskCols).not.toContain("parent_session_id");

      const taskCols = upgraded.sqlite
        .query<{ name: string }, []>("PRAGMA table_info(tasks);")
        .all()
        .map((c) => c.name);
      expect(taskCols).not.toContain("parent_session_id");

      const toolCfgCols = upgraded.sqlite
        .query<{ name: string }, []>("PRAGMA table_info(mcp_tool_configs);")
        .all()
        .map((c) => c.name);
      expect(toolCfgCols).toContain("tags_json");

      const idx = upgraded.sqlite
        .query<{ name: string }, []>("PRAGMA index_list(sessions);")
        .all()
        .map((i) => i.name);
      expect(idx).toContain("idx_sessions_parent_id");
    } finally {
      upgraded.close();
    }
  });

  test("20. Session history supports before cursor pagination and returns nextCursor", async () => {
    const pageDataDir = join(tmpDir, "hist_page_data");
    const pageProjDir = join(tmpDir, "hist_page_proj");
    mkdirSync(pageProjDir, { recursive: true });
    writeFileSync(join(pageProjDir, "README.md"), "# History Pagination Test\n");

    const pageRuntime = createApp({
      dataDir: pageDataDir,
      adminPassword: "page-password-123",
      webDistDir,
      customStreamFn: makeMockStreamFn("ok"),
    });
    try {
      const loginRes = await pageRuntime.app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "page-password-123" }),
      });
      expect(loginRes.status).toBe(200);
      const cookies = loginRes.headers.getSetCookie?.() ?? [];
      const cookieHeader = cookies.length > 0
        ? cookies.map((c) => c.split(";")[0]).join("; ")
        : (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const csrf = ((await loginRes.json()) as { csrfToken?: string }).csrfToken ?? "";
      const req = (path: string, init: RequestInit = {}) =>
        pageRuntime.app.request(path, {
          ...init,
          headers: {
            Cookie: cookieHeader,
            "X-CSRF-Token": csrf,
            ...(init.headers as Record<string, string> | undefined),
          },
        });

      const projRes = await req("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "PageProj", path: pageProjDir }),
      });
      expect(projRes.status).toBe(201);
      const projId = ((await projRes.json()) as { id: number }).id;

      const sessRes = await req(`/api/projects/${projId}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backend: "builtin" }),
      });
      expect(sessRes.status).toBe(201);
      const sessionId = ((await sessRes.json()) as { session: { id: string } }).session.id;

      // Seed 5 sequential events (seq 1..5)
      const insertStmt = pageRuntime.appDb.sqlite.query(
        "INSERT INTO session_events (session_id, sequence, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)",
      );
      for (let seq = 1; seq <= 5; seq++) {
        const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();
        const payload = {
          instanceId: "inst_builtin",
          sessionId,
          backend: "builtin",
          sequence: seq,
          timestamp: ts,
          type: "message",
          message: { role: "user", text: `msg-${seq}`, final: true },
        };
        insertStmt.run(sessionId, seq, "message", JSON.stringify(payload), ts);
      }

      // Page 1: latest 2 events (seq 4, 5)
      const p1Res = await req(`/api/projects/${projId}/sessions/${sessionId}/history?limit=2`);
      expect(p1Res.status).toBe(200);
      const p1 = (await p1Res.json()) as {
        events: Array<{ sequence: number }>;
        hasMore: boolean;
        truncated: boolean;
        nextCursor?: string;
      };
      expect(p1.events.map((e) => e.sequence)).toEqual([4, 5]);
      expect(p1.hasMore).toBe(true);
      expect(p1.truncated).toBe(true);
      expect(p1.nextCursor).toBe("4");

      // Page 2: before=4 -> seq 2, 3
      const p2Res = await req(
        `/api/projects/${projId}/sessions/${sessionId}/history?limit=2&before=${p1.nextCursor}`,
      );
      expect(p2Res.status).toBe(200);
      const p2 = (await p2Res.json()) as typeof p1;
      expect(p2.events.map((e) => e.sequence)).toEqual([2, 3]);
      expect(p2.hasMore).toBe(true);
      expect(p2.truncated).toBe(true);
      expect(p2.nextCursor).toBe("2");

      // Page 3: before=2 -> seq 1 (no more)
      const p3Res = await req(
        `/api/projects/${projId}/sessions/${sessionId}/history?limit=2&before=${p2.nextCursor}`,
      );
      expect(p3Res.status).toBe(200);
      const p3 = (await p3Res.json()) as typeof p1;
      expect(p3.events.map((e) => e.sequence)).toEqual([1]);
      expect(p3.hasMore).toBe(false);
      expect(p3.truncated).toBe(false);
      expect(p3.nextCursor).toBeUndefined();

      // Invalid cursor returns empty page safely without duplicating latest events
      const badRes = await req(
        `/api/projects/${projId}/sessions/${sessionId}/history?limit=2&before=invalid`,
      );
      expect(badRes.status).toBe(200);
      const bad = (await badRes.json()) as typeof p1;
      expect(bad.events).toEqual([]);
      expect(bad.hasMore).toBe(false);
    } finally {
      pageRuntime.close();
    }
  });

  test("21. External Streamable HTTP MCP reuses saved auth headers across test/reconnect/update and parses SSE", async () => {
    const mockMcp = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        if (req.headers.get("authorization") !== "Bearer test") {
          return new Response("Unauthorized", { status: 401 });
        }
        const accept = req.headers.get("accept") ?? "";
        if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
          return new Response("Not Acceptable", { status: 406 });
        }
        const body = (await req.json()) as {
          id?: number | string | null;
          method?: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        const sse = (payload: unknown) =>
          new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
            status: 200,
            headers: {
              "Content-Type": "text/event-stream",
              "Mcp-Session-Id": "sess-demo-1",
            },
          });

        if (body.method === "initialize") {
          return sse({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: "mcp-demo", version: "0.1.0" },
            },
          });
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (body.method === "tools/list") {
          if (req.headers.get("mcp-session-id") !== "sess-demo-1") {
            return new Response("Missing session id", { status: 400 });
          }
          return sse({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                {
                  name: "echo_demo",
                  description: "Echo input",
                  inputSchema: { type: "object", properties: { msg: { type: "string" } } },
                  annotations: { readOnlyHint: true },
                },
              ],
            },
          });
        }
        if (body.method === "tools/call") {
          if (req.headers.get("mcp-session-id") !== "sess-demo-1") {
            return new Response("Missing session id", { status: 400 });
          }
          return sse({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [
                {
                  type: "text",
                  text: `echo:${String(body.params?.arguments?.msg ?? "")}:custom=${req.headers.get("x-custom") ?? ""}`,
                },
              ],
            },
          });
        }
        return new Response("Unknown method", { status: 404 });
      },
    });

    const mcpUrl = `http://127.0.0.1:${mockMcp.port}/mcp`;
    try {
      // 1. Create external HTTP MCP server with Authorization header
      const createRes = await authedReq("/api/mcp/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "demo-sse",
          name: "示例工具",
          transport: "http",
          enabled: true,
          url: mcpUrl,
          timeoutSeconds: 15,
          headers: { Authorization: "Bearer test" },
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: number; headerKeys?: string[] };
      expect(created.headerKeys).toContain("Authorization");

      // 2. Test in edit mode with serverId only (no headers field) -> reuses stored Authorization
      const testRes = await authedReq("/api/mcp/servers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serverId: created.id,
          slug: "demo-sse",
          name: "示例工具",
          transport: "http",
          enabled: true,
          url: mcpUrl,
          timeoutSeconds: 15,
        }),
      });
      expect(testRes.status).toBe(200);
      const testJson = (await testRes.json()) as {
        ok: boolean;
        tools: Array<{ name: string; readOnly: boolean }>;
      };
      expect(testJson.ok).toBe(true);
      expect(testJson.tools.length).toBe(1);
      expect(testJson.tools[0]!.name).toBe("echo_demo");
      expect(testJson.tools[0]!.readOnly).toBe(true);

      // 3. Reconnect reuses stored headers and persists discovered tools
      const recRes = await authedReq(`/api/mcp/servers/${created.id}/reconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(recRes.status).toBe(200);
      const recJson = (await recRes.json()) as {
        status: string;
        toolCount: number;
        tools: Array<{ name: string }>;
      };
      expect(recJson.status).toBe("connected");
      expect(recJson.toolCount).toBe(1);
      expect(recJson.tools[0]!.name).toBe("echo_demo");

      // 4. Updating with an additional header merges instead of wiping Authorization
      const updRes = await authedReq(`/api/mcp/servers/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          headers: { "X-Custom": "ok" },
        }),
      });
      expect(updRes.status).toBe(200);
      const updJson = (await updRes.json()) as { headerKeys?: string[] };
      expect(updJson.headerKeys).toContain("Authorization");
      expect(updJson.headerKeys).toContain("X-Custom");

      // 5. Gateway tools/call sends Accept + Authorization + X-Custom + Mcp-Session-Id and parses SSE
      const tokRes = await authedReq("/api/mcp/gateway/token", { method: "POST" });
      expect(tokRes.status).toBe(200);
      const { token } = (await tokRes.json()) as { token: string };
      const callRes = await runtime.app.request("/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: { name: "echo_demo", arguments: { msg: "hi" } },
        }),
      });
      expect(callRes.status).toBe(200);
      const callJson = (await callRes.json()) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
      };
      expect(callJson.result?.isError).toBe(false);
      expect(callJson.result?.content?.[0]?.text).toContain("echo:hi:custom=ok");
    } finally {
      mockMcp.stop(true);
    }
  });

  test("project-less temporary task sessions: builtin-only, isolated dir, recent list, deleteFiles true/false", async () => {
    // 1. Reject external backend when creating without a project
    const rejectRes = await authedReq("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backend: "opencode", title: "Should fail" }),
    });
    expect(rejectRes.status).toBe(400);
    const rejectBody = (await rejectRes.json()) as { code: string };
    expect(rejectBody.code).toBe("temp_task_builtin_only");

    // 2. Create first temporary task (keep files on delete)
    const createKeepRes = await authedReq("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backend: "builtin", title: "Keep files temp task" }),
    });
    expect(createKeepRes.status).toBe(201);
    const { session: keepSession } = (await createKeepRes.json()) as {
      session: { id: string; projectId: number; isTemporary?: boolean; backend: string };
    };
    expect(keepSession.backend).toBe("builtin");
    expect(keepSession.isTemporary).toBe(true);

    const keepProj = runtime.projects.getProject(keepSession.projectId);
    expect(keepProj).not.toBeNull();
    expect(keepProj!.path.startsWith(join(runtime.projects.getTempTasksRoot(), keepSession.id))).toBe(true);
    expect(existsSync(keepProj!.path)).toBe(true);

    // Not exposed in normal project list
    const projectsRes = await authedReq("/api/projects");
    expect(projectsRes.status).toBe(200);
    const projectsList = (await projectsRes.json()) as { projects: Array<{ id: number }> };
    expect(projectsList.projects.some((p) => p.id === keepSession.projectId)).toBe(false);

    // Write a file inside the temp task directory
    writeFileSync(join(keepProj!.path, "report.md"), "# Temp Report\n", "utf-8");

    // Appears in unified recent sessions with isTemporary & tempFileCount
    const recentRes = await authedReq("/api/sessions/recent?limit=20");
    expect(recentRes.status).toBe(200);
    const recentJson = (await recentRes.json()) as {
      sessions: Array<{
        id: string;
        projectName: string;
        isTemporary?: boolean;
        tempFileCount?: number;
      }>;
    };
    const foundKeep = recentJson.sessions.find((s) => s.id === keepSession.id);
    expect(foundKeep).toBeDefined();
    expect(foundKeep!.isTemporary).toBe(true);
    expect(foundKeep!.projectName).toBe("");
    expect(foundKeep!.tempFileCount).toBe(1);

    // Delete with deleteFiles=false keeps directory & file intact
    const delKeepRes = await authedReq(
      `/api/projects/${keepSession.projectId}/sessions/${keepSession.id}?deleteFiles=false`,
      { method: "DELETE" },
    );
    expect(delKeepRes.status).toBe(204);
    expect(runtime.projects.getProject(keepSession.projectId)).toBeNull();
    expect(existsSync(join(keepProj!.path, "report.md"))).toBe(true);

    // 3. Create second temporary task and delete with default deleteFiles=true
    const createDelRes = await authedReq("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Delete files temp task" }),
    });
    expect(createDelRes.status).toBe(201);
    const { session: delSession } = (await createDelRes.json()) as {
      session: { id: string; projectId: number; isTemporary?: boolean };
    };
    expect(delSession.isTemporary).toBe(true);
    const delProj = runtime.projects.getProject(delSession.projectId)!;
    writeFileSync(join(delProj.path, "scratch.txt"), "cleanup me", "utf-8");

    const delAllRes = await authedReq(
      `/api/projects/${delSession.projectId}/sessions/${delSession.id}`,
      { method: "DELETE" },
    );
    expect(delAllRes.status).toBe(204);
    expect(runtime.projects.getProject(delSession.projectId)).toBeNull();
    expect(existsSync(delProj.path)).toBe(false);

    // 4. Deleting a regular project never removes its disk dir via deleteTempTaskProject
    const normalDir = mkdtempSync(join(tmpdir(), "dp-normal-proj-"));
    try {
      const regRes = await authedReq("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: normalDir }),
      });
      expect(regRes.status).toBe(201);
      const normalProj = (await regRes.json()) as { id: number };
      const guardResult = runtime.projects.deleteTempTaskProject(normalProj.id, true);
      expect(guardResult).toEqual({ deleted: false, dirDeleted: false });
      expect(existsSync(normalDir)).toBe(true);
    } finally {
      rmSync(normalDir, { recursive: true, force: true });
    }
  });
});
