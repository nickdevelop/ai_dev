export interface ChannelDescriptor {
  type: string;
  label: string;
  description: string;
  supportsQrLogin: boolean;
}

export interface InboundMessage {
  channelId: number;
  senderId: string;
  text: string;
  raw?: unknown;
}

export interface QrLoginCallbacks {
  onQrCode: (qrUrl: string, qrCode?: string) => void;
  onScanned?: () => void;
  onSuccess: (credentials: Record<string, unknown>, accountId: string) => void;
  onError: (error: string) => void;
}

export interface ChannelRuntimeHandle {
  stop: () => Promise<void> | void;
  sendText: (targetUserId: string, text: string) => Promise<void>;
  sendTyping?: (targetUserId: string) => Promise<void>;
}

export interface ChannelAdapter {
  readonly descriptor: ChannelDescriptor;
  startQrLogin(channelId: number, signal: AbortSignal, callbacks: QrLoginCallbacks): Promise<void>;
  startListening(
    channelId: number,
    credentials: Record<string, unknown>,
    onMessage: (msg: InboundMessage) => Promise<void>,
    onStatus: (status: string, error?: string) => void,
  ): Promise<ChannelRuntimeHandle>;
}

/**
 * WeChat channel adapter backed by `@tencent-weclaw/weclaw-channel-sdk`.
 * Uses dynamic import so the server boots cleanly even before SDK installation
 * and isolates SDK API surfaces behind `ChannelAdapter`.
 */
export class WechatChannelAdapter implements ChannelAdapter {
  readonly descriptor: ChannelDescriptor = {
    type: "wechat",
    label: "微信（WeClaw SDK）",
    description: "通过 @tencent-weclaw/weclaw-channel-sdk 接入微信消息通道（支持扫码登录与长轮询）",
    supportsQrLogin: true,
  };

  private async loadSdk(): Promise<any> {
    const pkgName = "@tencent-weclaw/weclaw-channel-sdk";
    try {
      return await import(/* @vite-ignore */ pkgName);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `未找到或无法加载 ${pkgName}，请在仓库根目录执行 bun install 安装依赖后重试（${detail}）`,
      );
    }
  }

  async startQrLogin(
    _channelId: number,
    signal: AbortSignal,
    callbacks: QrLoginCallbacks,
  ): Promise<void> {
    const sdk = await this.loadSdk();
    const loginFn =
      sdk.startQrLogin ??
      sdk.loginWithQr ??
      sdk.WeChatChannel?.startQrLogin ??
      sdk.default?.startQrLogin;

    if (typeof loginFn !== "function") {
      throw new Error(
        "@tencent-weclaw/weclaw-channel-sdk 未导出标准扫码登录入口（startQrLogin/loginWithQr），请检查已安装 SDK 版本并在 wechat-adapter.ts 中对齐方法名",
      );
    }

    await loginFn({
      signal,
      onQrCode: (qr: string | { qrUrl?: string; qrCode?: string }) => {
        if (typeof qr === "string") {
          callbacks.onQrCode(qr, qr);
        } else {
          callbacks.onQrCode(qr.qrUrl || qr.qrCode || "", qr.qrCode);
        }
      },
      onScanned: () => callbacks.onScanned?.(),
      onSuccess: (creds: Record<string, unknown>) => {
        const accountId = String(
          creds?.accountId ?? creds?.ilink_user_id ?? creds?.botId ?? creds?.ilink_bot_id ?? "wechat-user",
        );
        callbacks.onSuccess(creds ?? {}, accountId);
      },
      onError: (err: unknown) => {
        callbacks.onError(err instanceof Error ? err.message : String(err));
      },
    });
  }

  async startListening(
    channelId: number,
    credentials: Record<string, unknown>,
    onMessage: (msg: InboundMessage) => Promise<void>,
    onStatus: (status: string, error?: string) => void,
  ): Promise<ChannelRuntimeHandle> {
    const sdk = await this.loadSdk();
    const createClient =
      sdk.createWechatChannel ??
      sdk.createChannel ??
      sdk.WeChatChannel ??
      sdk.default;

    if (!createClient) {
      throw new Error("@tencent-weclaw/weclaw-channel-sdk 未导出通道客户端构造函数");
    }

    const client =
      typeof createClient === "function"
        ? createClient.prototype?.start
          ? new createClient(credentials)
          : createClient(credentials)
        : createClient;

    if (typeof client.on === "function") {
      client.on("message", (payload: any) => {
        const senderId = String(payload?.senderId ?? payload?.fromUserId ?? payload?.userId ?? "");
        const text = String(payload?.text ?? payload?.content ?? "").trim();
        if (!text) return;
        void onMessage({ channelId, senderId, text, raw: payload });
      });
      client.on("error", (err: unknown) => {
        onStatus("error", err instanceof Error ? err.message : String(err));
      });
      client.on("disconnect", () => {
        onStatus("disconnected");
      });
    }

    if (typeof client.start === "function") {
      await client.start();
    } else if (typeof client.connect === "function") {
      await client.connect();
    }
    onStatus("connected");

    return {
      stop: async () => {
        if (typeof client.stop === "function") await client.stop();
        else if (typeof client.disconnect === "function") await client.disconnect();
      },
      sendText: async (targetUserId: string, text: string) => {
        if (typeof client.sendText === "function") {
          await client.sendText(targetUserId, text);
        } else if (typeof client.sendMessage === "function") {
          await client.sendMessage({ to: targetUserId, text });
        }
      },
      sendTyping:
        typeof client.sendTyping === "function"
          ? async (targetUserId: string) => {
              await client.sendTyping(targetUserId);
            }
          : undefined,
    };
  }
}
