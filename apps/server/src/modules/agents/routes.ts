import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import { isKnownBackend, type AgentRegistryService } from "./service.ts";

export function createAgentsRoutes(registry: AgentRegistryService): Hono {
  const app = new Hono();

  app.get("/", async (c) => {
    const agents = await registry.listAgents();
    return c.json({ agents });
  });

  app.put("/:backend", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.enabled !== "boolean") {
      return apiError(c, 400, "invalid_request");
    }
    return c.json(await registry.setEnabled(backend, body.enabled));
  });

  app.put("/:backend/path", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.path !== "string") return apiError(c, 400, "invalid_request");
    return c.json(await registry.setPath(backend, body.path));
  });

  app.put("/:backend/mode", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.mode !== "string") return apiError(c, 400, "invalid_request");
    return c.json(await registry.setMode(backend, body.mode));
  });

  app.put("/:backend/idle-timeout", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.minutes !== "number") return apiError(c, 400, "invalid_request");
    return c.json(await registry.setIdleTimeout(backend, body.minutes));
  });

  app.put("/:backend/permission-mode", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.mode !== "string") return apiError(c, 400, "invalid_request");
    return c.json(await registry.setPermissionMode(backend, body.mode));
  });

  app.put("/:backend/history-mode", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.mode !== "string") return apiError(c, 400, "invalid_request");
    return c.json(await registry.setHistoryMode(backend, body.mode));
  });

  app.put("/:backend/subagent-models", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.subagentModels !== "object") {
      return apiError(c, 400, "invalid_request");
    }
    return c.json(await registry.setSubagentModels(backend, body.subagentModels));
  });

  app.post("/:backend/detect", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    return c.json(await registry.detect(backend));
  });

  return app;
}

export function createAgentBackendsRoutes(registry: AgentRegistryService): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    return c.json({ backends: registry.listBackends() });
  });

  app.get("/diagnostics", async (c) => {
    return c.json(await registry.diagnostics());
  });

  app.get("/:backend/usage", (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    return c.json({
      backend,
      groups: [],
      updatedAt: new Date().toISOString(),
    });
  });

  app.get("/:backend/models", (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    return c.json(registry.listBackendModels(backend));
  });

  app.post("/:backend/models/refresh", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    try {
      const res = await registry.refreshBackendModels(backend);
      return c.json(res);
    } catch (err) {
      return apiError(
        c,
        502,
        "model_list_failed",
        err instanceof Error ? err.message : String(err),
      );
    }
  });

  app.patch("/:backend/models", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    if (backend === "builtin") {
      return apiError(c, 400, "managed_in_models", "内置模型请在「模型管理」中配置");
    }
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.modelId) return apiError(c, 400, "invalid_request", "modelId is required");
    const updated = registry.patchBackendModel(backend, body.modelId, {
      enabled: body.enabled,
      name: body.name,
      contextLimit: body.contextLimit,
      supportsImages: body.supportsImages,
    });
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.put("/:backend/models/enabled", async (c) => {
    const backend = c.req.param("backend");
    if (!isKnownBackend(backend)) return apiError(c, 404, "unknown_backend");
    if (backend === "builtin") {
      return apiError(c, 400, "managed_in_models", "内置模型请在「模型管理」中配置");
    }
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.enabled !== "boolean") {
      return apiError(c, 400, "invalid_request");
    }
    return c.json(registry.setAllBackendModelsEnabled(backend, body.enabled));
  });

  return app;
}
