import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import {
  getAppConfig,
  sessionEvents,
  sessions,
  setAppConfig,
  type AppDb,
} from "../../db/index.ts";
import {
  DEFAULT_GLOBAL_THINKING_LEVEL,
  normalizeThinkingLevel,
} from "../../engines/pi/model-config.ts";
import { apiError } from "../../infra/http.ts";
import type { PureChatService } from "../chat/service.ts";

const CHAT_MAX_WIDTH_DEFAULT = 700;
const CHAT_MAX_WIDTH_MIN = 600;
const CHAT_MAX_WIDTH_MAX = 960;

function normalizeChatMaxWidth(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return CHAT_MAX_WIDTH_DEFAULT;
  return Math.min(CHAT_MAX_WIDTH_MAX, Math.max(CHAT_MAX_WIDTH_MIN, Math.round(num)));
}

const DEFAULT_APPEARANCE = {
  theme: "light",
  fontSize: 14,
  chatMaxWidth: CHAT_MAX_WIDTH_DEFAULT,
  plantumlMode: "local",
  plantumlServerUrl: "https://www.plantuml.com/plantuml",
};

const DEFAULT_QUICK_ASSISTANT = {
  enabled: true,
};

const DEFAULT_PROMPT_POLISH = {
  enabled: false,
  modelId: 0,
};

