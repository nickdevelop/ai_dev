import { randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { projects, sessionEvents, sessions, type AppDb } from "../../db/index.ts";
import { isAcpBackend } from "../../engines/acp/adapters.ts";
import type { InteractionCoordinator } from "../../engines/elicitation.ts";
import { normalizeImageAttachments, type NormalizedImageAttachment } from "../../engines/images.ts";
import { AcpHostManager } from "../../engines/acp/host.ts";
import type { PiEngine, PiHistoryMessage } from "../../engines/pi/engine.ts";
import { discoverSkills } from "../../engines/pi/skills.ts";
import {
  getBackendCapabilities,
  type AgentRegistryService,
  type Capabilities,
} from "../agents/service.ts";
import type { UnifiedEventBus } from "../events/bus.ts";
import type { McpService } from "../mcp/service.ts";
import type { ProjectService } from "../projects/service.ts";

export interface NormalizedEvent {
  instanceId: string;
  sessionId: string;
  backend: string;
  sequence: number;
  timestamp: string;
  type:
    | "lifecycle"
    | "message"
    | "thinking"
    | "tool_call"
    | "tool_result"
    | "error"
    | "turn"
    | "interaction"
    | "unknown";
  replayed?: boolean;
  message?: {
    role: string;
    text: string;
    final: boolean;
    images?: NormalizedImageAttachment[];
    model?: { id: string; provider: string; variant?: string };
    usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  };
  thinking?: { text: string; final: boolean; durationMs?: number };
  toolCall?: { callId: string; name: string; input?: unknown };
  toolResult?: { callId: string; output?: string; isError: boolean };
  error?: { code?: string; message: string };
  turn?: { id: string; phase: "started" | "ended"; outcome?: "completed" | "cancelled" | "failed" };
  interaction?: {
    id: string;
    kind: "permission" | "form";
    phase: "requested" | "resolved";
    permission?: { id: string; sessionId: string; action: string; resources: string[]; message?: string };
    form?: { id: string; sessionId: string; title: string; fields?: unknown };
  };
}

export interface AgentSessionDto {
  id: string;
  projectId: number;
  kind: "agent" | "collab";
  backend: string;
  instanceId: string;
  nativeSessionId: string;
  worktreeId?: number;
  title?: string;
  model?: string;
  thinkingLevel?: string;
  source?: string;
  permissionMode?: string;
  executionMode?: "build" | "plan";
  status: "active" | "stopped" | "disconnected";
  turn: "idle" | "running";
  capabilities: Capabilities;
  createdAt: string;
  updatedAt: string;
}

interface ActiveTurnState {
  turnId: string;
  abort: AbortController;
  startedAt: number;
}

function parseModelString(
  backend: string,
  raw?: string,
): { id: string; provider: string; variant?: string } | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const idx = trimmed.lastIndexOf("#");
  if (idx > 0) {
    return { id: trimmed.slice(0, idx), provider: backend, variant: trimmed.slice(idx + 1) };
  }
  return { id: trimmed, provider: backend };
}

export class CodingSessionService {
  private activeTurns = new Map<string, ActiveTurnState>();
  private eventListeners = new Map<string, Set<(event: NormalizedEvent) => void>>();
  private acpCommandOverride?: (backend: string) => { command: string; args: string[] } | undefined;
  private acpHosts: AcpHostManager;

  constructor(
    private appDb: AppDb,
    private projectSvc: ProjectService,
    private agentRegistry: AgentRegistryService,
    private piEngine: PiEngine,
    private interactions: InteractionCoordinator,
    private bus: UnifiedEventBus,
    private mcp?: McpService,
    acpHosts?: AcpHostManager,
  ) {
    this.acpHosts = acpHosts ?? new AcpHostManager();
    this.bus.registerSnapshotProvider("sessions", (targetId) => {
      const active = this.activeTurns.get(targetId);
      return {
        sessionId: targetId,
        turn: active ? { id: active.turnId, phase: "started" } : null,
        interactions: this.interactions.getSnapshot(targetId),
        resync: false,
      };
    });
  }

