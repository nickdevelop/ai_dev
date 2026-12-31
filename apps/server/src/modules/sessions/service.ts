import { randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import type { FileDiffInfo, ToolKind, ToolStatus } from "@dev-platform/shared";
import { and, asc, desc, eq, gt, lt } from "drizzle-orm";
import {
  agentRoles,
  projects,
  prompts,
  sessionEvents,
  sessions,
  sessionTurnFiles,
  sessionTurns,
  type AppDb,
} from "../../db/index.ts";
import { isAcpBackend } from "../../engines/acp/adapters.ts";
import { formatPendingBashForAcp, runSessionBashCommand } from "../../engines/bash.ts";
import type { InteractionCoordinator } from "../../engines/elicitation.ts";
import { normalizeImageAttachments, type NormalizedImageAttachment } from "../../engines/images.ts";
import { AcpHostManager } from "../../engines/acp/host.ts";
import type { PiEngine, PiHistoryMessage } from "../../engines/pi/engine.ts";
import {
  getBackendCapabilities,
  type AgentRegistryService,
  type Capabilities,
} from "../agents/service.ts";
import type { UnifiedEventBus } from "../events/bus.ts";
import type { EmployeeMcpToolDto, McpCallContext, McpService } from "../mcp/service.ts";
import { ProjectService, TEMP_TASK_SYSTEM_KEY_PREFIX } from "../projects/service.ts";
import { isGitWorkspace, ShadowGitService } from "./shadow-git.ts";

export interface TurnFileChangeDto {
  path: string;
  oldPath: string | null;
  status: "A" | "M" | "D" | "R";
  additions: number;
  deletions: number;
  isBinary: boolean;
  touchedInTurn: boolean;
}

export interface TurnChangeSetDto {
  sessionId: string;
  turnId: string;
  userEventSeq: number;
  status: "running" | "completed" | "cancelled" | "failed";
  worktreeId?: number;
  isGit: boolean;
  hasSnapshot: boolean;
  files: TurnFileChangeDto[];
  totalAdditions: number;
  totalDeletions: number;
  startedAt: string;
  endedAt: string | null;
}

export interface TurnFileDiffResponseDto {
  turnId: string;
  path: string;
  oldPath: string | null;
  status: string;
  isBinary: boolean;
  additions: number;
  deletions: number;
  originalContent: string;
  modifiedContent: string;
}

function normalizeRelWorkspacePath(cwd: string, rawPath?: string): string | null {
  if (!rawPath) return null;
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (!trimmed) return null;
  if (isAbsolute(rawPath)) {
    const rel = relative(resolve(cwd), resolve(rawPath)).replace(/\\/g, "/");
    if (!rel || rel.startsWith("../") || rel === "..") return null;
    return rel;
  }
  return trimmed.replace(/^\.\//, "");
}

function mapToolFileStatus(status?: string): "A" | "M" | "D" | "R" {
  const s = (status || "").toLowerCase();
  if (s === "added" || s === "a") return "A";
  if (s === "deleted" || s === "d") return "D";
  if (s === "renamed" || s === "r") return "R";
  return "M";
}

export interface NormalizedEvent {
  instanceId: string;
  sessionId: string;
  backend: string;
  sequence: number;
  timestamp: string;
  turnId?: string;
  type:
    | "lifecycle"
    | "message"
    | "thinking"
    | "tool_call"
    | "tool_result"
    | "error"
    | "turn"
    | "interaction"
    | "bash_execution"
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
  toolCall?: {
    callId: string;
    name: string;
    title?: string;
    kind?: ToolKind;
    targets?: string[];
    input?: unknown;
    status?: ToolStatus;
  };
  toolResult?: {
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
  };
  error?: { code?: string; message: string };
  lifecycle?: {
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
  turn?: { id: string; phase: "started" | "ended"; outcome?: "completed" | "cancelled" | "failed" };
  interaction?: {
    id: string;
    kind: "permission" | "form";
    phase: "requested" | "resolved";
    permission?: { id: string; sessionId: string; action: string; resources: string[]; message?: string };
    form?: { id: string; sessionId: string; title: string; fields?: unknown };
  };
  bashExecution?: {
    id: string;
    command: string;
    cwd: string;
    output: string;
    exitCode: number | null;
    cancelled: boolean;
    truncated: boolean;
    fullOutputPath?: string;
    excludeFromContext: boolean;
    durationMs: number;
    phase: "started" | "delta" | "ended";
  };
}

export interface SessionUsageSnapshot {
  contextUsed?: number | null;
  contextLimit?: number;
  sessionStats?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
    reasoning?: number;
    total: number;
    cost?: { amount: number; currency: string } | number;
  };
  updatedAt?: string;
}

function parseUsageSnapshotJson(raw?: string | null): SessionUsageSnapshot | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as SessionUsageSnapshot;
  } catch {
    return undefined;
  }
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
  parentSessionId?: string;
  sessionKind: "normal" | "employee_child";
  createdByTool?: string;
  roleId?: number;
  mcpTags?: string[];
  usageSnapshot?: SessionUsageSnapshot;
  isTemporary?: boolean;
  tempFileCount?: number;
  capabilities: Capabilities;
  createdAt: string;
  updatedAt: string;
}

export interface ChildSessionSummaryDto {
  id: string;
  parentSessionId: string;
  createdByTool: string;
  roleId: number;
  roleName: string;
  roleIcon?: string;
  roleColor?: string;
  backend: string;
  model?: string;
  title?: string;
  status: "active" | "stopped" | "disconnected";
  turn: "idle" | "running";
  firstPrompt: string;
  lastSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface SummonedEmployeeDto {
  toolName: string;
  roleId: number;
  roleName: string;
  roleIcon?: string;
  roleColor?: string;
  backend: string;
  model?: string;
  sessionCount: number;
  runningCount: number;
  lastActiveAt: string;
}

function normalizeMcpTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().slice(0, 32);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function parseMcpTagsJson(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    return normalizeMcpTags(JSON.parse(raw));
  } catch {
    return [];
  }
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
  private activeBash = new Map<string, { id: string; abort: AbortController }>();
  private eventListeners = new Map<string, Set<(event: NormalizedEvent) => void>>();
  private acpCommandOverride?: (backend: string) => { command: string; args: string[] } | undefined;
  private acpHosts: AcpHostManager;
  private shadowGit: ShadowGitService;
  private sessionTitleGenerator?: (rawMessage: string) => Promise<string | null>;

  setSessionTitleGenerator(fn: (rawMessage: string) => Promise<string | null>): void {
    this.sessionTitleGenerator = fn;
  }

