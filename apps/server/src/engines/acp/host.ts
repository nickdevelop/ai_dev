import { randomUUID } from "node:crypto";
import type { FileDiffInfo, ToolKind, ToolStatus } from "@dev-platform/shared";
import {
  ClientApp,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type InitializeResponse,
} from "@agentclientprotocol/sdk";
import { killProcessTree, killProcessTreeSync } from "../../infra/process-tree.ts";
import { spawnCompat } from "../../infra/runtime.ts";
import { ensureAgyWorkspaceTrusted, resolveAcpCommand, type AcpBackendId } from "./adapters.ts";
import type { InteractionCoordinator } from "../elicitation.ts";
import { toEngineImageBlocks, type ImageAttachmentInput } from "../images.ts";
import { ToolCallAggregator } from "../tool-normalize.ts";

export interface AcpRunRequest {
  sessionId: string;
  nativeSessionId?: string;
  backend: AcpBackendId;
  cwd: string;
  prompt: string;
  /** Optional leading text blocks (e.g. deferred user shell commands). */
  prependContextBlocks?: Array<{ type: "text"; text: string }>;
  images?: ImageAttachmentInput[];
  mcpServers?: Array<{ type: "http"; name: string; url: string; headers: Array<{ name: string; value: string }> }>;
  model?: string;
  permissionMode?: string;
  customPath?: string;
  commandOverride?: { command: string; args: string[] };
  idleTimeoutMs?: number;
  signal: AbortSignal;
  interactions: InteractionCoordinator;
  onSessionBound?: (nativeSessionId: string) => void;
  onEvent: (event: AcpNormalizedEmit) => void;
}

export type AcpNormalizedEmit =
  | { type: "thinking"; text: string; final: boolean; durationMs?: number }
  | {
      type: "message";
      role: "assistant";
      text: string;
      final: boolean;
      model?: { id: string; provider: string; variant?: string };
    }
  | {
      type: "tool_call";
      callId: string;
      name: string;
      title?: string;
      kind?: ToolKind;
      targets?: string[];
      input?: unknown;
      status?: ToolStatus;
    }
  | {
      type: "tool_result";
      callId: string;
      name?: string;
      title?: string;
      kind?: ToolKind;
      targets?: string[];
      input?: unknown;
      output?: string;
      isError: boolean;
      status?: ToolStatus;
      metadata?: { files?: FileDiffInfo[] };
    }
  | {
      type: "interaction";
      id: string;
      kind: "permission" | "form";
      phase: "requested" | "resolved";
      permission?: { id: string; sessionId: string; action: string; resources: string[]; message?: string };
      form?: { id: string; sessionId: string; title: string; fields?: unknown };
    }
  | {
      type: "lifecycle";
      lifecycle: {
        state: string;
        detail?: string;
        usage?: {
          input: number;
          output: number;
          cacheRead?: number;
          cacheWrite?: number;
          reasoning?: number;
        };
        contextLimit?: number;
        contextUsed?: number | null;
        sessionStats?: {
          input: number;
          output: number;
          cacheRead?: number;
          cacheWrite?: number;
          reasoning?: number;
          total: number;
          cost?: { amount: number; currency: string } | number;
        };
      };
    }
  | { type: "error"; code?: string; message: string };

export interface AcpRunResult {
  nativeSessionId: string;
  fullText: string;
}

interface AcpConfigOptionLite {
  id?: string;
  category?: string;
  currentValue?: string;
}

interface AcpActiveTurn {
  fullText: string;
  thinkingText: string;
  thinkingStartedAt: number;
  tools: ToolCallAggregator;
  permissionMode?: string;
  interactions: InteractionCoordinator;
  signal: AbortSignal;
  onEvent: (event: AcpNormalizedEmit) => void;
  done: Promise<void>;
  resolveDone: () => void;
}

export interface AcpAvailableCommand {
  name: string;
  description: string;
  category: "prompt";
  argumentHint?: string;
}

interface AcpSessionHandle {
  nativeSessionId: string;
  platformSessionId: string;
  appliedModel?: string;
  activeModel?: string;
  modelConfigId?: string;
  thoughtLevelConfigId?: string;
  suppressUpdates: boolean;
  activeTurn: AcpActiveTurn | null;
  commands: AcpAvailableCommand[];
  commandsReady: boolean;
  commandsWaiters: Array<() => void>;
  lastContextUsed?: number | null;
  lastContextLimit?: number;
  lastCost?: { amount: number; currency: string };
}

const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const CANCEL_GRACE_MS = 5000;
const MAX_STDERR_BYTES = 4096;
const MAX_EARLY_COMMANDS = 64;
const DEFAULT_COMMANDS_WAIT_MS = 250;

/**
 * Normalizes ACP `available_commands_update.availableCommands` items into
 * platform slash command entries. Mirrors legacy Go `ConvertAvailableCommands`.
 */