  private resolveBoundNativeSessionId(row: typeof sessions.$inferSelect): string | undefined {
    const nativeId = row.nativeSessionId?.trim();
    if (!nativeId || nativeId === row.id) return undefined;
    return nativeId;
  }

  close(): void {
    this.acpHosts.closeAllSync();
  }

  getAcpHostManager(): AcpHostManager {
    return this.acpHosts;
  }

  setAcpCommandOverride(
    fn: ((backend: string) => { command: string; args: string[] } | undefined) | undefined,
  ): void {
    this.acpCommandOverride = fn;
  }

  private toDto(row: typeof sessions.$inferSelect): AgentSessionDto {
    const running = this.activeTurns.has(row.id);
    return {
      id: row.id,
      projectId: row.projectId,
      kind: (row.kind as "agent" | "collab") || "agent",
      backend: row.backend,
      instanceId: row.instanceId || `inst_${row.backend}`,
      nativeSessionId: row.nativeSessionId || row.id,
      worktreeId: row.worktreeId || undefined,
      title: row.title || undefined,
      model: row.model || undefined,
      thinkingLevel: row.thinkingLevel || undefined,
      source: row.source || undefined,
      permissionMode: row.permissionMode || "default",
      executionMode: (row.executionMode as "build" | "plan") || "build",
      status: (row.status as "active" | "stopped" | "disconnected") || "active",
      turn: running ? "running" : "idle",
      capabilities: getBackendCapabilities(row.backend),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  listProjectSessions(
    projectId: number,
    opts?: { limit?: number; offset?: number; q?: string; turn?: string },
  ) {
    let rows = this.appDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.projectId, projectId))
      .orderBy(desc(sessions.updatedAt))
      .all();

    if (opts?.q?.trim()) {
      const q = opts.q.trim().toLowerCase();
      rows = rows.filter(
        (r) => r.title.toLowerCase().includes(q) || r.backend.toLowerCase().includes(q),
      );
    }
    let dtos = rows.map((r) => this.toDto(r));
    if (opts?.turn === "running") dtos = dtos.filter((d) => d.turn === "running");
    if (opts?.turn === "idle") dtos = dtos.filter((d) => d.turn === "idle");

    const total = dtos.length;
    const offset = opts?.offset ?? 0;
    const limit = opts?.limit && opts.limit > 0 ? opts.limit : total;
    return { sessions: dtos.slice(offset, offset + limit), total };
  }

  listRecentSessions(limit = 20, includeRunning = true) {
    const projRows = this.appDb.db.select().from(projects).all();
    const projMap = new Map(projRows.map((p) => [p.id, p.name]));

    const rows = this.appDb.db
      .select()
      .from(sessions)
      .orderBy(desc(sessions.updatedAt))
      .all();

    let items = rows.map((r) => ({
      ...this.toDto(r),
      projectName: projMap.get(r.projectId) ?? `#${r.projectId}`,
      pendingInteractions: this.interactions.countPending(r.id),
    }));

    if (!includeRunning) {
      items = items.filter((i) => i.turn !== "running");
    }
    return { sessions: items.slice(0, limit), total: items.length };
  }

  getSession(projectId: number, sessionId: string): AgentSessionDto | null {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    return row ? this.toDto(row) : null;
  }

