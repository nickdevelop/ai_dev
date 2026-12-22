import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import type { KnowledgeService } from "./service.ts";

export function createKnowledgeRoutes(svc: KnowledgeService): Hono {
  const app = new Hono();

  app.get("/workspace", (c) => c.json(svc.getWorkspaceInfo()));

  app.get("/bases", (c) => c.json({ bases: svc.listBases() }));

  app.post("/bases", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      slug?: string;
      name?: string;
      description?: string;
    };
    try {
      const created = svc.createBase({
        slug: body.slug ?? "",
        name: body.name ?? "",
        description: body.description ?? "",
      });
      return c.json(created, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "知识库标识已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.put("/bases/:slug", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      description?: string;
    };
    try {
      const updated = svc.updateBase(c.req.param("slug"), {
        name: body.name ?? "",
        description: body.description,
      });
      if (!updated) return apiError(c, 404, "not_found", "知识库不存在");
      return c.json(updated);
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.delete("/bases/:slug", (c) => {
    try {
      const deleted = svc.deleteBase(c.req.param("slug"));
      if (!deleted) return apiError(c, 404, "not_found", "知识库不存在");
      return c.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "inbox_locked") return apiError(c, 409, "inbox_locked", "默认收件箱不可删除");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.get("/bases/:slug/tree", (c) => {
    try {
      return c.json(svc.getTree(c.req.param("slug")));
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.get("/bases/:slug/doc", (c) => {
    const docPath = c.req.query("path") ?? "";
    try {
      return c.json(svc.readDoc(c.req.param("slug"), docPath));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "文档不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.put("/bases/:slug/doc", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      path?: string;
      content?: string;
      createOnly?: boolean;
    };
    try {
      const saved = svc.saveDoc(
        c.req.param("slug"),
        body.path ?? "",
        body.content ?? "",
        Boolean(body.createOnly),
      );
      return c.json(saved);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "文档已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.post("/bases/:slug/dirs", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { path?: string };
    try {
      return c.json(svc.createDir(c.req.param("slug"), body.path ?? ""), 201);
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.delete("/bases/:slug/nodes", (c) => {
    const nodePath = c.req.query("path") ?? "";
    try {
      const deleted = svc.deleteNode(c.req.param("slug"), nodePath);
      return c.json({ deleted });
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.get("/bases/:slug/suggestions", (c) => {
    const docPath = c.req.query("path") ?? "";
    try {
      return c.json({ suggestions: svc.listSuggestions(c.req.param("slug"), docPath) });
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.delete("/suggestions", (c) => {
    const inboxPath = c.req.query("inboxPath") ?? "";
    try {
      return c.json({ deleted: svc.deleteSuggestion(inboxPath) });
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/nodes/rename", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      kbSlug?: string;
      oldPath?: string;
      newName?: string;
    };
    try {
      return c.json(svc.renameNode(body.kbSlug ?? "", body.oldPath ?? "", body.newName ?? ""));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "节点不存在");
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "目标名称已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.post("/nodes/move", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      sourceKbSlug?: string;
      sourcePath?: string;
      targetKbSlug?: string;
      targetDir?: string;
      newName?: string;
    };
    try {
      return c.json(
        svc.moveNode({
          sourceKbSlug: body.sourceKbSlug ?? "",
          sourcePath: body.sourcePath ?? "",
          targetKbSlug: body.targetKbSlug ?? "",
          targetDir: body.targetDir ?? "",
          newName: body.newName,
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "not_found") return apiError(c, 404, "not_found", "源节点不存在");
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "目标路径已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  return app;
}
