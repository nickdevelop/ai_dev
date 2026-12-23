import { asc, desc, eq } from "drizzle-orm";
import {
  agentGroups,
  agentRoles,
  flowMessages,
  flowRuns,
  getAppConfig,
  groupMembers,
  groupTasks,
  type AppDb,
} from "../../db/index.ts";
import type { UnifiedEventBus } from "../events/bus.ts";
import type { ModelConfigService } from "../models/service.ts";
import type { CodingSessionService } from "../sessions/service.ts";

export type FlowRunStatus = "running" | "waiting_user" | "completed" | "failed" | "cancelled";
export type FlowSenderType = "user" | "orchestrator" | "agent" | "system";
export type FlowMessageStatus = "pending" | "streaming" | "complete" | "failed";

export interface FlowRunDto {
  id: number;
  taskId: number;
  groupId?: number;
  projectId: number;
  worktreeId?: number;
  status: FlowRunStatus;
  currentStep: number;
  maxSteps: number;
  orchestratorModel: string;
  triggerType: string;
  prompt?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface FlowMessageDto {
  id: number;
  runId: number;
  senderType: FlowSenderType;
  senderName: string;
  roleId?: number;
  targetRoleId?: number;
  content: string;
  reasoning?: string;
  sessionId?: string;
  status: FlowMessageStatus;
  createdAt: string;
  updatedAt: string;
}

interface FlowRoleInfo {
  id: number;
  name: string;
  description: string;
  backend: string;
  model: string;
  systemPrompt: string;
}

interface ToolCallItem {
  id: string;
  name: string;
  arguments: string;
}

interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

const FLOW_TOOLS = [
  {
    type: "function",
    function: {
      name: "flow_dispatch_role",
      description:
        "向团队中的专业角色（如架构师、开发工程师等）指派具体任务。支持新建会话或在已有会话中继续对话（多轮连续交流）。调用后会自动启动并等待该角色执行，返回该角色的执行产出摘要与会话 ID。",
      parameters: {
        type: "object",
        properties: {
          role_name: {
            type: "string",
            description: "被指派角色的确切名称，必须严格匹配可用角色列表中的角色名",
          },
          instruction: {
            type: "string",
            description: "指派给该角色的具体任务目标、需求细节、设计规范或修改要求",
          },
          session_id: {
            type: "string",
            description:
              "可选：此前该角色已创建的会话 ID。如果传入，将向已有会话追加发送指令继续对话；若未传入或为空，则自动为该角色开启一个新会话",
          },
        },
        required: ["role_name", "instruction"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "flow_wait_session",
      description:
        "显式等待指定角色会话执行完毕并获取其产出（通常 flow_dispatch_role 已包含自动等待，但当需要再次同步检查或超时重试时可调用）。",
      parameters: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "需要等待的目标会话 ID" },
          timeout_seconds: { type: "integer", description: "最长等待秒数，默认 300 秒" },
        },
        required: ["session_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "flow_ask_user",
      description:
        "当执行过程中存在重大疑问、缺少关键需求决策或需要用户人工确认授权时，向群聊中的用户提出问题并挂起流程等待用户输入回复。",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", description: "向用户提出的澄清或确认问题内容" },
        },
        required: ["question"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "flow_complete_task",
      description:
        "当流程中的所有子任务均已完成，方案与代码均已检验合格，达成团队初始目标时调用此工具，提交最终总结报告并宣布任务达成。",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "协同任务的最终完成报告与成果总结" },
        },
        required: ["summary"],
      },
    },
  },
];

export function toFlowRunDto(row: typeof flowRuns.$inferSelect): FlowRunDto {
  return {
    id: row.id,
    taskId: row.taskId,
    ...(row.groupId ? { groupId: row.groupId } : {}),
    projectId: row.projectId,
    ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
    status: (row.status as FlowRunStatus) || "running",
    currentStep: row.currentStep,
    maxSteps: row.maxSteps,
    orchestratorModel: row.orchestratorModel,
    triggerType: row.triggerType,
    ...(row.prompt ? { prompt: row.prompt } : {}),
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
  };
}