export function convertAvailableCommands(raw: unknown): AcpAvailableCommand[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: AcpAvailableCommand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const cmd = item as {
      name?: unknown;
      description?: unknown;
      input?: { hint?: unknown; unstructured?: { hint?: unknown } } | null;
    };
    const name = typeof cmd.name === "string" ? cmd.name.trim() : "";
    if (!name) continue;
    const description = typeof cmd.description === "string" ? cmd.description.trim() : "";
    const rawHint =
      typeof cmd.input?.unstructured?.hint === "string"
        ? cmd.input.unstructured.hint.trim()
        : typeof cmd.input?.hint === "string"
          ? cmd.input.hint.trim()
          : "";
    out.push({
      name,
      description,
      category: "prompt",
      ...(rawHint ? { argumentHint: rawHint } : {}),
    });
  }
  return out;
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

function buildMessageModel(
  backend: AcpBackendId,
  rawModel?: string,
): { id: string; provider: string; variant?: string } | undefined {
  const { modelId, variant } = splitModelVariant(rawModel);
  if (!modelId) return undefined;
  return variant ? { id: modelId, provider: backend, variant } : { id: modelId, provider: backend };
}

function extractConfigInfo(configOptions: unknown): {
  modelConfigId?: string;
  thoughtLevelConfigId?: string;
  currentModel?: string;
} {
  if (!Array.isArray(configOptions)) return {};
  let modelConfigId: string | undefined;
  let thoughtLevelConfigId: string | undefined;
  let currentModel: string | undefined;
  for (const raw of configOptions) {
    if (!raw || typeof raw !== "object") continue;
    const opt = raw as AcpConfigOptionLite;
    if (!opt.id) continue;
    if (!modelConfigId && (opt.category === "model" || opt.id === "model")) {
      modelConfigId = opt.id;
      if (typeof opt.currentValue === "string" && opt.currentValue.trim()) {
        currentModel = opt.currentValue.trim();
      }
    } else if (
      !thoughtLevelConfigId &&
      (opt.category === "thought_level" ||
        opt.id === "thought_level" ||
        opt.id === "reasoning_effort")
    ) {
      thoughtLevelConfigId = opt.id;
    }
  }
  return { modelConfigId, thoughtLevelConfigId, currentModel };
}

function appendBoundedStderr(buf: string, chunk: string): string {
  const combined = buf + chunk;
  if (combined.length <= MAX_STDERR_BYTES) return combined;
  return combined.slice(-MAX_STDERR_BYTES);
}

/**
 * Manages one long-lived ACP stdio child process per backend, multiplexing
 * multiple sessions over a single SDK ClientConnection.
 * Aligned with legacy Go internal/providers/acp/host.go + session.go.
 */
export class AcpSharedHost {
  readonly backend: AcpBackendId;
  readonly signature: string;

  private proc: ReturnType<typeof spawnCompat> | null = null;
  private conn: ClientConnection | null = null;
  private initRes: InitializeResponse | null = null;
  private stderrTail = "";
  private closed = false;
  private activeOps = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimeoutMs: number;
  private sessions = new Map<string, AcpSessionHandle>();
  private earlyCommands = new Map<string, AcpAvailableCommand[]>();
  private openLocks = new Map<string, Promise<unknown>>();
  private stderrReader: Promise<void> | null = null;
  private onClosed?: () => void;

  constructor(
    backend: AcpBackendId,
    private readonly command: string,
    private readonly args: string[],
    idleTimeoutMs?: number,
    onClosed?: () => void,
  ) {
    this.backend = backend;
    this.signature = JSON.stringify({ command, args });
    this.idleTimeoutMs = idleTimeoutMs && idleTimeoutMs > 0 ? idleTimeoutMs : DEFAULT_IDLE_TIMEOUT_MS;
    this.onClosed = onClosed;
  }

  isClosed(): boolean {
    return this.closed;
  }

