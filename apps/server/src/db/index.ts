import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isBun } from "../infra/runtime.ts";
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
  source TEXT NOT NULL DEFAULT '',
  permission_mode TEXT NOT NULL DEFAULT 'default',
  execution_mode TEXT NOT NULL DEFAULT 'build',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_events_sid_seq ON session_events(session_id, sequence);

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
  PRIMARY KEY (server_slug, raw_name)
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

CREATE TABLE IF NOT EXISTS coder_plugins (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  hooks_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  content,
  tokenize = 'unicode61'
);
`;

export function createAppDb(dataDir: string): AppDb {
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dataDir, "platform.db");
  mkdirSync(dirname(dbPath), { recursive: true });

  let sqlite: SqliteLike;
  let db: BunSQLiteDatabase<typeof schema>;

  if (isBun) {
    const req = createRequire(import.meta.url);
    const { Database } = req("bun:sqlite") as {
      Database: new (path: string, opts?: { create?: boolean }) => SqliteLike;
    };
    const { drizzle } = req("drizzle-orm/bun-sqlite") as {
      drizzle: (client: unknown, opts?: { schema: typeof schema }) => BunSQLiteDatabase<typeof schema>;
    };
    sqlite = new Database(dbPath, { create: true });
    sqlite.exec("PRAGMA journal_mode = WAL;");
    sqlite.exec("PRAGMA synchronous = NORMAL;");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    sqlite.exec("PRAGMA busy_timeout = 5000;");
    sqlite.exec(INIT_SQL);
    db = drizzle(sqlite, { schema });
  } else {
    // Electron 37+ (Node 22.16+) ships built-in node:sqlite — zero native addons.
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req("node:sqlite") as {
      DatabaseSync: new (path: string) => {
        exec: (sql: string) => void;
        prepare: (sql: string) => {
          get: (...params: unknown[]) => unknown;
          all: (...params: unknown[]) => unknown[];
          run: (...params: unknown[]) => unknown;
          setReturnArrays: (enabled: boolean) => void;
        };
        close: () => void;
      };
    };
    const { drizzle } = req("drizzle-orm/bun-sqlite") as {
      drizzle: (client: unknown, opts?: { schema: typeof schema }) => BunSQLiteDatabase<typeof schema>;
    };
    const raw = new DatabaseSync(dbPath);
    raw.exec("PRAGMA journal_mode = WAL;");
    raw.exec("PRAGMA synchronous = NORMAL;");
    raw.exec("PRAGMA foreign_keys = ON;");
    raw.exec("PRAGMA busy_timeout = 5000;");
    raw.exec(INIT_SQL);

    const wrapStmt = (sql: string) => {
      const stmt = raw.prepare(sql);
      return {
        get: (...params: unknown[]) => (stmt.get(...params) as never) ?? null,
        all: (...params: unknown[]) => stmt.all(...params) as never[],
        run: (...params: unknown[]) => stmt.run(...params),
        values: (...params: unknown[]) => {
          stmt.setReturnArrays(true);
          try {
            return stmt.all(...params) as unknown[][];
          } finally {
            stmt.setReturnArrays(false);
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

    sqlite = adapter;
    db = drizzle(adapter, { schema });
  }
  const blobs = new BlobStore(join(dataDir, "blobs"));

  return {
    sqlite,
    db,
    blobs,
    dataDir,
    close: () => {
      sqlite.close();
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
