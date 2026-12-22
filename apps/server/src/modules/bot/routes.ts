import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import type { BotService } from "./service.ts";

export function createBotRoutes(svc: BotService): Hono {
  const app = new Hono();

  app.get("/descriptors", (c) => c.json({ descriptors: svc.descriptors() }));

  app.get("/channels", (c) => c.json({ channels: svc.listChannels() }));

  app.post("/channels", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const created = svc.createChannel(body);
      return c.json(created, 201);
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.put("/channels/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效渠道 ID");
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = await svc.updateChannel(id, body);
    if (!updated) return apiError(c, 404, "not_found", "渠道不存在");
    return c.json(updated);
  });

  app.delete("/channels/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效渠道 ID");
    const ok = await svc.deleteChannel(id);
    if (!ok) return apiError(c, 404, "not_found", "渠道不存在");
    return c.json({ deleted: true });
  });

  app.post("/channels/:id/start", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效渠道 ID");
    try {
      return c.json(await svc.startChannel(id));
    } catch (err) {
      return apiError(c, 400, "start_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/channels/:id/stop", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效渠道 ID");
    const dto = await svc.stopChannel(id);
    if (!dto) return apiError(c, 404, "not_found", "渠道不存在");
    return c.json(dto);
  });

  app.post("/channels/:id/new", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效渠道 ID");
    const dto = svc.resetChannelContext(id);
    if (!dto) return apiError(c, 404, "not_found", "渠道不存在");
    return c.json(dto);
  });

  app.post("/channels/:id/login/qr", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效渠道 ID");
    try {
      return c.json(await svc.startQrLogin(id));
    } catch (err) {
      return apiError(c, 400, "qr_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/channels/:id/login/cancel", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效渠道 ID");
    svc.cancelQrLogin(id);
    return c.json({ ok: true });
  });

  app.get("/channels/:id/login/status", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效渠道 ID");
    return c.json(svc.getQrLoginStatus(id));
  });

  return app;
}
