import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { extractTablesRelationalConfig, createTableRelationsHelpers } from "drizzle-orm/relations";
import { BaseSQLiteDatabase, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { SQLiteBunSession } from "drizzle-orm/bun-sqlite/session";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { BlobStore } from "./blobs.ts";
import * as schema from "./schema.ts";

export interface SqliteLikeStatement<T = unknown, P extends unknown[] = unknown[]> {
  get: (...params: P) => T | null | undefined;
  all: (...params: P) => T[];
  run: (...params: P) => unknown;
}

export interface SqliteLike {
  exec: (sql: string) => unknown;
  query: <T = unknown, P extends unknown[] = unknown[]>(sql: string) => SqliteLikeStatement<T, P>;
  close: () => void;
}

export interface AppDb {
  sqlite: SqliteLike;
  db: BunSQLiteDatabase<typeof schema>;
  blobs: BlobStore;
  dataDir: string;
  close: () => void;
}

const INIT_SQL = `
CREATE TABLE IF NOT EXISTS app_configs (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT NOT NULL DEFAULT '',
  secret_ref TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS models (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id INTEGER NOT NULL REFERENCES model_services(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  name TEXT NOT NULL,
  model_type TEXT NOT NULL DEFAULT 'llm',
  supports_text INTEGER NOT NULL DEFAULT 1,
  supports_image INTEGER NOT NULL DEFAULT 0,
  supports_tools INTEGER NOT NULL DEFAULT 1,
  reasoning INTEGER NOT NULL DEFAULT 0,
  default_thinking_level TEXT NOT NULL DEFAULT '',
  api TEXT NOT NULL DEFAULT '',
  thinking_level_map_json TEXT NOT NULL DEFAULT '{}',
  compat_json TEXT NOT NULL DEFAULT '{}',
  context_tokens INTEGER NOT NULL DEFAULT 128000,
  output_tokens INTEGER NOT NULL DEFAULT 8192,
  dimensions INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_configs (
  backend TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  path TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT '',
  idle_timeout_minutes INTEGER NOT NULL DEFAULT 30,
  permission_mode TEXT NOT NULL DEFAULT 'default',
  history_mode TEXT NOT NULL DEFAULT 'auto',
  subagent_models_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_models (
  backend TEXT NOT NULL,
  model_id TEXT NOT NULL,
  name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  variants_json TEXT NOT NULL DEFAULT '[]',
  context_limit INTEGER,
  supports_images INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (backend, model_id)
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  is_git INTEGER NOT NULL DEFAULT 0,
  is_system INTEGER NOT NULL DEFAULT 0,
  system_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS worktrees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  branch TEXT NOT NULL,
  base_branch TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'agent',
  backend TEXT NOT NULL,
  instance_id TEXT NOT NULL DEFAULT '',
  native_session_id TEXT NOT NULL DEFAULT '',
  worktree_id INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  thinking_level TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  permission_mode TEXT NOT NULL DEFAULT 'default',
  execution_mode TEXT NOT NULL DEFAULT 'build',
  status TEXT NOT NULL DEFAULT 'active',
  parent_session_id TEXT NOT NULL DEFAULT '',
  session_kind TEXT NOT NULL DEFAULT 'normal',
  created_by_tool TEXT NOT NULL DEFAULT '',
  role_id INTEGER NOT NULL DEFAULT 0,
  mcp_tags_json TEXT NOT NULL DEFAULT '[]',
  usage_snapshot_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  type TEXT NOT NULL,
  turn_id TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_events_sid_seq ON session_events(session_id, sequence);

CREATE TABLE IF NOT EXISTS session_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  user_event_seq INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  workspace_key TEXT NOT NULL DEFAULT '',
  before_tree TEXT NOT NULL DEFAULT '',
  after_tree TEXT NOT NULL DEFAULT '',
  total_files INTEGER NOT NULL DEFAULT 0,
  total_additions INTEGER NOT NULL DEFAULT 0,
  total_deletions INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_session_turns_session ON session_turns(session_id, user_event_seq);

CREATE TABLE IF NOT EXISTS session_turn_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id TEXT NOT NULL REFERENCES session_turns(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  old_path TEXT,
  status TEXT NOT NULL,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  is_binary INTEGER NOT NULL DEFAULT 0,
  touched_in_turn INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_session_turn_files_turn ON session_turn_files(turn_id);

CREATE TABLE IF NOT EXISTS pi_session_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  entry_type TEXT NOT NULL,
  entry_id TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pi_session_entries_sid_seq ON pi_session_entries(session_id, sequence);

CREATE TABLE IF NOT EXISTS chat_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  default_model_id INTEGER,
  prompt_id INTEGER,
  system_prompt TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  show_in_float INTEGER NOT NULL DEFAULT 0,
  enable_platform_tools INTEGER NOT NULL DEFAULT 0,
  max_tool_steps INTEGER NOT NULL DEFAULT 12,
  enable_mcp INTEGER NOT NULL DEFAULT 0,
  enabled_mcp_servers_json TEXT NOT NULL DEFAULT '[]',
  system_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER,
  prompt_id INTEGER,
  title TEXT NOT NULL DEFAULT '新对话',
  model_id INTEGER NOT NULL DEFAULT 0,
  model_name TEXT NOT NULL DEFAULT '',
  thinking_level TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'complete',
  model_id INTEGER,
  model_name TEXT NOT NULL DEFAULT '',
  thinking_level TEXT NOT NULL DEFAULT '',
  usage_json TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_cid ON chat_messages(chat_id, id);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'external',
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  transport TEXT NOT NULL DEFAULT 'stdio',
  enabled INTEGER NOT NULL DEFAULT 1,
  command TEXT NOT NULL DEFAULT '',
  args_json TEXT NOT NULL DEFAULT '[]',
  cwd TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  timeout_seconds INTEGER NOT NULL DEFAULT 30,
  env_enc TEXT NOT NULL DEFAULT '',
  headers_enc TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'disconnected',
  last_error TEXT NOT NULL DEFAULT '',
  tools_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_tool_configs (
  server_slug TEXT NOT NULL,
  raw_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  alias TEXT NOT NULL DEFAULT '',
  custom_description TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (server_slug, raw_name)
);

CREATE TABLE IF NOT EXISTS mcp_tags (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'custom',
  role_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employee_mcp_tools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_name TEXT NOT NULL UNIQUE,
  role_id INTEGER NOT NULL REFERENCES agent_roles(id) ON DELETE CASCADE,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  tags_json TEXT NOT NULL DEFAULT '[]',
  timeout_seconds INTEGER NOT NULL DEFAULT 900,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'role',
  description TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_bases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_inbox INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL DEFAULT 'global',
  project_id INTEGER NOT NULL DEFAULT 0,
  category TEXT NOT NULL DEFAULT 'fact',
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  importance INTEGER NOT NULL DEFAULT 3,
  source TEXT NOT NULL DEFAULT 'manual',
  source_session_id TEXT NOT NULL DEFAULT '',
  dedup_key TEXT NOT NULL DEFAULT '',
  embedding_blob BLOB,
  embedding_model TEXT NOT NULL DEFAULT '',
  embedding_dim INTEGER NOT NULL DEFAULT 0,
  hit_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_scope_proj ON memories(scope, project_id);

CREATE TABLE IF NOT EXISTS agent_roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  backend TEXT NOT NULL DEFAULT 'builtin',
  model TEXT NOT NULL DEFAULT '',
  prompt_id INTEGER NOT NULL DEFAULT 0,
  system_prompt TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  orchestrator_model TEXT NOT NULL DEFAULT '',
  orchestrator_prompt TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS group_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES agent_groups(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES agent_roles(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(group_id, role_id)
);
CREATE INDEX IF NOT EXISTS idx_group_members_gid ON group_members(group_id, sort_order);

CREATE TABLE IF NOT EXISTS group_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES agent_groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  project_id INTEGER NOT NULL,
  worktree_id INTEGER NOT NULL DEFAULT 0,
  prompt TEXT NOT NULL DEFAULT '',
  schedule_type TEXT NOT NULL DEFAULT 'manual',
  scheduled_at TEXT NOT NULL DEFAULT '',
  cron_expr TEXT NOT NULL DEFAULT '',
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT NOT NULL DEFAULT '',
  next_run_at TEXT NOT NULL DEFAULT '',
  last_run_status TEXT NOT NULL DEFAULT 'idle',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_tasks_gid ON group_tasks(group_id, id);

CREATE TABLE IF NOT EXISTS flow_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  group_id INTEGER NOT NULL DEFAULT 0,
  project_id INTEGER NOT NULL,
  worktree_id INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  current_step INTEGER NOT NULL DEFAULT 0,
  max_steps INTEGER NOT NULL DEFAULT 20,
  orchestrator_model TEXT NOT NULL DEFAULT '',
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  prompt TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_flow_runs_task ON flow_runs(task_id, id);

CREATE TABLE IF NOT EXISTS flow_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES flow_runs(id) ON DELETE CASCADE,
  sender_type TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  role_id INTEGER NOT NULL DEFAULT 0,
  target_role_id INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'complete',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flow_messages_run ON flow_messages(run_id, id);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  task_type TEXT NOT NULL DEFAULT 'standard',
  project_id INTEGER NOT NULL,
  worktree_id INTEGER NOT NULL DEFAULT 0,
  backend TEXT NOT NULL DEFAULT 'builtin',
  model TEXT NOT NULL DEFAULT '',
  prompt_template TEXT NOT NULL DEFAULT '',
  schedule_type TEXT NOT NULL DEFAULT 'manual',
  scheduled_at TEXT NOT NULL DEFAULT '',
  cron_expr TEXT NOT NULL DEFAULT '',
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT NOT NULL DEFAULT '',
  next_run_at TEXT NOT NULL DEFAULT '',
  last_run_status TEXT NOT NULL DEFAULT 'idle',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL DEFAULT '',
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'running',
  prompt TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  triggered_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_runs_tid ON task_runs(task_id, id);

CREATE TABLE IF NOT EXISTS bot_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  channel_type TEXT NOT NULL DEFAULT 'wechat',
  enabled INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unconfigured',
  last_error TEXT NOT NULL DEFAULT '',
  credentials_enc TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL DEFAULT '',
  target_mode TEXT NOT NULL DEFAULT 'assistant',
  model_id INTEGER NOT NULL DEFAULT 0,
  prompt_id INTEGER NOT NULL DEFAULT 0,
  system_prompt TEXT NOT NULL DEFAULT '',
  default_project_id INTEGER NOT NULL DEFAULT 0,
  worktree_id INTEGER NOT NULL DEFAULT 0,
  default_backend TEXT NOT NULL DEFAULT 'builtin',
  agent_model TEXT NOT NULL DEFAULT '',
  chat_group_id INTEGER NOT NULL DEFAULT 0,
  chat_id INTEGER NOT NULL DEFAULT 0,
  active_session_id TEXT NOT NULL DEFAULT '',
  typing_indicator INTEGER NOT NULL DEFAULT 1,
  auto_notify INTEGER NOT NULL DEFAULT 1,
  max_reply_length INTEGER NOT NULL DEFAULT 4000,
  enable_mcp INTEGER NOT NULL DEFAULT 0,
  enabled_mcp_servers_json TEXT NOT NULL DEFAULT '[]',
  last_connected_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

interface DbMigration {
  version: number;
  name: string;
  up: (raw: DatabaseSync) => void;
}

function getColumnNames(raw: DatabaseSync, table: string): Set<string> {
  const rows = raw.prepare(`PRAGMA table_info(${table});`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

const DB_MIGRATIONS: DbMigration[] = [
  {
    version: 1,
    name: "add_projects_system_columns",
    up: (raw) => {
      const cols = getColumnNames(raw, "projects");
      if (!cols.has("is_system")) {
        raw.exec("ALTER TABLE projects ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0;");
      }
      if (!cols.has("system_key")) {
        raw.exec("ALTER TABLE projects ADD COLUMN system_key TEXT NOT NULL DEFAULT '';");
      }
    },
  },
  {
    version: 2,
    name: "drop_legacy_unused_tables",
    up: (raw) => {
      raw.exec("DROP TABLE IF EXISTS coder_plugins;");
      raw.exec("DROP TABLE IF EXISTS messages_fts;");
    },
  },
  {
    version: 3,
    name: "add_model_thinking_columns",
    up: (raw) => {
      const modelCols = getColumnNames(raw, "models");
      if (!modelCols.has("reasoning")) {
        raw.exec("ALTER TABLE models ADD COLUMN reasoning INTEGER NOT NULL DEFAULT 0;");
      }
      if (!modelCols.has("default_thinking_level")) {
        raw.exec("ALTER TABLE models ADD COLUMN default_thinking_level TEXT NOT NULL DEFAULT '';");
      }
      if (!modelCols.has("api")) {
        raw.exec("ALTER TABLE models ADD COLUMN api TEXT NOT NULL DEFAULT '';");
      }
      if (!modelCols.has("thinking_level_map_json")) {
        raw.exec("ALTER TABLE models ADD COLUMN thinking_level_map_json TEXT NOT NULL DEFAULT '{}';");
      }
      if (!modelCols.has("compat_json")) {
        raw.exec("ALTER TABLE models ADD COLUMN compat_json TEXT NOT NULL DEFAULT '{}';");
      }

      const sessionCols = getColumnNames(raw, "sessions");
      if (!sessionCols.has("thinking_level")) {
        raw.exec("ALTER TABLE sessions ADD COLUMN thinking_level TEXT NOT NULL DEFAULT '';");
      }

      const chatCols = getColumnNames(raw, "chats");
      if (!chatCols.has("thinking_level")) {
        raw.exec("ALTER TABLE chats ADD COLUMN thinking_level TEXT NOT NULL DEFAULT '';");
      }

      const chatMsgCols = getColumnNames(raw, "chat_messages");
      if (!chatMsgCols.has("thinking_level")) {
        raw.exec("ALTER TABLE chat_messages ADD COLUMN thinking_level TEXT NOT NULL DEFAULT '';");
      }
    },
  },
  {
    version: 4,
    name: "add_employee_mcp_and_session_tags",
    up: (raw) => {
      const sessionCols = getColumnNames(raw, "sessions");
      if (!sessionCols.has("parent_session_id")) {
        raw.exec("ALTER TABLE sessions ADD COLUMN parent_session_id TEXT NOT NULL DEFAULT '';");
      }
      if (!sessionCols.has("session_kind")) {
        raw.exec("ALTER TABLE sessions ADD COLUMN session_kind TEXT NOT NULL DEFAULT 'normal';");
      }
      if (!sessionCols.has("created_by_tool")) {
        raw.exec("ALTER TABLE sessions ADD COLUMN created_by_tool TEXT NOT NULL DEFAULT '';");
      }
      if (!sessionCols.has("role_id")) {
        raw.exec("ALTER TABLE sessions ADD COLUMN role_id INTEGER NOT NULL DEFAULT 0;");
      }
      if (!sessionCols.has("mcp_tags_json")) {
        raw.exec("ALTER TABLE sessions ADD COLUMN mcp_tags_json TEXT NOT NULL DEFAULT '[]';");
      }
      raw.exec("CREATE INDEX IF NOT EXISTS idx_sessions_parent_id ON sessions(parent_session_id);");

      const toolCfgCols = getColumnNames(raw, "mcp_tool_configs");
      if (!toolCfgCols.has("tags_json")) {
        raw.exec("ALTER TABLE mcp_tool_configs ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
      }

      raw.exec(`
        CREATE TABLE IF NOT EXISTS employee_mcp_tools (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tool_name TEXT NOT NULL UNIQUE,
          role_id INTEGER NOT NULL REFERENCES agent_roles(id) ON DELETE CASCADE,
          description TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1,
          tags_json TEXT NOT NULL DEFAULT '[]',
          timeout_seconds INTEGER NOT NULL DEFAULT 300,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 5,
    name: "mcp_tags_table_and_seed",
    up: (raw) => {
      raw.exec(`
        CREATE TABLE IF NOT EXISTS mcp_tags (
          code TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          color TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT 'custom',
          role_id INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      const now = new Date().toISOString();
      raw
        .prepare(
          `INSERT OR IGNORE INTO mcp_tags (code, name, color, kind, role_id, created_at, updated_at)
           VALUES ('global', '默认', '', 'system', NULL, ?, ?)`,
        )
        .run(now, now);

      const roles = raw
        .prepare("SELECT id, name FROM agent_roles")
        .all() as Array<{ id: number; name: string }>;
      const insertEmpTag = raw.prepare(
        `INSERT OR IGNORE INTO mcp_tags (code, name, color, kind, role_id, created_at, updated_at)
         VALUES (?, ?, '', 'employee', ?, ?, ?)`,
      );
      for (const role of roles) {
        insertEmpTag.run(`emp_role_${role.id}`, role.name || `AI员工#${role.id}`, role.id, now, now);
      }

      // Migrate existing string tags from mcp_tool_configs and employee_mcp_tools into mcp_tags
      const seen = new Set<string>(["global"]);
      const insertCustomTag = raw.prepare(
        `INSERT OR IGNORE INTO mcp_tags (code, name, color, kind, role_id, created_at, updated_at)
         VALUES (?, ?, '', 'custom', NULL, ?, ?)`,
      );
      const collectFromTable = (table: string) => {
        const rows = raw
          .prepare(`SELECT tags_json FROM ${table}`)
          .all() as Array<{ tags_json: string }>;
        for (const r of rows) {
          if (!r.tags_json) continue;
          try {
            const arr = JSON.parse(r.tags_json);
            if (!Array.isArray(arr)) continue;
            for (const item of arr) {
              if (typeof item !== "string") continue;
              const tag = item.trim();
              if (!tag || seen.has(tag) || tag.startsWith("emp_role_")) continue;
              seen.add(tag);
              insertCustomTag.run(tag, tag, now, now);
            }
          } catch {
            // ignore malformed json
          }
        }
      };
      collectFromTable("mcp_tool_configs");
      collectFromTable("employee_mcp_tools");
    },
  },
  {
    version: 6,
    name: "add_session_turns_and_shadow_git",
    up: (raw) => {
      const evCols = getColumnNames(raw, "session_events");
      if (!evCols.has("turn_id")) {
        raw.exec("ALTER TABLE session_events ADD COLUMN turn_id TEXT NOT NULL DEFAULT '';");
      }
      raw.exec("CREATE INDEX IF NOT EXISTS idx_session_events_turn_id ON session_events(session_id, turn_id);");
      raw.exec(`
        CREATE TABLE IF NOT EXISTS session_turns (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          user_event_seq INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'running',
          workspace_key TEXT NOT NULL DEFAULT '',
          before_tree TEXT NOT NULL DEFAULT '',
          after_tree TEXT NOT NULL DEFAULT '',
          total_files INTEGER NOT NULL DEFAULT 0,
          total_additions INTEGER NOT NULL DEFAULT 0,
          total_deletions INTEGER NOT NULL DEFAULT 0,
          started_at TEXT NOT NULL,
          ended_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_session_turns_session ON session_turns(session_id, user_event_seq);
        CREATE TABLE IF NOT EXISTS session_turn_files (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          turn_id TEXT NOT NULL REFERENCES session_turns(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          path TEXT NOT NULL,
          old_path TEXT,
          status TEXT NOT NULL,
          additions INTEGER NOT NULL DEFAULT 0,
          deletions INTEGER NOT NULL DEFAULT 0,
          is_binary INTEGER NOT NULL DEFAULT 0,
          touched_in_turn INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_session_turn_files_turn ON session_turn_files(turn_id);
      `);
    },
  },
  {
    version: 7,
    name: "add_session_usage_snapshot",
    up: (raw) => {
      const cols = getColumnNames(raw, "sessions");
      if (!cols.has("usage_snapshot_json")) {
        raw.exec("ALTER TABLE sessions ADD COLUMN usage_snapshot_json TEXT NOT NULL DEFAULT '';");
      }
    },
  },
];

