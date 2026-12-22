import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import type { TaskService } from "./service.ts";

export function createTaskRoutes(svc: TaskService): Hono {
  const app = new Hono();

  app.get("/session-ids", (c) => {
    const projectId = Number(c.req.query("projectId")) || undefined;
    return c.json({ sessionIds: svc.listTaskSessionIds(projectId) });
  });

  app.get("/", (c) => {
    const projectId = Number(c.req.query("projectId")) || undefined;
    const status = c.req.query("status") || undefined;
    const keyword = c.req.query("keyword") || undefined;
    return c.json({ tasks: svc.listTasks({ projectId, status, keyword }) });
  });

  app.get("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效任务 ID");
    const task = svc.getTask(id);
    if (!task) return apiError(c, 404, "not_found", "任务不存在");
    return c.json(task);
  });

  app.post("/", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const created = svc.createTask({
        title: String(body.title ?? ""),
        description: typeof body.description === "string" ? body.description : "",
        projectId: Number(body.projectId) || 0,
        worktreeId: Number(body.worktreeId) || 0,
        backend: typeof body.backend === "string" ? body.backend : "builtin",
        model: typeof body.model === "string" ? body.model : "",
        promptTemplate: String(body.promptTemplate ?? ""),
        scheduleType: (body.scheduleType as "manual" | "once" | "cron") || "manual",
        scheduledAt: typeof body.scheduledAt === "string" ? body.scheduledAt : "",
        cronExpr: typeof body.cronExpr === "string" ? body.cronExpr : "",
        scheduleEnabled: Boolean(body.scheduleEnabled),
      });
      return c.json(created, 201);
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.put("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效任务 ID");
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const updated = svc.updateTask(id, body as never);
      if (!updated) return apiError(c, 404, "not_found", "任务不存在");
      return c.json(updated);
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.delete("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效任务 ID");
    const ok = svc.deleteTask(id);
    if (!ok) return apiError(c, 404, "not_found", "任务不存在");
    return c.json({ deleted: true });
  });

  app.post("/:id/trigger", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效任务 ID");
    const body = (await c.req.json().catch(() => ({}))) as { triggerType?: "manual" | "once" | "cron" };
    try {
      const run = svc.triggerTask(id, body.triggerType || "manual");
      return c.json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "任务不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.get("/:id/runs", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效任务 ID");
    return c.json({ runs: svc.listTaskRuns(id) });
  });

  return app;
}
