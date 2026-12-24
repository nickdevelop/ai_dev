import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { eq } from "drizzle-orm";
import YAML from "yaml";
import { resolveSafeProjectPath } from "../../infra/fs-guard.ts";
import { knowledgeBases, type AppDb } from "../../db/index.ts";
import type { PlatformToolProvider } from "../mcp/service.ts";
import type { ProjectService } from "../projects/service.ts";

export const INBOX_SLUG = "inbox";
export const ORGANIZER_SYSTEM_KEY = "knowledge-organizer";

export interface KnowledgeBaseDto {
  id: number;
  slug: string;
  name: string;
  description: string;
  isInbox: boolean;
  sortOrder: number;
  docCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeTreeNode {
  type: "folder" | "file";
  name: string;
  path: string;
  updatedAt?: string;
  children?: KnowledgeTreeNode[];
}

export interface KnowledgeFrontmatter {
  title?: string;
  createdAt?: string;
  sourceSession?: string;
  tags?: string[];
  targetKb?: string;
  targetPath?: string;
  targetUrl?: string;
}

export interface KnowledgeDocDetail {
  kbSlug: string;
  path: string;
  name: string;
  content: string;
  frontmatter: KnowledgeFrontmatter;
  updatedAt: string;
}

export interface KnowledgeDocSuggestion {
  inboxPath: string;
  title: string;
  content: string;
  targetKb: string;
  targetPath: string;
  targetUrl: string;
  sourceSession?: string;
  tags?: string[];
  createdAt?: string;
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

function validateSlug(raw: string): string {
  const slug = raw.trim().toLowerCase();
  if (!slug || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) {
    throw new Error("invalid_slug");
  }
  return slug;
}

function parseFrontmatter(content: string): { frontmatter: KnowledgeFrontmatter; body: string } {
  const trimmed = content.replace(/^\uFEFF/, "");
  if (!trimmed.startsWith("---\n") && !trimmed.startsWith("---\r\n")) {
    return { frontmatter: {}, body: content };
  }
  const endIdx = trimmed.indexOf("\n---", 4);
  if (endIdx < 0) return { frontmatter: {}, body: content };
  const fmRaw = trimmed.slice(4, endIdx);
  const body = trimmed.slice(endIdx + 4).replace(/^\r?\n/, "");
  try {
    const parsed = (YAML.parse(fmRaw) ?? {}) as Record<string, unknown>;
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags.map((t) => String(t).trim()).filter(Boolean)
      : undefined;
    return {
      frontmatter: {
        title: parsed.title ? String(parsed.title) : undefined,
        createdAt: parsed.createdAt
          ? String(parsed.createdAt)
          : parsed.created_at
            ? String(parsed.created_at)
            : undefined,
        sourceSession: parsed.sourceSession
          ? String(parsed.sourceSession)
          : parsed.source_session
            ? String(parsed.source_session)
            : undefined,
        tags,
        targetKb: parsed.targetKb
          ? String(parsed.targetKb)
          : parsed.target_kb
            ? String(parsed.target_kb)
            : undefined,
        targetPath: parsed.targetPath
          ? String(parsed.targetPath)
          : parsed.target_path
            ? String(parsed.target_path)
            : undefined,
        targetUrl: parsed.targetUrl
          ? String(parsed.targetUrl)
          : parsed.target_url
            ? String(parsed.target_url)
            : undefined,
      },
      body,
    };
  } catch {
    return { frontmatter: {}, body: content };
  }
}

export class KnowledgeService {
  readonly rootDir: string;
  private organizerProjectId = 0;

  constructor(
    private readonly appDb: AppDb,
    private readonly projects: ProjectService,
    dataDir: string,
    private readonly organizerBackend = "builtin",
  ) {
    this.rootDir = resolve(join(dataDir, "knowledge"));
    mkdirSync(this.rootDir, { recursive: true });
    this.ensureInboxBase();
    this.syncAgentsMd();
  }

