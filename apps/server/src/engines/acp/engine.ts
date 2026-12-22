import { randomUUID } from "node:crypto";
import { ClientApp, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { killProcessTree } from "../../infra/process-tree.ts";
import { spawnCompat } from "../../infra/runtime.ts";
import {
  ensureAgyWorkspaceTrusted,
  resolveAcpCommand,
  type AcpBackendId,
} from "./adapters.ts";
import type { InteractionCoordinator } from "./elicitation.ts";

export interface AcpRunRequest {
  sessionId: string;
  backend: AcpBackendId;
  cwd: string;
  prompt: string;
  mcpServers?: Array<{ type: "http"; name: string; url: string; headers: Array<{ name: string; value: string }> }>;
  model?: string;
  permissionMode?: string;
  customPath?: string;
  commandOverride?: { command: string; args: string[] };
  signal: AbortSignal;
  interactions: InteractionCoordinator;
  onEvent: (event: AcpNormalizedEmit) => void;
}

export type AcpNormalizedEmit =
  | { type: "thinking"; text: string; final: boolean }
  | { type: "message"; role: "assistant"; text: string; final: boolean }
  | { type: "tool_call"; callId: string; name: string; input?: unknown }
  | { type: "tool_result"; callId: string; output?: string; isError: boolean }
  | {
      type: "interaction";
      id: string;
      kind: "permission" | "form";
      phase: "requested" | "resolved";
      permission?: { id: string; sessionId: string; action: string; resources: string[]; message?: string };
      form?: { id: string; sessionId: string; title: string; fields?: unknown };
    }
  | { type: "error"; code?: string; message: string };

export interface AcpRunResult {
  nativeSessionId: string;
  fullText: string;
}

function splitModelVariant(modelStr?: string): { modelId?: string; variant?: string } {
  if (!modelStr || !modelStr.trim()) return {};
  const trimmed = modelStr.trim();
  const idx = trimmed.lastIndexOf("#");
  if (idx > 0) {
    return { modelId: trimmed.slice(0, idx), variant: trimmed.slice(idx + 1) };
  }
  return { modelId: trimmed };
}

export async function runAcpTurn(req: AcpRunRequest): Promise<AcpRunResult> {
  if (req.backend === "agy") {
    ensureAgyWorkspaceTrusted(req.cwd);
  }

  let command: string;
  let args: string[];
  if (req.commandOverride) {
    command = req.commandOverride.command;
    args = req.commandOverride.args;
  } else {
    const resolved = resolveAcpCommand(req.backend, req.customPath);
    if (resolved.pathSource === "none") {
      throw new Error(`未找到 ${req.backend} 可执行文件，请在设置中配置路径或安装 CLI`);
    }
    command = resolved.command;
    args = resolved.args;
  }

  const proc = spawnCompat([command, ...args], {
    cwd: req.cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });

  const stderrChunks: string[] = [];
  const readStderr = (async () => {
    try {
      const reader = proc.stderr.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        stderrChunks.push(decoder.decode(value, { stream: true }));
      }
    } catch {
      // ignore
    }
  })();

  const onAbort = () => {
    if (proc.pid) {
      void killProcessTree(proc.pid);
    }
  };
  req.signal.addEventListener("abort", onAbort, { once: true });

  let fullText = "";
  let nativeSessionId = "";

  try {
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        proc.stdin.write(chunk);
        proc.stdin.flush();
      },
      close() {
        proc.stdin.end();
      },
    });
    const stream = ndJsonStream(writable, proc.stdout);

    const client = new ClientApp();

    client.onNotification("session/update", (ctx) => {
      const update = ctx.params.update as unknown as Record<string, unknown> | undefined;
      if (!update) return;
      const kind = String(update.sessionUpdate ?? "");

      if (kind === "agent_message_chunk") {
        const content = update.content as { type?: string; text?: string } | undefined;
        if (content?.type === "text" && typeof content.text === "string") {
          fullText += content.text;
          req.onEvent({ type: "message", role: "assistant", text: content.text, final: false });
        }
      } else if (kind === "agent_thought_chunk") {
        const content = update.content as { type?: string; text?: string } | undefined;
        if (content?.type === "text" && typeof content.text === "string") {
          req.onEvent({ type: "thinking", text: content.text, final: false });
        }
      } else if (kind === "tool_call") {
        const callId = String(update.toolCallId ?? randomUUID());
        const name = String(update.title ?? update.kind ?? "tool");
        req.onEvent({ type: "tool_call", callId, name, input: update.rawInput });
      } else if (kind === "tool_call_update") {
        const status = String(update.status ?? "");
        if (status === "completed" || status === "failed") {
          const callId = String(update.toolCallId ?? "");
          const output =
            typeof update.rawOutput === "string"
              ? update.rawOutput
              : update.rawOutput !== undefined
                ? JSON.stringify(update.rawOutput)
                : "";
          req.onEvent({
            type: "tool_result",
            callId,
            output,
            isError: status === "failed",
          });
        }
      }
    });

    client.onRequest("session/request_permission", async (ctx) => {
      const params = ctx.params;
      const options = Array.isArray(params.options) ? params.options : [];
      const allowOpt =
        options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ?? options[0];
      const rejectOpt = options.find((o) => o.kind === "reject_once" || o.kind === "reject_always");

      if (req.permissionMode === "bypass" || req.permissionMode === "auto") {
        if (allowOpt) {
          return { outcome: { outcome: "selected" as const, optionId: allowOpt.optionId } };
        }
        return { outcome: { outcome: "cancelled" as const } };
      }

      const permId = `perm_${randomUUID().slice(0, 12)}`;
      const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
      const permInfo = {
        id: permId,
        sessionId: req.sessionId,
        action: String(toolCall.title ?? toolCall.kind ?? "tool_permission"),
        resources: Array.isArray(toolCall.locations)
          ? toolCall.locations.map((l: Record<string, unknown>) => String(l.path ?? "")).filter(Boolean)
          : [],
        message: typeof toolCall.rawInput === "string" ? toolCall.rawInput : undefined,
      };

      req.onEvent({
        type: "interaction",
        id: permId,
        kind: "permission",
        phase: "requested",
        permission: permInfo,
      });

      const reply = await req.interactions.waitForPermission(permInfo, req.signal);

      req.onEvent({
        type: "interaction",
        id: permId,
        kind: "permission",
        phase: "resolved",
      });

      if (reply.decision === "reject") {
        if (rejectOpt) {
          return { outcome: { outcome: "selected" as const, optionId: rejectOpt.optionId } };
        }
        return { outcome: { outcome: "cancelled" as const } };
      }
      const chosen =
        reply.decision === "always"
          ? options.find((o) => o.kind === "allow_always") ?? allowOpt
          : allowOpt;
      if (chosen) {
        return { outcome: { outcome: "selected" as const, optionId: chosen.optionId } };
      }
      return { outcome: { outcome: "cancelled" as const } };
    });

    client.onRequest("*", async (ctx) => {
      const method = (ctx as unknown as { method?: string })?.method ?? "";
      const params = ctx.params;
      if (method === "elicitation/create" || method === "session/elicitation" || (params && typeof params === "object" && "requestedSchema" in params)) {
        const p = (params ?? {}) as Record<string, unknown>;
        const formId = `form_${randomUUID().slice(0, 12)}`;
        const formInfo = {
          id: formId,
          sessionId: req.sessionId,
          title: String(p.message ?? p.title ?? "需要您的确认或输入"),
          fields: p.requestedSchema ?? p.fields ?? {},
        };
        req.onEvent({
          type: "interaction",
          id: formId,
          kind: "form",
          phase: "requested",
          form: formInfo,
        });
        const reply = await req.interactions.waitForForm(formInfo, req.signal);
        req.onEvent({
          type: "interaction",
          id: formId,
          kind: "form",
          phase: "resolved",
        });
        return {
          action: reply.action,
          content: reply.action === "accept" ? reply.answer : undefined,
        };
      }
      throw new Error(`Unsupported client request: ${method}`);
    });

    await client.connectWith(stream, async (ctx) => {
      await ctx.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "dev-platform", version: "2.0.0" },
        clientCapabilities: {},
      });

      const sessionRes = await ctx.request("session/new", {
        cwd: req.cwd,
        mcpServers: (req.mcpServers ?? []) as any,
      });
      nativeSessionId = sessionRes.sessionId;

      const { modelId, variant } = splitModelVariant(req.model);
      if (modelId) {
        try {
          await ctx.request("session/set_config_option", {
            sessionId: nativeSessionId,
            configId: "model",
            value: modelId,
          });
        } catch {
          // non-fatal
        }
      }
      if (variant) {
        try {
          await ctx.request("session/set_config_option", {
            sessionId: nativeSessionId,
            configId: "thought_level",
            value: variant,
          });
        } catch {
          // non-fatal
        }
      }

      await ctx.request("session/prompt", {
        sessionId: nativeSessionId,
        prompt: [{ type: "text", text: req.prompt }],
      });
    });

    if (fullText) {
      req.onEvent({ type: "message", role: "assistant", text: fullText, final: true });
    }

    return { nativeSessionId, fullText };
  } catch (err) {
    const stderrText = stderrChunks.join("").trim();
    const baseMsg = err instanceof Error ? err.message : String(err);
    const fullMsg = stderrText ? `${baseMsg} (${stderrText.slice(0, 300)})` : baseMsg;
    throw new Error(fullMsg);
  } finally {
    req.signal.removeEventListener("abort", onAbort);
    if (proc.pid) {
      await killProcessTree(proc.pid).catch(() => {});
    }
    await readStderr.catch(() => {});
  }
}