  createSession(
    projectId: number,
    body: {
      backend: string;
      worktreeId?: number;
      title?: string;
      message?: string;
      images?: unknown[];
      model?: string;
      thinkingLevel?: string;
      executionMode?: "build" | "plan";
    },
  ): { session: AgentSessionDto; messageError?: string } {
    const proj = this.projectSvc.getProject(projectId);
    if (!proj) throw new Error("not_found");

    const now = new Date().toISOString();
    const id = `sess_${randomUUID().slice(0, 12)}`;
    const backend = body.backend || "builtin";
    const cfg = this.agentRegistry.getConfigRow(backend);
    const normalizedImages = normalizeImageAttachments(body.images);
    const title =
      body.title?.trim() ||
      (body.message?.trim() ? body.message.trim().slice(0, 48) : normalizedImages.length > 0 ? "图片会话" : "新会话");

    const row = this.appDb.db
      .insert(sessions)
      .values({
        id,
        projectId,
        kind: "agent",
        backend,
        instanceId: `inst_${backend}`,
        nativeSessionId: "",
        worktreeId: body.worktreeId ?? 0,
        title,
        model: body.model ?? "",
        thinkingLevel: body.thinkingLevel?.trim() ?? "",
        source: "",
        permissionMode: cfg.permissionMode || "default",
        executionMode: body.executionMode || "build",
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    if (body.message?.trim() || normalizedImages.length > 0) {
      this.startTurn(projectId, id, {
        text: body.message?.trim() ?? "",
        images: normalizedImages,
        model: body.model,
        thinkingLevel: body.thinkingLevel,
        executionMode: body.executionMode,
      });
    }

    return { session: this.toDto(row) };
  }

  private nextSequence(sessionId: string): number {
    const row = this.appDb.sqlite
      .query<{ max_seq: number | null }, [string]>(
        "SELECT MAX(sequence) as max_seq FROM session_events WHERE session_id = ?",
      )
      .get(sessionId);
    return (row?.max_seq ?? 0) + 1;
  }

  private appendAndPublish(
    sessionRow: typeof sessions.$inferSelect,
    partial: Omit<NormalizedEvent, "instanceId" | "sessionId" | "backend" | "sequence" | "timestamp">,
    persist = true,
  ): NormalizedEvent {
    const seq = persist ? this.nextSequence(sessionRow.id) : Date.now();
    const event: NormalizedEvent = {
      instanceId: sessionRow.instanceId || `inst_${sessionRow.backend}`,
      sessionId: sessionRow.id,
      backend: sessionRow.backend,
      sequence: seq,
      timestamp: new Date().toISOString(),
      ...partial,
    };

    if (persist) {
      this.appDb.db
        .insert(sessionEvents)
        .values({
          sessionId: sessionRow.id,
          sequence: seq,
          type: event.type,
          payloadJson: JSON.stringify(event),
          createdAt: event.timestamp,
        })
        .run();
    }

    this.bus.publish("sessions", sessionRow.id, event.type, event);
    const listeners = this.eventListeners.get(sessionRow.id);
    if (listeners && listeners.size > 0) {
      for (const fn of listeners) {
        try {
          fn(event);
        } catch {
          // ignore listener errors
        }
      }
    }
    return event;
  }

  addEventListener(sessionId: string, fn: (event: NormalizedEvent) => void): () => void {
    let set = this.eventListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.eventListeners.set(sessionId, set);
    }
    set.add(fn);
    return () => {
      const cur = this.eventListeners.get(sessionId);
      if (!cur) return;
      cur.delete(fn);
      if (cur.size === 0) this.eventListeners.delete(sessionId);
    };
  }

  indexCollabSession(input: {
    projectId: number;
    groupId: number;
    taskId: number;
    worktreeId?: number;
    nativeSessionId: string;
    title: string;
    model: string;
  }): AgentSessionDto {
    const now = new Date().toISOString();
    const id = `sess_collab_${randomUUID().slice(0, 12)}`;
    const row = this.appDb.db
      .insert(sessions)
      .values({
        id,
        projectId: input.projectId,
        kind: "collab",
        backend: "collab",
        instanceId: `collab_${input.groupId}`,
        nativeSessionId: input.nativeSessionId,
        worktreeId: input.worktreeId ?? 0,
        title: input.title,
        model: input.model,
        source: `group:${input.groupId}:task:${input.taskId}`,
        permissionMode: "default",
        executionMode: "build",
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return this.toDto(row);
  }

  getCollabSession(sessionId: string): AgentSessionDto | null {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.kind, "collab")))
      .get();
    return row ? this.toDto(row) : null;
  }

