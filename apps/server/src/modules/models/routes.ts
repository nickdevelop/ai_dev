import { Hono } from "hono";
import type { ModelConfigService } from "./service.ts";
import { apiError } from "../../infra/http.ts";

export function createModelServiceRoutes(svc: ModelConfigService): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    return c.json({ services: svc.listServices() });
  });

  app.post("/", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.name || !body?.baseUrl) {
      return apiError(c, 400, "invalid_request", "服务名称与 Base URL 不能为空");
    }
    const created = svc.createService(body);
    return c.json(created, 201);
  });

  app.post("/fetch-models", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.baseUrl) {
      return apiError(c, 400, "invalid_request", "Base URL 不能为空");
    }
    try {
      const models = await svc.fetchRemoteModels(body);
      return c.json({ models });
    } catch (err) {
      return apiError(
        c,
        502,
        "fetch_models_failed",
        err instanceof Error ? err.message : String(err),
      );
    }
  });

  app.put("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const updated = svc.updateService(id, body);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.delete("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const ok = svc.deleteService(id);
    if (!ok) return apiError(c, 404, "not_found");
    return c.body(null, 204);
  });

  app.post("/:id/models", async (c) => {
    const serviceId = Number(c.req.param("id"));
    if (!Number.isInteger(serviceId) || serviceId <= 0) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.modelId) return apiError(c, 400, "invalid_request", "modelId 不能为空");
    const created = svc.addModel(serviceId, body);
    if (!created) return apiError(c, 404, "not_found", "模型服务不存在");
    return c.json(created, 201);
  });

  return app;
}

export function createModelRoutes(svc: ModelConfigService): Hono {
  const app = new Hono();

  app.post("/test", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.baseUrl || !body?.modelId) {
      return apiError(c, 400, "invalid_request", "baseUrl 与 modelId 不能为空");
    }
    try {
      const result = await svc.testModel(body);
      return c.json(result);
    } catch (err) {
      return apiError(
        c,
        502,
        "model_test_failed",
        err instanceof Error ? err.message : String(err),
      );
    }
  });

  app.put("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const updated = svc.updateModel(id, body);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.delete("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const ok = svc.deleteModel(id);
    if (!ok) return apiError(c, 404, "not_found");
    return c.body(null, 204);
  });

  return app;
}