  setIdleTimeout(ms?: number): void {
    if (ms && ms > 0) {
      this.idleTimeoutMs = ms;
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private hasActiveTurns(): boolean {
    for (const handle of this.sessions.values()) {
      if (handle.activeTurn) return true;
    }
    return false;
  }

  private beginOp(): void {
    this.activeOps += 1;
    this.clearIdleTimer();
  }

  private endOp(): void {
    this.activeOps = Math.max(0, this.activeOps - 1);
    if (this.activeOps === 0 && !this.closed && !this.hasActiveTurns()) {
      this.scheduleIdleClose();
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer();
    if (this.closed || this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      if (!this.closed && this.activeOps === 0 && !this.hasActiveTurns()) {
        void this.close();
      }
    }, this.idleTimeoutMs);
    if (typeof this.idleTimer === "object" && "unref" in this.idleTimer) {
      this.idleTimer.unref();
    }
  }

  private formatError(err: unknown): Error {
    const baseMsg = err instanceof Error ? err.message : String(err);
    const tail = this.stderrTail.trim();
    const fullMsg = tail ? `${baseMsg} (${tail.slice(-300)})` : baseMsg;
    return new Error(fullMsg);
  }

  private flushThinking(turn: AcpActiveTurn): void {
    if (!turn.thinkingText) return;
    const text = turn.thinkingText;
    const durationMs =
      turn.thinkingStartedAt > 0 ? Math.max(0, Date.now() - turn.thinkingStartedAt) : undefined;
    turn.thinkingText = "";
    turn.thinkingStartedAt = 0;
    turn.onEvent({ type: "thinking", text, final: true, durationMs });
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearIdleTimer();
    for (const handle of this.sessions.values()) {
      for (const resolve of handle.commandsWaiters) resolve();
      handle.commandsWaiters = [];
    }
    this.sessions.clear();
    this.earlyCommands.clear();
    this.onClosed?.();
  }

  private setHandleCommands(handle: AcpSessionHandle, cmds: AcpAvailableCommand[]): void {
    handle.commands = cmds.map((c) => ({ ...c }));
    handle.commandsReady = true;
    if (handle.commandsWaiters.length > 0) {
      const waiters = handle.commandsWaiters;
      handle.commandsWaiters = [];
      for (const resolve of waiters) resolve();
    }
  }

  private applyEarlyCommands(handle: AcpSessionHandle): void {
    const early = this.earlyCommands.get(handle.nativeSessionId);
    if (early) {
      this.earlyCommands.delete(handle.nativeSessionId);
      this.setHandleCommands(handle, early);
    }
  }

  private async waitHandleCommands(
    handle: AcpSessionHandle,
    waitMs: number = DEFAULT_COMMANDS_WAIT_MS,
  ): Promise<AcpAvailableCommand[]> {
    if (!handle.commandsReady && waitMs > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          const idx = handle.commandsWaiters.indexOf(onReady);
          if (idx !== -1) handle.commandsWaiters.splice(idx, 1);
          resolve();
        }, waitMs);
        if (typeof timer === "object" && "unref" in timer) {
          timer.unref();
        }
        const onReady = () => {
          clearTimeout(timer);
          resolve();
        };
        handle.commandsWaiters.push(onReady);
      });
    }
    return handle.commands.map((c) => ({ ...c }));
  }

  async start(initialCwd: string): Promise<void> {
    if (this.closed) {
      throw new Error(`${this.backend} ACP host is closed`);
    }
    if (this.conn && this.initRes) return;

    const proc = spawnCompat([this.command, ...this.args], {
      cwd: initialCwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      detached: process.platform !== "win32",
      env: { ...process.env },
    });
    this.proc = proc;
    const procStderr = proc.stderr;
    const procStdout = proc.stdout;
    if (!procStdout || !procStderr) {
      await this.close();
      throw new Error(`${this.backend} ACP subprocess stdio pipes unavailable`);
    }

    this.stderrReader = (async () => {
      try {
        const reader = procStderr.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          this.stderrTail = appendBoundedStderr(
            this.stderrTail,
            decoder.decode(value, { stream: true }),
          );
        }
      } catch {
        // ignore
      }
    })();

    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        proc.stdin.write(chunk);
        proc.stdin.flush();
      },
      close() {
        proc.stdin.end();
      },
    });
    const stream = ndJsonStream(writable, procStdout);

    const client = new ClientApp();

    client.onNotification("session/update", (ctx) => {
      const params = ctx.params as unknown as {
        sessionId?: string;
        update?: Record<string, unknown>;
      };
      const sessionId = typeof params?.sessionId === "string" ? params.sessionId : "";
      const update = params?.update;
      if (!update) return;
      const kind = String(update.sessionUpdate ?? "");
      const handle = sessionId ? this.sessions.get(sessionId) : undefined;

      // Capture available_commands_update regardless of suppressUpdates/activeTurn,
      // because ACP agents typically push commands during session/new or session/load.
      if (kind === "available_commands_update") {
        const cmds = convertAvailableCommands(update.availableCommands);
        if (handle) {
          this.setHandleCommands(handle, cmds);
        } else if (sessionId && this.earlyCommands.size < MAX_EARLY_COMMANDS) {
          this.earlyCommands.set(sessionId, cmds);
        }
        return;
      }

      if (kind === "usage_update") {
        if (!handle) return;
        let hasPatch = false;
        if (update.used === null) {
          handle.lastContextUsed = null;
          hasPatch = true;
        } else if (typeof update.used === "number" && Number.isFinite(update.used) && update.used >= 0) {
          handle.lastContextUsed = Math.round(update.used);
          hasPatch = true;
        }
        if (update.size === null) {
          handle.lastContextLimit = undefined;
          hasPatch = true;
        } else if (typeof update.size === "number" && Number.isFinite(update.size) && update.size > 0) {
          handle.lastContextLimit = Math.round(update.size);
          hasPatch = true;
        }
        const rawCost = update.cost as { amount?: unknown; currency?: unknown } | null | undefined;
        if (update.cost === null) {
          handle.lastCost = undefined;
          hasPatch = true;
        } else if (
          rawCost &&
          typeof rawCost === "object" &&
          typeof rawCost.amount === "number" &&
          Number.isFinite(rawCost.amount) &&
          typeof rawCost.currency === "string" &&
          rawCost.currency
        ) {
          handle.lastCost = { amount: rawCost.amount, currency: rawCost.currency };
          hasPatch = true;
        }
        if (hasPatch && !handle.suppressUpdates && handle.activeTurn) {
          handle.activeTurn.onEvent({
            type: "lifecycle",
            lifecycle: {
              state: "usage",
              ...(handle.lastContextUsed !== undefined ? { contextUsed: handle.lastContextUsed } : {}),
              ...(handle.lastContextLimit !== undefined ? { contextLimit: handle.lastContextLimit } : {}),
              ...(handle.lastCost !== undefined
                ? {
                    sessionStats: {
                      input: 0,
                      output: 0,
                      total: handle.lastContextUsed ?? 0,
                      cost: handle.lastCost,
                    },
                  }
                : {}),
            },
          });
        }
        return;
      }

      if (!handle || handle.suppressUpdates || !handle.activeTurn) return;

      const turn = handle.activeTurn;

      if (kind === "config_option_update") {
        const info = extractConfigInfo(update.configOptions);
        if (info.modelConfigId) handle.modelConfigId = info.modelConfigId;
        if (info.thoughtLevelConfigId) handle.thoughtLevelConfigId = info.thoughtLevelConfigId;
        if (info.currentModel && !handle.appliedModel) handle.activeModel = info.currentModel;
        return;
      }

      if (kind === "agent_message_chunk") {
        const content = update.content as { type?: string; text?: string } | undefined;
        if (content?.type === "text" && typeof content.text === "string") {
          this.flushThinking(turn);
          turn.fullText += content.text;
          turn.onEvent({
            type: "message",
            role: "assistant",
            text: content.text,
            final: false,
            model: buildMessageModel(this.backend, handle.activeModel),
          });
        }
      } else if (kind === "agent_thought_chunk") {
        const content = update.content as { type?: string; text?: string } | undefined;
        if ((!content?.type || content.type === "text") && typeof content?.text === "string" && content.text) {
          if (!turn.thinkingStartedAt) {
            turn.thinkingStartedAt = Date.now();
          }
          turn.thinkingText += content.text;
          turn.onEvent({ type: "thinking", text: content.text, final: false });
        }
      } else if (kind === "tool_call") {
        this.flushThinking(turn);
        const callId = String(update.toolCallId ?? randomUUID());
        const snapshot = turn.tools.upsert({
          callId,
          title: typeof update.title === "string" ? update.title : undefined,
          acpKind: typeof update.kind === "string" ? update.kind : undefined,
          input: update.rawInput,
          locations: update.locations,
          content: update.content,
          rawOutput: update.rawOutput,
          status:
            update.status === "completed"
              ? "completed"
              : update.status === "failed"
                ? "failed"
                : "running",
        });
        if (snapshot.status === "completed" || snapshot.status === "failed") {
          turn.tools.settle(callId);
          turn.onEvent({
            type: "tool_result",
            callId: snapshot.callId,
            name: snapshot.name,
            title: snapshot.title,
            kind: snapshot.kind,
            targets: snapshot.targets,
            input: snapshot.input,
            output: snapshot.output ?? "",
            isError: snapshot.isError,
            status: snapshot.status,
            metadata: snapshot.metadata,
          });
        } else {
          turn.onEvent({
            type: "tool_call",
            callId: snapshot.callId,
            name: snapshot.name,
            title: snapshot.title,
            kind: snapshot.kind,
            targets: snapshot.targets,
            input: snapshot.input,
            status: snapshot.status,
          });
        }
      } else if (kind === "tool_call_update") {
        const callId = String(update.toolCallId ?? "");
        if (!callId) return;
        const rawStatus = String(update.status ?? "");
        const mappedStatus: ToolStatus | undefined =
          rawStatus === "completed"
            ? "completed"
            : rawStatus === "failed"
              ? "failed"
              : rawStatus === "in_progress"
                ? "running"
                : rawStatus === "pending"
                  ? "pending"
                  : undefined;
        const snapshot = turn.tools.upsert({
          callId,
          title: typeof update.title === "string" ? update.title : undefined,
          acpKind: typeof update.kind === "string" ? update.kind : undefined,
          input: update.rawInput,
          locations: update.locations,
          content: update.content,
          rawOutput: update.rawOutput,
          status: mappedStatus,
        });
        if (rawStatus === "completed" || rawStatus === "failed") {
          turn.tools.settle(callId);
          turn.onEvent({
            type: "tool_result",
            callId: snapshot.callId,
            name: snapshot.name,
            title: snapshot.title,
            kind: snapshot.kind,
            targets: snapshot.targets,
            input: snapshot.input,
            output: snapshot.output ?? "",
            isError: snapshot.isError,
            status: snapshot.status,
            metadata: snapshot.metadata,
          });
        } else {
          turn.onEvent({
            type: "tool_call",
            callId: snapshot.callId,
            name: snapshot.name,
            title: snapshot.title,
            kind: snapshot.kind,
            targets: snapshot.targets,
            input: snapshot.input,
            status: snapshot.status,
          });
        }
      }
    });

    client.onRequest("session/request_permission", async (ctx) => {
      const params = ctx.params;
      const sessionId = typeof params?.sessionId === "string" ? params.sessionId : "";
      const handle = sessionId ? this.sessions.get(sessionId) : undefined;
      const turn = handle?.activeTurn;
      if (!handle || !turn) {
        return { outcome: { outcome: "cancelled" as const } };
      }

      const options = Array.isArray(params.options) ? params.options : [];
      const allowOpt =
        options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ?? options[0];
      const rejectOpt = options.find((o) => o.kind === "reject_once" || o.kind === "reject_always");

      if (turn.permissionMode === "bypass" || turn.permissionMode === "auto") {
        if (allowOpt) {
          return { outcome: { outcome: "selected" as const, optionId: allowOpt.optionId } };
        }
        return { outcome: { outcome: "cancelled" as const } };
      }

      const permId = `perm_${randomUUID().slice(0, 12)}`;
      const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
      const permInfo = {
        id: permId,
        sessionId: handle.platformSessionId,
        action: String(toolCall.title ?? toolCall.kind ?? "tool_permission"),
        resources: Array.isArray(toolCall.locations)
          ? toolCall.locations.map((l: Record<string, unknown>) => String(l.path ?? "")).filter(Boolean)
          : [],
        message: typeof toolCall.rawInput === "string" ? toolCall.rawInput : undefined,
      };

      turn.onEvent({
        type: "interaction",
        id: permId,
        kind: "permission",
        phase: "requested",
        permission: permInfo,
      });

      const reply = await turn.interactions.waitForPermission(permInfo, turn.signal);

      turn.onEvent({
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
      if (
        method === "elicitation/create" ||
        method === "session/elicitation" ||
        (params && typeof params === "object" && "requestedSchema" in params)
      ) {
        const p = (params ?? {}) as Record<string, unknown>;
        const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
        const handle = sessionId ? this.sessions.get(sessionId) : undefined;
        const turn = handle?.activeTurn;
        if (!handle || !turn) {
          throw new Error(`No active session for client request: ${method}`);
        }
        const formId = `form_${randomUUID().slice(0, 12)}`;
        const formInfo = {
          id: formId,
          sessionId: handle.platformSessionId,
          title: String(p.message ?? p.title ?? "需要您的确认或输入"),
          fields: p.requestedSchema ?? p.fields ?? {},
        };
        turn.onEvent({
          type: "interaction",
          id: formId,
          kind: "form",
          phase: "requested",
          form: formInfo,
        });
        const reply = await turn.interactions.waitForForm(formInfo, turn.signal);
        turn.onEvent({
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

    const conn = client.connect(stream);
    this.conn = conn;

    void conn.closed.finally(() => {
      if (!this.closed) {
        this.markClosed();
        if (this.proc?.pid) {
          void killProcessTree(this.proc.pid).catch(() => {});
        }
      }
    });

    try {
      this.initRes = await conn.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "dev-platform", version: "2.0.0" },
        clientCapabilities: {},
      });
    } catch (err) {
      await this.close();
      throw this.formatError(err);
    }
  }

  private async withSessionLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.openLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => gate, () => gate);
    this.openLocks.set(key, chained);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.openLocks.get(key) === chained) {
        this.openLocks.delete(key);
      }
    }
  }

  private async ensureSession(req: AcpRunRequest): Promise<AcpSessionHandle> {
    const conn = this.conn;
    if (!conn || this.closed) {
      throw new Error(`${this.backend} ACP host is closed`);
    }

    if (this.backend === "agy") {
      ensureAgyWorkspaceTrusted(req.cwd);
    }

    const requestedNativeId = req.nativeSessionId?.trim() || "";
    if (requestedNativeId) {
      const existing = this.sessions.get(requestedNativeId);
      if (existing) {
        existing.platformSessionId = req.sessionId;
        return existing;
      }

      const initCaps = this.initRes?.agentCapabilities;
      const canLoad = initCaps?.loadSession === true;
      const canResume = initCaps?.sessionCapabilities?.resume != null;
      if (!canLoad && !canResume) {
        throw new Error(
          `${this.backend} ACP agent 不支持恢复历史会话 (missing loadSession/resume capability)`,
        );
      }

      // Register before session/load with suppressUpdates=true so historical
      // replay notifications are dropped instead of duplicated to live streams.
      const handle: AcpSessionHandle = {
        nativeSessionId: requestedNativeId,
        platformSessionId: req.sessionId,
        suppressUpdates: true,
        activeTurn: null,
        commands: [],
        commandsReady: false,
        commandsWaiters: [],
      };
      this.sessions.set(requestedNativeId, handle);
      this.applyEarlyCommands(handle);
      try {
        const res = canLoad
          ? ((await conn.agent.request("session/load", {
              sessionId: requestedNativeId,
              cwd: req.cwd,
              mcpServers: (req.mcpServers ?? []) as any,
            })) as { configOptions?: unknown } | void)
          : ((await conn.agent.request("session/resume", {
              sessionId: requestedNativeId,
              cwd: req.cwd,
              mcpServers: (req.mcpServers ?? []) as any,
            })) as { configOptions?: unknown } | void);
        const info = extractConfigInfo(res?.configOptions);
        handle.modelConfigId = info.modelConfigId;
        handle.thoughtLevelConfigId = info.thoughtLevelConfigId;
        if (info.currentModel) handle.activeModel = info.currentModel;
        return handle;
      } catch (err) {
        this.sessions.delete(requestedNativeId);
        throw this.formatError(err);
      } finally {
        handle.suppressUpdates = false;
      }
    }

    const sessionRes = (await conn.agent.request("session/new", {
      cwd: req.cwd,
      mcpServers: (req.mcpServers ?? []) as any,
    })) as { sessionId?: string; configOptions?: unknown };
    const nativeSessionId = sessionRes?.sessionId ?? "";
    if (!nativeSessionId) {
      throw new Error(`${this.backend} ACP session/new returned empty sessionId`);
    }
    const info = extractConfigInfo(sessionRes.configOptions);
    const handle: AcpSessionHandle = {
      nativeSessionId,
      platformSessionId: req.sessionId,
      activeModel: info.currentModel,
      modelConfigId: info.modelConfigId,
      thoughtLevelConfigId: info.thoughtLevelConfigId,
      suppressUpdates: false,
      activeTurn: null,
      commands: [],
      commandsReady: false,
      commandsWaiters: [],
    };
    this.sessions.set(nativeSessionId, handle);
    this.applyEarlyCommands(handle);
    req.onSessionBound?.(nativeSessionId);
    return handle;
  }

  private async applyModelIfChanged(handle: AcpSessionHandle, rawModel?: string): Promise<void> {
    const conn = this.conn;
    if (!conn || this.closed) return;
    const normalized = rawModel?.trim() || "";
    if (!normalized || normalized === handle.appliedModel) return;

    const { modelId, variant } = splitModelVariant(normalized);
    if (modelId) {
      try {
        await conn.agent.request("session/set_config_option", {
          sessionId: handle.nativeSessionId,
          configId: handle.modelConfigId || "model",
          value: modelId,
        });
      } catch {
        // non-fatal
      }
    }
    if (variant) {
      try {
        await conn.agent.request("session/set_config_option", {
          sessionId: handle.nativeSessionId,
          configId: handle.thoughtLevelConfigId || "thought_level",
          value: variant,
        });
      } catch {
        // non-fatal
      }
    }
    handle.appliedModel = normalized;
    handle.activeModel = normalized;
  }

  async listSessionCommands(params: {
    sessionId: string;
    nativeSessionId: string;
    cwd: string;
    mcpServers?: AcpRunRequest["mcpServers"];
    waitMs?: number;
  }): Promise<AcpAvailableCommand[]> {
    const requestedNativeId = params.nativeSessionId.trim();
    if (!requestedNativeId || this.closed) return [];

    const existing = this.sessions.get(requestedNativeId);
    if (existing) {
      return this.waitHandleCommands(existing, params.waitMs);
    }

    const initCaps = this.initRes?.agentCapabilities;
    const canLoad = initCaps?.loadSession === true;
    const canResume = initCaps?.sessionCapabilities?.resume != null;
    if (!canLoad && !canResume) {
      return [];
    }

    this.beginOp();
    try {
      const handle = await this.withSessionLock(params.sessionId, () =>
        this.ensureSession({
          sessionId: params.sessionId,
          nativeSessionId: requestedNativeId,
          backend: this.backend,
          cwd: params.cwd,
          prompt: "",
          mcpServers: params.mcpServers,
          signal: new AbortController().signal,
          interactions: null as unknown as InteractionCoordinator,
          onEvent: () => {},
        }),
      );
      return await this.waitHandleCommands(handle, params.waitMs);
    } catch {
      return [];
    } finally {
      this.endOp();
    }
  }

  async runTurn(req: AcpRunRequest): Promise<AcpRunResult> {
    this.beginOp();
    let handle: AcpSessionHandle | null = null;
    let activeTurn: AcpActiveTurn | null = null;
    let cancelGraceTimer: ReturnType<typeof setTimeout> | null = null;

    const sendCancel = () => {
      if (!handle || this.closed || !this.conn) return;
      void this.conn.agent
        .notify("session/cancel", { sessionId: handle.nativeSessionId })
        .catch(() => {});
    };

    try {
      handle = await this.withSessionLock(req.sessionId, () => this.ensureSession(req));

      // Wait for any previous turn on this session to settle after cancel
      if (handle.activeTurn) {
        const prev = handle.activeTurn;
        sendCancel();
        await Promise.race([
          prev.done,
          new Promise<void>((resolve) => setTimeout(resolve, CANCEL_GRACE_MS)),
        ]);
      }

      if (req.signal.aborted) {
        throw new Error("cancelled");
      }

      await this.applyModelIfChanged(handle, req.model);

      if (req.signal.aborted) {
        throw new Error("cancelled");
      }

      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      activeTurn = {
        fullText: "",
        thinkingText: "",
        thinkingStartedAt: 0,
        tools: new ToolCallAggregator(),
        permissionMode: req.permissionMode,
        interactions: req.interactions,
        signal: req.signal,
        onEvent: req.onEvent,
        done,
        resolveDone,
      };
      handle.activeTurn = activeTurn;

      const conn = this.conn;
      if (!conn || this.closed) {
        throw new Error(`${this.backend} ACP host is closed`);
      }

      let rejectGrace!: (err: Error) => void;
      const gracePromise = new Promise<never>((_, reject) => {
        rejectGrace = reject;
      });

      const onAbort = () => {
        sendCancel();
        if (!cancelGraceTimer) {
          cancelGraceTimer = setTimeout(() => {
            rejectGrace(new Error("cancelled"));
            if (!this.hasOtherActiveTurns(handle)) {
              void this.close();
            }
          }, CANCEL_GRACE_MS);
        }
      };
      req.signal.addEventListener("abort", onAbort, { once: true });

      let promptRes: { stopReason?: string } | undefined;
      try {
        const promptBlocks: Array<
          { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
        > = [];
        if (req.prependContextBlocks && req.prependContextBlocks.length > 0) {
          for (const block of req.prependContextBlocks) {
            if (block.text) {
              promptBlocks.push({ type: "text", text: block.text });
            }
          }
        }
        if (req.prompt) {
          promptBlocks.push({ type: "text", text: req.prompt });
        }
        for (const img of toEngineImageBlocks(req.images)) {
          promptBlocks.push({ type: "image", data: img.data, mimeType: img.mimeType });
        }
        if (promptBlocks.length === 0) {
          promptBlocks.push({ type: "text", text: "" });
        }
        promptRes = (await Promise.race([
          conn.agent.request("session/prompt", {
            sessionId: handle.nativeSessionId,
            prompt: promptBlocks,
          }),
          gracePromise,
        ])) as { stopReason?: string } | undefined;
      } finally {
        req.signal.removeEventListener("abort", onAbort);
        if (cancelGraceTimer) {
          clearTimeout(cancelGraceTimer);
          cancelGraceTimer = null;
        }
      }

      this.flushThinking(activeTurn);
      const fullText = activeTurn.fullText;
      if (fullText) {
        req.onEvent({
          type: "message",
          role: "assistant",
          text: fullText,
          final: true,
          model: buildMessageModel(this.backend, handle.activeModel),
        });
      }
      if (req.signal.aborted || promptRes?.stopReason === "cancelled") {
        throw new Error("cancelled");
      }

      return { nativeSessionId: handle.nativeSessionId, fullText };
    } catch (err) {
      if (activeTurn) {
        this.flushThinking(activeTurn);
      }
      if (req.signal.aborted) {
        const partial = activeTurn?.fullText ?? "";
        if (partial) {
          req.onEvent({
            type: "message",
            role: "assistant",
            text: partial,
            final: true,
            model: buildMessageModel(this.backend, handle?.activeModel),
          });
        }
        throw err instanceof Error ? err : new Error(String(err));
      }
      throw this.formatError(err);
    } finally {
      if (cancelGraceTimer) clearTimeout(cancelGraceTimer);
      if (activeTurn) {
        const flushStatus: ToolStatus = req.signal.aborted ? "cancelled" : "failed";
        for (const pending of activeTurn.tools.flushPending(flushStatus)) {
          req.onEvent({
            type: "tool_result",
            callId: pending.callId,
            name: pending.name,
            title: pending.title,
            kind: pending.kind,
            targets: pending.targets,
            input: pending.input,
            output: pending.output ?? "",
            isError: pending.isError,
            status: pending.status,
            metadata: pending.metadata,
          });
        }
      }
      if (handle && activeTurn && handle.activeTurn === activeTurn) {
        handle.activeTurn = null;
      }
      activeTurn?.resolveDone();
      this.endOp();
    }
  }

  private hasOtherActiveTurns(exclude: AcpSessionHandle | null): boolean {
    for (const handle of this.sessions.values()) {
      if (handle !== exclude && handle.activeTurn) return true;
    }
    return false;
  }

  async closeSession(nativeSessionId: string): Promise<void> {
    if (!nativeSessionId) return;
    const handle = this.sessions.get(nativeSessionId);
    if (handle?.activeTurn && !this.closed && this.conn) {
      void this.conn.agent
        .notify("session/cancel", { sessionId: nativeSessionId })
        .catch(() => {});
    }
    this.sessions.delete(nativeSessionId);
    if (
      !this.closed &&
      this.conn &&
      this.initRes?.agentCapabilities?.sessionCapabilities?.close != null
    ) {
      try {
        await this.conn.agent.request("session/close", { sessionId: nativeSessionId });
      } catch {
        // best-effort
      }
    }
    if (this.activeOps === 0 && !this.closed && !this.hasActiveTurns()) {
      this.scheduleIdleClose();
    }
  }

  async close(): Promise<void> {
    const pid = this.proc?.pid;
    const conn = this.conn;
    const stderrReader = this.stderrReader;
    this.markClosed();
    this.conn = null;
    this.proc = null;
    this.stderrReader = null;
    try {
      conn?.close();
    } catch {
      // ignore
    }
    if (pid) {
      await killProcessTree(pid).catch(() => {});
    }
    if (stderrReader) {
      await stderrReader.catch(() => {});
    }
  }

  closeSync(): void {
    const pid = this.proc?.pid;
    const conn = this.conn;
    this.markClosed();
    this.conn = null;
    this.proc = null;
    this.stderrReader = null;
    try {
      conn?.close();
    } catch {
      // ignore
    }
    if (pid) {
      killProcessTreeSync(pid);
    }
  }
}