export const LATEST_SCHEMA_VERSION = DB_MIGRATIONS[DB_MIGRATIONS.length - 1]!.version;

function runMigrations(raw: DatabaseSync): void {
  const row = raw.prepare("PRAGMA user_version;").get() as { user_version: number } | undefined;
  let current = Number(row?.user_version ?? 0);
  for (const mig of DB_MIGRATIONS) {
    if (mig.version <= current) continue;
    raw.exec("BEGIN IMMEDIATE;");
    try {
      mig.up(raw);
      raw.exec(`PRAGMA user_version = ${mig.version};`);
      raw.exec("COMMIT;");
      current = mig.version;
    } catch (err) {
      try {
        raw.exec("ROLLBACK;");
      } catch {
        // ignore rollback error
      }
      throw new Error(`DB migration v${mig.version} (${mig.name}) failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

export function createAppDb(dataDir: string): AppDb {
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dataDir, "platform.db");
  mkdirSync(dirname(dbPath), { recursive: true });

  // Unified SQLite driver for both Bun (1.5+) and Electron (37+ / Node 22.16+):
  // zero native addons, zero bun:sqlite imports.
  const raw = new DatabaseSync(dbPath);
  raw.exec("PRAGMA journal_mode = WAL;");
  raw.exec("PRAGMA synchronous = NORMAL;");
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec("PRAGMA busy_timeout = 5000;");
  raw.exec(INIT_SQL);
  runMigrations(raw);

  const wrapStmt = (sql: string) => {
    const stmt = raw.prepare(sql) as ReturnType<DatabaseSync["prepare"]> & {
      setReturnArrays?: (enabled: boolean) => void;
    };
    return {
      get: (...params: unknown[]) => (stmt.get(...(params as [])) as never) ?? null,
      all: (...params: unknown[]) => stmt.all(...(params as [])) as never[],
      run: (...params: unknown[]) => stmt.run(...(params as [])),
      values: (...params: unknown[]) => {
        stmt.setReturnArrays?.(true);
        try {
          return stmt.all(...(params as [])) as unknown[][];
        } finally {
          stmt.setReturnArrays?.(false);
        }
      },
    };
  };

  const runTx = (mode: "DEFERRED" | "IMMEDIATE" | "EXCLUSIVE", fn: () => unknown) => {
    raw.exec(`BEGIN ${mode};`);
    try {
      const result = fn();
      raw.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        raw.exec("ROLLBACK;");
      } catch {
        // ignore rollback errors
      }
      throw err;
    }
  };

  const adapter = {
    exec: (sql: string) => raw.exec(sql),
    prepare: (sql: string) => wrapStmt(sql),
    query: (sql: string) => wrapStmt(sql),
    transaction: (fn: () => unknown) => ({
      deferred: () => runTx("DEFERRED", fn),
      immediate: () => runTx("IMMEDIATE", fn),
      exclusive: () => runTx("EXCLUSIVE", fn),
    }),
    close: () => raw.close(),
  };

  const dialect = new SQLiteSyncDialect();
  const tablesConfig = extractTablesRelationalConfig(schema, createTableRelationsHelpers);
  const relationalSchema = {
    fullSchema: schema,
    schema: tablesConfig.tables,
    tableNamesMap: tablesConfig.tableNamesMap,
  };
  const session = new SQLiteBunSession(adapter as never, dialect, relationalSchema);
  const db = new BaseSQLiteDatabase("sync", dialect, session, relationalSchema) as unknown as BunSQLiteDatabase<typeof schema>;

  const blobs = new BlobStore(join(dataDir, "blobs"));

  return {
    sqlite: adapter as SqliteLike,
    db,
    blobs,
    dataDir,
    close: () => {
      raw.close();
    },
  };
}

export function getAppConfig<T>(appDb: AppDb, key: string, fallback: T): T {
  const row = appDb.sqlite
    .query<{ value_json: string }, [string]>("SELECT value_json FROM app_configs WHERE key = ?")
    .get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export function setAppConfig(appDb: AppDb, key: string, value: unknown): void {
  const now = new Date().toISOString();
  appDb.sqlite
    .query(
      `INSERT INTO app_configs (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), now);
}

export * from "./schema.ts";
