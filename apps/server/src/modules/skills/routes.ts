import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import type { SkillsService } from "./service.ts";

export function createSkillsRoutes(svc: SkillsService): Hono {
  const app = new Hono();

  app.get("/workspace", (c) => c.json(svc.getWorkspaceInfo()));

  app.get("/", (c) => c.json(svc.listSkills()));

  app.post("/", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      description?: string;
    };
    try {
      const created = svc.createSkill({
        id: body.id ?? "",
        name: body.name,
        description: body.description,
      });
      return c.json(created, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "技能标识已存在");
      if (msg === "invalid_skill_id") {
        return apiError(c, 400, "invalid_skill_id", "技能标识仅支持字母、数字、点、短横线与下划线");
      }
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.get("/:id", (c) => {
    try {
      return c.json(svc.getTree(c.req.param("id")));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "技能不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.post("/:id/toggle", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { enabled?: boolean } | null;
    if (!body || typeof body.enabled !== "boolean") {
      return apiError(c, 400, "invalid_request", "enabled (boolean) is required");
    }
    try {
      return c.json(svc.setSkillEnabled(c.req.param("id"), body.enabled));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "技能不存在");
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "目标目录已存在同名技能");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const res = svc.deleteSkill(c.req.param("id"));
      if (!res.deleted) return apiError(c, 404, "not_found", "技能不存在");
      return c.json(res);
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.get("/:id/tree", (c) => {
    try {
      return c.json(svc.getTree(c.req.param("id")));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "技能不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.get("/:id/file", (c) => {
    const filePath = c.req.query("path") ?? "";
    try {
      return c.json(svc.readFile(c.req.param("id"), filePath));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "文件不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.put("/:id/file", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      path?: string;
      content?: string;
      createOnly?: boolean;
    };
    try {
      const saved = svc.saveFile(
        c.req.param("id"),
        body.path ?? "",
        body.content ?? "",
        Boolean(body.createOnly),
      );
      return c.json(saved);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "技能不存在");
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "文件已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.post("/:id/dirs", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { path?: string };
    try {
      return c.json(svc.createDir(c.req.param("id"), body.path ?? ""), 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "技能不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.post("/:id/nodes/rename", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      oldPath?: string;
      newName?: string;
    };
    try {
      return c.json(svc.renameNode(c.req.param("id"), body.oldPath ?? "", body.newName ?? ""));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "节点不存在");
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "目标名称已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.delete("/:id/nodes", (c) => {
    const nodePath = c.req.query("path") ?? "";
    try {
      return c.json({ deleted: svc.deleteNode(c.req.param("id"), nodePath) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "技能不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  return app;
}