/**
 * Pool of shared long-lived ACP hosts keyed by backend ("opencode" | "agy").
 */
export class AcpHostManager {
  private hosts = new Map<AcpBackendId, AcpSharedHost>();
  private starting = new Map<AcpBackendId, Promise<AcpSharedHost>>();

  private resolveCommand(req: AcpRunRequest): { command: string; args: string[] } {
    if (req.commandOverride) {
      return { command: req.commandOverride.command, args: [...req.commandOverride.args] };
    }
    const resolved = resolveAcpCommand(req.backend, req.customPath);
    if (resolved.pathSource === "none") {
      throw new Error(`未找到 ${req.backend} 可执行文件，请在设置中配置路径或安装 CLI`);
    }
    return { command: resolved.command, args: resolved.args };
  }

  private async ensureHost(req: AcpRunRequest): Promise<AcpSharedHost> {
    const { command, args } = this.resolveCommand(req);
    const wantedSig = JSON.stringify({ command, args });

    const existing = this.hosts.get(req.backend);
    if (existing && !existing.isClosed() && existing.signature === wantedSig) {
      existing.setIdleTimeout(req.idleTimeoutMs);
      return existing;
    }

    const inflight = this.starting.get(req.backend);
    if (inflight) {
      const started = await inflight;
      if (!started.isClosed() && started.signature === wantedSig) {
        started.setIdleTimeout(req.idleTimeoutMs);
        return started;
      }
    }

    if (existing && !existing.isClosed() && existing.signature !== wantedSig) {
      await existing.close();
      if (this.hosts.get(req.backend) === existing) {
        this.hosts.delete(req.backend);
      }
    }

    if (req.backend === "agy") {
      ensureAgyWorkspaceTrusted(req.cwd);
    }

    const startPromise = (async () => {
      const host = new AcpSharedHost(req.backend, command, args, req.idleTimeoutMs, () => {
        if (this.hosts.get(req.backend) === host) {
          this.hosts.delete(req.backend);
        }
      });
      await host.start(req.cwd);
      this.hosts.set(req.backend, host);
      return host;
    })();

    this.starting.set(req.backend, startPromise);
    try {
      return await startPromise;
    } finally {
      if (this.starting.get(req.backend) === startPromise) {
        this.starting.delete(req.backend);
      }
    }
  }