export function toFlowMessageDto(row: typeof flowMessages.$inferSelect): FlowMessageDto {
  return {
    id: row.id,
    runId: row.runId,
    senderType: (row.senderType as FlowSenderType) || "system",
    senderName: row.senderName,
    ...(row.roleId ? { roleId: row.roleId } : {}),
    ...(row.targetRoleId ? { targetRoleId: row.targetRoleId } : {}),
    content: row.content,
    ...(row.reasoning ? { reasoning: row.reasoning } : {}),
    ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    status: (row.status as FlowMessageStatus) || "complete",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function* parseSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line.startsWith("data:")) {
          yield line.slice(5).trim();
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export class FlowEngine {
  private cancels = new Map<number, AbortController>();
  private runLocks = new Map<number, Promise<void>>();
  private fetcher: typeof fetch;

  constructor(
    private readonly appDb: AppDb,
    private readonly models: ModelConfigService,
    private readonly sessions: CodingSessionService,
    private readonly bus: UnifiedEventBus,
    fetcher?: typeof fetch,
  ) {
    this.fetcher = fetcher ?? fetch;
    this.bus.registerSnapshotProvider("tasks", (targetId) => {
      const runId = Number(targetId);
      if (!Number.isInteger(runId) || runId <= 0) return null;
      return this.getRun(runId);
    });
  }

  reconcileOrphans(): number {
    const now = new Date().toISOString();
    const rows = this.appDb.db
      .select()
      .from(flowRuns)
      .where(eq(flowRuns.status, "running"))
      .all();
    for (const r of rows) {
      this.appDb.db
        .update(flowRuns)
        .set({
          status: "failed",
          error: "interrupted",
          updatedAt: now,
          finishedAt: now,
        })
        .where(eq(flowRuns.id, r.id))
        .run();
    }
    return rows.length;
  }

  close(): void {
    for (const abort of this.cancels.values()) {
      abort.abort();
    }
    this.cancels.clear();
  }

  getRun(runId: number): FlowRunDto | null {
    const row = this.appDb.db.select().from(flowRuns).where(eq(flowRuns.id, runId)).get();
    return row ? toFlowRunDto(row) : null;
  }

  listRunsByTask(taskId: number): FlowRunDto[] {
    const rows = this.appDb.db
      .select()
      .from(flowRuns)
      .where(eq(flowRuns.taskId, taskId))
      .orderBy(desc(flowRuns.id))
      .all();
    return rows.map(toFlowRunDto);
  }

  listMessages(runId: number): FlowMessageDto[] {
    const rows = this.appDb.db
      .select()
      .from(flowMessages)
      .where(eq(flowMessages.runId, runId))
      .orderBy(asc(flowMessages.id))
      .all();
    return rows.map(toFlowMessageDto);
  }

  private resolveMaxSteps(): number {
    const cfg = getAppConfig<{ maxSteps?: number; defaultMaxSteps?: number }>(
      this.appDb,
      "settings.orchestrator",
      {},
    );
    const val = Number(cfg.maxSteps ?? cfg.defaultMaxSteps);
    if (Number.isFinite(val) && val > 0) return Math.floor(val);
    if (val < 0) return -1;
    return 20;
  }

  private publish(runId: number, eventType: "chunk" | "message" | "status", payload: unknown): void {
    this.bus.publish("tasks", String(runId), eventType, payload);
  }

  private loadRunContext(taskId: number): {
    task: typeof groupTasks.$inferSelect;
    group: typeof agentGroups.$inferSelect;
    roles: FlowRoleInfo[];
  } | null {
    const task = this.appDb.db.select().from(groupTasks).where(eq(groupTasks.id, taskId)).get();
    if (!task) return null;
    const group = this.appDb.db
      .select()
      .from(agentGroups)
      .where(eq(agentGroups.id, task.groupId))
      .get();
    if (!group) return null;

    const mems = this.appDb.db
      .select()
      .from(groupMembers)
      .where(eq(groupMembers.groupId, group.id))
      .orderBy(asc(groupMembers.sortOrder), asc(groupMembers.id))
      .all();
    const roleRows = this.appDb.db.select().from(agentRoles).all();
    const roleMap = new Map(roleRows.map((r) => [r.id, r]));

    const roles: FlowRoleInfo[] = [];
    for (const m of mems) {
      const r = roleMap.get(m.roleId);
      if (!r) continue;
      roles.push({
        id: r.id,
        name: r.name,
        description: r.description,
        backend: r.backend,
        model: r.model,
        systemPrompt: r.systemPrompt,
      });
    }
    return { task, group, roles };
  }

  private updateTaskLastRun(taskId: number, status: string, runAt: string): void {
    this.appDb.db
      .update(groupTasks)
      .set({ lastRunAt: runAt, lastRunStatus: status, updatedAt: runAt })
      .where(eq(groupTasks.id, taskId))
      .run();
  }

  private createMessage(
    runId: number,
    input: {
      senderType: FlowSenderType;
      senderName: string;
      roleId?: number;
      targetRoleId?: number;
      content?: string;
      reasoning?: string;
      sessionId?: string;
      status: FlowMessageStatus;
    },
  ): typeof flowMessages.$inferSelect {
    const now = new Date().toISOString();
    return this.appDb.db
      .insert(flowMessages)
      .values({
        runId,
        senderType: input.senderType,
        senderName: input.senderName,
        roleId: input.roleId ?? 0,
        targetRoleId: input.targetRoleId ?? 0,
        content: input.content ?? "",
        reasoning: input.reasoning ?? "",
        sessionId: input.sessionId ?? "",
        status: input.status,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
  }

  private updateMessage(
    id: number,
    patch: Partial<{ content: string; reasoning: string; sessionId: string; status: FlowMessageStatus }>,
  ): typeof flowMessages.$inferSelect {
    return this.appDb.db
      .update(flowMessages)
      .set({ ...patch, updatedAt: new Date().toISOString() })
      .where(eq(flowMessages.id, id))
      .returning()
      .get();
  }

  startGroupRun(
    groupId: number,
    taskId: number,
    triggerType = "manual",
    initialPrompt = "",
  ): FlowRunDto {
    const ctx = this.loadRunContext(taskId);
    if (!ctx) throw new Error("task_not_found");
    if (ctx.roles.length === 0) throw new Error("no_members_configured");

    const prompt =
      initialPrompt.trim() ||
      ctx.task.prompt.trim() ||
      `执行群组任务：${ctx.task.title}\n${ctx.task.description}`;
    const maxSteps = this.resolveMaxSteps();
    const now = new Date().toISOString();

    const created = this.appDb.db
      .insert(flowRuns)
      .values({
        taskId: ctx.task.id,
        groupId: groupId || ctx.group.id,
        projectId: ctx.task.projectId,
        worktreeId: ctx.task.worktreeId || 0,
        status: "running",
        currentStep: 0,
        maxSteps,
        orchestratorModel: ctx.group.orchestratorModel,
        triggerType,
        prompt,
        error: "",
        createdAt: now,
        updatedAt: now,
        finishedAt: "",
      })
      .returning()
      .get();

    this.updateTaskLastRun(ctx.task.id, "running", now);

    const userMsg = this.createMessage(created.id, {
      senderType: "user",
      senderName: "用户",
      content: prompt,
      status: "complete",
    });
    this.publish(created.id, "message", toFlowMessageDto(userMsg));

    this.triggerLoop(created.id);
    return toFlowRunDto(created);
  }

  postUserMessage(runId: number, content: string): FlowMessageDto {
    const run = this.appDb.db.select().from(flowRuns).where(eq(flowRuns.id, runId)).get();
    if (!run) throw new Error("run_not_found");

    const saved = this.createMessage(run.id, {
      senderType: "user",
      senderName: "用户",
      content: content.trim(),
      status: "complete",
    });
    const dto = toFlowMessageDto(saved);
    this.publish(run.id, "message", dto);

    if (run.status !== "running") {
      this.appDb.db
        .update(flowRuns)
        .set({ status: "running", error: "", updatedAt: new Date().toISOString() })
        .where(eq(flowRuns.id, run.id))
        .run();
      this.publish(run.id, "status", {
        status: "running",
        currentStep: run.currentStep,
      });
    }

    this.triggerLoop(run.id);
    return dto;
  }

  cancelRun(runId: number): void {
    const active = this.cancels.get(runId);
    if (active) {
      active.abort();
      this.cancels.delete(runId);
    }

    const run = this.appDb.db.select().from(flowRuns).where(eq(flowRuns.id, runId)).get();
    if (!run) throw new Error("run_not_found");

    const now = new Date().toISOString();
    this.appDb.db
      .update(flowRuns)
      .set({ status: "cancelled", updatedAt: now, finishedAt: now })
      .where(eq(flowRuns.id, runId))
      .run();

    this.publish(runId, "status", {
      status: "cancelled",
      currentStep: run.currentStep,
    });
  }

  private triggerLoop(runId: number): void {
    const prev = this.cancels.get(runId);
    if (prev) prev.abort();

    const abort = new AbortController();
    this.cancels.set(runId, abort);

    const prevLock = this.runLocks.get(runId) ?? Promise.resolve();
    const job = prevLock
      .catch(() => {})
      .then(() => this.executeLoop(runId, abort.signal))
      .catch((err) => {
        console.error(`[flow] run #${runId} loop crashed:`, err);
      })
      .finally(() => {
        if (this.cancels.get(runId) === abort) {
          this.cancels.delete(runId);
        }
        if (this.runLocks.get(runId) === job) {
          this.runLocks.delete(runId);
        }
      });
    this.runLocks.set(runId, job);
  }

  private async streamOpenAiCompletion(
    opts: {
      baseUrl: string;
      apiKey: string;
      modelId: string;
      messages: LlmMessage[];
      tools?: typeof FLOW_TOOLS;
      signal: AbortSignal;
    },
    onDelta: (delta: { text?: string; reasoning?: string; toolCalls?: ToolCallItem[] }) => void,
  ): Promise<void> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;

    const body: Record<string, unknown> = {
      model: opts.modelId,
      messages: opts.messages,
      stream: true,
    };
    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools;
    }

    const res = await this.fetcher(`${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: opts.signal,
    });
    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => "");
      throw new Error(`LLM HTTP ${res.status}: ${errText || res.statusText}`);
    }

    const toolSlots = new Map<number, { id: string; name: string; args: string }>();

    for await (const data of parseSseData(res.body)) {
      if (!data || data === "[DONE]") break;
      let parsed: any;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const delta = parsed.choices?.[0]?.delta;
      if (!delta) continue;

      if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
        onDelta({ reasoning: delta.reasoning_content });
      }
      if (typeof delta.content === "string" && delta.content) {
        onDelta({ text: delta.content });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === "number" ? tc.index : 0;
          let slot = toolSlots.get(idx);
          if (!slot) {
            slot = { id: tc.id || `call_${idx}`, name: "", args: "" };
            toolSlots.set(idx, slot);
          }
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.name += tc.function.name;
          if (typeof tc.function?.arguments === "string") slot.args += tc.function.arguments;
        }
      }
    }

    if (toolSlots.size > 0) {
      const toolCalls = Array.from(toolSlots.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, slot]) => ({ id: slot.id, name: slot.name, arguments: slot.args }));
      onDelta({ toolCalls });
    }
  }

  private async executeLoop(runId: number, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const run = this.appDb.db.select().from(flowRuns).where(eq(flowRuns.id, runId)).get();
      if (!run || run.status !== "running") return;

      if (run.maxSteps > 0 && run.currentStep >= run.maxSteps) {
        const now = new Date().toISOString();
        this.appDb.db
          .update(flowRuns)
          .set({ status: "waiting_user", updatedAt: now })
          .where(eq(flowRuns.id, run.id))
          .run();

        const warn = this.createMessage(run.id, {
          senderType: "system",
          senderName: "系统提示",
          content: `流程已执行达到最大步数上限 (${run.maxSteps} 步)，中枢大脑已挂起。请在群聊中输入指令干预或确认是否结束。`,
          status: "complete",
        });
        this.publish(run.id, "message", toFlowMessageDto(warn));
        this.publish(run.id, "status", {
          status: "waiting_user",
          currentStep: run.currentStep,
        });
        return;
      }

      const ctx = this.loadRunContext(run.taskId);
      if (!ctx) return;

      let outcome: { content: string; toolInvoked: boolean; finished: boolean; waitingUser: boolean };
      try {
        outcome = await this.runOrchestratorStep(run, ctx.task, ctx.group, ctx.roles, signal);
      } catch (err) {
        if (signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        const now = new Date().toISOString();
        this.appDb.db
          .update(flowRuns)
          .set({ status: "failed", error: msg, updatedAt: now, finishedAt: now })
          .where(eq(flowRuns.id, run.id))
          .run();
        this.updateTaskLastRun(run.taskId, "failed", now);
        this.publish(run.id, "status", {
          status: "failed",
          currentStep: run.currentStep,
          error: msg,
        });
        return;
      }

      if (outcome.finished) {
        const now = new Date().toISOString();
        this.appDb.db
          .update(flowRuns)
          .set({ status: "completed", updatedAt: now, finishedAt: now })
          .where(eq(flowRuns.id, run.id))
          .run();
        this.updateTaskLastRun(run.taskId, "success", now);
        this.publish(run.id, "status", {
          status: "completed",
          currentStep: run.currentStep,
        });
        return;
      }

      if (outcome.waitingUser) {
        const now = new Date().toISOString();
        this.appDb.db
          .update(flowRuns)
          .set({ status: "waiting_user", updatedAt: now })
          .where(eq(flowRuns.id, run.id))
          .run();
        this.publish(run.id, "status", {
          status: "waiting_user",
          currentStep: run.currentStep,
        });
        return;
      }

      if (!outcome.toolInvoked) {
        const msg = `orchestrator produced no tool call (step ${run.currentStep + 1})`;
        const now = new Date().toISOString();
        this.appDb.db
          .update(flowRuns)
          .set({ status: "failed", error: msg, updatedAt: now, finishedAt: now })
          .where(eq(flowRuns.id, run.id))
          .run();
        this.updateTaskLastRun(run.taskId, "failed", now);
        this.publish(run.id, "status", {
          status: "failed",
          currentStep: run.currentStep,
          error: msg,
        });
        return;
      }

      const nextStep = run.currentStep + 1;
      this.appDb.db
        .update(flowRuns)
        .set({ currentStep: nextStep, updatedAt: new Date().toISOString() })
        .where(eq(flowRuns.id, run.id))
        .run();
      this.publish(run.id, "status", {
        status: "running",
        currentStep: nextStep,
      });
    }
  }

  private async runOrchestratorStep(
    run: typeof flowRuns.$inferSelect,
    task: typeof groupTasks.$inferSelect,
    group: typeof agentGroups.$inferSelect,
    roles: FlowRoleInfo[],
    signal: AbortSignal,
  ): Promise<{ content: string; toolInvoked: boolean; finished: boolean; waitingUser: boolean }> {
    const resolved = this.models.resolveModel(run.orchestratorModel);
    if (!resolved) {
      throw new Error(`resolve orchestrator model (${run.orchestratorModel}): 未找到可用模型`);
    }

    const messages = this.appDb.db
      .select()
      .from(flowMessages)
      .where(eq(flowMessages.runId, run.id))
      .orderBy(asc(flowMessages.id))
      .all();

    const roleSessions = new Map<string, string>();
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m && m.senderType === "agent" && m.sessionId && !roleSessions.has(m.senderName)) {
        roleSessions.set(m.senderName, m.sessionId);
      }
    }

    const roleDescriptions = roles.map((r) => {
      const sid = roleSessions.get(r.name);
      const extra = sid ? `, 当前已有会话 ID: \`${sid}\`（可继续追问对话）` : "";
      return `- @${r.name} (后端类型: ${r.backend}, 模型: ${r.model}${extra}): ${r.description}。专业设定: ${r.systemPrompt}`;
    });

    let sysPrompt = `你是一个软件开发团队的【中控调度大脑】(Orchestrator)。
你的职责是统揽全局，分析用户的总体目标，拆解执行计划，通过内置的流程工具调度团队中的专业 Agent 角色分工执行，并在各角色执行完成后进行结果评估与验收。

【当前团队可用角色列表】
${roleDescriptions.join("\n")}

【中枢大脑工作规范】
1. 界面以类似团队 IM 群聊形式呈现给用户。你的每次发言应当清晰阐明分析思路或下一步规划。
2. 调度角色时，请使用工具 flow_dispatch_role 明确指派具体哪位角色执行（传入 role_name 与 instruction）。
   - 如果该角色已有会话，你可以传入 session_id 继续向该会话发送消息（多轮连续对话）。
   - flow_dispatch_role 工具会自动监听该角色的执行流并在完成后返回其产出摘要。
3. 如果需要用户人工决策、澄清疑问或进行敏感确认，请调用 flow_ask_user 工具。
4. 当所有子任务执行完成、代码或目标已达成、并经你检验合格后，请调用 flow_complete_task 提交最终成果总结。
5. 保持严谨、专业、高效。`;

    if (group.orchestratorPrompt.trim()) {
      sysPrompt = `【群组中控大脑角色设定与专属规范】\n${group.orchestratorPrompt.trim()}\n\n${sysPrompt}`;
    }

    const llmMessages: LlmMessage[] = [{ role: "system", content: sysPrompt }];
    for (const m of messages) {
      if (m.senderType === "orchestrator") {
        llmMessages.push({ role: "assistant", content: m.content });
      } else if (m.senderType === "agent") {
        llmMessages.push({ role: "user", content: `【${m.senderName}的执行反馈】:\n${m.content}` });
      } else if (m.senderType === "system") {
        llmMessages.push({ role: "system", content: m.content });
      } else {
        llmMessages.push({ role: "user", content: m.content });
      }
    }

    let savedMsg: typeof flowMessages.$inferSelect | null = null;
    let contentBuf = "";
    let reasoningBuf = "";
    const receivedToolCalls: ToolCallItem[] = [];

    try {
      await this.streamOpenAiCompletion(
        {
          baseUrl: resolved.baseUrl,
          apiKey: resolved.apiKey,
          modelId: resolved.modelId,
          messages: llmMessages,
          tools: FLOW_TOOLS,
          signal,
        },
        (delta) => {
          if (delta.text || delta.reasoning) {
            if (!savedMsg) {
              savedMsg = this.createMessage(run.id, {
                senderType: "orchestrator",
                senderName: "中控调度员",
                content: "",
                reasoning: "",
                status: "streaming",
              });
            }
            if (delta.text) contentBuf += delta.text;
            if (delta.reasoning) reasoningBuf += delta.reasoning;
            this.publish(run.id, "chunk", {
              messageId: savedMsg.id,
              senderName: "中控调度员",
              senderType: "orchestrator",
              chunk: delta.text ?? "",
              ...(delta.reasoning ? { reasoning: delta.reasoning } : {}),
            });
          }
          if (delta.toolCalls && delta.toolCalls.length > 0) {
            receivedToolCalls.push(...delta.toolCalls);
          }
        },
      );
    } catch (err) {
      if (savedMsg) {
        this.updateMessage((savedMsg as typeof flowMessages.$inferSelect).id, {
          content: contentBuf,
          reasoning: reasoningBuf,
          status: "failed",
        });
      }
      throw err;
    }

    if (savedMsg) {
      const msgRow = savedMsg as typeof flowMessages.$inferSelect;
      if (contentBuf.trim() || reasoningBuf.trim()) {
        const updated = this.updateMessage(msgRow.id, {
          content: contentBuf,
          reasoning: reasoningBuf,
          status: "complete",
        });
        this.publish(run.id, "message", toFlowMessageDto(updated));
      } else {
        this.appDb.db.delete(flowMessages).where(eq(flowMessages.id, msgRow.id)).run();
      }
    }

    const outcome = {
      content: contentBuf,
      toolInvoked: receivedToolCalls.length > 0,
      finished: false,
      waitingUser: false,
    };
    if (receivedToolCalls.length === 0) return outcome;

    for (const tc of receivedToolCalls) {
      let args: Record<string, any> = {};
      try {
        args = tc.arguments ? JSON.parse(tc.arguments) : {};
      } catch {
        args = {};
      }

      if (tc.name === "flow_complete_task") {
        outcome.finished = true;
        const summary = typeof args.summary === "string" ? args.summary.trim() : "";
        if (summary) {
          const msg = this.createMessage(run.id, {
            senderType: "system",
            senderName: "任务验收",
            content: `🎉 任务顺利完成！\n\n【验收总结】:\n${summary}`,
            status: "complete",
          });
          this.publish(run.id, "message", toFlowMessageDto(msg));
        }
        return outcome;
      }

      if (tc.name === "flow_ask_user") {
        outcome.waitingUser = true;
        const question = typeof args.question === "string" ? args.question.trim() : "";
        if (question) {
          const msg = this.createMessage(run.id, {
            senderType: "orchestrator",
            senderName: "中控调度员",
            content: `❓ 需要用户确认:\n${question}`,
            status: "complete",
          });
          this.publish(run.id, "message", toFlowMessageDto(msg));
        }
        return outcome;
      }

      if (tc.name === "flow_dispatch_role") {
        const roleName = String(args.role_name ?? "").trim();
        const instruction = String(args.instruction ?? "").trim();
        const existingSessionId =
          typeof args.session_id === "string" ? args.session_id.trim() : "";
        const targetRole = roles.find((r) => r.name.toLowerCase() === roleName.toLowerCase());
        if (!targetRole) {
          const errMsg = this.createMessage(run.id, {
            senderType: "system",
            senderName: "系统错误",
            content: `调度失败: 未找到名为 "${roleName}" 的角色`,
            status: "failed",
          });
          this.publish(run.id, "message", toFlowMessageDto(errMsg));
          continue;
        }
        await this.executeRoleStep(run, task, targetRole, instruction, existingSessionId, signal);
        continue;
      }

      if (tc.name === "flow_wait_session") {
        const sid = String(args.session_id ?? "").trim();
        const timeoutSec = Number(args.timeout_seconds) || 300;
        if (sid) {
          await this.sessions
            .waitForTurn(task.projectId, sid, {
              timeoutMs: timeoutSec * 1000,
              autoResolveInteractions: true,
              signal,
            })
            .catch(() => {});
        }
      }
    }

    return outcome;
  }

  private async executeRoleStep(
    run: typeof flowRuns.$inferSelect,
    task: typeof groupTasks.$inferSelect,
    role: FlowRoleInfo,
    instruction: string,
    existingSessionId: string,
    signal: AbortSignal,
  ): Promise<void> {
    let savedMsg = this.createMessage(run.id, {
      senderType: "agent",
      senderName: role.name,
      roleId: role.id,
      content: "",
      status: "streaming",
    });
    this.publish(run.id, "message", toFlowMessageDto(savedMsg));

    // Pure LLM role
    if (!role.backend || role.backend.toLowerCase() === "llm") {
      const resolved = this.models.resolveModel(role.model);
      if (!resolved) {
        const failed = this.updateMessage(savedMsg.id, {
          status: "failed",
          content: `解析模型失败: ${role.model}`,
        });
        this.publish(run.id, "message", toFlowMessageDto(failed));
        return;
      }

      let contentBuf = "";
      let reasoningBuf = "";
      try {
        await this.streamOpenAiCompletion(
          {
            baseUrl: resolved.baseUrl,
            apiKey: resolved.apiKey,
            modelId: resolved.modelId,
            messages: [
              { role: "system", content: role.systemPrompt },
              { role: "user", content: instruction },
            ],
            signal,
          },
          (delta) => {
            if (delta.text) contentBuf += delta.text;
            if (delta.reasoning) reasoningBuf += delta.reasoning;
            if (delta.text || delta.reasoning) {
              this.publish(run.id, "chunk", {
                messageId: savedMsg.id,
                senderName: role.name,
                senderType: "agent",
                chunk: delta.text ?? "",
                ...(delta.reasoning ? { reasoning: delta.reasoning } : {}),
              });
            }
          },
        );
        const done = this.updateMessage(savedMsg.id, {
          content: contentBuf,
          reasoning: reasoningBuf,
          status: "complete",
        });
        this.publish(run.id, "message", toFlowMessageDto(done));
      } catch (err) {
        const failed = this.updateMessage(savedMsg.id, {
          content: contentBuf || (err instanceof Error ? err.message : String(err)),
          status: "failed",
        });
        this.publish(run.id, "message", toFlowMessageDto(failed));
      }
      return;
    }

    // Coding Agent role (builtin / opencode / agy)
    let sessId = existingSessionId;
    try {
      if (sessId) {
        savedMsg = this.updateMessage(savedMsg.id, {
          sessionId: sessId,
          content: `正在复用已有 Agent 会话 (\`${sessId}\`) 进行交互...`,
        });
        const sendText = `${instruction}\n\n【协同执行规范】:\n当前为自动化协同执行，严禁调用提问类工具挂起会话；若有疑问请在最终答复中阐明并自主推进。`;
        this.sessions.startTurn(run.projectId, sessId, {
          text: sendText,
          model: role.model || undefined,
        });
      } else {
        const title = `[${task.title}协同] ${role.name} 步骤 ${run.currentStep + 1}`;
        const combinedPrompt = `${role.systemPrompt}\n\n【角色指派任务】:\n${instruction}\n\n【协同执行规范 (必须严格遵守)】:\n1. 当前处于自动化协同流中，无人工会话界面，严禁调用任何提问/交互挂起类工具（如 question、ask_user_question 等）。\n2. 若遇不明确事项，请依据常识自主推断最佳方案继续执行，并在最终总结中呈现你的决策。\n3. 独立闭环完成代码修改与测试，将所有成果汇总在最终答复中返回。`;
        const created = this.sessions.createSession(run.projectId, {
          backend: role.backend,
          worktreeId: run.worktreeId || undefined,
          title,
          message: combinedPrompt,
          model: role.model || undefined,
        });
        sessId = created.session.id;
        savedMsg = this.updateMessage(savedMsg.id, {
          sessionId: sessId,
          content: `已在工作区启动 Agent 会话 (${role.backend} / ${role.model})。\n会话 ID: \`${sessId}\`\n正在监听执行数据流...`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failed = this.updateMessage(savedMsg.id, {
        status: "failed",
        content: `启动/发送 Agent 会话失败: ${msg}`,
      });
      this.publish(run.id, "message", toFlowMessageDto(failed));
      return;
    }

    this.publish(run.id, "message", toFlowMessageDto(savedMsg));

    try {
      const turnRes = await this.sessions.waitForTurn(task.projectId, sessId, {
        timeoutMs: 10 * 60_000,
        autoResolveInteractions: true,
        signal,
        onChunk: (chunk) => {
          this.publish(run.id, "chunk", {
            messageId: savedMsg.id,
            senderName: role.name,
            senderType: "agent",
            chunk,
          });
        },
      });
      if (turnRes.status === "failed") {
        const failed = this.updateMessage(savedMsg.id, {
          status: "failed",
          content: `❌ Agent 执行异常（会话 ID: \`${sessId}\`）: ${turnRes.error || "执行失败"}`,
        });
        this.publish(run.id, "message", toFlowMessageDto(failed));
        return;
      }
      const summary = turnRes.summary || "（已在工作区完成代码修改与自测，就绪等待验收）";
      const done = this.updateMessage(savedMsg.id, {
        status: "complete",
        content: `✅ Agent 会话 (${role.backend} / ${role.model}) 执行完成！\n会话 ID: \`${sessId}\`\n\n【Agent 执行产出】:\n${summary}`,
      });
      this.publish(run.id, "message", toFlowMessageDto(done));
    } catch (err) {
      const failed = this.updateMessage(savedMsg.id, {
        status: "failed",
        content: `❌ Agent 执行异常（会话 ID: \`${sessId}\`）: ${err instanceof Error ? err.message : String(err)}`,
      });
      this.publish(run.id, "message", toFlowMessageDto(failed));
    }
  }
}
