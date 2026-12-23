import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import type { GroupService } from "./service.ts";

export function createGroupRoutes(svc: GroupService): Hono {
  const app = new Hono();

  // Specific static prefixes BEFORE /:id
  app.get("/collab-sessions/:sessionId", (c) => {
    const sessionId = c.req.param("sessionId");
    if (!sessionId) return apiError(c, 400, "invalid_session_id", "无效会话 ID");
    try {
      return c.json(svc.getCollabSessionContext(sessionId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "collab_session_not_found") {
        return apiError(c, 404, "collab_session_not_found", "协同会话不存在");
      }
      return apiError(c, 500, "server_error", msg);
    }
  });

  app.get("/runs/:runId/messages", (c) => {
    const runId = Number(c.req.param("runId"));
    if (!Number.isInteger(runId) || runId <= 0) {
      return apiError(c, 400, "invalid_run_id", "无效运行 ID");
    }
    return c.json({ messages: svc.listRunMessages(runId) });
  });

  app.post("/runs/:runId/messages", async (c) => {
    const runId = Number(c.req.param("runId"));
    if (!Number.isInteger(runId) || runId <= 0) {
      return apiError(c, 400, "invalid_run_id", "无效运行 ID");
    }
    const body = (await c.req.json().catch(() => ({}))) as { content?: string };
    const content = typeof body.content === "string" ? body.content.trim() : "";
    if (!content) return apiError(c, 400, "content_required", "消息内容不能为空");
    try {
      return c.json(svc.postUserMessage(runId, content));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "run_not_found") return apiError(c, 404, "run_not_found", "协同运行不存在");
      return apiError(c, 500, "server_error", msg);
    }
  });

  app.post("/runs/:runId/cancel", (c) => {
    const runId = Number(c.req.param("runId"));
    if (!Number.isInteger(runId) || runId <= 0) {
      return apiError(c, 400, "invalid_run_id", "无效运行 ID");
    }
    try {
      svc.cancelRun(runId);
      return c.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "run_not_found") return apiError(c, 404, "run_not_found", "协同运行不存在");
      return apiError(c, 500, "server_error", msg);
    }
  });

  app.get("/", (c) => {
    return c.json({ groups: svc.listGroups() });
  });

  app.post("/", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const created = svc.createGroup({
        name: String(body.name ?? ""),
        description: typeof body.description === "string" ? body.description : "",
        orchestratorModel: String(body.orchestratorModel ?? ""),
        orchestratorPrompt:
          typeof body.orchestratorPrompt === "string" ? body.orchestratorPrompt : "",
        icon: typeof body.icon === "string" ? body.icon : "",
        color: typeof body.color === "string" ? body.color : "",
        roleIds: Array.isArray(body.roleIds) ? body.roleIds.map(Number) : undefined,
      });
      return c.json(created, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "invalid_group_name" || msg === "invalid_orchestrator_model") {
        return apiError(c, 400, msg, msg);
      }
      return apiError(c, 500, "server_error", msg);
    }
  });

  app.get("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return apiError(c, 400, "invalid_group_id", "无效团队 ID");
    }
    const detail = svc.getGroup(id);
    if (!detail) return apiError(c, 404, "group_not_found", "团队不存在");
    return c.json(detail);
  });

  app.put("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return apiError(c, 400, "invalid_group_id", "无效团队 ID");
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const updated = svc.updateGroup(id, {
        ...(body.name !== undefined ? { name: String(body.name) } : {}),
        ...(body.description !== undefined ? { description: String(body.description) } : {}),
        ...(body.orchestratorModel !== undefined
          ? { orchestratorModel: String(body.orchestratorModel) }
          : {}),
        ...(body.orchestratorPrompt !== undefined
          ? { orchestratorPrompt: String(body.orchestratorPrompt) }
          : {}),
        ...(body.icon !== undefined ? { icon: String(body.icon) } : {}),
        ...(body.color !== undefined ? { color: String(body.color) } : {}),
      });
      if (!updated) return apiError(c, 404, "group_not_found", "团队不存在");
      return c.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "invalid_group_name" || msg === "invalid_orchestrator_model") {
        return apiError(c, 400, msg, msg);
      }
      return apiError(c, 500, "server_error", msg);
    }
  });

  app.delete("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return apiError(c, 400, "invalid_group_id", "无效团队 ID");
    }
    const ok = svc.deleteGroup(id);
    if (!ok) return apiError(c, 404, "group_not_found", "团队不存在");
    return c.json({ ok: true });
  });

  app.put("/:id/members", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return apiError(c, 400, "invalid_group_id", "无效团队 ID");
    }
    const body = (await c.req.json().catch(() => ({}))) as { roleIds?: unknown[] };
    try {
      const roleIds = Array.isArray(body.roleIds) ? body.roleIds.map(Number) : [];
      return c.json({ members: svc.setGroupMembers(id, roleIds) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "group_not_found") return apiError(c, 404, "group_not_found", "团队不存在");
      return apiError(c, 500, "server_error", msg);
    }
  });

  app.post("/:id/collab-sessions", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return apiError(c, 400, "invalid_group_id", "无效团队 ID");
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const res = svc.createCollabSession(id, {
        projectId: Number(body.projectId) || 0,
        worktreeId: Number(body.worktreeId) || 0,
        title: typeof body.title === "string" ? body.title : undefined,
        prompt: String(body.prompt ?? ""),
      });
      return c.json(res, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "group_not_found") return apiError(c, 404, "group_not_found", "团队不存在");
      if (
        msg === "no_members_configured" ||
        msg === "invalid_project_id" ||
        msg === "invalid_prompt"
      ) {
        return apiError(c, 400, msg, msg);
      }
      return apiError(c, 500, "server_error", msg);
    }
  });

  return app;
}