  async runTurn(req: AcpRunRequest): Promise<AcpRunResult> {
    const host = await this.ensureHost(req);
    return host.runTurn(req);
  }

  async listSessionCommands(req: {
    sessionId: string;
    nativeSessionId?: string;
    backend: AcpBackendId;
    cwd: string;
    mcpServers?: AcpRunRequest["mcpServers"];
    customPath?: string;
    commandOverride?: { command: string; args: string[] };
    idleTimeoutMs?: number;
    waitMs?: number;
  }): Promise<AcpAvailableCommand[]> {
    const nativeSessionId = req.nativeSessionId?.trim();
    if (!nativeSessionId) return [];
    const host = await this.ensureHost({
      sessionId: req.sessionId,
      nativeSessionId,
      backend: req.backend,
      cwd: req.cwd,
      prompt: "",
      mcpServers: req.mcpServers,
      customPath: req.customPath,
      commandOverride: req.commandOverride,
      idleTimeoutMs: req.idleTimeoutMs,
      signal: new AbortController().signal,
      interactions: null as unknown as InteractionCoordinator,
      onEvent: () => {},
    });
    return host.listSessionCommands({
      sessionId: req.sessionId,
      nativeSessionId,
      cwd: req.cwd,
      mcpServers: req.mcpServers,
      waitMs: req.waitMs,
    });
  }

  async closeSession(backend: AcpBackendId, nativeSessionId: string): Promise<void> {
    const host = this.hosts.get(backend);
    if (!host || host.isClosed()) return;
    await host.closeSession(nativeSessionId);
  }

  async closeBackend(backend: AcpBackendId): Promise<void> {
    const host = this.hosts.get(backend);
    this.hosts.delete(backend);
    if (host) await host.close();
  }

  async closeAll(): Promise<void> {
    const all = Array.from(this.hosts.values());
    this.hosts.clear();
    await Promise.all(all.map((h) => h.close()));
  }

  closeAllSync(): void {
    const all = Array.from(this.hosts.values());
    this.hosts.clear();
    for (const h of all) {
      h.closeSync();
    }
  }
}
