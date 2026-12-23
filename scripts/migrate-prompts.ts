/**
 * migrate-prompts.ts — 旧版平台（Go/GORM）prompts 表 → 新版平台（Bun/Drizzle）prompts 表迁移脚本
 *
 * 用法：
 *   bun scripts/migrate-prompts.ts <旧版 platform.db 路径> <新版 platform.db 路径> [--dry-run]
 *
 * 迁移策略：
 *   - 保留原 id（新版 prompts 表当前为空，且 agent_roles/chat_groups 等以 prompt_id 引用，
 *     保留 id 可保证未来按 id 引用时不断链）。
 *   - name 去重：目标库中已存在同名记录则跳过（新版 name 无唯一索引，业务上名称应唯一）。
 *   - type 归一化：仅接受 "flow"/"role"，其余一律归为 "role"（与新版 routes 逻辑一致）。
 *   - 时间戳归一化：旧版 GORM 写入的是纳秒精度 + 时区偏移格式
 *     （如 2026-10-19 09:46:16.845480739+08:00），新版为 ISO 毫秒格式（toISOString），
 *     此处截断至毫秒并转为 UTC ISO 字符串。
 *   - description/content 为空时分别置 ""，均 NOT NULL。
 */

import { Database } from "bun:sqlite";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const positional = args.filter((a) => !a.startsWith("--"));
const [srcPath, dstPath] = positional;

if (!srcPath || !dstPath) {
  console.error(
    "用法: bun scripts/migrate-prompts.ts <旧版 platform.db> <新版 platform.db> [--dry-run]",
  );
  process.exit(1);
}
for (const p of [srcPath, dstPath]) {
  const f = Bun.file(p);
  if (!(await f.exists())) {
    console.error(`[migrate-prompts] 数据库文件不存在: ${p}`);
    process.exit(1);
  }
}

/** 旧版 GORM 时间戳（纳秒 + 时区偏移）→ 新版 ISO 毫秒字符串 */
function toIso(raw: string | null): string {
  if (!raw) return new Date().toISOString();
  // 纳秒精度截断为毫秒（JS Date 无法解析 9 位小数秒）
  const normalized = raw.replace(
    /^(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})\.(\d{1,9})/,
    (_, base: string, frac: string) => `${base}.${frac.slice(0, 3).padEnd(3, "0")}`,
  );
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

const src = new Database(srcPath, { readonly: true });
const dst = new Database(dstPath);

const rows = src
  .query(
    `SELECT id, name, type, description, content, created_at, updated_at
     FROM prompts ORDER BY id`,
  )
  .all() as Array<{
    id: number;
    name: string;
    type: string;
    description: string | null;
    content: string | null;
    created_at: string | null;
    updated_at: string | null;
  }>;

const existingNames = new Set(
  (dst.query("SELECT name FROM prompts").all() as Array<{ name: string }>).map(
    (r) => r.name,
  ),
);
const existingIds = new Set(
  (dst.query("SELECT id FROM prompts").all() as Array<{ id: number }>).map(
    (r) => r.id,
  ),
);

type Migrated = {
  id: number;
  name: string;
  type: string;
  description: string;
  content: string;
  createdAt: string;
  updatedAt: string;
};

const toInsert: Migrated[] = [];
const skipped: Array<{ id: number; name: string; reason: string }> = [];

for (const r of rows) {
  const name = (r.name ?? "").trim();
  if (!name || !r.content) {
    skipped.push({ id: r.id, name, reason: "名称或内容为空，跳过" });
    continue;
  }
  if (existingNames.has(name)) {
    skipped.push({ id: r.id, name, reason: "目标库已存在同名记录，跳过" });
    continue;
  }
  if (existingIds.has(r.id)) {
    skipped.push({ id: r.id, name, reason: "目标库已存在同 id 记录，跳过" });
    continue;
  }
  toInsert.push({
    id: r.id,
    name,
    type: r.type === "flow" ? "flow" : "role",
    description: r.description ?? "",
    content: r.content,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  });
}

console.log(
  `[migrate-prompts] 源库 prompts=${rows.length} 待迁移=${toInsert.length} 跳过=${skipped.length} dry-run=${dryRun}`,
);
for (const s of skipped) {
  console.log(`  [跳过] id=${s.id} name=${s.name} —— ${s.reason}`);
}
if (dryRun) {
  for (const m of toInsert) {
    console.log(
      `  [待迁] id=${m.id} type=${m.type} name=${m.name} content=${m.content.length}字 updatedAt=${m.updatedAt}`,
    );
  }
  src.close();
  dst.close();
  process.exit(0);
}

const insert = dst.prepare(
  `INSERT INTO prompts (id, name, type, description, content, created_at, updated_at)
   VALUES ($id, $name, $type, $description, $content, $createdAt, $updatedAt)`,
);

dst.exec("BEGIN");
try {
  for (const m of toInsert) {
    insert.run(m);
  }
  // AUTOINCREMENT 表插入显式 rowid 时 SQLite 会自动推进 sqlite_sequence，此处兜底校正
  const maxId = (
    dst.query("SELECT MAX(id) AS m FROM prompts").get() as { m: number | null }
  ).m;
  if (maxId && maxId > 0) {
    const seq = dst
      .query("SELECT seq FROM sqlite_sequence WHERE name = 'prompts'")
      .get() as { seq: number } | null;
    if (seq) {
      dst.query(
        "UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'prompts'",
      ).run(maxId);
    } else {
      dst.query(
        "INSERT INTO sqlite_sequence (name, seq) VALUES ('prompts', ?)",
      ).run(maxId);
    }
  }
  dst.exec("COMMIT");
} catch (e) {
  dst.exec("ROLLBACK");
  throw e;
}

console.log(`[migrate-prompts] 完成，共迁移 ${toInsert.length} 条提示词`);
src.close();
dst.close();