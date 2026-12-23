import type { FileEntry } from "@earendil-works/pi-coding-agent";
import type { AppDb } from "../../db/index.ts";

/**
 * SQLite persistence adapter for native pi-coding-agent SessionManager entries.
 * Uses `pi_session_entries` as the single source of truth for pi-code session transcripts
 * (messages, tool calls/results, thinking level changes, model changes, compaction entries),
 * without writing any JSONL files to ~/.pi or the project directory.
 */
export class SqlitePiSessionStore {
  constructor(private readonly appDb: AppDb) {}

  /** Load ordered FileEntry rows for a session from SQLite. */
  loadEntries(sessionId: string): FileEntry[] {
    const rows = this.appDb.sqlite
      .query<{ payload_json: string }, [string]>(
        "SELECT payload_json FROM pi_session_entries WHERE session_id = ? ORDER BY sequence ASC, id ASC",
      )
      .all(sessionId);

    const entries: FileEntry[] = [];
    for (const row of rows) {
      try {
        entries.push(JSON.parse(row.payload_json) as FileEntry);
      } catch {
        // Ignore corrupted row
      }
    }
    return entries;
  }

  /** Return true if the parent session row exists (avoids FK errors for ephemeral test runs). */
  hasSession(sessionId: string): boolean {
    const row = this.appDb.sqlite
      .query<{ id: string }, [string]>("SELECT id FROM sessions WHERE id = ? LIMIT 1")
      .get(sessionId);
    return Boolean(row);
  }

  /**
   * Append newly produced SessionManager entries since `previousCount`.
   * If `entries` shrank (e.g. session reset/branch rewrite), replace the whole sequence atomically.
   */
  syncEntries(sessionId: string, entries: FileEntry[], previousCount: number): number {
    if (!this.hasSession(sessionId)) return entries.length;
    if (entries.length === previousCount) return entries.length;

    const now = new Date().toISOString();
    const insertStmt = this.appDb.sqlite.query(
      `INSERT INTO pi_session_entries (session_id, sequence, entry_type, entry_id, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );

    if (entries.length < previousCount) {
      this.appDb.sqlite.exec("BEGIN IMMEDIATE;");
      try {
        this.appDb.sqlite
          .query("DELETE FROM pi_session_entries WHERE session_id = ?")
          .run(sessionId);
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i]!;
          const entryId = "id" in entry && typeof entry.id === "string" ? entry.id : "";
          insertStmt.run(sessionId, i + 1, entry.type, entryId, JSON.stringify(entry), now);
        }
        this.appDb.sqlite.exec("COMMIT;");
      } catch (err) {
        try {
          this.appDb.sqlite.exec("ROLLBACK;");
        } catch {
          // ignore
        }
        throw err;
      }
      return entries.length;
    }

    this.appDb.sqlite.exec("BEGIN IMMEDIATE;");
    try {
      for (let i = previousCount; i < entries.length; i++) {
        const entry = entries[i]!;
        const entryId = "id" in entry && typeof entry.id === "string" ? entry.id : "";
        insertStmt.run(sessionId, i + 1, entry.type, entryId, JSON.stringify(entry), now);
      }
      this.appDb.sqlite.exec("COMMIT;");
    } catch (err) {
      try {
        this.appDb.sqlite.exec("ROLLBACK;");
      } catch {
        // ignore
      }
      throw err;
    }
    return entries.length;
  }
}
