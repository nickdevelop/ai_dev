import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import YAML from "yaml";
import { resolveSafeProjectPath } from "../../infra/fs-guard.ts";
import type { ProjectService } from "../projects/service.ts";

export const SKILLS_ASSISTANT_SYSTEM_KEY = "skills-assistant";

export interface SkillSummaryDto {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  kind: "directory" | "file";
  directory: string;
  absPath: string;
  entryFile: string;
  isSymlink: boolean;
  symlinkTarget?: string;
  updatedAt: string;
}

export interface SkillTreeNode {
  type: "folder" | "file";
  name: string;
  path: string;
  isText?: boolean;
  size?: number;
  updatedAt?: string;
  children?: SkillTreeNode[];
}

export interface SkillFileDetail {
  skillId: string;
  path: string;
  name: string;
  content: string;
  isText: boolean;
  tooLarge?: boolean;
  size: number;
  updatedAt: string;
}

const IGNORED_NAMES = new Set([".git", "node_modules", "__pycache__", ".DS_Store"]);
const MAX_EDITABLE_BYTES = 1024 * 1024; // 1 MB
const KNOWN_BINARY_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp",
  ".pdf", ".zip", ".tar", ".gz", ".7z", ".rar",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".mp3", ".mp4", ".wav", ".ogg", ".webm", ".mov",
  ".exe", ".dll", ".so", ".dylib", ".wasm", ".bin", ".pyc",
]);

function validateSkillId(raw: string): string {
  const id = raw.trim();
  if (!id || id === "." || id === ".." || id.includes("/") || id.includes("\\")) {
    throw new Error("invalid_skill_id");
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) {
    throw new Error("invalid_skill_id");
  }
  return id;
}

function normalizeRelPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  if (!cleaned) return "";
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.some((p) => p === "." || p === "..")) {
    throw new Error("invalid_path");
  }
  return parts.join("/");
}

function parseFrontmatterMeta(raw: string): { name?: string; description?: string } {
  const trimmed = raw.replace(/^\uFEFF/, "");
  const match = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  try {
    const parsed = (YAML.parse(match[1] ?? "") ?? {}) as Record<string, unknown>;
    const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : undefined;
    const description =
      typeof parsed.description === "string" && parsed.description.trim()
        ? parsed.description.trim()
        : undefined;
    return { name, description };
  } catch {
    // Fallback simple line parser if YAML has quirky syntax
    let name: string | undefined;
    let description: string | undefined;
    for (const line of (match[1] ?? "").split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      if (key === "name" && val) name = val;
      if (key === "description" && val) description = val;
    }
    return { name, description };
  }
}

