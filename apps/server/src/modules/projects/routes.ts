import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Hono } from "hono";
import { isAcpBackend } from "../../engines/acp/adapters.ts";
import { listPiCommands } from "../../engines/pi/engine.ts";
import { resolveSafeProjectPath, resolveSafeReadablePath } from "../../infra/fs-guard.ts";
import { apiError } from "../../infra/http.ts";
import { fileResponse } from "../../infra/runtime.ts";
import type { ProjectService } from "./service.ts";

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseWorktreeId(raw?: string): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export function createFsRoutes(svc: ProjectService): Hono {
  const app = new Hono();
  app.get("/browse", (c) => {
    try {
      return c.json(svc.browseDirectories(c.req.query("path") ?? ""));
    } catch (err) {
      return apiError(c, 400, "directory_missing", err instanceof Error ? err.message : String(err));
    }
  });
  return app;
}

export function createProjectRoutes(svc: ProjectService): Hono {
  const app = new Hono();

  app.get("/", (c) => c.json({ projects: svc.listProjects() }));

  app.get("/display-config", (c) => c.json(svc.getDisplayConfig()));

  app.put("/display-config", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    return c.json(svc.updateDisplayConfig(body));
  });

  app.post("/", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.path) return apiError(c, 400, "invalid_request", "路径不能为空");
    try {
      return c.json(svc.registerProject(body.path), 201);
    } catch (err) {
      const code = err instanceof Error ? err.message : "server_error";
      return apiError(c, 400, code);
    }
  });

  app.post("/create", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.parent || !body?.name) {
      return apiError(c, 400, "invalid_request", "父目录与项目名不能为空");
    }
    try {
      return c.json(svc.createProject(body.parent, body.name), 201);
    } catch (err) {
      const code = err instanceof Error ? err.message : "server_error";
      return apiError(c, 400, code);
    }
  });

  app.post("/:id/name", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.name) return apiError(c, 400, "invalid_name");
    try {
      const updated = svc.updateProjectName(id, body.name);
      if (!updated) return apiError(c, 404, "not_found");
      return c.json(updated);
    } catch (err) {
      return apiError(c, 400, err instanceof Error ? err.message : "invalid_name");
    }
  });

  app.post("/:id/unregister", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    svc.unregisterProject(id);
    return c.body(null, 204);
  });

  // Compatibility: instances (cut module returns empty list safely)
  app.get("/:id/instances", (c) => c.json({ instances: [] }));

  // Commands (builtin Pi exposes compact + skill:<name>; ACP commands come from active sessions only)
  app.get("/:id/commands", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const backend = c.req.query("backend")?.trim() || "";
    if (backend && isAcpBackend(backend)) {
      return c.json({ commands: [] });
    }
    try {
      const root = svc.resolveWorkspaceDir(id, parseWorktreeId(c.req.query("worktreeId")));
      const commands = await listPiCommands(root, svc.getDataDir());
      return c.json({ commands });
    } catch {
      return c.json({ commands: [] });
    }
  });

  // ---- Files ----

  app.get("/:id/files", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    try {
      const q = c.req.query("q") ?? "";
      const limit = Number(c.req.query("limit")) || 50;
      const wt = parseWorktreeId(c.req.query("worktreeId"));
      return c.json({ files: svc.searchFiles(id, q, limit, wt) });
    } catch (err) {
      return apiError(c, 404, err instanceof Error ? err.message : "not_found");
    }
  });

  app.get("/:id/files/search-content", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    try {
      const q = c.req.query("q") ?? "";
      const limit = Number(c.req.query("limit")) || 50;
      const wt = parseWorktreeId(c.req.query("worktreeId"));
      const extsRaw = c.req.query("exts");
      const exts = extsRaw ? extsRaw.split(",").filter(Boolean) : undefined;
      return c.json({ matches: svc.searchContent(id, q, limit, wt, exts) });
    } catch (err) {
      return apiError(c, 404, err instanceof Error ? err.message : "not_found");
    }
  });

  app.get("/:id/files/tree", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    try {
      const path = c.req.query("path") ?? "";
      const wt = parseWorktreeId(c.req.query("worktreeId"));
      return c.json({ tree: svc.getFileTree(id, path, wt) });
    } catch (err) {
      return apiError(c, 404, err instanceof Error ? err.message : "file_not_found");
    }
  });

  app.get("/:id/files/content", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const path = c.req.query("path") ?? "";
    if (!path) return apiError(c, 400, "invalid_request");
    try {
      return c.json(svc.getFileContent(id, path, parseWorktreeId(c.req.query("worktreeId"))));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "file_not_found";
      if (msg.startsWith("Path escapes project root")) {
        return apiError(c, 403, "path_escapes_project_root");
      }
      return apiError(c, 404, msg);
    }
  });

  app.put("/:id/files/content", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.path || typeof body.content !== "string") {
      return apiError(c, 400, "invalid_request");
    }
    try {
      return c.json(
        svc.updateFileContent(id, body.path, body.content, parseWorktreeId(c.req.query("worktreeId"))),
      );
    } catch (err) {
      return apiError(c, 400, err instanceof Error ? err.message : "invalid_target");
    }
  });

  app.get("/:id/files/raw", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const path = c.req.query("path") ?? "";
    if (!path) return apiError(c, 400, "invalid_request");
    try {
      const root = svc.resolveWorkspaceDir(id, parseWorktreeId(c.req.query("worktreeId")));
      const full = resolveSafeReadablePath(root, path);
      if (!existsSync(full) || statSync(full).isDirectory()) return apiError(c, 404, "file_not_found");
      return fileResponse(full);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.startsWith("Path escapes project root")) {
        return apiError(c, 403, "path_escapes_project_root");
      }
      return apiError(c, 404, "file_not_found");
    }
  });

  app.get("/:id/files/download", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const path = c.req.query("path") ?? "";
    if (!path) return apiError(c, 400, "invalid_request");
    try {
      const root = svc.resolveWorkspaceDir(id, parseWorktreeId(c.req.query("worktreeId")));
      const full = resolveSafeReadablePath(root, path);
      if (!existsSync(full) || statSync(full).isDirectory()) return apiError(c, 404, "file_not_found");
      return fileResponse(full, undefined, {
        "Content-Disposition": `attachment; filename="${encodeURIComponent(basename(full))}"`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.startsWith("Path escapes project root")) {
        return apiError(c, 403, "path_escapes_project_root");
      }
      return apiError(c, 404, "file_not_found");
    }
  });

  app.post("/:id/files/upload", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const targetRel = c.req.query("path") ?? "";
    const wt = parseWorktreeId(c.req.query("worktreeId"));
    try {
      const root = svc.resolveWorkspaceDir(id, wt);
      const destDir = targetRel ? resolveSafeProjectPath(root, targetRel) : root;
      mkdirSync(destDir, { recursive: true });

      const form = await c.req.formData();
      const files = form.getAll("file");
      const uploaded: string[] = [];
      for (const item of files) {
        if (item instanceof File) {
          const safeName = basename(item.name);
          const outPath = resolveSafeProjectPath(root, join(targetRel, safeName));
          mkdirSync(dirname(outPath), { recursive: true });
          const buf = Buffer.from(await item.arrayBuffer());
          writeFileSync(outPath, buf);
          uploaded.push(join(targetRel, safeName).replace(/\\/g, "/"));
        }
      }
      return c.json({ ok: true, uploaded });
    } catch (err) {
      return apiError(c, 400, "invalid_upload_payload", err instanceof Error ? err.message : String(err));
    }
  });

  app.delete("/:id/files", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const path = c.req.query("path") ?? "";
    if (!path) return apiError(c, 400, "invalid_request");
    try {
      svc.deleteFile(id, path, parseWorktreeId(c.req.query("worktreeId")));
      return c.json({ ok: true });
    } catch (err) {
      return apiError(c, 400, err instanceof Error ? err.message : "file_not_found");
    }
  });

  app.post("/:id/files/preview-ticket", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const wt = parseWorktreeId(c.req.query("worktreeId")) ?? 0;
    return c.json({ ticket: svc.createPreviewTicket(id, wt) });
  });

  app.get("/:id/files/preview/:ticket/*", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const ticket = c.req.param("ticket");
    const verified = svc.verifyPreviewTicket(ticket, id);
    if (!verified) return apiError(c, 403, "unauthorized");
    const prefix = `/api/projects/${id}/files/preview/${ticket}/`;
    let rawRel: string;
    try {
      rawRel = decodeURIComponent(c.req.path.slice(prefix.length));
    } catch {
      return apiError(c, 400, "invalid_path", "Malformed URL encoding");
    }
    try {
      const root = svc.resolveWorkspaceDir(id, verified.worktreeId || undefined);
      const full = resolveSafeProjectPath(root, rawRel);
      if (!existsSync(full) || statSync(full).isDirectory()) return apiError(c, 404, "file_not_found");
      return fileResponse(full);
    } catch {
      return apiError(c, 404, "file_not_found");
    }
  });

  // ---- Git ----

  app.get("/:id/git-info", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    try {
      return c.json(await svc.getGitInfo(id, parseWorktreeId(c.req.query("worktreeId"))));
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.get("/:id/git/status", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    try {
      const changes = await svc.getGitStatus(
        id,
        c.req.query("commit") ?? undefined,
        parseWorktreeId(c.req.query("worktreeId")),
      );
      return c.json({ changes });
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.get("/:id/git/commits", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    try {
      const limit = Number(c.req.query("limit")) || 30;
      const commits = await svc.getGitCommits(id, limit, parseWorktreeId(c.req.query("worktreeId")));
      return c.json({ commits });
    } catch {
      return apiError(c, 404, "not_found");
    }
  });

  app.get("/:id/git/diff", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const path = c.req.query("path") ?? "";
    if (!path) return apiError(c, 400, "invalid_request");
    try {
      return c.json(
        await svc.getGitDiff(
          id,
          path,
          c.req.query("commit") ?? undefined,
          parseWorktreeId(c.req.query("worktreeId")),
        ),
      );
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/:id/git/stage", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => ({ paths: [] }));
    try {
      await svc.stageFiles(id, Array.isArray(body?.paths) ? body.paths : [], parseWorktreeId(c.req.query("worktreeId")));
      return c.json({ ok: true });
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/:id/git/unstage", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => ({ paths: [] }));
    try {
      await svc.unstageFiles(id, Array.isArray(body?.paths) ? body.paths : [], parseWorktreeId(c.req.query("worktreeId")));
      return c.json({ ok: true });
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/:id/git/discard", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.path) return apiError(c, 400, "invalid_request");
    try {
      await svc.discardFile(id, body.path, parseWorktreeId(c.req.query("worktreeId")));
      return c.json({ ok: true });
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/:id/git/commit", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.message) return apiError(c, 400, "empty_commit_message");
    try {
      const commit = await svc.commitChanges(id, body.message, parseWorktreeId(c.req.query("worktreeId")));
      return c.json(commit);
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.get("/:id/git/branches", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    try {
      return c.json(await svc.getBranches(id, parseWorktreeId(c.req.query("worktreeId"))));
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/:id/git/branches", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.branch) return apiError(c, 400, "invalid_branch_name");
    try {
      await svc.checkoutBranch(id, body.branch, Boolean(body.create), parseWorktreeId(c.req.query("worktreeId")));
      return c.json({ ok: true });
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  // ---- Worktrees ----

  app.get("/:id/worktrees", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    return c.json({ worktrees: svc.listWorktrees(id) });
  });

  app.post("/:id/worktrees", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    try {
      return c.json(await svc.createWorktree(id, body), 201);
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.delete("/:id/worktrees/:wtId", async (c) => {
    const id = parseId(c.req.param("id"));
    const wtId = parseId(c.req.param("wtId"));
    if (!id || !wtId) return apiError(c, 400, "invalid_id");
    const deleteBranch = c.req.query("deleteBranch") === "true";
    try {
      return c.json(await svc.removeWorktree(id, wtId, deleteBranch));
    } catch (err) {
      return apiError(c, 400, "git_operation_failed", err instanceof Error ? err.message : String(err));
    }
  });

  return app;
}
