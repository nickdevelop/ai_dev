import { eq } from "drizzle-orm";
import { botChannels, type AppDb } from "../../db/index.ts";
import type { SecretCipher } from "../../infra/crypto.ts";
import type { PureChatService } from "../chat/service.ts";
import type { UnifiedEventBus } from "../events/bus.ts";
import type { CodingSessionService } from "../sessions/service.ts";
import {
  WechatChannelAdapter,
  type ChannelAdapter,
  type ChannelDescriptor,
  type ChannelRuntimeHandle,
  type InboundMessage,
} from "./wechat-adapter.ts";

export interface BotChannelDto {
  id: number;
  name: string;
  channelType: string;
  enabled: boolean;
  status: string;
  lastError?: string;
  hasCredentials: boolean;
  accountId?: string;
  targetMode: "assistant" | "agent";
  modelId: number;
  promptId: number;
  systemPrompt?: string;
  defaultProjectId: number;
  worktreeId: number;
  defaultBackend?: string;
  agentModel?: string;
  chatGroupId: number;
  chatId: number;
  activeSessionId?: string;
  typingIndicator: boolean;
  autoNotify: boolean;
  maxReplyLength: number;
  enableMcp: boolean;
  enabledMcpServers: string[];
  lastConnectedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QrLoginState {
  channelId: number;
  status: string;
  qrCode?: string;
  qrUrl?: string;
  error?: string;
}

export class BotService {
  private adapters = new Map<string, ChannelAdapter>();
  private runtimes = new Map<number, ChannelRuntimeHandle>();
  private qrStates = new Map<number, QrLoginState>();
  private qrControllers = new Map<number, AbortController>();

  constructor(
    private readonly appDb: AppDb,
    private readonly cipher: SecretCipher,
    private readonly chats: PureChatService,
    private readonly sessions: CodingSessionService,
    private readonly bus: UnifiedEventBus,
  ) {
    const wechat = new WechatChannelAdapter();
    this.adapters.set(wechat.descriptor.type, wechat);
  }

  descriptors(): ChannelDescriptor[] {
    return Array.from(this.adapters.values()).map((a) => a.descriptor);
  }

