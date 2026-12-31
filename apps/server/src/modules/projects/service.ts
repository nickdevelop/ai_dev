import { randomBytes } from "node:crypto";
import { guessContentType, spawnCompat } from "../../infra/runtime.ts";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { eq } from "drizzle-orm";
import { getAppConfig, projects, setAppConfig, worktrees, type AppDb } from "../../db/index.ts";
import { resolveSafeProjectPath, resolveSafeReadablePath } from "../../infra/fs-guard.ts";

export const TEMP_TASK_SYSTEM_KEY_PREFIX = "temp_task:";

export interface ProjectDto {
  id: number;
  name: string;
  path: string;
  isGit: boolean;
}

export interface ProjectDisplayConfig {
  order: number[];
  hidden: number[];
}

export interface FileTreeNode {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
}

export interface GitStatusItem {
  path: string;
  status: "modified" | "added" | "deleted" | "untracked" | "renamed";
  staged?: boolean;
}

export interface GitCommitItem {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  date: string;
  timestamp: number;
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".next",
  ".nuxt",
  "target",
  "__pycache__",
  ".venv",
]);

async function runGit(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const proc = spawnCompat(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } catch (err) {
    return { code: 127, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
  }
}

function isBinaryBuffer(buf: Uint8Array): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return true;
  }
  return false;
}

export class ProjectService {
  private previewTickets = new Map<string, { projectId: number; worktreeId: number; expiresAt: number }>();

  constructor(private appDb: AppDb) {}

  getDataDir(): string {
    return this.appDb.dataDir;
  }

  listProjects(): ProjectDto[] {
    const rows = this.appDb.db.select().from(projects).all();
    return rows
      .filter((r) => !r.isSystem)
      .map((r) => ({
        id: r.id,
        name: r.name,
        path: r.path,
        isGit: existsSync(join(r.path, ".git")),
      }));
  }

  getTempTasksRoot(): string {
    return resolve(this.appDb.dataDir, "temp-tasks");
  }

  private assertWithinTempTasksRoot(targetPath: string): string {
    const tempRoot = this.getTempTasksRoot();
    const resolvedTarget = resolve(targetPath);
    if (resolvedTarget === tempRoot || !resolvedTarget.startsWith(`${tempRoot}${sep}`)) {
      throw new Error("path_outside_temp_root");
    }
    if (existsSync(tempRoot) && existsSync(resolvedTarget)) {
      const realRoot = realpathSync(tempRoot);
      const realTarget = realpathSync(resolvedTarget);
      if (realTarget === realRoot || !realTarget.startsWith(`${realRoot}${sep}`)) {
        throw new Error("path_outside_temp_root");
      }
      return realTarget;
    }
    return resolvedTarget;
  }

  createTempTaskProject(sessionId: string, name = "临时任务"): ProjectDto {
    const cleanId = sessionId.trim();
    if (!cleanId || cleanId.includes("/") || cleanId.includes("\\") || cleanId.includes("..")) {
      throw new Error("invalid_session_id");
    }
    const dir = join(this.getTempTasksRoot(), cleanId);
    const systemKey = `${TEMP_TASK_SYSTEM_KEY_PREFIX}${cleanId}`;
    return this.ensureSystemProject(systemKey, name, dir);
  }

  isTempTaskProject(projectId: number): boolean {
    const row = this.appDb.db.select().from(projects).where(eq(projects.id, projectId)).get();
    return Boolean(row?.isSystem && row.systemKey.startsWith(TEMP_TASK_SYSTEM_KEY_PREFIX));
  }

  countTempTaskFiles(projectId: number, maxCount = 500): number {
    const row = this.appDb.db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!row?.isSystem || !row.systemKey.startsWith(TEMP_TASK_SYSTEM_KEY_PREFIX)) {
      return 0;
    }
    let dir: string;
    try {
      dir = this.assertWithinTempTasksRoot(row.path);
    } catch {
      return 0;
    }
    if (!existsSync(dir)) return 0;
    let count = 0;
    const walk = (current: string) => {
      if (count >= maxCount) return;
      let entries;
      try {
        entries = readdirSync(current, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (count >= maxCount) return;
        if (entry.name === ".git") continue;
        const full = join(current, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else {
          count++;
        }
      }
    };
    walk(dir);
    return count;
  }

  deleteTempTaskProject(projectId: number, deleteFiles: boolean): { deleted: boolean; dirDeleted: boolean } {
    const row = this.appDb.db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!row || !row.isSystem || !row.systemKey.startsWith(TEMP_TASK_SYSTEM_KEY_PREFIX)) {
      return { deleted: false, dirDeleted: false };
    }
    let dirDeleted = false;
    if (deleteFiles && row.path) {
      const safeDir = this.assertWithinTempTasksRoot(row.path);
      if (existsSync(safeDir)) {
        rmSync(safeDir, { recursive: true, force: true });
        dirDeleted = true;
      }
    }
    const res = this.appDb.db.delete(projects).where(eq(projects.id, projectId)).returning().all();
    return { deleted: res.length > 0, dirDeleted };
  }