  private ensureInboxBase(): void {
    const existing = this.appDb.db
      .select()
      .from(knowledgeBases)
      .where(eq(knowledgeBases.slug, INBOX_SLUG))
      .get();
    mkdirSync(join(this.rootDir, INBOX_SLUG), { recursive: true });
    if (existing) return;
    const now = new Date().toISOString();
    this.appDb.db
      .insert(knowledgeBases)
      .values({
        slug: INBOX_SLUG,
        name: "收件箱",
        description: "临时收集与待整理知识草稿",
        isInbox: true,
        sortOrder: -100,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  getWorkspaceInfo(): { organizerProjectId: number; organizerBackend: string; rootPath: string } {
    if (!this.organizerProjectId) {
      const proj = this.projects.ensureSystemProject(
        ORGANIZER_SYSTEM_KEY,
        "知识库整理工作区",
        this.rootDir,
      );
      this.organizerProjectId = proj.id;
    }
    return {
      organizerProjectId: this.organizerProjectId,
      organizerBackend: this.organizerBackend,
      rootPath: this.rootDir,
    };
  }

  private kbDir(slug: string): string {
    const clean = validateSlug(slug);
    try {
      return resolveSafeProjectPath(this.rootDir, clean);
    } catch {
      throw new Error("invalid_path");
    }
  }

  private resolveSafePath(slug: string, relPath: string): string {
    const baseDir = this.kbDir(slug);
    const norm = normalizeRelPath(relPath);
    if (!norm) return baseDir;
    try {
      return resolveSafeProjectPath(baseDir, norm);
    } catch {
      throw new Error("invalid_path");
    }
  }

  private countDocs(dir: string): number {
    if (!existsSync(dir)) return 0;
    let count = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        count += this.countDocs(full);
      } else if (entry.isFile() && /\.(md|markdown|txt)$/i.test(entry.name)) {
        count += 1;
      }
    }
    return count;
  }

  private toDto(row: typeof knowledgeBases.$inferSelect): KnowledgeBaseDto {
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      isInbox: row.isInbox,
      sortOrder: row.sortOrder,
      docCount: this.countDocs(join(this.rootDir, row.slug)),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  listBases(): KnowledgeBaseDto[] {
    this.ensureInboxBase();
    const rows = this.appDb.db.select().from(knowledgeBases).all();
    rows.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    return rows.map((r) => this.toDto(r));
  }

  createBase(input: { slug: string; name: string; description?: string }): KnowledgeBaseDto {
    const slug = validateSlug(input.slug);
    const name = input.name.trim();
    if (!name) throw new Error("name_required");
    const existing = this.appDb.db
      .select()
      .from(knowledgeBases)
      .where(eq(knowledgeBases.slug, slug))
      .get();
    if (existing) throw new Error("already_exists");

    const now = new Date().toISOString();
    mkdirSync(this.kbDir(slug), { recursive: true });
    const inserted = this.appDb.db
      .insert(knowledgeBases)
      .values({
        slug,
        name,
        description: (input.description ?? "").trim(),
        isInbox: false,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    this.syncAgentsMd();
    return this.toDto(inserted);
  }

  updateBase(slug: string, input: { name: string; description?: string }): KnowledgeBaseDto | null {
    const clean = validateSlug(slug);
    const existing = this.appDb.db
      .select()
      .from(knowledgeBases)
      .where(eq(knowledgeBases.slug, clean))
      .get();
    if (!existing) return null;
    const name = input.name.trim() || existing.name;
    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(knowledgeBases)
      .set({
        name,
        description: input.description !== undefined ? input.description.trim() : existing.description,
        updatedAt: now,
      })
      .where(eq(knowledgeBases.slug, clean))
      .returning()
      .get();
    this.syncAgentsMd();
    return this.toDto(updated);
  }

  deleteBase(slug: string): boolean {
    const clean = validateSlug(slug);
    if (clean === INBOX_SLUG) throw new Error("inbox_locked");
    const existing = this.appDb.db
      .select()
      .from(knowledgeBases)
      .where(eq(knowledgeBases.slug, clean))
      .get();
    if (!existing) return false;
    this.appDb.db.delete(knowledgeBases).where(eq(knowledgeBases.slug, clean)).run();
    const dir = this.kbDir(clean);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    this.syncAgentsMd();
    return true;
  }

  getTree(slug: string): { kbSlug: string; docCount: number; nodes: KnowledgeTreeNode[] } {
    const clean = validateSlug(slug);
    const dir = this.kbDir(clean);
    mkdirSync(dir, { recursive: true });
    let docCount = 0;

    const walk = (cur: string): KnowledgeTreeNode[] => {
      const entries = readdirSync(cur, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));
      const folders: KnowledgeTreeNode[] = [];
      const files: KnowledgeTreeNode[] = [];
      for (const entry of entries) {
        const full = join(cur, entry.name);
        const rel = relative(dir, full).replace(/\\/g, "/");
        if (entry.isDirectory()) {
          folders.push({
            type: "folder",
            name: entry.name,
            path: rel,
            children: walk(full),
          });
        } else if (entry.isFile() && /\.(md|markdown|txt)$/i.test(entry.name)) {
          docCount += 1;
          const st = statSync(full);
          files.push({
            type: "file",
            name: entry.name,
            path: rel,
            updatedAt: st.mtime.toISOString(),
          });
        }
      }
      folders.sort((a, b) => a.name.localeCompare(b.name));
      files.sort((a, b) => a.name.localeCompare(b.name));
      return [...folders, ...files];
    };

    return { kbSlug: clean, docCount, nodes: walk(dir) };
  }

  readDoc(slug: string, relPath: string): KnowledgeDocDetail {
    const clean = validateSlug(slug);
    const norm = normalizeRelPath(relPath);
    if (!norm) throw new Error("invalid_path");
    const abs = this.resolveSafePath(clean, norm);
    if (!existsSync(abs) || statSync(abs).isDirectory()) {
      throw new Error("not_found");
    }
    const content = readFileSync(abs, "utf-8");
    const st = statSync(abs);
    const { frontmatter } = parseFrontmatter(content);
    return {
      kbSlug: clean,
      path: norm,
      name: basename(norm),
      content,
      frontmatter,
      updatedAt: st.mtime.toISOString(),
    };
  }

  saveDoc(slug: string, relPath: string, content: string, createOnly = false): KnowledgeDocDetail {
    const clean = validateSlug(slug);
    let norm = normalizeRelPath(relPath);
    if (!norm) throw new Error("invalid_path");
    if (!extname(norm)) norm = `${norm}.md`;
    const abs = this.resolveSafePath(clean, norm);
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
    return this.readDoc(clean, norm);
  }

  createDir(slug: string, relPath: string): KnowledgeTreeNode {
    const clean = validateSlug(slug);
    const norm = normalizeRelPath(relPath);
    if (!norm) throw new Error("invalid_path");
    const abs = this.resolveSafePath(clean, norm);
    mkdirSync(abs, { recursive: true });
    return { type: "folder", name: basename(norm), path: norm, children: [] };
  }

  renameNode(kbSlug: string, oldPath: string, newName: string) {
    const clean = validateSlug(kbSlug);
    const normOld = normalizeRelPath(oldPath);
    const cleanName = newName.trim();
    if (!normOld || !cleanName || cleanName.includes("/") || cleanName.includes("\\")) {
      throw new Error("invalid_path");
    }
    const oldAbs = this.resolveSafePath(clean, normOld);
    if (!existsSync(oldAbs)) throw new Error("not_found");
    const isDir = statSync(oldAbs).isDirectory();
    const parentRel = dirname(normOld) === "." ? "" : dirname(normOld);
    const newPath = parentRel ? `${parentRel}/${cleanName}` : cleanName;
    const newAbs = this.resolveSafePath(clean, newPath);
    if (existsSync(newAbs) && newAbs !== oldAbs) throw new Error("already_exists");
    renameSync(oldAbs, newAbs);
    return {
      kbSlug: clean,
      oldPath: normOld,
      newPath,
      name: cleanName,
      type: (isDir ? "folder" : "file") as "folder" | "file",
    };
  }

  moveNode(input: {
    sourceKbSlug: string;
    sourcePath: string;
    targetKbSlug: string;
    targetDir: string;
    newName?: string;
  }) {
    const srcSlug = validateSlug(input.sourceKbSlug);
    const dstSlug = validateSlug(input.targetKbSlug);
    const srcRel = normalizeRelPath(input.sourcePath);
    if (!srcRel) throw new Error("invalid_path");
    const srcAbs = this.resolveSafePath(srcSlug, srcRel);
    if (!existsSync(srcAbs)) throw new Error("not_found");
    const isDir = statSync(srcAbs).isDirectory();
    const name = (input.newName?.trim() || basename(srcRel)).replace(/[/\\]/g, "");
    const dstDirRel = normalizeRelPath(input.targetDir || "");
    const dstRel = dstDirRel ? `${dstDirRel}/${name}` : name;
    const dstAbs = this.resolveSafePath(dstSlug, dstRel);
    if (existsSync(dstAbs)) throw new Error("already_exists");
    mkdirSync(dirname(dstAbs), { recursive: true });
    renameSync(srcAbs, dstAbs);
    return {
      sourceKbSlug: srcSlug,
      sourcePath: srcRel,
      targetKbSlug: dstSlug,
      targetPath: dstRel,
      name,
      type: (isDir ? "folder" : "file") as "folder" | "file",
    };
  }

  deleteNode(slug: string, relPath: string): boolean {
    const clean = validateSlug(slug);
    const norm = normalizeRelPath(relPath);
    if (!norm) throw new Error("invalid_path");
    const abs = this.resolveSafePath(clean, norm);
    if (!existsSync(abs)) return false;
    rmSync(abs, { recursive: true, force: true });
    return true;
  }

  listSuggestions(targetKb: string, targetPath: string): KnowledgeDocSuggestion[] {
    const inboxDir = this.kbDir(INBOX_SLUG);
    if (!existsSync(inboxDir)) return [];
    const normTarget = normalizeRelPath(targetPath);
    const out: KnowledgeDocSuggestion[] = [];

    const scan = (cur: string) => {
      for (const entry of readdirSync(cur, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const full = join(cur, entry.name);
        if (entry.isDirectory()) {
          scan(full);
          continue;
        }
        if (!/\.(md|markdown|txt)$/i.test(entry.name)) continue;
        const content = readFileSync(full, "utf-8");
        const { frontmatter, body } = parseFrontmatter(content);
        if (
          frontmatter.targetKb === targetKb &&
          (!normTarget || normalizeRelPath(frontmatter.targetPath ?? "") === normTarget)
        ) {
          out.push({
            inboxPath: relative(inboxDir, full).replace(/\\/g, "/"),
            title: frontmatter.title || entry.name.replace(/\.md$/i, ""),
            content: body,
            targetKb: frontmatter.targetKb || targetKb,
            targetPath: frontmatter.targetPath || normTarget,
            targetUrl: frontmatter.targetUrl || "",
            sourceSession: frontmatter.sourceSession,
            tags: frontmatter.tags,
            createdAt: frontmatter.createdAt,
          });
        }
      }
    };
    scan(inboxDir);
    return out;
  }

  deleteSuggestion(inboxPath: string): boolean {
    return this.deleteNode(INBOX_SLUG, inboxPath);
  }

  searchDocs(query: string, kbSlug?: string, limit = 8): Array<{
    kbSlug: string;
    path: string;
    title: string;
    snippet: string;
    score: number;
  }> {
    const terms = query
      .toLowerCase()
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (terms.length === 0) return [];

    const bases = kbSlug
      ? this.listBases().filter((b) => b.slug === kbSlug)
      : this.listBases();
    const hits: Array<{ kbSlug: string; path: string; title: string; snippet: string; score: number }> = [];

    for (const base of bases) {
      const baseDir = this.kbDir(base.slug);
      if (!existsSync(baseDir)) continue;
      const walk = (cur: string) => {
        for (const entry of readdirSync(cur, { withFileTypes: true })) {
          if (entry.name.startsWith(".")) continue;
          const full = join(cur, entry.name);
          if (entry.isDirectory()) {
            walk(full);
            continue;
          }
          if (!/\.(md|markdown|txt)$/i.test(entry.name)) continue;
          const content = readFileSync(full, "utf-8");
          const rel = relative(baseDir, full).replace(/\\/g, "/");
          const lower = `${rel}\n${content}`.toLowerCase();
          let score = 0;
          for (const term of terms) {
            if (rel.toLowerCase().includes(term)) score += 3;
            let idx = lower.indexOf(term);
            while (idx !== -1) {
              score += 1;
              idx = lower.indexOf(term, idx + term.length);
            }
          }
          if (score > 0) {
            const { frontmatter, body } = parseFrontmatter(content);
            const firstMatch = lower.indexOf(terms[0]!);
            const start = Math.max(0, firstMatch - 80);
            const snippet = body.slice(start, start + 260).replace(/\s+/g, " ").trim();
            hits.push({
              kbSlug: base.slug,
              path: rel,
              title: frontmatter.title || entry.name.replace(/\.md$/i, ""),
              snippet,
              score,
            });
          }
        }
      };
      walk(baseDir);
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, Math.max(1, Math.min(limit, 25)));
  }

  syncAgentsMd(): void {
    const bases = this.appDb.db.select().from(knowledgeBases).all();
    const lines = [
      "# 平台知识库工作区指南",
      "",
      "本目录存放平台管理的本地 Markdown 知识库。",
      "",
      "## 知识库目录",
      ...bases.map((b) => `- \`${b.slug}/\` — **${b.name}**：${b.description || "无描述"}`),
      "",
      "## 整理规范",
      "- 文档使用标准 Markdown + YAML Frontmatter（`title`, `tags`, `createdAt`）。",
      "- 请勿直接删除用户未确认归档的原始资料。",
    ];
    writeFileSync(join(this.rootDir, "AGENTS.md"), lines.join("\n") + "\n", "utf-8");
  }

  buildMcpProvider(): PlatformToolProvider {
    return {
      slug: "knowledge",
      name: "平台知识库",
      description: "检索、读取与写入平台本地 Markdown 知识库文档",
      tools: [
        {
          name: "knowledge_list_bases",
          description: "列出所有可用的平台知识库及其文档数量",
          inputSchema: { type: "object", properties: {} },
          execute: () => ({ bases: this.listBases() }),
        },
        {
          name: "knowledge_list_tree",
          description: "列出指定知识库下的目录和 Markdown 文档树",
          inputSchema: {
            type: "object",
            properties: {
              kbSlug: { type: "string", description: "知识库 slug，例如 inbox" },
            },
            required: ["kbSlug"],
          },
          execute: (args) => this.getTree(String(args.kbSlug ?? INBOX_SLUG)),
        },
        {
          name: "knowledge_search",
          description: "按关键词全文检索平台知识库文档，返回最匹配的片段",
          inputSchema: {
            type: "object",
            properties: {
              query: { type: "string", description: "检索关键词" },
              kbSlug: { type: "string", description: "可选，限定单个知识库 slug" },
              limit: { type: "number", description: "最大返回条数，默认 8" },
            },
            required: ["query"],
          },
          execute: (args) => ({
            results: this.searchDocs(
              String(args.query ?? ""),
              args.kbSlug ? String(args.kbSlug) : undefined,
              Number(args.limit) || 8,
            ),
          }),
        },
        {
          name: "knowledge_read_doc",
          description: "读取指定知识库中某篇 Markdown 文档的完整内容",
          inputSchema: {
            type: "object",
            properties: {
              kbSlug: { type: "string", description: "知识库 slug" },
              path: { type: "string", description: "文档相对路径，例如 guide/setup.md" },
            },
            required: ["kbSlug", "path"],
          },
          execute: (args) => this.readDoc(String(args.kbSlug ?? ""), String(args.path ?? "")),
        },
        {
          name: "knowledge_write_doc",
          description: "向指定知识库创建或更新一篇 Markdown 文档",
          inputSchema: {
            type: "object",
            properties: {
              kbSlug: { type: "string", description: "知识库 slug，默认 inbox" },
              path: { type: "string", description: "文档相对路径，例如 notes/summary.md" },
              content: { type: "string", description: "Markdown 文档正文" },
            },
            required: ["path", "content"],
          },
          execute: (args) =>
            this.saveDoc(
              String(args.kbSlug || INBOX_SLUG),
              String(args.path ?? ""),
              String(args.content ?? ""),
            ),
        },
      ],
    };
  }
}
