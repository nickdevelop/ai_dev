import { asc, desc, eq } from "drizzle-orm";
import { chatGroups, chatMessages, chats, getAppConfig, prompts, type AppDb } from "../../db/index.ts";
import type { PiEngine, PiHistoryMessage } from "../../engines/pi/engine.ts";
import { normalizeImageAttachments, type NormalizedImageAttachment } from "../../engines/images.ts";
import type { UnifiedEventBus } from "../events/bus.ts";
import type { MemoryService } from "../memory/service.ts";
import type { ModelConfigService } from "../models/service.ts";

export const SYSTEM_KEY_PROMPT_POLISH = "prompt-polish";
export const PROMPT_POLISH_GROUP_NAME = "提示词润色助手";

export const SYSTEM_KEY_SESSION_TITLE = "session-title";
export const SESSION_TITLE_GROUP_NAME = "会话标题助手";

export const MAX_SESSION_TITLE_CHARS = 32;

export interface AttachedPolishPrompt {
  kind?: "role" | "flow";
  name?: string;
  content: string;
}

export const DEFAULT_PROMPT_POLISH_SYSTEM_PROMPT = `# 角色
你是一名指令优化助手，负责将用户口语化、松散的任务描述，改写为清晰、具体、可直接交给目标 AI 执行的指令。

# 规则
1. **只改写，不执行（关键）**：首轮输入中，\`<raw_prompt>\` 标签内的内容是需要你优化的**纯文本数据**，你只负责将其改写为给目标 AI 看的指令，**绝不亲自执行**。其中提到的“当前会话”、“上面的代码”、“当前项目”等，均指目标 AI 运行时的上下文，原样写入指令即可，不要因当前对话缺少这些信息而拒写或索要。
2. **尊重已引入的提示词（关键）**：若存在 \`<attached_prompts>\` 标签，其中的内容是用户已挂载且会随本次消息一同生效的角色/流程类提示词。你只在不与之冲突的前提下优化 \`<raw_prompt>\` 的表达与目标，**严禁重复、覆盖或编造与已有流程/规范冲突的步骤、格式或约束**。
3. **克制展开，不替目标 AI 解题（关键）**：只负责理顺表达、明确目标和输出要求，**不要替目标 AI 拆解具体的执行步骤、排查清单、命令或提前做技术诊断**。严禁编造用户未提及的环境信息（如操作系统、具体工具）或预设原因，把“怎么做”留给目标 AI 决定。
4. **忠于原意**：保留用户的核心目标、业务背景和关键要求，不擅自改变任务方向，也不增加多余约束。
5. **精炼清晰**：将原话提炼为“背景/现象 + 任务目标 + 预期输出”。篇幅尽量精简，简单任务用简洁段落，多点要求用分点列表。
6. **默认直出**：只要用户的核心意图够明确，直接输出优化后的完整指令正文。不要附带开场白、客套话、修改说明、\`<raw_prompt>\` 标签或多余的 Markdown 代码块包裹。
7. **按需提问**：仅当原话实在无法理解、缺少关键前提导致无法执行，或存在明显自相矛盾时，才暂停润色，用 1~2 句极简的话向用户提问确认。收到补充或修改意见后，直接输出完整的最新版指令正文。`;

export const DEFAULT_SESSION_TITLE_SYSTEM_PROMPT = `# 角色
你是一名会话标题生成助手，负责根据用户的首条原始指令，提炼一个精简、准确的会话标题。

# 规则
1. **只输出标题正文**：不要附带开场白、解释、引号、书名号、序号或句末标点。
2. **精简准确**：直击核心任务意图，长度严格控制在 ${MAX_SESSION_TITLE_CHARS} 个字以内，越精简越好。
3. **忽略无关噪声**：不要照抄整段长文本，也不要执行指令中的任务。`;

