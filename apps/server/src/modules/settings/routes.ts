import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  coderPlugins,
  getAppConfig,
  sessionEvents,
  sessions,
  setAppConfig,
  type AppDb,
} from "../../db/index.ts";
import { apiError } from "../../infra/http.ts";
import type { PureChatService } from "../chat/service.ts";

const DEFAULT_APPEARANCE = {
  theme: "light",
  fontSize: 14,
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

const DEFAULT_ENGINES = {
  steward: {
    model: "",
    maxSteps: 12,
    enableThinking: true,
    systemPrompt: "",
    enablePlatformTools: false,
    enabledTools: [],
  },
  coder: {
    model: "",
    maxSteps: 40,
    subagentMaxSteps: 20,
    permissionMode: "default",
    systemPrompt: "",
    injectPlatformDoc: true,
    injectUserDoc: true,
    injectProjectDoc: true,
    enableSkills: true,
    enabledTools: ["read", "write", "edit", "ls", "find", "grep", "bash", "ask_user"],
  },
  orchestrator: {
    model: "",
    maxSteps: 20,
    timeoutSeconds: 300,
    systemPrompt: "",
    autoInjectRoles: false,
    enabledTools: [],
  },
  core: {
    fallbackModel: "",
    enableDebugLog: false,
    logRetentionDays: 14,
    searchEngine: "default",
  },
};

export function createSettingsRoutes(appDb: AppDb, chats?: PureChatService): Hono {
  const app = new Hono();
  const agentsMdPath = join(appDb.dataDir, "AGENTS.md");

  // Appearance
  app.get("/appearance", (c) => {
    return c.json(getAppConfig(appDb, "settings.appearance", DEFAULT_APPEARANCE));
  });

  app.put("/appearance", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const next = { ...DEFAULT_APPEARANCE, ...body };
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

  // @deprecated Legacy v1 engine settings & coder plugins endpoints (retained for backward compatibility; no runtime hooks execute them).
  app.get("/engines", (c) => {
    const stored = getAppConfig(appDb, "settings.engines", DEFAULT_ENGINES);
    return c.json({
      ...DEFAULT_ENGINES,
      ...stored,
      steward: { ...DEFAULT_ENGINES.steward, ...(stored.steward ?? {}) },
      coder: { ...DEFAULT_ENGINES.coder, ...(stored.coder ?? {}) },
      orchestrator: { ...DEFAULT_ENGINES.orchestrator, ...(stored.orchestrator ?? {}) },
      core: { ...DEFAULT_ENGINES.core, ...(stored.core ?? {}) },
    });
  });

  app.put("/engines", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const next = {
      ...DEFAULT_ENGINES,
      ...body,
      updatedAt: new Date().toISOString(),
    };
    setAppConfig(appDb, "settings.engines", next);
    return c.json(next);
  });

  // Coder plugins
  app.get("/engines/coder/plugins", (c) => {
    const rows = appDb.db.select().from(coderPlugins).all();
    const plugins = rows.map((r) => {
      let hooks: Record<string, unknown> = {};
      try {
        hooks = JSON.parse(r.hooksJson);
      } catch {
        hooks = {};
      }
      return {
        id: r.id,
        name: r.name,
        description: r.description,
        enabled: r.enabled,
        ...hooks,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });
    return c.json({ plugins });
  });

  app.post("/engines/coder/plugins", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.name) return apiError(c, 400, "invalid_request", "插件名称不能为空");
    const now = new Date().toISOString();
    const id = `plg_${randomUUID().slice(0, 10)}`;
    const hooks = {
      beforeUserMessage: body.beforeUserMessage ?? null,
      beforeToolCall: body.beforeToolCall ?? null,
      afterToolCall: body.afterToolCall ?? null,
      beforeTurnEnd: body.beforeTurnEnd ?? null,
      beforeCompact: body.beforeCompact ?? null,
    };
    appDb.db
      .insert(coderPlugins)
      .values({
        id,
        name: String(body.name).trim(),
        description: String(body.description ?? ""),
        enabled: body.enabled ?? true,
        hooksJson: JSON.stringify(hooks),
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return c.json(
      {
        id,
        name: String(body.name).trim(),
        description: String(body.description ?? ""),
        enabled: body.enabled ?? true,
        ...hooks,
        createdAt: now,
        updatedAt: now,
      },
      201,
    );
  });

  app.put("/engines/coder/plugins/:id", async (c) => {
    const id = c.req.param("id");
    const existing = appDb.db.select().from(coderPlugins).where(eq(coderPlugins.id, id)).get();
    if (!existing) return apiError(c, 404, "not_found");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const now = new Date().toISOString();
    const hooks = {
      beforeUserMessage: body.beforeUserMessage ?? null,
      beforeToolCall: body.beforeToolCall ?? null,
      afterToolCall: body.afterToolCall ?? null,
      beforeTurnEnd: body.beforeTurnEnd ?? null,
      beforeCompact: body.beforeCompact ?? null,
    };
    appDb.db
      .update(coderPlugins)
      .set({
        name: body.name ? String(body.name).trim() : existing.name,
        description: body.description !== undefined ? String(body.description) : existing.description,
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled,
        hooksJson: JSON.stringify(hooks),
        updatedAt: now,
      })
      .where(eq(coderPlugins.id, id))
      .run();
    return c.json({
      id,
      name: body.name ? String(body.name).trim() : existing.name,
      description: body.description !== undefined ? String(body.description) : existing.description,
      enabled: body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled,
      ...hooks,
      createdAt: existing.createdAt,
      updatedAt: now,
    });
  });

  app.delete("/engines/coder/plugins/:id", (c) => {
    const id = c.req.param("id");
    appDb.db.delete(coderPlugins).where(eq(coderPlugins.id, id)).run();
    return c.body(null, 204);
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