export function createSettingsRoutes(appDb: AppDb, chats?: PureChatService): Hono {
  const app = new Hono();
  const agentsMdPath = join(appDb.dataDir, "AGENTS.md");

  // Global model defaults (shared by pi-code and pi-chat)
  app.get("/model-defaults", (c) => {
    const stored = getAppConfig<{ defaultThinkingLevel?: string }>(
      appDb,
      "settings.model_defaults",
      { defaultThinkingLevel: DEFAULT_GLOBAL_THINKING_LEVEL },
    );
    return c.json({
      defaultThinkingLevel:
        normalizeThinkingLevel(stored?.defaultThinkingLevel) ?? DEFAULT_GLOBAL_THINKING_LEVEL,
    });
  });

  app.put("/model-defaults", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const nextLevel = normalizeThinkingLevel(body.defaultThinkingLevel);
    if (body.defaultThinkingLevel !== undefined && !nextLevel) {
      return apiError(c, 400, "invalid_thinking_level", "不支持的思考级别");
    }
    const next = {
      defaultThinkingLevel: nextLevel ?? DEFAULT_GLOBAL_THINKING_LEVEL,
    };
    setAppConfig(appDb, "settings.model_defaults", next);
    return c.json(next);
  });

  // Appearance
  app.get("/appearance", (c) => {
    const stored = getAppConfig(appDb, "settings.appearance", DEFAULT_APPEARANCE);
    return c.json({
      ...DEFAULT_APPEARANCE,
      ...stored,
      chatMaxWidth: normalizeChatMaxWidth(stored?.chatMaxWidth),
    });
  });

  app.put("/appearance", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const next = {
      ...DEFAULT_APPEARANCE,
      ...body,
      chatMaxWidth: normalizeChatMaxWidth(body.chatMaxWidth),
    };
    setAppConfig(appDb, "settings.appearance", next);
    return c.json(next);
  });

  // Quick assistant
  app.get("/quick-assistant", (c) => {
    return c.json(getAppConfig(appDb, "settings.quick_assistant", DEFAULT_QUICK_ASSISTANT));
  });

  app.put("/quick-assistant", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const next = { enabled: Boolean(body.enabled) };
    setAppConfig(appDb, "settings.quick_assistant", next);
    return c.json(next);
  });

  // Prompt polish (synced with built-in prompt-polish AI assistant defaultModelId)
  app.get("/prompt-polish", (c) => {
    const stored = getAppConfig(appDb, "settings.prompt_polish", DEFAULT_PROMPT_POLISH);
    const groupModelId = chats ? chats.getPromptPolishModelId() : 0;
    return c.json({
      enabled: Boolean(stored.enabled),
      modelId: groupModelId || Number(stored.modelId) || 0,
    });
  });

  app.put("/prompt-polish", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const next = {
      enabled: Boolean(body.enabled),
      modelId: Number(body.modelId) || 0,
    };
    setAppConfig(appDb, "settings.prompt_polish", next);
    if (chats) {
      chats.setPromptPolishModelId(next.modelId);
    }
    return c.json(next);
  });

  // Session title generation (synced with built-in session-title AI assistant defaultModelId;
  // enabled iff modelId > 0)
  app.get("/session-title", (c) => {
    const stored = getAppConfig(appDb, "settings.session_title", { modelId: 0 });
    const groupModelId = chats ? chats.getSessionTitleModelId() : 0;
    return c.json({
      modelId: groupModelId || Number(stored.modelId) || 0,
    });
  });

  app.put("/session-title", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const modelId = Number(body.modelId) > 0 ? Number(body.modelId) : 0;
    const next = { modelId };
    setAppConfig(appDb, "settings.session_title", next);
    if (chats) {
      chats.setSessionTitleModelId(modelId);
    }
    return c.json(next);
  });

  // Agent general (global AGENTS.md)
  app.get("/agent-general", (c) => {
    let systemPrompt = "";
    if (existsSync(agentsMdPath)) {
      systemPrompt = readFileSync(agentsMdPath, "utf8");
    } else {
      const saved = getAppConfig<{ systemPrompt?: string }>(appDb, "settings.agent_general", {});
      systemPrompt = saved.systemPrompt ?? "";
    }
    return c.json({
      systemPrompt,
      path: agentsMdPath,
      updatedAt: new Date().toISOString(),
    });
  });

  app.put("/agent-general", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.systemPrompt !== "string") {
      return apiError(c, 400, "invalid_request");
    }
    mkdirSync(appDb.dataDir, { recursive: true });
    writeFileSync(agentsMdPath, body.systemPrompt, "utf8");
    const updatedAt = new Date().toISOString();
    setAppConfig(appDb, "settings.agent_general", {
      systemPrompt: body.systemPrompt,
      updatedAt,
    });
    return c.json({
      systemPrompt: body.systemPrompt,
      path: agentsMdPath,
      updatedAt,
    });
  });

  // Embedded agent session data management
  app.get("/agent-data/sessions", (c) => {
    const page = Math.max(1, Number(c.req.query("page")) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize")) || 20));
    const offset = (page - 1) * pageSize;

    const totalRow = appDb.sqlite
      .query<{ cnt: number }, []>("SELECT COUNT(*) as cnt FROM sessions WHERE backend = 'builtin'")
      .get();
    const rows = appDb.sqlite
      .query<
        {
          id: string;
          title: string;
          model: string;
          created_at: string;
          updated_at: string;
          project_path: string | null;
          msg_count: number;
        },
        [number, number]
      >(
        `SELECT s.id, s.title, s.model, s.created_at, s.updated_at,
                p.path as project_path,
                (SELECT COUNT(*) FROM session_events e WHERE e.session_id = s.id AND e.type = 'message') as msg_count
         FROM sessions s
         LEFT JOIN projects p ON p.id = s.project_id
         WHERE s.backend = 'builtin'
         ORDER BY s.updated_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(pageSize, offset);

    return c.json({
      sessions: rows.map((r) => ({
        sessionId: r.id,
        title: r.title || "未命名会话",
        directory: r.project_path ?? "",
        model: r.model || undefined,
        messageCount: r.msg_count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
      total: totalRow?.cnt ?? 0,
    });
  });

  app.delete("/agent-data/sessions/:id", (c) => {
    const id = c.req.param("id");
    appDb.db.delete(sessionEvents).where(eq(sessionEvents.sessionId, id)).run();
    const res = appDb.db.delete(sessions).where(eq(sessions.id, id)).returning().all();
    return c.json({ deleted: res.length > 0 });
  });

  app.delete("/agent-data/sessions", (c) => {
    const res = appDb.db.delete(sessions).where(eq(sessions.backend, "builtin")).returning().all();
    return c.json({ deleted: res.length });
  });

  return app;
}