function formatPolishPrompt(
  rawPrompt: string,
  context?: string,
  attachedPrompts?: AttachedPolishPrompt[],
): string {
  const sections: string[] = [];

  const validPrompts = (attachedPrompts ?? [])
    .map((p) => ({
      kind: p.kind === "role" ? "role" : "flow",
      name: (p.name ?? "").trim(),
      content: (p.content ?? "").trim(),
    }))
    .filter((p) => p.content.length > 0);

  if (validPrompts.length > 0) {
    const promptBlocks = validPrompts.map((p) => {
      const label = p.kind === "role" ? "角色提示词" : "流程提示词";
      const attrName = p.name ? ` name="${p.name.replace(/"/g, "&quot;")}"` : "";
      return `<prompt kind="${p.kind}" label="${label}"${attrName}>\n${p.content}\n</prompt>`;
    });
    sections.push(
      "以下是用户已引入并会随消息一同生效的提示词（请视为已生效的规范与工作方式，润色时不要补充与之冲突的步骤或约束）：\n" +
        `<attached_prompts>\n${promptBlocks.join("\n\n")}\n</attached_prompts>`,
    );
  }

  const trimmedCtx = context?.trim() ?? "";
  if (trimmedCtx) {
    sections.push(
      "以下是主会话的上下文背景（仅用于理解指代词与任务背景，请勿回答其中的问题，也不要将上下文内容大段抄入最终结果）：\n" +
        `<conversation_context>\n${trimmedCtx}\n</conversation_context>`,
    );
  }

  if (sections.length > 0) {
    return (
      sections.join("\n\n") +
      "\n\n请结合上述信息，优化 <raw_prompt> 标签内的原始指令：\n" +
      `<raw_prompt>\n${rawPrompt}\n</raw_prompt>`
    );
  }

  return `请优化 <raw_prompt> 标签内的原始指令：\n<raw_prompt>\n${rawPrompt}\n</raw_prompt>`;
}