  ensureSystemProject(systemKey: string, name: string, dir: string): ProjectDto {
    const absPath = resolve(dir.trim());
    mkdirSync(absPath, { recursive: true });
    const rows = this.appDb.db.select().from(projects).all();
    const existing = rows.find((r) => r.systemKey === systemKey || r.path === absPath);
    const now = new Date().toISOString();
    if (existing) {
      if (!existing.isSystem || existing.systemKey !== systemKey || existing.path !== absPath) {
        this.appDb.db
          .update(projects)
          .set({ isSystem: true, systemKey, path: absPath, name, updatedAt: now })
          .where(eq(projects.id, existing.id))
          .run();
      }
      return {
        id: existing.id,
        name,
        path: absPath,
        isGit: existsSync(join(absPath, ".git")),
      };
    }
    const inserted = this.appDb.db
      .insert(projects)
      .values({
        name,
        path: absPath,
        isGit: existsSync(join(absPath, ".git")),
        isSystem: true,
        systemKey,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return { id: inserted.id, name: inserted.name, path: inserted.path, isGit: inserted.isGit };
  }

  getProject(id: number): ProjectDto | null {
    const row = this.appDb.db.select().from(projects).where(eq(projects.id, id)).get();
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      path: row.path,
      isGit: existsSync(join(row.path, ".git")),
    };
  }

  getDisplayConfig(): ProjectDisplayConfig {
    return getAppConfig<ProjectDisplayConfig>(this.appDb, "projects.display_config", {
      order: [],
      hidden: [],
    });
  }

  updateDisplayConfig(cfg: ProjectDisplayConfig): ProjectDisplayConfig {
    const next: ProjectDisplayConfig = {
      order: Array.isArray(cfg.order) ? cfg.order.filter((n) => typeof n === "number") : [],
      hidden: Array.isArray(cfg.hidden) ? cfg.hidden.filter((n) => typeof n === "number") : [],
    };
    setAppConfig(this.appDb, "projects.display_config", next);
    return next;
  }

  registerProject(rawPath: string): ProjectDto {
    const absPath = resolve(rawPath.trim());
    if (!existsSync(absPath) || !statSync(absPath).isDirectory()) {
      throw new Error("directory_missing");
    }
    const existing = this.appDb.db.select().from(projects).where(eq(projects.path, absPath)).get();
    if (existing) {
      return {
        id: existing.id,
        name: existing.name,
        path: existing.path,
        isGit: existsSync(join(existing.path, ".git")),
      };
    }
    const now = new Date().toISOString();
    const isGit = existsSync(join(absPath, ".git"));
    const inserted = this.appDb.db
      .insert(projects)
      .values({
        name: basename(absPath) || absPath,
        path: absPath,
        isGit,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return { id: inserted.id, name: inserted.name, path: inserted.path, isGit };
  }

  createProject(parentDir: string, name: string): ProjectDto {
    const cleanName = name.trim();
    if (!cleanName || cleanName.includes("/") || cleanName.includes("\\") || cleanName === "..") {
      throw new Error("invalid_name");
    }
    const parentAbs = resolve(parentDir.trim());
    if (!existsSync(parentAbs) || !statSync(parentAbs).isDirectory()) {
      throw new Error("directory_missing");
    }
    const target = join(parentAbs, cleanName);
    mkdirSync(target, { recursive: true });
    return this.registerProject(target);
  }

  updateProjectName(id: number, name: string): ProjectDto | null {
    const clean = name.trim();
    if (!clean) throw new Error("invalid_name");
    const existing = this.appDb.db.select().from(projects).where(eq(projects.id, id)).get();
    if (!existing) return null;
    const updated = this.appDb.db
      .update(projects)
      .set({ name: clean, updatedAt: new Date().toISOString() })
      .where(eq(projects.id, id))
      .returning()
      .get();
    return {
      id: updated.id,
      name: updated.name,
      path: updated.path,
      isGit: existsSync(join(updated.path, ".git")),
    };
  }

  unregisterProject(id: number): boolean {
    const res = this.appDb.db.delete(projects).where(eq(projects.id, id)).returning().all();
    return res.length > 0;
  }

  resolveWorkspaceDir(projectId: number, worktreeId?: number): string {
    const proj = this.appDb.db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!proj) throw new Error("not_found");
    if (worktreeId && worktreeId > 0) {
      const wt = this.appDb.db.select().from(worktrees).where(eq(worktrees.id, worktreeId)).get();
      if (wt && wt.projectId === projectId) {
        return wt.path;
      }
    }
    return proj.path;
  }

  browseDirectories(rawPath?: string) {
    const target = rawPath?.trim() ? resolve(rawPath.trim()) : homedir();
    if (!existsSync(target) || !statSync(target).isDirectory()) {
      throw new Error("directory_missing");
    }
    const entries: Array<{ name: string; path: string }> = [];
    for (const entry of readdirSync(target, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) {
        entries.push({ name: entry.name, path: join(target, entry.name) });
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const parent = dirname(target);
    return {
      currentPath: target,
      parentPath: parent === target ? "" : parent,
      entries,
    };
  }

  // ---- Files ----

  getFileTree(projectId: number, relPath = "", worktreeId?: number): FileTreeNode[] {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const target = relPath ? resolveSafeProjectPath(root, relPath) : root;
    if (!existsSync(target) || !statSync(target).isDirectory()) {
      throw new Error("file_not_found");
    }
    const items: FileTreeNode[] = [];
    for (const dirent of readdirSync(target, { withFileTypes: true })) {
      if (dirent.name === ".git") continue;
      const full = join(target, dirent.name);
      const rel = relative(root, full).replace(/\\/g, "/");
      let size: number | undefined;
      let isDir = dirent.isDirectory();
      try {
        const st = lstatSync(full);
        if (!isDir) size = st.size;
      } catch {
        // ignore broken symlink
      }
      items.push({ name: dirent.name, path: rel, isDir, ...(size !== undefined ? { size } : {}) });
    }
    items.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return items;
  }

  searchFiles(projectId: number, query = "", limit = 50, worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const q = query.trim().toLowerCase();
    const out: Array<{ path: string; isDir: boolean }> = [];

    const walk = (dir: string, depth: number) => {
      if (out.length >= limit || depth > 8) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= limit) break;
        if (IGNORED_DIRS.has(e.name)) continue;
        const full = join(dir, e.name);
        const rel = relative(root, full).replace(/\\/g, "/");
        if (!q || rel.toLowerCase().includes(q)) {
          out.push({ path: rel, isDir: e.isDirectory() });
        }
        if (e.isDirectory()) {
          walk(full, depth + 1);
        }
      }
    };
    walk(root, 0);
    return out;
  }

  searchContent(
    projectId: number,
    query: string,
    limit = 50,
    worktreeId?: number,
    exts?: string[],
  ) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const extSet = exts && exts.length > 0 ? new Set(exts.map((e) => e.toLowerCase().replace(/^\./, ""))) : null;
    const matches: Array<{ path: string; line: number; content: string }> = [];

    const walk = (dir: string, depth: number) => {
      if (matches.length >= limit || depth > 8) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (matches.length >= limit) break;
        if (IGNORED_DIRS.has(e.name)) continue;
        const full = join(dir, e.name);
        if (e.isDirectory()) {
          walk(full, depth + 1);
        } else {
          if (extSet) {
            const ext = extname(e.name).toLowerCase().replace(/^\./, "");
            if (!extSet.has(ext)) continue;
          }
          try {
            const st = statSync(full);
            if (st.size > 512 * 1024) continue;
            const buf = readFileSync(full);
            if (isBinaryBuffer(buf)) continue;
            const text = buf.toString("utf8");
            const lines = text.split("\n");
            const rel = relative(root, full).replace(/\\/g, "/");
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].toLowerCase().includes(q)) {
                matches.push({ path: rel, line: i + 1, content: lines[i].slice(0, 300) });
                if (matches.length >= limit) break;
              }
            }
          } catch {
            // skip unreadable
          }
        }
      }
    };
    walk(root, 0);
    return matches;
  }

  getFileContent(projectId: number, relPath: string, worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const full = resolveSafeReadablePath(root, relPath);
    if (!existsSync(full) || statSync(full).isDirectory()) {
      throw new Error("file_not_found");
    }
    const st = statSync(full);
    const mimeType = guessContentType(full).split(";")[0]!;
    const maxBytes = 2 * 1024 * 1024;
    const truncated = st.size > maxBytes;
    const toRead = Math.min(st.size, maxBytes);
    const slice = Buffer.allocUnsafe(toRead);
    const fd = openSync(full, "r");
    let bytesRead = 0;
    try {
      while (bytesRead < toRead) {
        const n = readSync(fd, slice, bytesRead, toRead - bytesRead, bytesRead);
        if (n <= 0) break;
        bytesRead += n;
      }
    } finally {
      closeSync(fd);
    }
    const actual = bytesRead < toRead ? slice.subarray(0, bytesRead) : slice;
    const binary = isBinaryBuffer(actual);
    if (binary) {
      return {
        path: relPath,
        size: st.size,
        lines: 0,
        mimeType,
        isBinary: true,
        truncated: false,
      };
    }
    const content = actual.toString("utf8");
    return {
      path: relPath,
      size: st.size,
      lines: content.split("\n").length,
      mimeType,
      isBinary: false,
      content,
      truncated,
    };
  }

  updateFileContent(projectId: number, relPath: string, content: string, worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const full = resolveSafeProjectPath(root, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
    return this.getFileContent(projectId, relPath, worktreeId);
  }

  deleteFile(projectId: number, relPath: string, worktreeId?: number): void {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const full = resolveSafeProjectPath(root, relPath);
    if (full === root) throw new Error("invalid_target");
    if (!existsSync(full)) throw new Error("file_not_found");
    rmSync(full, { recursive: true, force: true });
  }

  createPreviewTicket(projectId: number, worktreeId = 0): string {
    const now = Date.now();
    // Sweep expired tickets and bound map size
    for (const [k, v] of this.previewTickets.entries()) {
      if (now > v.expiresAt) this.previewTickets.delete(k);
    }
    if (this.previewTickets.size > 500) {
      const overflow = this.previewTickets.size - 500;
      let removed = 0;
      for (const k of this.previewTickets.keys()) {
        this.previewTickets.delete(k);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
    const ticket = randomBytes(16).toString("hex");
    this.previewTickets.set(ticket, {
      projectId,
      worktreeId,
      expiresAt: now + 60 * 60 * 1000,
    });
    return ticket;
  }

  verifyPreviewTicket(ticket: string, projectId: number): { worktreeId: number } | null {
    const entry = this.previewTickets.get(ticket);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt || entry.projectId !== projectId) {
      this.previewTickets.delete(ticket);
      return null;
    }
    return { worktreeId: entry.worktreeId };
  }

  // ---- Git ----

  async getGitInfo(projectId: number, worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const top = await runGit(root, ["rev-parse", "--show-toplevel"]);
    if (top.code !== 0) {
      return { isGit: false };
    }
    const branchRes = await runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const statusRes = await runGit(root, ["status", "--porcelain"]);
    let ahead = 0;
    let behind = 0;
    const abRes = await runGit(root, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]);
    if (abRes.code === 0) {
      const parts = abRes.stdout.trim().split(/\s+/);
      behind = Number(parts[0]) || 0;
      ahead = Number(parts[1]) || 0;
    }
    return {
      isGit: true,
      branch: branchRes.stdout.trim(),
      dirty: statusRes.stdout.trim().length > 0,
      root: top.stdout.trim(),
      ahead,
      behind,
    };
  }

  async getGitStatus(projectId: number, commitRef?: string, worktreeId?: number): Promise<GitStatusItem[]> {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    if (commitRef) {
      const res = await runGit(root, ["diff-tree", "--no-commit-id", "--name-status", "-r", commitRef]);
      if (res.code !== 0) return [];
      const items: GitStatusItem[] = [];
      for (const line of res.stdout.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const [code, ...rest] = trimmed.split("\t");
        const p = rest[rest.length - 1];
        if (!p) continue;
        const status =
          code.startsWith("A")
            ? "added"
            : code.startsWith("D")
              ? "deleted"
              : code.startsWith("R")
                ? "renamed"
                : "modified";
        items.push({ path: p, status });
      }
      return items;
    }

    const res = await runGit(root, ["status", "--porcelain=v1"]);
    if (res.code !== 0) return [];
    const items: GitStatusItem[] = [];
    for (const line of res.stdout.split("\n")) {
      if (line.length < 4) continue;
      const x = line[0];
      const y = line[1];
      const filePath = line.slice(3).trim();
      const cleanPath = filePath.includes(" -> ") ? filePath.split(" -> ")[1] : filePath;
      if (x === "?" && y === "?") {
        items.push({ path: cleanPath, status: "untracked", staged: false });
        continue;
      }
      if (x !== " ") {
        items.push({
          path: cleanPath,
          status: x === "A" ? "added" : x === "D" ? "deleted" : x === "R" ? "renamed" : "modified",
          staged: true,
        });
      }
      if (y !== " ") {
        items.push({
          path: cleanPath,
          status: y === "D" ? "deleted" : "modified",
          staged: false,
        });
      }
    }
    return items;
  }

  async getGitCommits(projectId: number, limit = 30, worktreeId?: number): Promise<GitCommitItem[]> {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const fmt = "%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%at";
    const res = await runGit(root, ["log", `-n`, String(Math.min(200, Math.max(1, limit))), `--format=${fmt}`]);
    if (res.code !== 0) return [];
    const out: GitCommitItem[] = [];
    for (const line of res.stdout.split("\n")) {
      if (!line.trim()) continue;
      const [hash, shortHash, message, author, date, ts] = line.split("\x1f");
      out.push({
        hash,
        shortHash,
        message,
        author,
        date,
        timestamp: (Number(ts) || 0) * 1000,
      });
    }
    return out;
  }

  async getGitDiff(projectId: number, filePath: string, commitRef?: string, worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    let patch = "";
    let originalContent = "";
    let modifiedContent = "";

    if (commitRef) {
      const diffRes = await runGit(root, ["show", "--format=", commitRef, "--", filePath]);
      patch = diffRes.stdout;
      const origRes = await runGit(root, ["show", `${commitRef}^:${filePath}`]);
      if (origRes.code === 0) originalContent = origRes.stdout;
      const modRes = await runGit(root, ["show", `${commitRef}:${filePath}`]);
      if (modRes.code === 0) modifiedContent = modRes.stdout;
    } else {
      const diffRes = await runGit(root, ["diff", "HEAD", "--", filePath]);
      patch = diffRes.stdout;
      const origRes = await runGit(root, ["show", `HEAD:${filePath}`]);
      if (origRes.code === 0) originalContent = origRes.stdout;
      const full = resolveSafeProjectPath(root, filePath);
      if (existsSync(full) && !statSync(full).isDirectory()) {
        const buf = readFileSync(full);
        if (!isBinaryBuffer(buf)) modifiedContent = buf.toString("utf8");
      }
    }

    let additions = 0;
    let deletions = 0;
    for (const line of patch.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions++;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
    }

    return {
      path: filePath,
      status: originalContent ? (modifiedContent ? "modified" : "deleted") : "added",
      patch,
      originalContent,
      modifiedContent,
      additions,
      deletions,
      isBinary: patch.includes("Binary files "),
    };
  }

  async stageFiles(projectId: number, paths: string[], worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const args = paths.length > 0 ? ["add", "--", ...paths] : ["add", "-A"];
    const res = await runGit(root, args);
    if (res.code !== 0) throw new Error(res.stderr || "git add failed");
  }

  async unstageFiles(projectId: number, paths: string[], worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const args = paths.length > 0 ? ["reset", "HEAD", "--", ...paths] : ["reset", "HEAD"];
    const res = await runGit(root, args);
    if (res.code !== 0) throw new Error(res.stderr || "git reset failed");
  }

  async discardFile(projectId: number, filePath: string, worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const tracked = await runGit(root, ["ls-files", "--error-unmatch", "--", filePath]);
    if (tracked.code === 0) {
      const res = await runGit(root, ["checkout", "--", filePath]);
      if (res.code !== 0) throw new Error(res.stderr || "git checkout failed");
    } else {
      const full = resolveSafeProjectPath(root, filePath);
      if (existsSync(full)) rmSync(full, { recursive: true, force: true });
    }
  }

  async commitChanges(projectId: number, message: string, worktreeId?: number): Promise<GitCommitItem> {
    const cleanMsg = message.trim();
    if (!cleanMsg) throw new Error("empty_commit_message");
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const res = await runGit(root, ["commit", "-m", cleanMsg]);
    if (res.code !== 0) throw new Error(res.stderr || res.stdout || "git commit failed");
    const commits = await this.getGitCommits(projectId, 1, worktreeId);
    return (
      commits[0] ?? {
        hash: "",
        shortHash: "",
        message: cleanMsg,
        author: "",
        date: new Date().toISOString(),
        timestamp: Date.now(),
      }
    );
  }

  async getBranches(projectId: number, worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const currentRes = await runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const listRes = await runGit(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
    const branches = listRes.stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      branches,
      current: currentRes.stdout.trim(),
    };
  }

  async checkoutBranch(projectId: number, branch: string, create = false, worktreeId?: number) {
    const root = this.resolveWorkspaceDir(projectId, worktreeId);
    const args = create ? ["checkout", "-b", branch] : ["checkout", branch];
    const res = await runGit(root, args);
    if (res.code !== 0) throw new Error(res.stderr || "git checkout failed");
  }

  // ---- Worktrees ----

  listWorktrees(projectId: number) {
    const rows = this.appDb.db
      .select()
      .from(worktrees)
      .where(eq(worktrees.projectId, projectId))
      .all();
    return rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      path: r.path,
      branch: r.branch,
      baseBranch: r.baseBranch || undefined,
      available: existsSync(r.path),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  async createWorktree(
    projectId: number,
    body: { mode?: "new" | "existing"; branch?: string; baseBranch?: string; commit?: string; path?: string },
  ) {
    const proj = this.appDb.db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!proj) throw new Error("not_found");
    const branch = (body.branch ?? "").trim();
    if (!branch) throw new Error("invalid_branch_name");

    const safeBranch = branch.replace(/[^a-zA-Z0-9._-]/g, "-");
    const wtPath = body.path?.trim()
      ? resolve(body.path.trim())
      : join(dirname(proj.path), `${basename(proj.path)}-${safeBranch}`);

    const args =
      body.mode === "existing"
        ? ["worktree", "add", wtPath, branch]
        : ["worktree", "add", "-b", branch, wtPath, ...(body.commit ? [body.commit] : body.baseBranch ? [body.baseBranch] : [])];

    const res = await runGit(proj.path, args);
    if (res.code !== 0) throw new Error(res.stderr || "git worktree add failed");

    const now = new Date().toISOString();
    const inserted = this.appDb.db
      .insert(worktrees)
      .values({
        projectId,
        path: wtPath,
        branch,
        baseBranch: body.baseBranch ?? "",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    return {
      id: inserted.id,
      projectId: inserted.projectId,
      path: inserted.path,
      branch: inserted.branch,
      baseBranch: inserted.baseBranch || undefined,
      available: existsSync(inserted.path),
      createdAt: inserted.createdAt,
      updatedAt: inserted.updatedAt,
    };
  }

  async removeWorktree(projectId: number, worktreeId: number, deleteBranch = false) {
    const proj = this.appDb.db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!proj) throw new Error("not_found");
    const wt = this.appDb.db.select().from(worktrees).where(eq(worktrees.id, worktreeId)).get();
    if (!wt || wt.projectId !== projectId) throw new Error("worktree_not_found");

    if (existsSync(wt.path)) {
      const res = await runGit(proj.path, ["worktree", "remove", wt.path]);
      if (res.code !== 0) {
        throw new Error(res.stderr || "worktree_dirty");
      }
    }
    this.appDb.db.delete(worktrees).where(eq(worktrees.id, worktreeId)).run();

    let branchDeleted = false;
    let branchError: string | undefined;
    if (deleteBranch && wt.branch) {
      const del = await runGit(proj.path, ["branch", "-d", wt.branch]);
      if (del.code === 0) branchDeleted = true;
      else branchError = del.stderr.trim();
    }

    return {
      removed: true,
      branch: wt.branch,
      branchDeleted,
      ...(branchError ? { branchError } : {}),
    };
  }
}