  touchCollabSession(
    nativeSessionId: string,
    title?: string,
    status?: "active" | "stopped" | "disconnected",
  ): void {
    const existing = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.kind, "collab"), eq(sessions.nativeSessionId, nativeSessionId)))
      .get();
    if (!existing) return;
    this.appDb.db
      .update(sessions)
      .set({
        ...(title ? { title } : {}),
        ...(status ? { status } : {}),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(sessions.id, existing.id))
      .run();
  }

  async waitForTurn(
    projectId: number,
    sessionId: string,
    opts?: {
      timeoutMs?: number;
      autoResolveInteractions?: boolean;
      autoFormAnswer?: string;
      onChunk?: (chunk: string) => void;
      signal?: AbortSignal;
    },
  ): Promise<{
    sessionId: string;
    backend: string;
    model: string;
    summary: string;
    status: "completed" | "failed";
    error?: string;
    durationMs: number;
  }> {
    const startedAt = Date.now();
    const sess = this.getSession(projectId, sessionId);
    if (!sess) {
      throw new Error("session_not_found");
    }

    const getLatestAssistantSummary = () => {
      try {
        const hist = this.getHistory(projectId, sessionId, { limit: 50 });
        for (let i = hist.events.length - 1; i >= 0; i -= 1) {
          const ev = hist.events[i];
          if (ev?.type === "message" && ev.message?.role === "assistant" && ev.message.text?.trim()) {
            return ev.message.text.trim();
          }
        }
      } catch {
        // ignore
      }
      return "";
    };

    if (!this.activeTurns.has(sessionId)) {
      return {
        sessionId,
        backend: sess.backend,
        model: sess.model ?? "",
        summary: getLatestAssistantSummary(),
        status: sess.status === "stopped" || sess.status === "disconnected" ? "failed" : "completed",
        durationMs: Date.now() - startedAt,
      };
    }

    const timeoutMs = opts?.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 10 * 60_000;
    const autoResolve = opts?.autoResolveInteractions !== false;
    const autoFormAnswer =
      opts?.autoFormAnswer ||
      "【中控自动应答】: 当前为中控自动化协同执行，请勿挂起提问，请自主推断并在总结报告中呈现。";

    return new Promise((resolve, reject) => {
      let settled = false;
      let streamedText = "";
      let finalText = "";
      let lastError = "";
      let timer: ReturnType<typeof setTimeout> | null = null;
      let unsub: (() => void) | null = null;

      const finish = (outcome: "completed" | "failed", err?: string) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (unsub) unsub();
        opts?.signal?.removeEventListener("abort", onAbort);
        const summary = (finalText || streamedText || getLatestAssistantSummary()).trim();
        resolve({
          sessionId,
          backend: sess.backend,
          model: sess.model ?? "",
          summary,
          status: outcome,
          ...(err ? { error: err } : {}),
          durationMs: Date.now() - startedAt,
        });
      };

      const onAbort = () => {
        this.stopSession(projectId, sessionId, true);
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (unsub) unsub();
        reject(new Error("cancelled"));
      };

      unsub = this.addEventListener(sessionId, (event) => {
        if (event.type === "message" && event.message?.role === "assistant") {
          if (event.message.final) {
            finalText = event.message.text || finalText;
          } else if (event.message.text) {
            streamedText += event.message.text;
            opts?.onChunk?.(event.message.text);
          }
        } else if (event.type === "error" && event.error?.message) {
          lastError = event.error.message;
        } else if (autoResolve && event.type === "interaction" && event.interaction?.phase === "requested") {
          if (event.interaction.kind === "permission" && event.interaction.permission) {
            this.replyPermission(event.interaction.permission.id, "once", "auto-allowed by flow");
          } else if (event.interaction.kind === "form" && event.interaction.form) {
            this.replyForm(event.interaction.form.id, { answer: autoFormAnswer }, "accept");
          }
        } else if (event.type === "turn" && event.turn?.phase === "ended") {
          if (event.turn.outcome === "failed" || event.turn.outcome === "cancelled") {
            finish("failed", lastError || `turn ${event.turn.outcome}`);
          } else {
            finish("completed");
          }
        }
      });

      timer = setTimeout(() => {
        finish("failed", `wait_turn_timeout_${timeoutMs}ms`);
      }, timeoutMs);

      opts?.signal?.addEventListener("abort", onAbort, { once: true });

      // Re-check in case the turn ended right before listener registration
      if (!this.activeTurns.has(sessionId)) {
        finish("completed");
      }
    });
  }

  getHistory(projectId: number, sessionId: string, opts?: { limit?: number }) {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!row) throw new Error("not_found");

    const evRows = this.appDb.db
      .select()
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, sessionId))
      .orderBy(asc(sessionEvents.sequence))
      .all();

    let events: NormalizedEvent[] = [];
    for (const r of evRows) {
      try {
        const parsed = JSON.parse(r.payloadJson) as NormalizedEvent;
        events.push({ ...parsed, replayed: true });
      } catch {
        // skip corrupted row
      }
    }

    let truncated = false;
    let hasMore = false;
    if (opts?.limit && opts.limit > 0 && events.length > opts.limit) {
      events = events.slice(-opts.limit);
      truncated = true;
      hasMore = true;
    }

    return { events, truncated, hasMore };
  }

  private loadPiHistory(sessionId: string): PiHistoryMessage[] {
    const evRows = this.appDb.db
      .select()
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, sessionId))
      .orderBy(asc(sessionEvents.sequence))
      .all();

    const history: PiHistoryMessage[] = [];
    for (const r of evRows) {
      if (r.type !== "message") continue;
      try {
        const parsed = JSON.parse(r.payloadJson) as NormalizedEvent;
        if (parsed.message?.final && parsed.message.text) {
          if (parsed.message.role === "user" || parsed.message.role === "assistant") {
            history.push({ role: parsed.message.role, text: parsed.message.text });
          }
        }
      } catch {
        // ignore
      }
    }
    return history;
  }

  startTurn(
    projectId: number,
    sessionId: string,
    body: {
      text: string;
      images?: unknown[];
      model?: string;
      thinkingLevel?: string;
      executionMode?: "build" | "plan";
    },
  ): AgentSessionDto {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!row) throw new Error("not_found");

    // Cancel any previous running turn on this session
    const prev = this.activeTurns.get(sessionId);
    if (prev) {
      prev.abort.abort();
      this.activeTurns.delete(sessionId);
    }

    const now = new Date().toISOString();
    let effectiveModel = body.model ?? row.model;
    let effectiveThinkingLevel =
      body.thinkingLevel !== undefined ? body.thinkingLevel.trim() : row.thinkingLevel;

    // Normalize legacy "model#variant" form when thinkingLevel is not separately passed.
    if (
      body.model !== undefined &&
      body.thinkingLevel === undefined &&
      body.model.includes("#")
    ) {
      const hashIdx = body.model.lastIndexOf("#");
      if (hashIdx > 0) {
        effectiveModel = body.model.slice(0, hashIdx);
        effectiveThinkingLevel = body.model.slice(hashIdx + 1).trim();
      }
    }

    const effectiveExecMode = body.executionMode ?? (row.executionMode as "build" | "plan");
    const updatedRow = this.appDb.db
      .update(sessions)
      .set({
        model: effectiveModel,
        thinkingLevel: effectiveThinkingLevel,
        executionMode: effectiveExecMode,
        status: "active",
        updatedAt: now,
      })
      .where(eq(sessions.id, sessionId))
      .returning()
      .get();

    const turnId = `turn_${randomUUID().slice(0, 10)}`;
    const abort = new AbortController();
    this.activeTurns.set(sessionId, { turnId, abort, startedAt: Date.now() });

    const historyBefore = this.loadPiHistory(sessionId);
    const normalizedImages = normalizeImageAttachments(body.images);

    // Emit user message + turn started
    this.appendAndPublish(updatedRow, {
      type: "message",
      message: {
        role: "user",
        text: body.text,
        final: true,
        ...(normalizedImages.length > 0 ? { images: normalizedImages } : {}),
      },
    });
    this.appendAndPublish(
      updatedRow,
      { type: "turn", turn: { id: turnId, phase: "started" } },
      false,
    );

    const cwd = this.projectSvc.resolveWorkspaceDir(projectId, updatedRow.worktreeId || undefined);

    // Execute turn asynchronously
    void this.executeTurnAsync(
      updatedRow,
      turnId,
      cwd,
      body.text,
      normalizedImages,
      effectiveModel,
      effectiveThinkingLevel || undefined,
      historyBefore,
      abort.signal,
    );

    return this.toDto(updatedRow);
  }

  private async executeTurnAsync(
    sessionRow: typeof sessions.$inferSelect,
    turnId: string,
    cwd: string,
    prompt: string,
    images: NormalizedImageAttachment[],
    model: string,
    thinkingLevel: string | undefined,
    historyBefore: PiHistoryMessage[],
    signal: AbortSignal,
  ): Promise<void> {
    let outcome: "completed" | "cancelled" | "failed" = "completed";
    try {
      if (isAcpBackend(sessionRow.backend)) {
        const cfg = this.agentRegistry.getConfigRow(sessionRow.backend);
        const override = this.acpCommandOverride?.(sessionRow.backend);
        const boundNativeId = this.resolveBoundNativeSessionId(sessionRow);
        const idleTimeoutMs = Math.max(1, Number(cfg.idleTimeoutMinutes) || 10) * 60_000;
        const acpModel =
          model && thinkingLevel && !model.includes("#")
            ? `${model}#${thinkingLevel}`
            : model || undefined;
        await this.acpHosts.runTurn({
          sessionId: sessionRow.id,
          nativeSessionId: boundNativeId,
          backend: sessionRow.backend,
          cwd,
          prompt,
          images: images.length > 0 ? images : undefined,
          mcpServers: this.mcp?.getAcpMcpServers(`http://${process.env.HOST || "127.0.0.1"}:${process.env.PORT || "8080"}`),
          model: acpModel,
          permissionMode: cfg.permissionMode || sessionRow.permissionMode,
          customPath: cfg.path || undefined,
          commandOverride: override,
          idleTimeoutMs,
          signal,
          interactions: this.interactions,
          onSessionBound: (nativeSessionId) => {
            if (!nativeSessionId) return;
            this.appDb.db
              .update(sessions)
              .set({ nativeSessionId, updatedAt: new Date().toISOString() })
              .where(eq(sessions.id, sessionRow.id))
              .run();
          },
          onEvent: (ev) => {
            if (ev.type === "message") {
              this.appendAndPublish(
                sessionRow,
                {
                  type: "message",
                  message: {
                    role: "assistant",
                    text: ev.text,
                    final: ev.final,
                    model: ev.model ?? parseModelString(sessionRow.backend, model),
                  },
                },
                ev.final,
              );
            } else if (ev.type === "thinking") {
              this.appendAndPublish(
                sessionRow,
                {
                  type: "thinking",
                  thinking: { text: ev.text, final: ev.final, durationMs: ev.durationMs },
                },
                ev.final,
              );
            } else if (ev.type === "tool_call") {
              this.appendAndPublish(sessionRow, {
                type: "tool_call",
                toolCall: { callId: ev.callId, name: ev.name, input: ev.input },
              });
            } else if (ev.type === "tool_result") {
              this.appendAndPublish(sessionRow, {
                type: "tool_result",
                toolResult: { callId: ev.callId, output: ev.output, isError: ev.isError },
              });
            } else if (ev.type === "interaction") {
              this.appendAndPublish(
                sessionRow,
                {
                  type: "interaction",
                  interaction: {
                    id: ev.id,
                    kind: ev.kind,
                    phase: ev.phase,
                    permission: ev.permission,
                    form: ev.form,
                  },
                },
                false,
              );
            } else if (ev.type === "error") {
              this.appendAndPublish(sessionRow, {
                type: "error",
                error: { code: ev.code, message: ev.message },
              });
            }
          },
        });
      } else {
        // Builtin Pi SDK engine
        await this.piEngine.runTurn({
          mode: "pi-code",
          sessionId: sessionRow.id,
          cwd,
          prompt,
          images: images.length > 0 ? images : undefined,
          modelSelector: model || undefined,
          thinkingLevel,
          history: historyBefore,
          signal,
          interactions: this.interactions,
          onEvent: (ev) => {
            if (ev.type === "message") {
              this.appendAndPublish(
                sessionRow,
                {
                  type: "message",
                  message: {
                    role: "assistant",
                    text: ev.text ?? "",
                    final: Boolean(ev.final),
                    model: ev.model ?? parseModelString(sessionRow.backend, model),
                    usage: ev.usage,
                  },
                },
                Boolean(ev.final),
              );
            } else if (ev.type === "thinking") {
              this.appendAndPublish(
                sessionRow,
                {
                  type: "thinking",
                  thinking: {
                    text: ev.text ?? "",
                    final: Boolean(ev.final),
                    durationMs: ev.durationMs,
                  },
                },
                Boolean(ev.final),
              );
            } else if (ev.type === "tool_call") {
              this.appendAndPublish(sessionRow, {
                type: "tool_call",
                toolCall: { callId: ev.callId ?? "", name: ev.name ?? "", input: ev.input },
              });
            } else if (ev.type === "tool_result") {
              this.appendAndPublish(sessionRow, {
                type: "tool_result",
                toolResult: {
                  callId: ev.callId ?? "",
                  output: ev.output,
                  isError: Boolean(ev.isError),
                },
              });
            } else if (ev.type === "interaction" && ev.interaction) {
              this.appendAndPublish(
                sessionRow,
                { type: "interaction", interaction: ev.interaction },
                false,
              );
            }
          },
        });
      }
    } catch (err) {
      if (signal.aborted) {
        outcome = "cancelled";
      } else {
        outcome = "failed";
        this.appendAndPublish(sessionRow, {
          type: "error",
          error: {
            code: "turn_failed",
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }
    } finally {
      const current = this.activeTurns.get(sessionRow.id);
      if (current?.turnId === turnId) {
        this.activeTurns.delete(sessionRow.id);
      }
      this.appDb.db
        .update(sessions)
        .set({ updatedAt: new Date().toISOString() })
        .where(eq(sessions.id, sessionRow.id))
        .run();
      this.appendAndPublish(
        sessionRow,
        { type: "turn", turn: { id: turnId, phase: "ended", outcome } },
        false,
      );
    }
  }

  stopSession(projectId: number, sessionId: string, markStopped = true): AgentSessionDto | null {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!row) return null;

    const active = this.activeTurns.get(sessionId);
    if (active) {
      active.abort.abort();
      this.activeTurns.delete(sessionId);
    }
    this.interactions.cancelSession(sessionId);

    const updated = this.appDb.db
      .update(sessions)
      .set({
        status: markStopped ? "stopped" : "active",
        updatedAt: new Date().toISOString(),
      })
      .where(eq(sessions.id, sessionId))
      .returning()
      .get();

    return this.toDto(updated);
  }

  continueSession(projectId: number, sessionId: string): AgentSessionDto | null {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!row) return null;
    if (row.status === "active") {
      return this.toDto(row);
    }
    const updated = this.appDb.db
      .update(sessions)
      .set({ status: "active" })
      .where(eq(sessions.id, sessionId))
      .returning()
      .get();
    return this.toDto(updated);
  }

  deleteSession(projectId: number, sessionId: string): boolean {
    const existing = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    this.stopSession(projectId, sessionId, true);
    if (existing && isAcpBackend(existing.backend)) {
      const boundNativeId = this.resolveBoundNativeSessionId(existing);
      if (boundNativeId) {
        void this.acpHosts.closeSession(existing.backend, boundNativeId);
      }
    }
    const res = this.appDb.db
      .delete(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .returning().all();
    return res.length > 0;
  }

  prewarm(projectId: number, body: { backend: string; worktreeId?: number }) {
    const root = this.projectSvc.resolveWorkspaceDir(projectId, body.worktreeId);
    const models = this.agentRegistry.listBackendModels(body.backend).models;
    const skills = discoverSkills(root, this.appDb.dataDir);
    return {
      supported: true,
      draftId: `draft_${randomUUID().slice(0, 10)}`,
      models,
      commands: skills.map((s) => ({
        name: s.name,
        description: s.description,
        category: "prompt" as const,
      })),
      defaultModel: models.find((m) => m.enabled)?.id ?? models[0]?.id,
    };
  }

  replyPermission(requestId: string, decision: "once" | "always" | "reject", message?: string): boolean {
    const resolved = this.interactions.replyPermission(requestId, decision, message);
    return Boolean(resolved);
  }

  replyForm(
    formId: string,
    answer: Record<string, unknown>,
    action: "accept" | "decline" | "cancel" = "accept",
  ): boolean {
    const resolved = this.interactions.replyForm(formId, answer, action);
    return Boolean(resolved);
  }
}