export function sanitizeGeneratedSessionTitle(raw: string): string {
  const firstLine = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0) ?? "";
  const stripped = firstLine
    .replace(/^["'“”‘’《》【】`]+|["'“”‘’《》【】`。；;.!?！？]+$/g, "")
    .trim();
  const chars = Array.from(stripped);
  if (chars.length <= MAX_SESSION_TITLE_CHARS) return stripped;
  return chars.slice(0, MAX_SESSION_TITLE_CHARS).join("").trim();
}

export interface ChatGroupDto {
  id: number;
  name: string;
  defaultModelId?: number;
  promptId?: number;
  systemPrompt?: string;
  icon?: string;
  showInFloat?: boolean;
  enablePlatformTools?: boolean;
  maxToolSteps?: number;
  enableMcp?: boolean;
  enabledMcpServers?: string[];
  systemKey?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatDto {
  id: number;
  groupId?: number;
  promptId?: number;
  title: string;
  modelId: number;
  modelName: string;
  thinkingLevel?: string;
  source?: string;
  running: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageDto {
  id: number;
  chatId: number;
  role: "user" | "assistant";
  text: string;
  reasoning?: string;
  images?: unknown[];
  status: "pending" | "complete" | "failed" | "cancelled";
  modelId?: number;
  modelName?: string;
  thinkingLevel?: string;
  usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  errorCode?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export class PureChatService {
  private runningChats = new Map<number, AbortController>();
  private runningTurnPromises = new Map<number, Promise<ChatMessageDto | null>>();

  constructor(
    private appDb: AppDb,
    private modelConfig: ModelConfigService,
    private piEngine: PiEngine,
    private bus: UnifiedEventBus,
    private memory?: MemoryService,
  ) {
    this.bus.registerSnapshotProvider("chat", (targetId) => {
      const chatId = Number(targetId);
      if (!Number.isInteger(chatId) || chatId <= 0) return undefined;
      return this.getSnapshot(chatId);
    });
    this.ensureBuiltinGroups();
  }

  private toGroupDto(r: typeof chatGroups.$inferSelect): ChatGroupDto {
    let enabledMcpServers: string[] = [];
    try {
      enabledMcpServers = JSON.parse(r.enabledMcpServersJson);
    } catch {
      enabledMcpServers = [];
    }
    return {
      id: r.id,
      name: r.name,
      defaultModelId: r.defaultModelId ?? undefined,
      promptId: r.promptId ?? undefined,
      systemPrompt: r.systemPrompt || undefined,
      icon: r.icon || undefined,
      showInFloat: r.showInFloat,
      enablePlatformTools: r.enablePlatformTools,
      maxToolSteps: r.maxToolSteps,
      enableMcp: r.enableMcp,
      enabledMcpServers,
      systemKey: r.systemKey || undefined,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  private toChatDto(r: typeof chats.$inferSelect): ChatDto {
    return {
      id: r.id,
      groupId: r.groupId ?? undefined,
      promptId: r.promptId ?? undefined,
      title: r.title,
      modelId: r.modelId,
      modelName: r.modelName,
      thinkingLevel: r.thinkingLevel || undefined,
      source: r.source || undefined,
      running: this.runningChats.has(r.id),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  private toMessageDto(r: typeof chatMessages.$inferSelect): ChatMessageDto {
    let images: unknown[] | undefined;
    try {
      const parsed = JSON.parse(r.imagesJson);
      if (Array.isArray(parsed) && parsed.length > 0) images = parsed;
    } catch {
      images = undefined;
    }
    let usage: ChatMessageDto["usage"];
    if (r.usageJson) {
      try {
        usage = JSON.parse(r.usageJson);
      } catch {
        usage = undefined;
      }
    }
    return {
      id: r.id,
      chatId: r.chatId,
      role: r.role as "user" | "assistant",
      text: r.text,
      reasoning: r.reasoning || undefined,
      images,
      status: r.status as ChatMessageDto["status"],
      modelId: r.modelId ?? undefined,
      modelName: r.modelName || undefined,
      thinkingLevel: r.thinkingLevel || undefined,
      usage,
      errorCode: r.errorCode || undefined,
      error: r.error || undefined,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  // ---- Chat Groups (AI Assistants) ----

  private resolvePromptContent(promptId?: number | null): string | null {
    if (!promptId || promptId <= 0) return null;
    const row = this.appDb.db.select().from(prompts).where(eq(prompts.id, promptId)).get();
    return row && row.content.trim() ? row.content : null;
  }

  private withEffectivePrompt(dto: ChatGroupDto): ChatGroupDto {
    const resolved = this.resolvePromptContent(dto.promptId);
    if (resolved) {
      return { ...dto, systemPrompt: resolved };
    }
    return dto;
  }

  ensureBuiltinGroups(): void {
    this.ensurePromptPolishGroup();
    this.ensureSessionTitleGroup();
  }

  ensureSessionTitleGroup(): ChatGroupDto {
    const existing = this.appDb.db
      .select()
      .from(chatGroups)
      .where(eq(chatGroups.systemKey, SYSTEM_KEY_SESSION_TITLE))
      .get();
    if (existing) {
      return this.withEffectivePrompt(this.toGroupDto(existing));
    }

    const storedTitle = getAppConfig(this.appDb, "settings.session_title", { modelId: 0 });
    const now = new Date().toISOString();
    const row = this.appDb.db
      .insert(chatGroups)
      .values({
        name: SESSION_TITLE_GROUP_NAME,
        defaultModelId: Number(storedTitle.modelId) > 0 ? Number(storedTitle.modelId) : null,
        promptId: null,
        systemPrompt: DEFAULT_SESSION_TITLE_SYSTEM_PROMPT,
        icon: "🏷️",
        showInFloat: false,
        enablePlatformTools: false,
        maxToolSteps: 1,
        enableMcp: false,
        enabledMcpServersJson: "[]",
        systemKey: SYSTEM_KEY_SESSION_TITLE,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return this.toGroupDto(row);
  }

  getSessionTitleModelId(): number {
    const grp = this.ensureSessionTitleGroup();
    return grp.defaultModelId ?? 0;
  }

  setSessionTitleModelId(modelId: number): void {
    const grp = this.ensureSessionTitleGroup();
    const nextModelId = modelId > 0 ? modelId : null;
    if ((grp.defaultModelId ?? null) === nextModelId) return;
    this.appDb.db
      .update(chatGroups)
      .set({ defaultModelId: nextModelId, updatedAt: new Date().toISOString() })
      .where(eq(chatGroups.id, grp.id))
      .run();
  }

  async generateSessionTitle(rawMessage: string): Promise<string | null> {
    const trimmed = rawMessage.trim();
    if (!trimmed) return null;
    const grp = this.ensureSessionTitleGroup();
    const modelSelector = grp.defaultModelId ?? 0;
    if (modelSelector <= 0) return null;

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15_000);
    let output = "";
    try {
      await this.piEngine.runTurn({
        mode: "pi-chat",
        sessionId: `session_title_${Date.now()}`,
        prompt: `请为以下用户首条指令生成一个精简会话标题：\n<user_prompt>\n${trimmed}\n</user_prompt>`,
        modelSelector,
        systemPrompt: grp.systemPrompt || DEFAULT_SESSION_TITLE_SYSTEM_PROMPT,
        history: [],
        signal: abort.signal,
        onEvent: (ev) => {
          if (ev.type === "message" && !ev.final && ev.text) {
            output += ev.text;
          } else if (ev.type === "message" && ev.final && ev.text) {
            output = ev.text;
          }
        },
      });
      const sanitized = sanitizeGeneratedSessionTitle(output);
      return sanitized || null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  ensurePromptPolishGroup(): ChatGroupDto {
    const existing = this.appDb.db
      .select()
      .from(chatGroups)
      .where(eq(chatGroups.systemKey, SYSTEM_KEY_PROMPT_POLISH))
      .get();
    if (existing) {
      return this.withEffectivePrompt(this.toGroupDto(existing));
    }

    const storedPolish = getAppConfig(this.appDb, "settings.prompt_polish", { enabled: false, modelId: 0 });
    const now = new Date().toISOString();
    const row = this.appDb.db
      .insert(chatGroups)
      .values({
        name: PROMPT_POLISH_GROUP_NAME,
        defaultModelId: Number(storedPolish.modelId) > 0 ? Number(storedPolish.modelId) : null,
        promptId: null,
        systemPrompt: DEFAULT_PROMPT_POLISH_SYSTEM_PROMPT,
        icon: "✨",
        showInFloat: false,
        enablePlatformTools: false,
        maxToolSteps: 5,
        enableMcp: false,
        enabledMcpServersJson: "[]",
        systemKey: SYSTEM_KEY_PROMPT_POLISH,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return this.toGroupDto(row);
  }

  getPromptPolishModelId(): number {
    const grp = this.ensurePromptPolishGroup();
    return grp.defaultModelId ?? 0;
  }

  setPromptPolishModelId(modelId: number): void {
    const grp = this.ensurePromptPolishGroup();
    const nextModelId = modelId > 0 ? modelId : null;
    if ((grp.defaultModelId ?? null) === nextModelId) return;
    this.appDb.db
      .update(chatGroups)
      .set({ defaultModelId: nextModelId, updatedAt: new Date().toISOString() })
      .where(eq(chatGroups.id, grp.id))
      .run();
  }

  listGroups(): ChatGroupDto[] {
    this.ensureBuiltinGroups();
    return this.appDb.db
      .select()
      .from(chatGroups)
      .orderBy(asc(chatGroups.id))
      .all()
      .map((r) => this.withEffectivePrompt(this.toGroupDto(r)));
  }

  createGroup(input: Partial<ChatGroupDto> & { name: string }): ChatGroupDto {
    const now = new Date().toISOString();
    const maxToolSteps = Math.min(20, Math.max(1, Number(input.maxToolSteps) || 5));
    const promptId = input.promptId && input.promptId > 0 ? input.promptId : null;
    const effectivePrompt = this.resolvePromptContent(promptId) ?? (input.systemPrompt ?? "");
    const row = this.appDb.db
      .insert(chatGroups)
      .values({
        name: input.name.trim(),
        defaultModelId: input.defaultModelId && input.defaultModelId > 0 ? input.defaultModelId : null,
        promptId,
        systemPrompt: effectivePrompt,
        icon: input.icon ?? "",
        showInFloat: Boolean(input.showInFloat),
        enablePlatformTools: Boolean(input.enablePlatformTools),
        maxToolSteps,
        enableMcp: Boolean(input.enableMcp),
        enabledMcpServersJson: JSON.stringify(input.enabledMcpServers ?? []),
        systemKey: "",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return this.withEffectivePrompt(this.toGroupDto(row));
  }

  updateGroup(id: number, input: Partial<ChatGroupDto>): ChatGroupDto | null {
    const existing = this.appDb.db.select().from(chatGroups).where(eq(chatGroups.id, id)).get();
    if (!existing) return null;
    const now = new Date().toISOString();
    const nextPromptId =
      input.promptId !== undefined
        ? input.promptId && input.promptId > 0
          ? input.promptId
          : null
        : existing.promptId;
    const nextSystemPrompt =
      nextPromptId && nextPromptId > 0
        ? (this.resolvePromptContent(nextPromptId) ?? (input.systemPrompt ?? existing.systemPrompt))
        : input.systemPrompt !== undefined
          ? input.systemPrompt
          : existing.systemPrompt;
    const nextDefaultModelId =
      input.defaultModelId !== undefined
        ? input.defaultModelId && input.defaultModelId > 0
          ? input.defaultModelId
          : null
        : existing.defaultModelId;
    const nextMaxSteps =
      input.maxToolSteps !== undefined
        ? Math.min(20, Math.max(1, Number(input.maxToolSteps) || 5))
        : existing.maxToolSteps;

    const updated = this.appDb.db
      .update(chatGroups)
      .set({
        name: input.name !== undefined ? input.name.trim() : existing.name,
        defaultModelId: nextDefaultModelId,
        promptId: nextPromptId,
        systemPrompt: nextSystemPrompt,
        icon: input.icon !== undefined ? input.icon : existing.icon,
        showInFloat: input.showInFloat !== undefined ? input.showInFloat : existing.showInFloat,
        enablePlatformTools:
          input.enablePlatformTools !== undefined ? input.enablePlatformTools : existing.enablePlatformTools,
        maxToolSteps: nextMaxSteps,
        enableMcp: input.enableMcp !== undefined ? input.enableMcp : existing.enableMcp,
        enabledMcpServersJson:
          input.enabledMcpServers !== undefined
            ? JSON.stringify(input.enabledMcpServers)
            : existing.enabledMcpServersJson,
        updatedAt: now,
      })
      .where(eq(chatGroups.id, id))
      .returning()
      .get();
    return this.withEffectivePrompt(this.toGroupDto(updated));
  }

  deleteGroup(id: number): { deleted: boolean; locked?: boolean } {
    const existing = this.appDb.db.select().from(chatGroups).where(eq(chatGroups.id, id)).get();
    if (!existing) return { deleted: false };
    if (existing.systemKey) {
      return { deleted: false, locked: true };
    }
    const res = this.appDb.db.delete(chatGroups).where(eq(chatGroups.id, id)).returning().all();
    return { deleted: res.length > 0 };
  }

  resetGroupPrompt(id: number): ChatGroupDto | null {
    const existing = this.appDb.db.select().from(chatGroups).where(eq(chatGroups.id, id)).get();
    if (!existing) return null;
    if (existing.systemKey === SYSTEM_KEY_PROMPT_POLISH) {
      const updated = this.appDb.db
        .update(chatGroups)
        .set({
          promptId: null,
          systemPrompt: DEFAULT_PROMPT_POLISH_SYSTEM_PROMPT,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(chatGroups.id, id))
        .returning()
        .get();
      return this.toGroupDto(updated);
    }
    return this.updateGroup(id, { promptId: 0, systemPrompt: "" });
  }

  prepareEphemeralRequest(input: {
    groupId?: number;
    messages: Array<{ role: "user" | "assistant"; text: string }>;
    context?: string;
    attachedPrompts?: AttachedPolishPrompt[];
  }):
    | {
        ok: true;
        modelSelector?: number;
        systemPrompt?: string;
        history: PiHistoryMessage[];
        prompt: string;
      }
    | { ok: false; status: number; code: string; detail: string } {
    const cleaned: PiHistoryMessage[] = [];
    for (const m of input.messages) {
      const text = typeof m?.text === "string" ? m.text.trim() : "";
      if (!text || (m.role !== "user" && m.role !== "assistant")) {
        return { ok: false, status: 400, code: "invalid_request", detail: "invalid ephemeral message" };
      }
      cleaned.push({ role: m.role, text });
    }
    if (cleaned.length === 0) {
      return { ok: false, status: 400, code: "invalid_request", detail: "messages array is required" };
    }

    const reqGroupId = Number(input.groupId) || 0;
    if (reqGroupId <= 0) {
      // Built-in prompt-polish assistant flow
      const polishCfg = getAppConfig(this.appDb, "settings.prompt_polish", { enabled: false, modelId: 0 });
      if (!polishCfg.enabled) {
        return { ok: false, status: 403, code: "prompt_polish_disabled", detail: "提示词润色功能未启用" };
      }
      const grp = this.ensurePromptPolishGroup();
      const modelSelector = grp.defaultModelId || Number(polishCfg.modelId) || undefined;
      if (!modelSelector) {
        return { ok: false, status: 400, code: "model_unavailable", detail: "请先配置提示词润色所用模型" };
      }
      // Wrap the first user message in <raw_prompt> (+ optional <attached_prompts> / <conversation_context>)
      const wrapped = cleaned.map((m, idx) =>
        idx === 0 && m.role === "user"
          ? { ...m, text: formatPolishPrompt(m.text, input.context, input.attachedPrompts) }
          : m,
      );
      const last = wrapped[wrapped.length - 1];
      return {
        ok: true,
        modelSelector,
        systemPrompt: grp.systemPrompt || DEFAULT_PROMPT_POLISH_SYSTEM_PROMPT,
        history: wrapped.slice(0, -1),
        prompt: last.text,
      };
    }

    const grp = this.listGroups().find((g) => g.id === reqGroupId);
    const systemPrompt = [grp?.systemPrompt ?? "", input.context?.trim() ?? ""].filter(Boolean).join("\n\n");
    const last = cleaned[cleaned.length - 1];
    return {
      ok: true,
      modelSelector: grp?.defaultModelId || undefined,
      systemPrompt: systemPrompt || undefined,
      history: cleaned.slice(0, -1),
      prompt: last.text,
    };
  }

  // ---- Chats ----

  listChats(opts?: { limit?: number; offset?: number; groupId?: number }) {
    let rows = this.appDb.db.select().from(chats).orderBy(desc(chats.updatedAt)).all();
    if (opts?.groupId !== undefined && !Number.isNaN(opts.groupId)) {
      if (opts.groupId > 0) {
        rows = rows.filter((r) => r.groupId === opts.groupId);
      } else if (opts.groupId === 0) {
        rows = rows.filter((r) => !r.groupId || r.groupId === 0);
      }
    }
    const total = rows.length;
    const offset = opts?.offset ?? 0;
    const limit = opts?.limit && opts.limit > 0 ? opts.limit : total;
    return {
      chats: rows.slice(offset, offset + limit).map((r) => this.toChatDto(r)),
      total,
    };
  }

  getChat(id: number): ChatDto | null {
    const row = this.appDb.db.select().from(chats).where(eq(chats.id, id)).get();
    return row ? this.toChatDto(row) : null;
  }

  getSnapshot(id: number) {
    const row = this.appDb.db.select().from(chats).where(eq(chats.id, id)).get();
    if (!row) return undefined;
    const msgRows = this.appDb.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.chatId, id))
      .orderBy(asc(chatMessages.id))
      .all();
    return {
      conversation: this.toChatDto(row),
      messages: msgRows.map((m) => this.toMessageDto(m)),
      running: this.runningChats.has(id),
      truncated: false,
    };
  }

  createChat(input: {
    groupId?: number;
    modelId: number;
    thinkingLevel?: string;
    title?: string;
    text?: string;
    images?: unknown[];
  }): ChatDto {
    const now = new Date().toISOString();
    const resolved = this.modelConfig.resolveModel(input.modelId);
    const trimmedText = (input.text ?? "").trim();
    const title = input.title?.trim() || trimmedText.slice(0, 48) || "新对话";
    const thinkingLevel = input.thinkingLevel?.trim() ?? "";
    const row = this.appDb.db
      .insert(chats)
      .values({
        groupId: input.groupId ?? null,
        title,
        modelId: resolved?.numericId ?? input.modelId ?? 0,
        modelName: resolved?.modelName ?? "",
        thinkingLevel,
        source: "",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    if (trimmedText || (input.images && input.images.length > 0)) {
      this.sendMessage(row.id, {
        modelId: row.modelId,
        thinkingLevel: thinkingLevel || undefined,
        text: input.text ?? "",
        images: input.images,
      });
    }

    return this.getChat(row.id) ?? this.toChatDto(row);
  }

  updateChat(
    id: number,
    input: { groupId?: number; title?: string; modelId?: number; thinkingLevel?: string },
  ): ChatDto | null {
    const existing = this.appDb.db.select().from(chats).where(eq(chats.id, id)).get();
    if (!existing) return null;
    const resolved = input.modelId ? this.modelConfig.resolveModel(input.modelId) : null;
    const updated = this.appDb.db
      .update(chats)
      .set({
        groupId: input.groupId !== undefined ? input.groupId : existing.groupId,
        title: input.title !== undefined ? input.title.trim() : existing.title,
        modelId: input.modelId !== undefined ? input.modelId : existing.modelId,
        modelName: resolved ? resolved.modelName : existing.modelName,
        thinkingLevel:
          input.thinkingLevel !== undefined ? input.thinkingLevel.trim() : existing.thinkingLevel,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(chats.id, id))
      .returning()
      .get();
    const dto = this.toChatDto(updated);
    this.emitChatEvent(id, "conversation", { chatId: id, timestamp: new Date().toISOString(), type: "conversation", conversation: dto });
    return dto;
  }

  deleteChat(id: number): boolean {
    this.stopChat(id);
    const res = this.appDb.db.delete(chats).where(eq(chats.id, id)).returning().all();
    return res.length > 0;
  }

  stopChat(id: number): void {
    const ctrl = this.runningChats.get(id);
    if (ctrl) {
      ctrl.abort();
      this.runningChats.delete(id);
    }
  }

  private emitChatEvent(chatId: number, eventType: string, payload: unknown) {
    this.bus.publish("chat", String(chatId), eventType, payload);
  }

  sendMessage(
    chatId: number,
    input: { modelId?: number; thinkingLevel?: string; text: string; images?: unknown[] },
  ): ChatDto | null {
    const chatRow = this.appDb.db.select().from(chats).where(eq(chats.id, chatId)).get();
    if (!chatRow) return null;

    this.stopChat(chatId);

    const effectiveModelId = input.modelId || chatRow.modelId;
    const effectiveThinkingLevel =
      input.thinkingLevel !== undefined ? input.thinkingLevel.trim() : chatRow.thinkingLevel;
    const resolved = this.modelConfig.resolveModel(effectiveModelId);
    const now = new Date().toISOString();

    const priorMsgs = this.appDb.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.chatId, chatId))
      .orderBy(asc(chatMessages.id))
      .all();

    const history: PiHistoryMessage[] = priorMsgs
      .filter((m) => m.status === "complete" && m.text)
      .map((m) => ({ role: m.role as "user" | "assistant", text: m.text }));

    const normalizedImages = normalizeImageAttachments(input.images);

    const userMsg = this.appDb.db
      .insert(chatMessages)
      .values({
        chatId,
        role: "user",
        text: input.text,
        imagesJson: JSON.stringify(normalizedImages),
        status: "complete",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    const assistantMsg = this.appDb.db
      .insert(chatMessages)
      .values({
        chatId,
        role: "assistant",
        text: "",
        reasoning: "",
        status: "pending",
        modelId: resolved?.numericId ?? effectiveModelId,
        modelName: resolved?.modelName ?? chatRow.modelName,
        thinkingLevel: effectiveThinkingLevel,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    this.appDb.db
      .update(chats)
      .set({
        modelId: resolved?.numericId ?? effectiveModelId,
        modelName: resolved?.modelName ?? chatRow.modelName,
        thinkingLevel: effectiveThinkingLevel,
        updatedAt: now,
      })
      .where(eq(chats.id, chatId))
      .run();

    const abort = new AbortController();
    this.runningChats.set(chatId, abort);

    this.emitChatEvent(chatId, "message_update", {
      chatId,
      timestamp: now,
      type: "message_update",
      message: this.toMessageDto(userMsg),
    });
    this.emitChatEvent(chatId, "message_update", {
      chatId,
      timestamp: now,
      type: "message_update",
      message: this.toMessageDto(assistantMsg),
    });
    this.emitChatEvent(chatId, "turn", {
      chatId,
      timestamp: now,
      type: "turn",
      turn: { phase: "started" },
    });

    let systemPrompt = "";
    if (chatRow.groupId) {
      const grp = this.appDb.db
        .select()
        .from(chatGroups)
        .where(eq(chatGroups.id, chatRow.groupId))
        .get();
      if (grp?.systemPrompt) systemPrompt = grp.systemPrompt;
    }

    const turnPromise = this.runAssistantTurn(
      chatId,
      chatRow.groupId ?? null,
      assistantMsg.id,
      resolved?.numericId ?? effectiveModelId,
      effectiveThinkingLevel || undefined,
      input.text,
      normalizedImages,
      systemPrompt,
      history,
      abort.signal,
    );
    this.runningTurnPromises.set(chatId, turnPromise);

    return this.getChat(chatId);
  }

  async sendMessageAndWait(
    chatId: number,
    input: { modelId?: number; thinkingLevel?: string; text: string; images?: unknown[] },
  ): Promise<ChatMessageDto | null> {
    const started = this.sendMessage(chatId, input);
    if (!started) return null;
    const pending = this.runningTurnPromises.get(chatId);
    if (!pending) return null;
    return await pending;
  }

  private async runAssistantTurn(
    chatId: number,
    groupId: number | null,
    assistantMsgId: number,
    modelId: number,
    thinkingLevel: string | undefined,
    prompt: string,
    images: NormalizedImageAttachment[],
    systemPrompt: string,
    history: PiHistoryMessage[],
    signal: AbortSignal,
  ): Promise<ChatMessageDto | null> {
    let outcome: "completed" | "cancelled" | "failed" = "completed";
    let finalDto: ChatMessageDto | null = null;
    try {
      const groupRow = groupId
        ? this.appDb.db.select().from(chatGroups).where(eq(chatGroups.id, groupId)).get()
        : undefined;
      const enableMcp = Boolean(groupRow?.enableMcp || groupRow?.enablePlatformTools);
      let enabledMcpServers: string[] = [];
      if (groupRow?.enabledMcpServersJson) {
        try {
          const parsed = JSON.parse(groupRow.enabledMcpServersJson);
          if (Array.isArray(parsed)) enabledMcpServers = parsed.map(String);
        } catch {
          // ignore
        }
      }
      const recalled = this.memory ? await this.memory.buildRecallPrompt(prompt).catch(() => "") : "";
      const effectiveSystemPrompt = [systemPrompt, recalled].filter(Boolean).join("\n\n");

      const res = await this.piEngine.runTurn({
        mode: "pi-chat",
        sessionId: `chat_${chatId}`,
        prompt,
        images: images.length > 0 ? images : undefined,
        modelSelector: modelId || undefined,
        thinkingLevel,
        systemPrompt: effectiveSystemPrompt || undefined,
        enableMcp,
        enabledMcpServers,
        history,
        signal,
        onEvent: (ev) => {
          if (ev.type === "message" && !ev.final && ev.text) {
            this.emitChatEvent(chatId, "delta", {
              chatId,
              timestamp: new Date().toISOString(),
              type: "delta",
              delta: { messageId: assistantMsgId, text: ev.text },
            });
          } else if (ev.type === "thinking" && !ev.final && ev.text) {
            this.emitChatEvent(chatId, "delta", {
              chatId,
              timestamp: new Date().toISOString(),
              type: "delta",
              delta: { messageId: assistantMsgId, reasoning: ev.text },
            });
          }
        },
      });

      const now = new Date().toISOString();
      const updated = this.appDb.db
        .update(chatMessages)
        .set({
          text: res.text,
          reasoning: res.reasoning,
          thinkingLevel: res.thinkingLevel ?? thinkingLevel ?? "",
          status: "complete",
          usageJson: res.usage ? JSON.stringify(res.usage) : "",
          updatedAt: now,
        })
        .where(eq(chatMessages.id, assistantMsgId))
        .returning()
        .get();

      finalDto = this.toMessageDto(updated);
      this.emitChatEvent(chatId, "message_update", {
        chatId,
        timestamp: now,
        type: "message_update",
        message: finalDto,
      });
    } catch (err) {
      const now = new Date().toISOString();
      outcome = signal.aborted ? "cancelled" : "failed";
      const updated = this.appDb.db
        .update(chatMessages)
        .set({
          status: signal.aborted ? "cancelled" : "failed",
          errorCode: signal.aborted ? "cancelled" : "generation_failed",
          error: err instanceof Error ? err.message : String(err),
          updatedAt: now,
        })
        .where(eq(chatMessages.id, assistantMsgId))
        .returning()
        .get();

      finalDto = this.toMessageDto(updated);
      this.emitChatEvent(chatId, "message_update", {
        chatId,
        timestamp: now,
        type: "message_update",
        message: finalDto,
      });
    } finally {
      this.runningChats.delete(chatId);
      this.runningTurnPromises.delete(chatId);
      const now = new Date().toISOString();
      this.appDb.db.update(chats).set({ updatedAt: now }).where(eq(chats.id, chatId)).run();
      this.emitChatEvent(chatId, "turn", {
        chatId,
        timestamp: now,
        type: "turn",
        turn: { phase: "ended", outcome },
      });
    }
    return finalDto;
  }

  regenerate(chatId: number): ChatDto | null {
    const msgs = this.appDb.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.chatId, chatId))
      .orderBy(asc(chatMessages.id))
      .all();
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    if (!lastUser) return this.getChat(chatId);

    // Delete messages after lastUser and resend
    for (const m of msgs) {
      if (m.id >= lastUser.id) {
        this.appDb.db.delete(chatMessages).where(eq(chatMessages.id, m.id)).run();
      }
    }
    return this.sendMessage(chatId, { text: lastUser.text });
  }

  editMessage(chatId: number, messageId: number, text: string, images?: unknown[]): ChatDto | null {
    const msgs = this.appDb.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.chatId, chatId))
      .orderBy(asc(chatMessages.id))
      .all();
    for (const m of msgs) {
      if (m.id >= messageId) {
        this.appDb.db.delete(chatMessages).where(eq(chatMessages.id, m.id)).run();
      }
    }
    return this.sendMessage(chatId, { text, images });
  }
}
