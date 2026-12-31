import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import type { ProjectService } from "../projects/service.ts";
import type { CodingSessionService } from "./service.ts";

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function createGlobalSessionsRoutes(svc: CodingSessionService): Hono {
  const app = new Hono();
  app.get("/recent", (c) => {
    const limit = Number(c.req.query("limit")) || 20;
    const includeRunning = c.req.query("includeRunning") !== "false";
    return c.json(svc.listRecentSessions(limit, includeRunning));
  });
  app.post("/", async (c) => {
    const body = (await c.req.json<any>().catch(() => ({}))) ?? {};
    const backend = typeof body.backend === "string" && body.backend.trim() ? body.backend.trim() : "builtin";
    if (backend !== "builtin") {
      return apiError(c, 400, "temp_task_builtin_only", "未选择项目时仅支持使用内置 Agent");
    }
    try {
      const result = svc.createTempSession({ ...body, backend });
      return c.json(result, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "invalid_request";
      if (msg === "temp_task_builtin_only") {
        return apiError(c, 400, "temp_task_builtin_only", "未选择项目时仅支持使用内置 Agent");
      }
      return apiError(c, 400, msg);
    }
  });
  return app;
}

export function createProjectSessionsRoutes(
  svc: CodingSessionService,
  projectSvc: ProjectService,
): Hono {
  const app = new Hono();

  app.get("/:id/sessions", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const limit = Number(c.req.query("limit")) || undefined;
    const offset = Number(c.req.query("offset")) || 0;
    const q = c.req.query("q") ?? undefined;
    const turn = c.req.query("turn") ?? undefined;
    return c.json(svc.listProjectSessions(projectId, { limit, offset, q, turn }));
  });

  app.post("/:id/sessions", async (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.backend) return apiError(c, 400, "invalid_request", "backend is required");
    try {
      const result = svc.createSession(projectId, body);
      return c.json(result, 201);
    } catch (err) {
      return apiError(c, 404, err instanceof Error ? err.message : "not_found");
    }
  });

  app.post("/:id/sessions/prewarm", async (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.backend) return apiError(c, 400, "invalid_request");
    try {
      return c.json(await svc.prewarm(projectId, body));
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.delete("/:id/sessions/prewarm/:draftId", (c) => {
    return c.json({ ok: true });
  });

  app.get("/:id/sessions/:sessionId/history", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const sessionId = c.req.param("sessionId");
    const limit = Number(c.req.query("limit")) || undefined;
    const before = c.req.query("before") || undefined;
    const after = c.req.query("after") || undefined;
    try {
      return c.json(svc.getHistory(projectId, sessionId, { limit, before, after }));
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.post("/:id/sessions/:sessionId/history/reload", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const sessionId = c.req.param("sessionId");
    try {
      return c.json(svc.getHistory(projectId, sessionId));
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.post("/:id/sessions/:sessionId/continue", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const session = svc.continueSession(projectId, c.req.param("sessionId"));
    if (!session) return apiError(c, 404, "not_found");
    return c.json(session);
  });

  app.get("/:id/sessions/:sessionId/children", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    try {
      return c.json(svc.listChildSessions(projectId, c.req.param("sessionId")));
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.get("/:id/sessions/:sessionId/children/:childId/history", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const limit = Number(c.req.query("limit")) || undefined;
    const before = c.req.query("before") || undefined;
    try {
      return c.json(
        svc.getChildSessionHistory(
          projectId,
          c.req.param("sessionId"),
          c.req.param("childId"),
          { limit, before },
        ),
      );
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.post("/:id/sessions/:sessionId/messages", async (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.text !== "string") {
      return apiError(c, 400, "invalid_request", "text is required");
    }
    try {
      const session = svc.startTurn(projectId, c.req.param("sessionId"), body);
      return c.json(session);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "child_session_read_only") {
        return apiError(c, 403, "child_session_read_only", "AI 员工子会话不允许人工追问，仅支持由父会话 Agent 驱动");
      }
      return apiError(c, 404, "not_found");
    }
  });

  app.post("/:id/sessions/:sessionId/bash", async (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.command !== "string" || !body.command.trim()) {
      return apiError(c, 400, "invalid_request", "command is required");
    }
    try {
      const result = svc.startBashCommand(projectId, c.req.param("sessionId"), {
        command: body.command,
        excludeFromContext: body.excludeFromContext === true,
      });
      return c.json(result, 202);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "child_session_read_only") {
        return apiError(c, 403, "child_session_read_only", "AI 员工子会话不允许执行命令");
      }
      if (msg === "session_busy") {
        return apiError(c, 409, "session_busy", "当前会话有正在进行的回合或命令，请稍后再试");
      }
      if (msg === "invalid_request") {
        return apiError(c, 400, "invalid_request", "command is required");
      }
      return apiError(c, 404, "not_found");
    }
  });

  app.post("/:id/sessions/:sessionId/stop", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const session = svc.stopSession(projectId, c.req.param("sessionId"), true);
    if (!session) return apiError(c, 404, "not_found");
    return c.json(session);
  });

  app.post("/:id/sessions/:sessionId/interrupt", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const session = svc.stopSession(projectId, c.req.param("sessionId"), false);
    if (!session) return apiError(c, 404, "not_found");
    return c.json(session);
  });

  app.delete("/:id/sessions/:sessionId", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const deleteFilesParam = c.req.query("deleteFiles");
    const deleteFiles = deleteFilesParam === undefined ? true : deleteFilesParam !== "false";
    svc.deleteSession(projectId, c.req.param("sessionId"), { deleteFiles });
    return c.body(null, 204);
  });

  app.get("/:id/sessions/:sessionId/commands", async (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    try {
      const commands = await svc.listCommands(projectId, c.req.param("sessionId"));
      return c.json({ commands });
    } catch {
      return c.json({ commands: [] });
    }
  });

  app.get("/:id/sessions/:sessionId/turns/activity", (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    try {
      return c.json(svc.getTurnsActivity(projectId, c.req.param("sessionId")));
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.get("/:id/sessions/:sessionId/turns/:turnId/diff", async (c) => {
    const projectId = parseId(c.req.param("id"));
    if (!projectId) return apiError(c, 400, "invalid_id");
    const filePath = c.req.query("path")?.trim();
    if (!filePath) return apiError(c, 400, "invalid_request", "path is required");
    const oldPath = c.req.query("oldPath") || undefined;
    try {
      const diff = await svc.getTurnFileDiff(
        projectId,
        c.req.param("sessionId"),
        c.req.param("turnId"),
        filePath,
        oldPath,
      );
      return c.json(diff);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "snapshot_unavailable") {
        return apiError(c, 409, "snapshot_unavailable", "该轮未捕获精确快照或无法读取历史内容");
      }
      return apiError(c, 404, "not_found");
    }
  });

  // Interactions: Permission + Form reply
  app.post("/:id/sessions/:sessionId/permission/:requestId/reply", async (c) => {
    const requestId = c.req.param("requestId");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.decision) return apiError(c, 400, "invalid_request");
    const ok = svc.replyPermission(requestId, body.decision, body.message);
    if (!ok) return apiError(c, 410, "permission_expired");
    return c.body(null, 204);
  });

  app.post("/:id/sessions/:sessionId/form/:formId/reply", async (c) => {
    const formId = c.req.param("formId");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const ok = svc.replyForm(formId, body.answer ?? {}, body.action ?? "accept");
    if (!ok) return apiError(c, 410, "form_expired");
    return c.body(null, 204);
  });

  return app;
}