function isLikelyTextFile(absPath: string, size: number): boolean {
  const ext = extname(absPath).toLowerCase();
  if (KNOWN_BINARY_EXTS.has(ext)) return false;
  if (size === 0) return true;
  if (size > MAX_EDITABLE_BYTES) return true; // handled separately via tooLarge
  try {
    const sampleSize = Math.min(size, 4096);
    const buf = readFileSync(absPath);
    for (let i = 0; i < Math.min(buf.length, sampleSize); i++) {
      if (buf[i] === 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function safeLstat(target: string) {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}

export class SkillsService {
  readonly enabledDir: string;
  readonly disabledDir: string;
  private assistantProjectId = 0;

  constructor(
    homeDir: string = homedir(),
    private readonly projects?: ProjectService,
    private readonly assistantBackend = "builtin",
  ) {
    this.enabledDir = resolve(join(homeDir, ".agents", "skills"));
    this.disabledDir = resolve(join(homeDir, ".agents", "skills-disabled"));
  }

  getWorkspaceInfo(): { assistantProjectId: number; assistantBackend: string; rootPath: string } {
    mkdirSync(this.enabledDir, { recursive: true });
    if (!this.assistantProjectId && this.projects) {
      const proj = this.projects.ensureSystemProject(
        SKILLS_ASSISTANT_SYSTEM_KEY,
        "技能库助手工作区",
        this.enabledDir,
      );
      this.assistantProjectId = proj.id;
    }
    return {
      assistantProjectId: this.assistantProjectId,
      assistantBackend: this.assistantBackend,
      rootPath: this.enabledDir,
    };
  }

  private displayDir(enabled: boolean, id: string, kind: "directory" | "file"): string {
    const base = enabled ? "~/.agents/skills" : "~/.agents/skills-disabled";
    return kind === "directory" ? `${base}/${id}/` : `${base}/${id}`;
  }

  private inspectEntry(rootDir: string, entryName: string, enabled: boolean): SkillSummaryDto | null {
    if (!entryName || entryName.startsWith(".")) return null;
    const entryPath = join(rootDir, entryName);
    const lst = safeLstat(entryPath);
    if (!lst) return null;

    const isSymlink = lst.isSymbolicLink();
    let symlinkTarget: string | undefined;
    if (isSymlink) {
      try {
        symlinkTarget = readlinkSync(entryPath);
      } catch {
        symlinkTarget = undefined;
      }
    }

    let st = lst;
    if (isSymlink) {
      try {
        st = statSync(entryPath);
      } catch {
        // Broken symlink: still expose so user can inspect/delete it cleanly
        return {
          id: entryName,
          name: entryName.replace(/\.md$/i, ""),
          description: "（软链接目标不存在或无法访问）",
          enabled,
          kind: entryName.toLowerCase().endsWith(".md") ? "file" : "directory",
          directory: this.displayDir(
            enabled,
            entryName,
            entryName.toLowerCase().endsWith(".md") ? "file" : "directory",
          ),
          absPath: entryPath,
          entryFile: entryName.toLowerCase().endsWith(".md") ? entryName : "SKILL.md",
          isSymlink: true,
          symlinkTarget,
          updatedAt: lst.mtime.toISOString(),
        };
      }
    }

    if (st.isDirectory()) {
      const skillFile = join(entryPath, "SKILL.md");
      let meta: { name?: string; description?: string } = {};
      let updatedAt = st.mtime.toISOString();
      if (existsSync(skillFile)) {
        try {
          meta = parseFrontmatterMeta(readFileSync(skillFile, "utf-8"));
          updatedAt = statSync(skillFile).mtime.toISOString();
        } catch {
          // ignore unreadable SKILL.md metadata
        }
      }
      return {
        id: entryName,
        name: meta.name || entryName,
        description: meta.description || "",
        enabled,
        kind: "directory",
        directory: this.displayDir(enabled, entryName, "directory"),
        absPath: entryPath,
        entryFile: "SKILL.md",
        isSymlink,
        symlinkTarget,
        updatedAt,
      };
    }

    if (st.isFile() && entryName.toLowerCase().endsWith(".md")) {
      let meta: { name?: string; description?: string } = {};
      try {
        meta = parseFrontmatterMeta(readFileSync(entryPath, "utf-8"));
      } catch {
        // ignore unreadable metadata
      }
      return {
        id: entryName,
        name: meta.name || entryName.replace(/\.md$/i, ""),
        description: meta.description || "",
        enabled,
        kind: "file",
        directory: this.displayDir(enabled, entryName, "file"),
        absPath: entryPath,
        entryFile: entryName,
        isSymlink,
        symlinkTarget,
        updatedAt: st.mtime.toISOString(),
      };
    }

    return null;
  }

  private locateSkill(rawId: string): { skill: SkillSummaryDto; baseDir: string } | null {
    const id = validateSkillId(rawId);
    const enabled = this.inspectEntry(this.enabledDir, id, true);
    if (enabled) return { skill: enabled, baseDir: this.enabledDir };
    const disabled = this.inspectEntry(this.disabledDir, id, false);
    if (disabled) return { skill: disabled, baseDir: this.disabledDir };
    return null;
  }

  private resolveWithinSkill(skill: SkillSummaryDto, relPath: string): string {
    const norm = normalizeRelPath(relPath);
    if (skill.kind === "file") {
      if (norm && norm !== skill.id) throw new Error("invalid_path");
      return skill.absPath;
    }
    if (!norm) return skill.absPath;
    let realSkillRoot = skill.absPath;
    try {
      realSkillRoot = realpathSync(skill.absPath);
    } catch {
      throw new Error("not_found");
    }
    return resolveSafeProjectPath(realSkillRoot, norm);
  }

  listSkills(): { skills: SkillSummaryDto[]; enabledDir: string; disabledDir: string } {
    const out: SkillSummaryDto[] = [];
    const scanDir = (dir: string, enabled: boolean) => {
      if (!existsSync(dir)) return;
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const entry of entries) {
        const dto = this.inspectEntry(dir, entry, enabled);
        if (dto) out.push(dto);
      }
    };

    scanDir(this.enabledDir, true);
    scanDir(this.disabledDir, false);

    out.sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return {
      skills: out,
      enabledDir: "~/.agents/skills",
      disabledDir: "~/.agents/skills-disabled",
    };
  }

  getSkill(id: string): SkillSummaryDto | null {
    return this.locateSkill(id)?.skill ?? null;
  }

  createSkill(input: { id: string; name?: string; description?: string }): SkillSummaryDto {
    const id = validateSkillId(input.id);
    if (this.locateSkill(id)) {
      throw new Error("already_exists");
    }
    const targetDir = join(this.enabledDir, id);
    if (safeLstat(targetDir)) {
      throw new Error("already_exists");
    }
    mkdirSync(targetDir, { recursive: true });

    const displayName = (input.name ?? "").trim() || id;
    const desc = (input.description ?? "").trim() || "请在此补充该技能的适用场景与触发条件。";
    const frontmatter = YAML.stringify({ name: displayName, description: desc }).trimEnd();
    const content = [
      "---",
      frontmatter,
      "---",
      "",
      `# ${displayName}`,
      "",
      "## 适用场景",
      "",
      "- 说明在什么情况下应该启用本技能。",
      "",
      "## 执行步骤",
      "",
      "1. 描述核心流程与约定。",
      "2. 列出需要检查或输出的要点。",
      "",
    ].join("\n");

    writeFileSync(join(targetDir, "SKILL.md"), content, "utf-8");
    const created = this.inspectEntry(this.enabledDir, id, true);
    if (!created) throw new Error("create_failed");
    return created;
  }

  setSkillEnabled(id: string, enabled: boolean): SkillSummaryDto {
    const located = this.locateSkill(id);
    if (!located) throw new Error("not_found");
    if (located.skill.enabled === enabled) return located.skill;

    const srcRoot = located.baseDir;
    const dstRoot = enabled ? this.enabledDir : this.disabledDir;
    mkdirSync(dstRoot, { recursive: true });

    const srcPath = join(srcRoot, located.skill.id);
    const dstPath = join(dstRoot, located.skill.id);
    if (safeLstat(dstPath)) {
      throw new Error("already_exists");
    }

    renameSync(srcPath, dstPath);
    const updated = this.inspectEntry(dstRoot, located.skill.id, enabled);
    if (!updated) throw new Error("toggle_failed");
    return updated;
  }

  deleteSkill(id: string): { deleted: boolean; wasSymlink: boolean } {
    const cleanId = validateSkillId(id);
    const located = this.locateSkill(cleanId);
    if (!located) return { deleted: false, wasSymlink: false };

    const abs = located.skill.absPath;
    const lst = safeLstat(abs);
    if (!lst) return { deleted: false, wasSymlink: false };

    if (lst.isSymbolicLink()) {
      unlinkSync(abs);
      return { deleted: true, wasSymlink: true };
    }
    rmSync(abs, { recursive: true, force: true });
    return { deleted: true, wasSymlink: false };
  }

  getTree(id: string): { skill: SkillSummaryDto; nodes: SkillTreeNode[] } {
    const located = this.locateSkill(id);
    if (!located) throw new Error("not_found");
    const { skill } = located;

    if (skill.kind === "file") {
      const lst = safeLstat(skill.absPath);
      if (!lst) return { skill, nodes: [] };
      let size = 0;
      let updatedAt = lst.mtime.toISOString();
      try {
        const st = statSync(skill.absPath);
        size = st.size;
        updatedAt = st.mtime.toISOString();
      } catch {
        // broken symlink
      }
      return {
        skill,
        nodes: [
          {
            type: "file",
            name: skill.id,
            path: skill.id,
            isText: true,
            size,
            updatedAt,
          },
        ],
      };
    }

    let realRoot: string;
    try {
      realRoot = realpathSync(skill.absPath);
    } catch {
      return { skill, nodes: [] };
    }

    const walk = (cur: string): SkillTreeNode[] => {
      let entries;
      try {
        entries = readdirSync(cur, { withFileTypes: true });
      } catch {
        return [];
      }
      const folders: SkillTreeNode[] = [];
      const files: SkillTreeNode[] = [];
      for (const entry of entries) {
        if (IGNORED_NAMES.has(entry.name)) continue;
        const full = join(cur, entry.name);
        const rel = relative(realRoot, full).replace(/\\/g, "/");
        if (entry.isDirectory()) {
          folders.push({
            type: "folder",
            name: entry.name,
            path: rel,
            children: walk(full),
          });
        } else if (entry.isFile()) {
          let size = 0;
          let updatedAt = "";
          try {
            const st = statSync(full);
            size = st.size;
            updatedAt = st.mtime.toISOString();
          } catch {
            continue;
          }
          files.push({
            type: "file",
            name: entry.name,
            path: rel,
            isText: isLikelyTextFile(full, size),
            size,
            updatedAt,
          });
        }
      }
      folders.sort((a, b) => a.name.localeCompare(b.name));
      files.sort((a, b) => {
        if (a.name === "SKILL.md") return -1;
        if (b.name === "SKILL.md") return 1;
        return a.name.localeCompare(b.name);
      });
      return [...folders, ...files];
    };

    return { skill, nodes: walk(realRoot) };
  }

  readFile(id: string, relPath: string): SkillFileDetail {
    const located = this.locateSkill(id);
    if (!located) throw new Error("not_found");
    const { skill } = located;
    const norm = normalizeRelPath(relPath || skill.entryFile);
    if (!norm) throw new Error("invalid_path");

    const abs = this.resolveWithinSkill(skill, norm);
    if (!existsSync(abs) || statSync(abs).isDirectory()) {
      throw new Error("not_found");
    }
    const st = statSync(abs);
    if (st.size > MAX_EDITABLE_BYTES) {
      return {
        skillId: skill.id,
        path: norm,
        name: basename(norm),
        content: "",
        isText: false,
        tooLarge: true,
        size: st.size,
        updatedAt: st.mtime.toISOString(),
      };
    }

    const isText = isLikelyTextFile(abs, st.size);
    if (!isText) {
      return {
        skillId: skill.id,
        path: norm,
        name: basename(norm),
        content: "",
        isText: false,
        size: st.size,
        updatedAt: st.mtime.toISOString(),
      };
    }

    return {
      skillId: skill.id,
      path: norm,
      name: basename(norm),
      content: readFileSync(abs, "utf-8"),
      isText: true,
      size: st.size,
      updatedAt: st.mtime.toISOString(),
    };
  }

  saveFile(id: string, relPath: string, content: string, createOnly = false): SkillFileDetail {
    const located = this.locateSkill(id);
    if (!located) throw new Error("not_found");
    const { skill } = located;
    const norm = normalizeRelPath(relPath || skill.entryFile);
    if (!norm) throw new Error("invalid_path");

    const abs = this.resolveWithinSkill(skill, norm);
    if (createOnly && existsSync(abs)) {
      throw new Error("already_exists");
    }
    mkdirSync(dirname(abs), { recursive: true });
    const tmpPath = `${abs}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmpPath, content, "utf-8");
      renameSync(tmpPath, abs);
    } catch (err) {
      rmSync(tmpPath, { force: true });
      throw err;
    }
    return this.readFile(skill.id, norm);
  }

  createDir(id: string, relPath: string): SkillTreeNode {
    const located = this.locateSkill(id);
    if (!located) throw new Error("not_found");
    const { skill } = located;
    if (skill.kind === "file") throw new Error("not_directory_skill");
    const norm = normalizeRelPath(relPath);
    if (!norm) throw new Error("invalid_path");

    const abs = this.resolveWithinSkill(skill, norm);
    mkdirSync(abs, { recursive: true });
    return {
      type: "folder",
      name: basename(norm),
      path: norm,
      children: [],
    };
  }

  renameNode(id: string, oldPath: string, newName: string) {
    const located = this.locateSkill(id);
    if (!located) throw new Error("not_found");
    const { skill } = located;
    if (skill.kind === "file") throw new Error("not_directory_skill");

    const normOld = normalizeRelPath(oldPath);
    const cleanName = newName.trim();
    if (!normOld || !cleanName || cleanName.includes("/") || cleanName.includes("\\") || cleanName === "." || cleanName === "..") {
      throw new Error("invalid_path");
    }
    const oldAbs = this.resolveWithinSkill(skill, normOld);
    if (!existsSync(oldAbs)) throw new Error("not_found");
    const isDir = statSync(oldAbs).isDirectory();
    const parentRel = dirname(normOld) === "." ? "" : dirname(normOld);
    const newPath = parentRel ? `${parentRel}/${cleanName}` : cleanName;
    const newAbs = this.resolveWithinSkill(skill, newPath);
    if (existsSync(newAbs) && newAbs !== oldAbs) throw new Error("already_exists");
    renameSync(oldAbs, newAbs);
    return {
      skillId: skill.id,
      oldPath: normOld,
      newPath,
      name: cleanName,
      type: (isDir ? "folder" : "file") as "folder" | "file",
    };
  }

  deleteNode(id: string, relPath: string): boolean {
    const located = this.locateSkill(id);
    if (!located) throw new Error("not_found");
    const { skill } = located;
    if (skill.kind === "file") throw new Error("not_directory_skill");

    const norm = normalizeRelPath(relPath);
    if (!norm) throw new Error("invalid_path");
    const abs = this.resolveWithinSkill(skill, norm);
    const realRoot = realpathSync(skill.absPath);
    if (abs === realRoot || !abs.startsWith(`${realRoot}${sep}`)) {
      throw new Error("invalid_path");
    }
    const lst = safeLstat(abs);
    if (!lst) return false;
    if (lst.isSymbolicLink()) {
      unlinkSync(abs);
      return true;
    }
    rmSync(abs, { recursive: true, force: true });
    return true;
  }
}