  getShadowGitService(): ShadowGitService {
    return this.shadowGit;
  }

  setShadowGitService(svc: ShadowGitService): void {
    this.shadowGit = svc;
  }

  constructor(
    private appDb: AppDb,
    private projectSvc: ProjectService,
    private agentRegistry: AgentRegistryService,
    private piEngine: PiEngine,
    private interactions: InteractionCoordinator,
    private bus: UnifiedEventBus,
    private mcp?: McpService,
    acpHosts?: AcpHostManager,
    shadowGit?: ShadowGitService,
  ) {
    this.acpHosts = acpHosts ?? new AcpHostManager();
    this.shadowGit = shadowGit ?? new ShadowGitService(appDb.dataDir);
    this.bus.registerSnapshotProvider("sessions", (targetId) => {
      const active = this.activeTurns.get(targetId);
      return {
        sessionId: targetId,
        turn: active ? { id: active.turnId, phase: "started" } : null,
        interactions: this.interactions.getSnapshot(targetId),
        resync: false,
      };
    });
    if (this.mcp) {
      this.mcp.setEmployeeToolExecutor((tool, args, ctx) =>
        this.executeEmployeeMcpTool(tool, args, ctx),
      );
    }
  }

  private resolveRoleSystemPrompt(roleId: number): {
    roleName: string;
    backend: string;
    model: string;
    systemPrompt: string;
  } | null {
    const role = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.id, roleId)).get();
    if (!role) return null;
    let promptText = role.systemPrompt?.trim() ?? "";
    if (!promptText && role.promptId > 0) {
      const promptRow = this.appDb.db
        .select()
        .from(prompts)
        .where(eq(prompts.id, role.promptId))
        .get();
      if (promptRow?.content?.trim()) {
        promptText = promptRow.content.trim();
      }
    }
    return {
      roleName: role.name,
      backend: role.backend || "builtin",
      model: role.model || "",
      systemPrompt: promptText,
    };
  }

  private async executeEmployeeMcpTool(
    tool: EmployeeMcpToolDto,
    args: Record<string, unknown>,
    ctx: McpCallContext,
  ): Promise<{
    child_session_id: string;
    tool_name: string;
    employee_name: string;
    status: "completed" | "failed";
    summary: string;
    duration_ms: number;
    error?: string;
  }> {
    if (!ctx.sessionId || !ctx.projectId) {
      throw new Error("Employee MCP tools require an active parent session context");
    }
    if (ctx.isEmployeeChild) {
      throw new Error("Employee child sessions are strictly forbidden from calling employee MCP tools");
    }

    const promptText = String(args.prompt ?? "").trim();
    if (!promptText) {
      throw new Error("prompt 参数不能为空");
    }
    const requestedChildId = String(args.child_session_id ?? "").trim();

    const role = this.resolveRoleSystemPrompt(tool.roleId);
    if (!role) {
      throw new Error(`绑定的 AI 员工不存在: #${tool.roleId}`);
    }

    let childSessionId = requestedChildId;
    let isNewChild = false;
    if (childSessionId) {
      const existing = this.appDb.db
        .select()
        .from(sessions)
        .where(eq(sessions.id, childSessionId))
        .get();
      if (!existing) {
        throw new Error(`child_session_id 不存在: ${childSessionId}`);
      }
      if (existing.sessionKind !== "employee_child") {
        throw new Error("指定会话不是 AI 员工子会话");
      }
      if (existing.parentSessionId !== ctx.sessionId || existing.projectId !== ctx.projectId) {
        throw new Error("child_session_id 不属于当前父会话");
      }
      if (existing.createdByTool !== tool.toolName) {
        throw new Error(`child_session_id 绑定的工具是 ${existing.createdByTool}，与当前工具 ${tool.toolName} 不匹配`);
      }
    } else {
      isNewChild = true;
      const now = new Date().toISOString();
      childSessionId = `sess_emp_${randomUUID().slice(0, 12)}`;
      const cfg = this.agentRegistry.getConfigRow(role.backend);
      this.appDb.db
        .insert(sessions)
        .values({
          id: childSessionId,
          projectId: ctx.projectId,
          kind: "agent",
          backend: role.backend,
          instanceId: `inst_${role.backend}`,
          nativeSessionId: "",
          worktreeId: ctx.worktreeId ?? 0,
          title: `[${tool.toolName}] ${promptText.slice(0, 36)}`,
          model: role.model,
          thinkingLevel: "",
          source: `employee_mcp:${tool.toolName}`,
          permissionMode: cfg.permissionMode || "default",
          executionMode: "build",
          status: "active",
          parentSessionId: ctx.sessionId,
          sessionKind: "employee_child",
          createdByTool: tool.toolName,
          roleId: tool.roleId,
          mcpTagsJson: "[]",
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    const emitChildUpdate = (status: string) => {
      this.bus.publish("sessions", ctx.sessionId!, "child_session_updated", {
        parentSessionId: ctx.sessionId,
        childSessionId,
        toolName: tool.toolName,
        roleId: tool.roleId,
        roleName: role.roleName,
        status,
        timestamp: new Date().toISOString(),
      });
    };

    const childGuidance = [
      role.systemPrompt,
      "【子员工执行规范】你正在作为父会话委派的专项 AI 员工执行任务，请专注完成目标并在最终回复中给出结构化、精炼、有依据的结果。当前无人工交互界面，请勿挂起提问；严禁尝试再次委派其他 AI 员工。",
    ]
      .filter(Boolean)
      .join("\n\n");

    this.startTurn(
      ctx.projectId,
      childSessionId,
      {
        text: promptText,
        model: role.model || undefined,
      },
      {
        allowEmployeeChildTurn: true,
        systemPromptOverride: isNewChild || role.backend === "builtin" ? childGuidance : undefined,
      },
    );
    emitChildUpdate("running");

    const timeoutMs = Math.max(60, Math.min(1800, Number(tool.timeoutSeconds) || 900)) * 1000;
    const res = await this.waitForTurn(ctx.projectId, childSessionId, {
      timeoutMs,
      stopOnTimeout: true,
      autoResolveInteractions: true,
      autoFormAnswer: "当前为 AI 员工子会话自动化执行，请自主推断最佳方案并在最终总结中说明。",
    });
    emitChildUpdate(res.status);

    return {
      child_session_id: childSessionId,
      tool_name: tool.toolName,
      employee_name: role.roleName,
      status: res.status,
      summary: res.summary,
      duration_ms: res.durationMs,
      ...(res.error ? { error: res.error } : {}),
    };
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

  private toDto(
    row: typeof sessions.$inferSelect,
    opts?: { projRow?: typeof projects.$inferSelect; includeTempFileCount?: boolean },
  ): AgentSessionDto {
    const running = this.activeTurns.has(row.id);
    const projRow =
      opts?.projRow ??
      this.appDb.db.select().from(projects).where(eq(projects.id, row.projectId)).get();
    const isTemporary = Boolean(
      projRow?.isSystem && projRow.systemKey.startsWith(TEMP_TASK_SYSTEM_KEY_PREFIX),
    );
    const tempFileCount =
      isTemporary && opts?.includeTempFileCount
        ? this.projectSvc.countTempTaskFiles(row.projectId)
        : undefined;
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
      ...(row.parentSessionId ? { parentSessionId: row.parentSessionId } : {}),
      sessionKind: row.sessionKind === "employee_child" ? "employee_child" : "normal",
      ...(row.createdByTool ? { createdByTool: row.createdByTool } : {}),
      ...(row.roleId ? { roleId: row.roleId } : {}),
      mcpTags: parseMcpTagsJson(row.mcpTagsJson),
      ...(parseUsageSnapshotJson(row.usageSnapshotJson)
        ? { usageSnapshot: parseUsageSnapshotJson(row.usageSnapshotJson) }
        : {}),
      ...(isTemporary ? { isTemporary: true } : {}),
      ...(tempFileCount !== undefined ? { tempFileCount } : {}),
      capabilities: getBackendCapabilities(row.backend),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  listProjectSessions(
    projectId: number,
    opts?: { limit?: number; offset?: number; q?: string; turn?: string; includeChildren?: boolean },
  ) {
    let rows = this.appDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.projectId, projectId))
      .orderBy(desc(sessions.updatedAt))
      .all();

    if (!opts?.includeChildren) {
      rows = rows.filter((r) => r.sessionKind !== "employee_child");
    }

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
    const projById = new Map(projRows.map((p) => [p.id, p]));

    const rows = this.appDb.db
      .select()
      .from(sessions)
      .orderBy(desc(sessions.updatedAt))
      .all()
      .filter((r) => r.sessionKind !== "employee_child");

    let items = rows.map((r) => {
      const projRow = projById.get(r.projectId);
      const isTemporary = Boolean(
        projRow?.isSystem && projRow.systemKey.startsWith(TEMP_TASK_SYSTEM_KEY_PREFIX),
      );
      return {
        ...this.toDto(r, { projRow, includeTempFileCount: isTemporary }),
        projectName: isTemporary ? "" : (projRow?.name ?? `#${r.projectId}`),
        pendingInteractions: this.interactions.countPending(r.id),
      };
    });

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
    return row ? this.toDto(row, { includeTempFileCount: true }) : null;
  }

  listChildSessions(projectId: number, parentSessionId: string): {
    children: ChildSessionSummaryDto[];
    summonedEmployees: SummonedEmployeeDto[];
  } {
    const parent = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, parentSessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!parent) throw new Error("not_found");

    const childRows = this.appDb.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.projectId, projectId),
          eq(sessions.parentSessionId, parentSessionId),
          eq(sessions.sessionKind, "employee_child"),
        ),
      )
      .orderBy(desc(sessions.updatedAt))
      .all();

    const roleRows = this.appDb.db.select().from(agentRoles).all();
    const roleMap = new Map(roleRows.map((r) => [r.id, r]));
    const empMap = new Map<string, SummonedEmployeeDto>();

    const children: ChildSessionSummaryDto[] = childRows.map((row) => {
      const role = roleMap.get(row.roleId);
      const roleName = role?.name ?? (row.createdByTool || `#${row.roleId}`);
      const turn: "idle" | "running" = this.activeTurns.has(row.id) ? "running" : "idle";

      const evRows = this.appDb.db
        .select()
        .from(sessionEvents)
        .where(and(eq(sessionEvents.sessionId, row.id), eq(sessionEvents.type, "message")))
        .orderBy(asc(sessionEvents.sequence))
        .all();

      let firstPrompt = "";
      let lastSummary = "";
      for (const ev of evRows) {
        try {
          const parsed = JSON.parse(ev.payloadJson) as NormalizedEvent;
          const text = parsed.message?.text?.trim() ?? "";
          if (!text || !parsed.message?.final) continue;
          if (!firstPrompt && parsed.message.role === "user") {
            firstPrompt = text;
          } else if (parsed.message.role === "assistant") {
            lastSummary = text;
          }
        } catch {
          // ignore corrupted row
        }
      }

      const empKey = `${row.createdByTool}:${row.roleId}`;
      const existingEmp = empMap.get(empKey);
      if (existingEmp) {
        existingEmp.sessionCount += 1;
        if (turn === "running") existingEmp.runningCount += 1;
        if (row.updatedAt > existingEmp.lastActiveAt) {
          existingEmp.lastActiveAt = row.updatedAt;
        }
      } else {
        empMap.set(empKey, {
          toolName: row.createdByTool,
          roleId: row.roleId,
          roleName,
          ...(role?.icon ? { roleIcon: role.icon } : {}),
          ...(role?.color ? { roleColor: role.color } : {}),
          backend: row.backend,
          ...(row.model ? { model: row.model } : {}),
          sessionCount: 1,
          runningCount: turn === "running" ? 1 : 0,
          lastActiveAt: row.updatedAt,
        });
      }

      return {
        id: row.id,
        parentSessionId: row.parentSessionId,
        createdByTool: row.createdByTool,
        roleId: row.roleId,
        roleName,
        ...(role?.icon ? { roleIcon: role.icon } : {}),
        ...(role?.color ? { roleColor: role.color } : {}),
        backend: row.backend,
        ...(row.model ? { model: row.model } : {}),
        ...(row.title ? { title: row.title } : {}),
        status: (row.status as "active" | "stopped" | "disconnected") || "active",
        turn,
        firstPrompt: firstPrompt || row.title || "",
        lastSummary,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });

    const summonedEmployees = [...empMap.values()].sort((a, b) =>
      b.lastActiveAt.localeCompare(a.lastActiveAt),
    );
    return { children, summonedEmployees };
  }

  getChildSessionHistory(
    projectId: number,
    parentSessionId: string,
    childId: string,
    opts?: { limit?: number; before?: string },
  ) {
    const child = this.appDb.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.id, childId),
          eq(sessions.projectId, projectId),
          eq(sessions.parentSessionId, parentSessionId),
          eq(sessions.sessionKind, "employee_child"),
        ),
      )
      .get();
    if (!child) throw new Error("not_found");
    const role = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.id, child.roleId)).get();
    const history = this.getHistory(projectId, childId, opts);
    return {
      session: {
        ...this.toDto(child),
        roleName: role?.name ?? child.createdByTool ?? `#${child.roleId}`,
      },
      ...history,
    };
  }

  createTempSession(body: {
    backend?: string;
    title?: string;
    message?: string;
    rawMessage?: string;
    images?: unknown[];
    model?: string;
    thinkingLevel?: string;
    executionMode?: "build" | "plan";
    mcpTags?: string[];
  }): { session: AgentSessionDto; messageError?: string } {
    const backend = (body.backend || "builtin").trim();
    if (backend !== "builtin") {
      throw new Error("temp_task_builtin_only");
    }
    const id = `sess_${randomUUID().slice(0, 12)}`;
    const tempProject = this.projectSvc.createTempTaskProject(id, "临时任务");
    try {
      return this.createSession(
        tempProject.id,
        {
          ...body,
          backend: "builtin",
          worktreeId: 0,
        },
        id,
      );
    } catch (err) {
      this.projectSvc.deleteTempTaskProject(tempProject.id, true);
      throw err;
    }
  }

  createSession(
    projectId: number,
    body: {
      backend: string;
      worktreeId?: number;
      title?: string;
      message?: string;
      rawMessage?: string;
      images?: unknown[];
      model?: string;
      thinkingLevel?: string;
      executionMode?: "build" | "plan";
      mcpTags?: string[];
    },
    forcedSessionId?: string,
  ): { session: AgentSessionDto; messageError?: string } {
    const proj = this.projectSvc.getProject(projectId);
    if (!proj) throw new Error("not_found");

    const now = new Date().toISOString();
    const id = forcedSessionId || `sess_${randomUUID().slice(0, 12)}`;
    const backend = body.backend || "builtin";
    const cfg = this.agentRegistry.getConfigRow(backend);
    const normalizedImages = normalizeImageAttachments(body.images);
    const mcpTags = normalizeMcpTags(body.mcpTags);
    const explicitTitle = body.title?.trim() ?? "";
    const titleSource =
      typeof body.rawMessage === "string"
        ? body.rawMessage.trim()
        : (body.message?.trim() ?? "");
    const titleChars = Array.from(titleSource);
    const truncatedTitle =
      titleChars.length > 32 ? titleChars.slice(0, 32).join("").trim() : titleSource;
    const title =
      explicitTitle ||
      truncatedTitle ||
      (normalizedImages.length > 0 ? "图片会话" : "新会话");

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
        parentSessionId: "",
        sessionKind: "normal",
        createdByTool: "",
        roleId: 0,
        mcpTagsJson: JSON.stringify(mcpTags),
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

    if (!explicitTitle && titleSource && this.sessionTitleGenerator) {
      const initialTitle = title;
      const generator = this.sessionTitleGenerator;
      void generator(titleSource)
        .then((generated) => {
          const nextTitle = generated?.trim();
          if (!nextTitle || nextTitle === initialTitle) return;
          const current = this.appDb.db
            .select({ title: sessions.title })
            .from(sessions)
            .where(eq(sessions.id, id))
            .get();
          // Skip if the session was deleted or manually renamed before generation finished.
          if (!current || current.title !== initialTitle) return;
          this.appDb.db
            .update(sessions)
            .set({ title: nextTitle, updatedAt: new Date().toISOString() })
            .where(eq(sessions.id, id))
            .run();
          this.bus.publish("sessions", id, "session_updated", {
            sessionId: id,
            title: nextTitle,
          });
        })
        .catch(() => {
          // Silent fallback: keep initial truncated title.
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
          turnId: event.turnId ?? "",
          payloadJson: JSON.stringify(event),
          createdAt: event.timestamp,
        })
        .run();
    }

    if (event.type === "lifecycle" && event.lifecycle) {
      const lc = event.lifecycle;
      const hasContextUsed = lc.contextUsed !== undefined;
      const hasContextLimit = typeof lc.contextLimit === "number" && lc.contextLimit > 0;
      const hasSessionStats = lc.sessionStats !== undefined;
      if (hasContextUsed || hasContextLimit || hasSessionStats) {
        const existingRow = this.appDb.db
          .select({ usageSnapshotJson: sessions.usageSnapshotJson })
          .from(sessions)
          .where(eq(sessions.id, sessionRow.id))
          .get();
        const next: SessionUsageSnapshot = {
          ...(parseUsageSnapshotJson(existingRow?.usageSnapshotJson) ?? {}),
        };
        if (hasContextUsed) next.contextUsed = lc.contextUsed;
        if (hasContextLimit) next.contextLimit = lc.contextLimit;
        if (hasSessionStats) next.sessionStats = lc.sessionStats;
        next.updatedAt = event.timestamp;
        this.appDb.db
          .update(sessions)
          .set({ usageSnapshotJson: JSON.stringify(next) })
          .where(eq(sessions.id, sessionRow.id))
          .run();
      }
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
      stopOnTimeout?: boolean;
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
        if (opts?.stopOnTimeout) {
          try {
            this.stopSession(projectId, sessionId, true);
          } catch {
            // ignore stop errors on timeout
          }
        }
        finish("failed", `wait_turn_timeout_${timeoutMs}ms`);
      }, timeoutMs);

      opts?.signal?.addEventListener("abort", onAbort, { once: true });

      // Re-check in case the turn ended right before listener registration
      if (!this.activeTurns.has(sessionId)) {
        finish("completed");
      }
    });
  }

  getHistory(
    projectId: number,
    sessionId: string,
    opts?: { limit?: number; before?: string; after?: string },
  ) {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!row) throw new Error("not_found");

    const conditions = [eq(sessionEvents.sessionId, sessionId)];
    const rawBefore = opts?.before?.trim();
    if (rawBefore) {
      if (!/^\d+$/.test(rawBefore)) {
        return { events: [] as NormalizedEvent[], truncated: false, hasMore: false };
      }
      const beforeSeq = Number(rawBefore);
      if (!Number.isSafeInteger(beforeSeq) || beforeSeq <= 0) {
        return { events: [] as NormalizedEvent[], truncated: false, hasMore: false };
      }
      conditions.push(lt(sessionEvents.sequence, beforeSeq));
    }
    const rawAfter = opts?.after?.trim();
    if (rawAfter) {
      if (!/^\d+$/.test(rawAfter)) {
        return { events: [] as NormalizedEvent[], truncated: false, hasMore: false };
      }
      const afterSeq = Number(rawAfter);
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
        return { events: [] as NormalizedEvent[], truncated: false, hasMore: false };
      }
      conditions.push(gt(sessionEvents.sequence, afterSeq));
    }

    const evRows = this.appDb.db
      .select()
      .from(sessionEvents)
      .where(and(...conditions))
      .orderBy(asc(sessionEvents.sequence))
      .all();

    let events: NormalizedEvent[] = [];
    for (const r of evRows) {
      try {
        const parsed = JSON.parse(r.payloadJson) as NormalizedEvent;
        events.push({
          ...parsed,
          ...(r.turnId && !parsed.turnId ? { turnId: r.turnId } : {}),
          replayed: true,
        });
      } catch {
        // skip corrupted row
      }
    }

    let truncated = false;
    let hasMore = false;
    let nextCursor: string | undefined;
    if (opts?.limit && opts.limit > 0 && events.length > opts.limit) {
      events = events.slice(-opts.limit);
      truncated = true;
      hasMore = true;
      nextCursor = events.length > 0 ? String(events[0]!.sequence) : undefined;
    }

    const usageRow = this.appDb.db
      .select({ usageSnapshotJson: sessions.usageSnapshotJson })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .get();
    const usageSnapshot = parseUsageSnapshotJson(usageRow?.usageSnapshotJson);

    return {
      events,
      truncated,
      hasMore,
      ...(nextCursor ? { nextCursor } : {}),
      ...(usageSnapshot ? { usageSnapshot } : {}),
    };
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
    opts?: {
      allowEmployeeChildTurn?: boolean;
      systemPromptOverride?: string;
    },
  ): AgentSessionDto {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!row) throw new Error("not_found");

    if (row.sessionKind === "employee_child" && !opts?.allowEmployeeChildTurn) {
      throw new Error("child_session_read_only");
    }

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

    // Emit user message + persist turn row + turn started
    const userEvent = this.appendAndPublish(updatedRow, {
      type: "message",
      turnId,
      message: {
        role: "user",
        text: body.text,
        final: true,
        ...(normalizedImages.length > 0 ? { images: normalizedImages } : {}),
      },
    });
    const cwd = this.projectSvc.resolveWorkspaceDir(projectId, updatedRow.worktreeId || undefined);
    const workspaceKey = this.shadowGit.getWorkspaceKey(cwd);
    this.appDb.db
      .insert(sessionTurns)
      .values({
        id: turnId,
        sessionId: updatedRow.id,
        userEventSeq: userEvent.sequence,
        status: "running",
        workspaceKey,
        beforeTree: "",
        afterTree: "",
        totalFiles: 0,
        totalAdditions: 0,
        totalDeletions: 0,
        startedAt: now,
        endedAt: null,
      })
      .run();
    this.appendAndPublish(
      updatedRow,
      { type: "turn", turnId, turn: { id: turnId, phase: "started" } },
      false,
    );

    // Execute turn asynchronously
    void this.executeTurnAsync(
      updatedRow,
      turnId,
      userEvent.sequence,
      now,
      cwd,
      workspaceKey,
      body.text,
      normalizedImages,
      effectiveModel,
      effectiveThinkingLevel || undefined,
      historyBefore,
      abort.signal,
      opts?.systemPromptOverride,
    );

    return this.toDto(updatedRow);
  }

  private async executeTurnAsync(
    sessionRow: typeof sessions.$inferSelect,
    turnId: string,
    userEventSeq: number,
    startedAt: string,
    cwd: string,
    workspaceKey: string,
    prompt: string,
    images: NormalizedImageAttachment[],
    model: string,
    thinkingLevel: string | undefined,
    historyBefore: PiHistoryMessage[],
    signal: AbortSignal,
    systemPromptOverride?: string,
  ): Promise<void> {
    let outcome: "completed" | "cancelled" | "failed" = "completed";
    const touchedPaths = new Set<string>();
    const fallbackFiles = new Map<string, TurnFileChangeDto>();
    const recordToolResultFiles = (targets?: string[], files?: FileDiffInfo[]) => {
      if (Array.isArray(targets)) {
        for (const t of targets) {
          const norm = normalizeRelWorkspacePath(cwd, t);
          if (norm) touchedPaths.add(norm);
        }
      }
      if (Array.isArray(files)) {
        for (const f of files) {
          const norm = normalizeRelWorkspacePath(cwd, f.file);
          if (!norm) continue;
          touchedPaths.add(norm);
          const prev = fallbackFiles.get(norm);
          if (prev) {
            prev.additions += Number(f.additions) || 0;
            prev.deletions += Number(f.deletions) || 0;
            prev.status = mapToolFileStatus(f.status);
          } else {
            fallbackFiles.set(norm, {
              path: norm,
              oldPath: null,
              status: mapToolFileStatus(f.status),
              additions: Number(f.additions) || 0,
              deletions: Number(f.deletions) || 0,
              isBinary: false,
              touchedInTurn: true,
            });
          }
        }
      }
    };

    let beforeTree: string | null = null;
    try {
      beforeTree = await this.shadowGit.captureTree(cwd);
      if (beforeTree) {
        this.appDb.db
          .update(sessionTurns)
          .set({ beforeTree })
          .where(eq(sessionTurns.id, turnId))
          .run();
      }
    } catch {
      beforeTree = null;
    }

    const isEmployeeChild = sessionRow.sessionKind === "employee_child";
    const sessionMcpTags = isEmployeeChild
      ? sessionRow.roleId > 0
        ? [`emp_role_${sessionRow.roleId}`]
        : []
      : parseMcpTagsJson(sessionRow.mcpTagsJson);
    const mcpContext: McpCallContext = {
      sessionId: sessionRow.id,
      projectId: sessionRow.projectId,
      worktreeId: sessionRow.worktreeId || undefined,
      mcpTags: sessionMcpTags,
      isEmployeeChild,
    };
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
        const acpPrompt =
          systemPromptOverride && historyBefore.length === 0
            ? `${systemPromptOverride}\n\n【任务指令】\n${prompt}`
            : prompt;
        const isSlash = prompt.trimStart().startsWith("/");
        const pendingBashText = isSlash ? "" : this.collectPendingAcpBashContext(sessionRow.id);
        await this.acpHosts.runTurn({
          sessionId: sessionRow.id,
          nativeSessionId: boundNativeId,
          backend: sessionRow.backend,
          cwd,
          prompt: acpPrompt,
          prependContextBlocks: pendingBashText
            ? [{ type: "text", text: pendingBashText }]
            : undefined,
          images: images.length > 0 ? images : undefined,
          mcpServers: this.mcp?.getAcpMcpServers(
            `http://${process.env.HOST || "127.0.0.1"}:${process.env.PORT || "8080"}`,
            {
              sessionId: sessionRow.id,
              projectId: sessionRow.projectId,
              worktreeId: sessionRow.worktreeId || undefined,
              mcpTags: sessionMcpTags,
              isEmployeeChild,
            },
          ),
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
                  turnId,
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
                  turnId,
                  thinking: { text: ev.text, final: ev.final, durationMs: ev.durationMs },
                },
                ev.final,
              );
            } else if (ev.type === "tool_call") {
              // Option B: live progress notification only; do not persist intermediate call frames
              this.appendAndPublish(
                sessionRow,
                {
                  type: "tool_call",
                  turnId,
                  toolCall: {
                    callId: ev.callId,
                    name: ev.name,
                    title: ev.title,
                    kind: ev.kind,
                    targets: ev.targets,
                    input: ev.input,
                    status: ev.status,
                  },
                },
                false,
              );
            } else if (ev.type === "tool_result") {
              recordToolResultFiles(ev.targets, ev.metadata?.files);
              // Option B: persist one complete aggregated terminal snapshot per callId
              this.appendAndPublish(sessionRow, {
                type: "tool_result",
                turnId,
                toolResult: {
                  callId: ev.callId,
                  name: ev.name,
                  title: ev.title,
                  kind: ev.kind,
                  targets: ev.targets,
                  input: ev.input,
                  output: ev.output,
                  isError: ev.isError,
                  status: ev.status,
                  metadata: ev.metadata,
                },
              });
            } else if (ev.type === "interaction") {
              this.appendAndPublish(
                sessionRow,
                {
                  type: "interaction",
                  turnId,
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
            } else if (ev.type === "lifecycle") {
              this.appendAndPublish(
                sessionRow,
                { type: "lifecycle", turnId, lifecycle: ev.lifecycle },
                false,
              );
            } else if (ev.type === "error") {
              this.appendAndPublish(sessionRow, {
                type: "error",
                turnId,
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
          systemPrompt: systemPromptOverride,
          mcpContext,
          history: historyBefore,
          signal,
          interactions: this.interactions,
          onEvent: (ev) => {
            if (ev.type === "message") {
              this.appendAndPublish(
                sessionRow,
                {
                  type: "message",
                  turnId,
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
                  turnId,
                  thinking: {
                    text: ev.text ?? "",
                    final: Boolean(ev.final),
                    durationMs: ev.durationMs,
                  },
                },
                Boolean(ev.final),
              );
            } else if (ev.type === "tool_call") {
              // Option B: live progress notification only; do not persist intermediate call frames
              this.appendAndPublish(
                sessionRow,
                {
                  type: "tool_call",
                  turnId,
                  toolCall: {
                    callId: ev.callId ?? "",
                    name: ev.name ?? "",
                    title: ev.title,
                    kind: ev.kind,
                    targets: ev.targets,
                    input: ev.input,
                    status: ev.status,
                  },
                },
                false,
              );
            } else if (ev.type === "tool_result") {
              recordToolResultFiles(ev.targets, ev.metadata?.files);
              // Option B: persist one complete aggregated terminal snapshot per callId
              this.appendAndPublish(sessionRow, {
                type: "tool_result",
                turnId,
                toolResult: {
                  callId: ev.callId ?? "",
                  name: ev.name,
                  title: ev.title,
                  kind: ev.kind,
                  targets: ev.targets,
                  input: ev.input,
                  output: ev.output,
                  isError: Boolean(ev.isError),
                  status: ev.status,
                  metadata: ev.metadata,
                },
              });
            } else if (ev.type === "interaction" && ev.interaction) {
              this.appendAndPublish(
                sessionRow,
                { type: "interaction", turnId, interaction: ev.interaction },
                false,
              );
            } else if (ev.type === "lifecycle" && ev.lifecycle) {
              this.appendAndPublish(
                sessionRow,
                { type: "lifecycle", turnId, lifecycle: ev.lifecycle },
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
          turnId,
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
      const endedAt = new Date().toISOString();
      let afterTree: string | null = null;
      let files: TurnFileChangeDto[] = [];
      let hasSnapshot = false;

      try {
        afterTree = await this.shadowGit.captureTree(cwd);
        if (beforeTree && afterTree) {
          hasSnapshot = true;
          const diffFiles = await this.shadowGit.diffTrees(cwd, beforeTree, afterTree);
          files = diffFiles.map((df) => ({
            path: df.path,
            oldPath: df.oldPath,
            status: df.status,
            additions: df.additions,
            deletions: df.deletions,
            isBinary: df.isBinary,
            touchedInTurn: touchedPaths.has(df.path) || (df.oldPath ? touchedPaths.has(df.oldPath) : false),
          }));
          if (files.length > 0) {
            await this.shadowGit.pinTurnRefs(workspaceKey, turnId, beforeTree, afterTree);
          }
        } else {
          files = Array.from(fallbackFiles.values());
        }
      } catch {
        hasSnapshot = false;
        files = Array.from(fallbackFiles.values());
      }

      const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
      const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);

      try {
        this.appDb.sqlite.exec("BEGIN IMMEDIATE;");
        try {
          if (files.length > 0) {
            const insertFile = this.appDb.sqlite.query(
              `INSERT INTO session_turn_files
                 (turn_id, session_id, path, old_path, status, additions, deletions, is_binary, touched_in_turn)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            );
            for (const f of files) {
              insertFile.run(
                turnId,
                sessionRow.id,
                f.path,
                f.oldPath ?? null,
                f.status,
                f.additions,
                f.deletions,
                f.isBinary ? 1 : 0,
                f.touchedInTurn ? 1 : 0,
              );
            }
          }
          this.appDb.sqlite
            .query(
              `UPDATE session_turns
               SET status = ?,
                   before_tree = ?,
                   after_tree = ?,
                   total_files = ?,
                   total_additions = ?,
                   total_deletions = ?,
                   ended_at = ?
               WHERE id = ?`,
            )
            .run(
              outcome,
              hasSnapshot && beforeTree ? beforeTree : "",
              hasSnapshot && afterTree ? afterTree : "",
              files.length,
              totalAdditions,
              totalDeletions,
              endedAt,
              turnId,
            );
          this.appDb.sqlite.exec("COMMIT;");
        } catch (txErr) {
          try {
            this.appDb.sqlite.exec("ROLLBACK;");
          } catch {
            // ignore rollback error
          }
          throw txErr;
        }
      } catch {
        // Never block turn completion on review persistence errors
      }

      this.appDb.db
        .update(sessions)
        .set({ updatedAt: endedAt })
        .where(eq(sessions.id, sessionRow.id))
        .run();

      const changesPayload: TurnChangeSetDto = {
        sessionId: sessionRow.id,
        turnId,
        userEventSeq,
        status: outcome,
        worktreeId: sessionRow.worktreeId || undefined,
        isGit: isGitWorkspace(cwd),
        hasSnapshot,
        files,
        totalAdditions,
        totalDeletions,
        startedAt,
        endedAt,
      };
      this.bus.publish("sessions", sessionRow.id, "turn_changes", changesPayload);

      this.appendAndPublish(
        sessionRow,
        { type: "turn", turnId, turn: { id: turnId, phase: "ended", outcome } },
        false,
      );
    }
  }

  /**
   * Collect trailing contiguous user-executed `!` commands since the last
   * completed LLM turn or `/` slash command (skipping `!!` and non-turn events).
   * Used for zero-cursor deferred context injection into ACP backends.
   */
  private collectPendingAcpBashContext(sessionId: string): string {
    const rows = this.appDb.db
      .select({
        type: sessionEvents.type,
        payloadJson: sessionEvents.payloadJson,
      })
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, sessionId))
      .orderBy(desc(sessionEvents.sequence), desc(sessionEvents.id))
      .limit(200)
      .all();

    const collected: Array<{
      command: string;
      cwd: string;
      output: string;
      exitCode: number | null;
      cancelled: boolean;
      truncated: boolean;
      fullOutputPath?: string;
    }> = [];

    for (const row of rows) {
      let ev: NormalizedEvent | null = null;
      try {
        ev = JSON.parse(row.payloadJson) as NormalizedEvent;
      } catch {
        continue;
      }
      if (!ev) continue;

      if (ev.type === "bash_execution" && ev.bashExecution && ev.bashExecution.phase === "ended") {
        if (!ev.bashExecution.excludeFromContext) {
          collected.push({
            command: ev.bashExecution.command,
            cwd: ev.bashExecution.cwd,
            output: ev.bashExecution.output,
            exitCode: ev.bashExecution.exitCode,
            cancelled: ev.bashExecution.cancelled,
            truncated: ev.bashExecution.truncated,
            fullOutputPath: ev.bashExecution.fullOutputPath,
          });
        }
        continue;
      }

      if (ev.type === "message" && ev.message) {
        // Stop at the last completed assistant reply (normal turn boundary).
        if (ev.message.role === "assistant" && ev.message.final) {
          break;
        }
        // Any prior slash command discards earlier `!` outputs (prevents stale
        // logs from leaking across /compact, /clear, /new, etc.).
        if (ev.message.role === "user" && ev.message.text.trimStart().startsWith("/")) {
          break;
        }
      }
    }

    if (collected.length === 0) return "";
    collected.reverse();
    return formatPendingBashForAcp(collected);
  }

  /**
   * Execute a user-triggered shell command (`!` / `!!`) directly in the session
   * workspace without starting an LLM turn.
   */
  startBashCommand(
    projectId: number,
    sessionId: string,
    body: { command: string; excludeFromContext?: boolean },
  ): { id: string; status: "running" } {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!row) throw new Error("not_found");
    if (row.sessionKind === "employee_child") {
      throw new Error("child_session_read_only");
    }
    const command = body.command.trim();
    if (!command) throw new Error("invalid_request");

    // Prevent interleaving with an active turn or another bash command.
    if (this.activeTurns.has(sessionId) || this.activeBash.has(sessionId)) {
      throw new Error("session_busy");
    }

    const excludeFromContext = body.excludeFromContext === true;
    const id = `bash_${randomUUID().slice(0, 10)}`;
    const cwd = this.projectSvc.resolveWorkspaceDir(projectId, row.worktreeId || undefined);
    const abort = new AbortController();
    this.activeBash.set(sessionId, { id, abort });

    this.appendAndPublish(
      row,
      {
        type: "bash_execution",
        bashExecution: {
          id,
          command,
          cwd,
          output: "",
          exitCode: null,
          cancelled: false,
          truncated: false,
          excludeFromContext,
          durationMs: 0,
          phase: "started",
        },
      },
      false,
    );

    void (async () => {
      try {
        const result = await runSessionBashCommand(command, cwd, {
          signal: abort.signal,
          onChunk: (chunk) => {
            this.appendAndPublish(
              row,
              {
                type: "bash_execution",
                bashExecution: {
                  id,
                  command,
                  cwd,
                  output: chunk,
                  exitCode: null,
                  cancelled: false,
                  truncated: false,
                  excludeFromContext,
                  durationMs: 0,
                  phase: "delta",
                },
              },
              false,
            );
          },
        });

        this.appendAndPublish(
          row,
          {
            type: "bash_execution",
            bashExecution: {
              id,
              command,
              cwd,
              output: result.output,
              exitCode: result.exitCode,
              cancelled: result.cancelled,
              truncated: result.truncated,
              fullOutputPath: result.fullOutputPath,
              excludeFromContext,
              durationMs: result.durationMs,
              phase: "ended",
            },
          },
          true,
        );

        if (row.backend === "builtin") {
          this.piEngine.recordBashExecution(row.id, cwd, {
            command,
            output: result.output,
            exitCode: result.exitCode,
            cancelled: result.cancelled,
            truncated: result.truncated,
            fullOutputPath: result.fullOutputPath,
            fullOutputError: result.fullOutputError,
            excludeFromContext,
            timestamp: Date.now(),
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.appendAndPublish(
          row,
          {
            type: "bash_execution",
            bashExecution: {
              id,
              command,
              cwd,
              output: message,
              exitCode: -1,
              cancelled: abort.signal.aborted,
              truncated: false,
              excludeFromContext,
              durationMs: 0,
              phase: "ended",
            },
          },
          true,
        );
      } finally {
        const current = this.activeBash.get(sessionId);
        if (current && current.id === id) {
          this.activeBash.delete(sessionId);
        }
      }
    })();

    return { id, status: "running" };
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
    const activeBash = this.activeBash.get(sessionId);
    if (activeBash) {
      activeBash.abort.abort();
      this.activeBash.delete(sessionId);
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

  getTurnsActivity(projectId: number, sessionId: string): { turns: TurnChangeSetDto[] } {
    const sess = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!sess) throw new Error("not_found");

    const cwd = this.projectSvc.resolveWorkspaceDir(projectId, sess.worktreeId || undefined);
    const isGit = isGitWorkspace(cwd);

    const turnRows = this.appDb.db
      .select()
      .from(sessionTurns)
      .where(eq(sessionTurns.sessionId, sessionId))
      .orderBy(asc(sessionTurns.userEventSeq))
      .all();

    if (turnRows.length === 0) return { turns: [] };

    const fileRows = this.appDb.db
      .select()
      .from(sessionTurnFiles)
      .where(eq(sessionTurnFiles.sessionId, sessionId))
      .orderBy(asc(sessionTurnFiles.id))
      .all();

    const filesByTurn = new Map<string, TurnFileChangeDto[]>();
    for (const f of fileRows) {
      let arr = filesByTurn.get(f.turnId);
      if (!arr) {
        arr = [];
        filesByTurn.set(f.turnId, arr);
      }
      arr.push({
        path: f.path,
        oldPath: f.oldPath ?? null,
        status: (f.status as "A" | "M" | "D" | "R") || "M",
        additions: f.additions,
        deletions: f.deletions,
        isBinary: Boolean(f.isBinary),
        touchedInTurn: Boolean(f.touchedInTurn),
      });
    }

    const turns: TurnChangeSetDto[] = turnRows.map((t) => ({
      sessionId: t.sessionId,
      turnId: t.id,
      userEventSeq: t.userEventSeq,
      status: (t.status as TurnChangeSetDto["status"]) || "completed",
      worktreeId: sess.worktreeId || undefined,
      isGit,
      hasSnapshot: Boolean(t.beforeTree && t.afterTree),
      files: filesByTurn.get(t.id) ?? [],
      totalAdditions: t.totalAdditions,
      totalDeletions: t.totalDeletions,
      startedAt: t.startedAt,
      endedAt: t.endedAt ?? null,
    }));

    return { turns };
  }

  async getTurnFileDiff(
    projectId: number,
    sessionId: string,
    turnId: string,
    filePath: string,
    oldPath?: string | null,
  ): Promise<TurnFileDiffResponseDto> {
    const sess = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!sess) throw new Error("not_found");

    const turnRow = this.appDb.db
      .select()
      .from(sessionTurns)
      .where(and(eq(sessionTurns.id, turnId), eq(sessionTurns.sessionId, sessionId)))
      .get();
    if (!turnRow) throw new Error("not_found");

    const fileRow = this.appDb.db
      .select()
      .from(sessionTurnFiles)
      .where(and(eq(sessionTurnFiles.turnId, turnId), eq(sessionTurnFiles.path, filePath)))
      .get();
    if (!fileRow) throw new Error("not_found");

    if (!turnRow.beforeTree || !turnRow.afterTree) {
      throw new Error("snapshot_unavailable");
    }

    const cwd = this.projectSvc.resolveWorkspaceDir(projectId, sess.worktreeId || undefined);
    const detail = await this.shadowGit.readFileDiff(
      cwd,
      turnRow.beforeTree,
      turnRow.afterTree,
      fileRow.path,
      {
        oldPath: oldPath ?? fileRow.oldPath ?? null,
        status: fileRow.status,
        isBinary: Boolean(fileRow.isBinary),
      },
    );
    if (!detail) {
      throw new Error("snapshot_unavailable");
    }

    return {
      turnId,
      path: fileRow.path,
      oldPath: fileRow.oldPath ?? null,
      status: fileRow.status,
      isBinary: detail.isBinary,
      additions: fileRow.additions,
      deletions: fileRow.deletions,
      originalContent: detail.originalContent,
      modifiedContent: detail.modifiedContent,
    };
  }

  deleteSession(
    projectId: number,
    sessionId: string,
    opts?: { deleteFiles?: boolean },
  ): boolean {
    const isTempProject = this.projectSvc.isTempTaskProject(projectId);
    const existing = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
      .get();
    const turnRefs = this.appDb.db
      .select({ id: sessionTurns.id, workspaceKey: sessionTurns.workspaceKey })
      .from(sessionTurns)
      .where(eq(sessionTurns.sessionId, sessionId))
      .all();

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

    if (turnRefs.length > 0) {
      const byWorkspace = new Map<string, string[]>();
      for (const ref of turnRefs) {
        if (!ref.workspaceKey) continue;
        let ids = byWorkspace.get(ref.workspaceKey);
        if (!ids) {
          ids = [];
          byWorkspace.set(ref.workspaceKey, ids);
        }
        ids.push(ref.id);
      }
      for (const [workspaceKey, ids] of byWorkspace.entries()) {
        void this.shadowGit.deleteTurnRefs(workspaceKey, ids);
      }
    }

    if (isTempProject && res.length > 0) {
      this.projectSvc.deleteTempTaskProject(projectId, opts?.deleteFiles !== false);
    }

    return res.length > 0;
  }

  async listCommands(projectId: number, sessionId: string) {
    const row = this.appDb.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.projectId, projectId), eq(sessions.id, sessionId)))
      .get();
    if (!row) return [];
    const cwd = this.projectSvc.resolveWorkspaceDir(projectId, row.worktreeId || undefined);
    if (isAcpBackend(row.backend)) {
      const boundNativeId = this.resolveBoundNativeSessionId(row);
      if (!boundNativeId) return [];
      const cfg = this.agentRegistry.getConfigRow(row.backend);
      const override = this.acpCommandOverride?.(row.backend);
      const idleTimeoutMs = Math.max(1, Number(cfg.idleTimeoutMinutes) || 10) * 60_000;
      const isEmployeeChild = Boolean(row.parentSessionId);
      const sessionMcpTags = isEmployeeChild
        ? row.mcpTagsJson
          ? parseMcpTagsJson(row.mcpTagsJson)
          : []
        : parseMcpTagsJson(row.mcpTagsJson);
      return this.acpHosts.listSessionCommands({
        sessionId: row.id,
        nativeSessionId: boundNativeId,
        backend: row.backend,
        cwd,
        mcpServers: this.mcp?.getAcpMcpServers(
          `http://${process.env.HOST || "127.0.0.1"}:${process.env.PORT || "8080"}`,
          {
            sessionId: row.id,
            projectId: row.projectId,
            worktreeId: row.worktreeId || undefined,
            mcpTags: sessionMcpTags,
            isEmployeeChild,
          },
        ),
        customPath: cfg.path || undefined,
        commandOverride: override,
        idleTimeoutMs,
      });
    }
    return this.piEngine.listCommands(cwd);
  }

  async prewarm(projectId: number, body: { backend: string; worktreeId?: number }) {
    const root = this.projectSvc.resolveWorkspaceDir(projectId, body.worktreeId);
    const models = this.agentRegistry.listBackendModels(body.backend).models;
    const commands = isAcpBackend(body.backend)
      ? []
      : await this.piEngine.listCommands(root);
    return {
      supported: true,
      draftId: `draft_${randomUUID().slice(0, 10)}`,
      models,
      commands,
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
