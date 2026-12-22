import { asc, desc, eq } from "drizzle-orm";
import { chatGroups, chatMessages, chats, type AppDb } from "../../db/index.ts";
import type { PiEngine, PiHistoryMessage } from "../../engines/pi/engine.ts";
import type { UnifiedEventBus } from "../events/bus.ts";
import type { ModelConfigService } from "../models/service.ts";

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
  usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  errorCode?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export class PureChatService {
  private runningChats = new Map<number, AbortController>();

  constructor(
    private appDb: AppDb,
    private modelConfig: ModelConfigService,
    private piEngine: PiEngine,
    private bus: UnifiedEventBus,
  ) {
    this.bus.registerSnapshotProvider("chat", (targetId) => {
      const chatId = Number(targetId);
      if (!Number.isInteger(chatId) || chatId <= 0) return undefined;
      return this.getSnapshot(chatId);
    });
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
      usage,
      errorCode: r.errorCode || undefined,
      error: r.error || undefined,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  // ---- Chat Groups ----

  listGroups(): ChatGroupDto[] {
    return this.appDb.db.select().from(chatGroups).orderBy(asc(chatGroups.id)).all().map((r) => this.toGroupDto(r));
  }

  createGroup(input: Partial<ChatGroupDto> & { name: string }): ChatGroupDto {
    const now = new Date().toISOString();
    const row = this.appDb.db
      .insert(chatGroups)
      .values({
        name: input.name.trim(),
        defaultModelId: input.defaultModelId ?? null,
        promptId: input.promptId ?? null,
        systemPrompt: input.systemPrompt ?? "",
        icon: input.icon ?? "",
        showInFloat: Boolean(input.showInFloat),
        enablePlatformTools: Boolean(input.enablePlatformTools),
        maxToolSteps: input.maxToolSteps ?? 12,
        enableMcp: Boolean(input.enableMcp),
        enabledMcpServersJson: JSON.stringify(input.enabledMcpServers ?? []),
        systemKey: "",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return this.toGroupDto(row);
  }

  updateGroup(id: number, input: Partial<ChatGroupDto>): ChatGroupDto | null {
    const existing = this.appDb.db.select().from(chatGroups).where(eq(chatGroups.id, id)).get();
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(chatGroups)
      .set({
        name: input.name !== undefined ? input.name.trim() : existing.name,
        defaultModelId: input.defaultModelId !== undefined ? input.defaultModelId : existing.defaultModelId,
        promptId: input.promptId !== undefined ? input.promptId : existing.promptId,
        systemPrompt: input.systemPrompt !== undefined ? input.systemPrompt : existing.systemPrompt,
        icon: input.icon !== undefined ? input.icon : existing.icon,
        showInFloat: input.showInFloat !== undefined ? input.showInFloat : existing.showInFloat,
        enablePlatformTools:
          input.enablePlatformTools !== undefined ? input.enablePlatformTools : existing.enablePlatformTools,
        maxToolSteps: input.maxToolSteps !== undefined ? input.maxToolSteps : existing.maxToolSteps,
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
    return this.toGroupDto(updated);
  }

  deleteGroup(id: number): boolean {
    const res = this.appDb.db.delete(chatGroups).where(eq(chatGroups.id, id)).returning().all();
    return res.length > 0;
  }

  resetGroupPrompt(id: number): ChatGroupDto | null {
    return this.updateGroup(id, { systemPrompt: "" });
  }

  // ---- Chats ----

  listChats(opts?: { limit?: number; offset?: number; groupId?: number }) {
    let rows = this.appDb.db.select().from(chats).orderBy(desc(chats.updatedAt)).all();
    if (opts?.groupId !== undefined && opts.groupId > 0) {
      rows = rows.filter((r) => r.groupId === opts.groupId);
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

  createChat(input: { groupId?: number; modelId: number; text: string; images?: unknown[] }): ChatDto {
    const now = new Date().toISOString();
    const resolved = this.modelConfig.resolveModel(input.modelId);
    const title = input.text.trim().slice(0, 48) || "新对话";
    const row = this.appDb.db
      .insert(chats)
      .values({
        groupId: input.groupId ?? null,
        title,
        modelId: resolved?.numericId ?? input.modelId ?? 0,
        modelName: resolved?.modelName ?? "",
        source: "",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    this.sendMessage(row.id, {
      modelId: row.modelId,
      text: input.text,
      images: input.images,
    });

    return this.getChat(row.id) ?? this.toChatDto(row);
  }

  updateChat(id: number, input: { groupId?: number; title?: string; modelId?: number }): ChatDto | null {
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
    input: { modelId?: number; text: string; images?: unknown[] },
  ): ChatDto | null {
    const chatRow = this.appDb.db.select().from(chats).where(eq(chats.id, chatId)).get();
    if (!chatRow) return null;

    this.stopChat(chatId);

    const effectiveModelId = input.modelId || chatRow.modelId;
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

    const userMsg = this.appDb.db
      .insert(chatMessages)
      .values({
        chatId,
        role: "user",
        text: input.text,
        imagesJson: JSON.stringify(input.images ?? []),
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

    void this.runAssistantTurn(
      chatId,
      assistantMsg.id,
      resolved?.numericId ?? effectiveModelId,
      input.text,
      systemPrompt,
      history,
      abort.signal,
    );

    return this.getChat(chatId);
  }

  private async runAssistantTurn(
    chatId: number,
    assistantMsgId: number,
    modelId: number,
    prompt: string,
    systemPrompt: string,
    history: PiHistoryMessage[],
    signal: AbortSignal,
  ): Promise<void> {
    let outcome: "completed" | "cancelled" | "failed" = "completed";
    try {
      const res = await this.piEngine.runTurn({
        mode: "pi-chat",
        sessionId: `chat_${chatId}`,
        prompt,
        modelSelector: modelId || undefined,
        systemPrompt: systemPrompt || undefined,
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
          status: "complete",
          usageJson: res.usage ? JSON.stringify(res.usage) : "",
          updatedAt: now,
        })
        .where(eq(chatMessages.id, assistantMsgId))
        .returning()
        .get();

      this.emitChatEvent(chatId, "message_update", {
        chatId,
        timestamp: now,
        type: "message_update",
        message: this.toMessageDto(updated),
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

      this.emitChatEvent(chatId, "message_update", {
        chatId,
        timestamp: now,
        type: "message_update",
        message: this.toMessageDto(updated),
      });
    } finally {
      this.runningChats.delete(chatId);
      const now = new Date().toISOString();
      this.appDb.db.update(chats).set({ updatedAt: now }).where(eq(chats.id, chatId)).run();
      this.emitChatEvent(chatId, "turn", {
        chatId,
        timestamp: now,
        type: "turn",
        turn: { phase: "ended", outcome },
      });
    }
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