  private toDto(row: typeof botChannels.$inferSelect): BotChannelDto {
    let enabledMcpServers: string[] = [];
    try {
      const parsed = JSON.parse(row.enabledMcpServersJson || "[]");
      if (Array.isArray(parsed)) enabledMcpServers = parsed.map(String);
    } catch {
      enabledMcpServers = [];
    }
    return {
      id: row.id,
      name: row.name,
      channelType: row.channelType,
      enabled: row.enabled,
      status: row.status,
      ...(row.lastError ? { lastError: row.lastError } : {}),
      hasCredentials: Boolean(row.credentialsEnc),
      ...(row.accountId ? { accountId: row.accountId } : {}),
      targetMode: row.targetMode === "agent" ? "agent" : "assistant",
      modelId: row.modelId,
      promptId: row.promptId,
      ...(row.systemPrompt ? { systemPrompt: row.systemPrompt } : {}),
      defaultProjectId: row.defaultProjectId,
      worktreeId: row.worktreeId,
      ...(row.defaultBackend ? { defaultBackend: row.defaultBackend } : {}),
      ...(row.agentModel ? { agentModel: row.agentModel } : {}),
      chatGroupId: row.chatGroupId,
      chatId: row.chatId,
      ...(row.activeSessionId ? { activeSessionId: row.activeSessionId } : {}),
      typingIndicator: row.typingIndicator,
      autoNotify: row.autoNotify,
      maxReplyLength: row.maxReplyLength,
      enableMcp: row.enableMcp,
      enabledMcpServers,
      ...(row.lastConnectedAt ? { lastConnectedAt: row.lastConnectedAt } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private broadcastStatus(dto: BotChannelDto): void {
    this.bus.publish("bot", String(dto.id), "channel_status", dto);
  }

  listChannels(): BotChannelDto[] {
    const rows = this.appDb.db.select().from(botChannels).all();
    rows.sort((a, b) => a.id - b.id);
    return rows.map((r) => this.toDto(r));
  }

  getChannel(id: number): BotChannelDto | null {
    const row = this.appDb.db.select().from(botChannels).where(eq(botChannels.id, id)).get();
    return row ? this.toDto(row) : null;
  }

  createChannel(input: Record<string, unknown>): BotChannelDto {
    const name = String(input.name ?? "").trim();
    const channelType = String(input.channelType ?? "wechat").trim();
    if (!name) throw new Error("name_required");
    if (!this.adapters.has(channelType)) throw new Error("unknown_channel_type");

    const now = new Date().toISOString();
    const inserted = this.appDb.db
      .insert(botChannels)
      .values({
        name,
        channelType,
        enabled: false,
        status: "unconfigured",
        lastError: "",
        credentialsEnc: "",
        accountId: "",
        targetMode: input.targetMode === "agent" ? "agent" : "assistant",
        modelId: Number(input.modelId) || 0,
        promptId: Number(input.promptId) || 0,
        systemPrompt: typeof input.systemPrompt === "string" ? input.systemPrompt : "",
        defaultProjectId: Number(input.defaultProjectId) || 0,
        worktreeId: Number(input.worktreeId) || 0,
        defaultBackend: typeof input.defaultBackend === "string" ? input.defaultBackend : "builtin",
        agentModel: typeof input.agentModel === "string" ? input.agentModel : "",
        chatGroupId: Number(input.chatGroupId) || 0,
        chatId: 0,
        activeSessionId: "",
        typingIndicator: input.typingIndicator !== false,
        autoNotify: input.autoNotify !== false,
        maxReplyLength: Number(input.maxReplyLength) || 4000,
        enableMcp: Boolean(input.enableMcp),
        enabledMcpServersJson: JSON.stringify(
          Array.isArray(input.enabledMcpServers) ? input.enabledMcpServers.map(String) : [],
        ),
        lastConnectedAt: "",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    const dto = this.toDto(inserted);
    this.broadcastStatus(dto);
    return dto;
  }

  async updateChannel(id: number, input: Record<string, unknown>): Promise<BotChannelDto | null> {
    const existing = this.appDb.db.select().from(botChannels).where(eq(botChannels.id, id)).get();
    if (!existing) return null;

    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(botChannels)
      .set({
        name: input.name !== undefined ? String(input.name).trim() || existing.name : existing.name,
        enabled: input.enabled !== undefined ? Boolean(input.enabled) : existing.enabled,
        targetMode:
          input.targetMode !== undefined
            ? input.targetMode === "agent"
              ? "agent"
              : "assistant"
            : existing.targetMode,
        chatGroupId: input.chatGroupId !== undefined ? Number(input.chatGroupId) || 0 : existing.chatGroupId,
        modelId: input.modelId !== undefined ? Number(input.modelId) || 0 : existing.modelId,
        defaultProjectId:
          input.defaultProjectId !== undefined ? Number(input.defaultProjectId) || 0 : existing.defaultProjectId,
        worktreeId: input.worktreeId !== undefined ? Number(input.worktreeId) || 0 : existing.worktreeId,
        promptId: input.promptId !== undefined ? Number(input.promptId) || 0 : existing.promptId,
        systemPrompt:
          input.systemPrompt !== undefined ? String(input.systemPrompt) : existing.systemPrompt,
        agentModel: input.agentModel !== undefined ? String(input.agentModel) : existing.agentModel,
        typingIndicator:
          input.typingIndicator !== undefined ? Boolean(input.typingIndicator) : existing.typingIndicator,
        autoNotify: input.autoNotify !== undefined ? Boolean(input.autoNotify) : existing.autoNotify,
        maxReplyLength:
          input.maxReplyLength !== undefined ? Number(input.maxReplyLength) || 4000 : existing.maxReplyLength,
        enableMcp: input.enableMcp !== undefined ? Boolean(input.enableMcp) : existing.enableMcp,
        enabledMcpServersJson:
          input.enabledMcpServers !== undefined
            ? JSON.stringify(Array.isArray(input.enabledMcpServers) ? input.enabledMcpServers.map(String) : [])
            : existing.enabledMcpServersJson,
        updatedAt: now,
      })
      .where(eq(botChannels.id, id))
      .returning()
      .get();

    const dto = this.toDto(updated);
    this.broadcastStatus(dto);
    return dto;
  }

  async deleteChannel(id: number): Promise<boolean> {
    await this.stopChannel(id).catch(() => {});
    this.cancelQrLogin(id);
    const res = this.appDb.db.delete(botChannels).where(eq(botChannels.id, id)).returning().all();
    return res.length > 0;
  }

  resetChannelContext(id: number): BotChannelDto | null {
    const existing = this.appDb.db.select().from(botChannels).where(eq(botChannels.id, id)).get();
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(botChannels)
      .set({ chatId: 0, activeSessionId: "", updatedAt: now })
      .where(eq(botChannels.id, id))
      .returning()
      .get();
    const dto = this.toDto(updated);
    this.broadcastStatus(dto);
    return dto;
  }

  async startChannel(id: number): Promise<BotChannelDto> {
    const row = this.appDb.db.select().from(botChannels).where(eq(botChannels.id, id)).get();
    if (!row) throw new Error("not_found");
    if (!row.credentialsEnc) throw new Error("credentials_required");

    const adapter = this.adapters.get(row.channelType);
    if (!adapter) throw new Error("unknown_channel_type");

    await this.stopChannel(id).catch(() => {});

    const creds = JSON.parse(this.cipher.decrypt(row.credentialsEnc)) as Record<string, unknown>;
    try {
      const handle = await adapter.startListening(
        id,
        creds,
        async (msg) => this.handleInbound(id, msg),
        (status, error) => this.updateState(id, status, error ?? ""),
      );
      this.runtimes.set(id, handle);
      const now = new Date().toISOString();
      const updated = this.appDb.db
        .update(botChannels)
        .set({
          enabled: true,
          status: "connected",
          lastError: "",
          lastConnectedAt: now,
          updatedAt: now,
        })
        .where(eq(botChannels.id, id))
        .returning()
        .get();
      const dto = this.toDto(updated);
      this.broadcastStatus(dto);
      return dto;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateState(id, "error", msg);
      throw err;
    }
  }

  async stopChannel(id: number): Promise<BotChannelDto | null> {
    const handle = this.runtimes.get(id);
    if (handle) {
      this.runtimes.delete(id);
      try {
        await handle.stop();
      } catch {
        // ignore
      }
    }
    const existing = this.appDb.db.select().from(botChannels).where(eq(botChannels.id, id)).get();
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(botChannels)
      .set({
        enabled: false,
        status: existing.credentialsEnc ? "disconnected" : "unconfigured",
        updatedAt: now,
      })
      .where(eq(botChannels.id, id))
      .returning()
      .get();
    const dto = this.toDto(updated);
    this.broadcastStatus(dto);
    return dto;
  }

  async startQrLogin(id: number): Promise<QrLoginState> {
    const row = this.appDb.db.select().from(botChannels).where(eq(botChannels.id, id)).get();
    if (!row) throw new Error("not_found");
    const adapter = this.adapters.get(row.channelType);
    if (!adapter) throw new Error("unknown_channel_type");

    this.cancelQrLogin(id);
    const ac = new AbortController();
    this.qrControllers.set(id, ac);
    const initState: QrLoginState = { channelId: id, status: "waiting_qr" };
    this.qrStates.set(id, initState);
    this.updateState(id, "waiting_qr", "");

    void adapter
      .startQrLogin(id, ac.signal, {
        onQrCode: (qrUrl, qrCode) => {
          const st: QrLoginState = { channelId: id, status: "waiting_qr", qrUrl, qrCode };
          this.qrStates.set(id, st);
          this.bus.publish("bot", String(id), "channel_qr", st);
        },
        onScanned: () => {
          const st: QrLoginState = { ...this.qrStates.get(id), channelId: id, status: "scanned" };
          this.qrStates.set(id, st);
          this.updateState(id, "scanned", "");
          this.bus.publish("bot", String(id), "channel_qr", st);
        },
        onSuccess: (creds, accountId) => {
          const now = new Date().toISOString();
          const enc = this.cipher.encrypt(JSON.stringify(creds));
          this.appDb.db
            .update(botChannels)
            .set({
              credentialsEnc: enc,
              accountId,
              status: "connected",
              lastError: "",
              lastConnectedAt: now,
              updatedAt: now,
            })
            .where(eq(botChannels.id, id))
            .run();
          const st: QrLoginState = { channelId: id, status: "connected" };
          this.qrStates.set(id, st);
          this.qrControllers.delete(id);
          this.bus.publish("bot", String(id), "channel_qr", st);
          void this.startChannel(id).catch(() => {});
        },
        onError: (error) => {
          const st: QrLoginState = { channelId: id, status: "error", error };
          this.qrStates.set(id, st);
          this.qrControllers.delete(id);
          this.updateState(id, "error", error);
          this.bus.publish("bot", String(id), "channel_qr", st);
        },
      })
      .catch((err) => {
        const error = err instanceof Error ? err.message : String(err);
        const st: QrLoginState = { channelId: id, status: "error", error };
        this.qrStates.set(id, st);
        this.qrControllers.delete(id);
        this.updateState(id, "error", error);
        this.bus.publish("bot", String(id), "channel_qr", st);
      });

    return initState;
  }

  cancelQrLogin(id: number): void {
    const ac = this.qrControllers.get(id);
    if (ac) {
      ac.abort();
      this.qrControllers.delete(id);
    }
    this.qrStates.delete(id);
  }

  getQrLoginStatus(id: number): QrLoginState {
    return this.qrStates.get(id) ?? { channelId: id, status: this.getChannel(id)?.status ?? "unconfigured" };
  }

  private updateState(id: number, status: string, lastError: string): void {
    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(botChannels)
      .set({ status, lastError, updatedAt: now })
      .where(eq(botChannels.id, id))
      .returning()
      .get();
    if (updated) {
      this.broadcastStatus(this.toDto(updated));
    }
  }

  private async handleInbound(channelId: number, msg: InboundMessage): Promise<void> {
    const row = this.appDb.db.select().from(botChannels).where(eq(botChannels.id, channelId)).get();
    const handle = this.runtimes.get(channelId);
    if (!row || !handle) return;

    if (row.typingIndicator && handle.sendTyping) {
      await handle.sendTyping(msg.senderId).catch(() => {});
    }

    if (row.targetMode === "agent" && row.defaultProjectId > 0) {
      const created = this.sessions.createSession(row.defaultProjectId, {
        backend: row.defaultBackend || "builtin",
        worktreeId: row.worktreeId || undefined,
        title: `[渠道] ${row.name}`,
        model: row.agentModel || undefined,
        message: msg.text,
      });
      this.appDb.db
        .update(botChannels)
        .set({ activeSessionId: created.session.id, updatedAt: new Date().toISOString() })
        .where(eq(botChannels.id, channelId))
        .run();
      await handle.sendText(msg.senderId, `已派发至项目会话 (${created.session.id}) 处理。`);
      return;
    }

    // Default: route to PureChatService AI assistant
    let chatId = row.chatId;
    if (!chatId) {
      const created = this.chats.createChat({
        groupId: row.chatGroupId || undefined,
        title: `[渠道] ${row.name}`,
        modelId: row.modelId || 0,
      });
      chatId = created.id;
      this.appDb.db
        .update(botChannels)
        .set({ chatId, updatedAt: new Date().toISOString() })
        .where(eq(botChannels.id, channelId))
        .run();
    }

    const assistantMsg = await this.chats.sendMessageAndWait(chatId, {
      text: msg.text,
      modelId: row.modelId || undefined,
    });
    const rawReply =
      assistantMsg?.status === "failed"
        ? `处理失败：${assistantMsg.error || "未知错误"}`
        : assistantMsg?.text?.trim() || "已收到消息。";
    const replyText = rawReply.slice(0, row.maxReplyLength || 4000);
    await handle.sendText(msg.senderId, replyText);
  }

  async stopAll(): Promise<void> {
    for (const id of Array.from(this.runtimes.keys())) {
      await this.stopChannel(id).catch(() => {});
    }
    for (const id of Array.from(this.qrControllers.keys())) {
      this.cancelQrLogin(id);
    }
  }
}
