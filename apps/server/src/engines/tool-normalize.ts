import type { FileDiffInfo, ToolKind, ToolStatus } from "@dev-platform/shared";

export interface NormalizedToolSnapshot {
  callId: string;
  name: string;
  title?: string;
  kind: ToolKind;
  targets?: string[];
  input?: unknown;
  output?: string;
  isError: boolean;
  status: ToolStatus;
  metadata?: { files?: FileDiffInfo[] };
}

export interface AcpLocationLite {
  path?: string;
  line?: number;
}

const TARGET_KEYS = [
  "path",
  "filePath",
  "file_path",
  "targetFile",
  "target_file",
  "absolutePath",
  "absolute_path",
  "file",
  "filename",
  "directory",
  "directoryPath",
  "command",
  "cmd",
  "commandLine",
  "script",
  "pattern",
  "query",
  "searchTerm",
  "searchPath",
  "searchDirectory",
  "url",
  "description",
  "skill",
  "skillName",
  "skill_name",
];

const QUESTION_NAMES = new Set([
  "question",
  "ask",
  "askuserquestion",
  "ask_user",
  "ask_user_question",
  "ask_question",
  "ask_followup_question",
  "inquire",
]);

const SUBAGENT_NAMES = new Set(["task", "subagent", "delegate", "spawn"]);

const SHELL_NAMES = new Set([
  "shell",
  "bash",
  "sh",
  "zsh",
  "pwsh",
  "powershell",
  "cmd",
  "command",
  "execute",
  "run_command",
]);

function parseRecord(raw: unknown): Record<string, unknown> | null {
  let current = raw;
  for (let i = 0; i < 2 && typeof current === "string"; i += 1) {
    const trimmed = current.trim();
    if (!trimmed.startsWith("{")) break;
    try {
      current = JSON.parse(trimmed);
    } catch {
      break;
    }
  }
  if (current && typeof current === "object" && !Array.isArray(current)) {
    return current as Record<string, unknown>;
  }
  return null;
}

export function isNonEmptyInput(input: unknown): boolean {
  if (input === null || input === undefined) return false;
  if (typeof input === "string") return input.trim() !== "";
  if (typeof input === "object" && !Array.isArray(input)) {
    return Object.keys(input as Record<string, unknown>).length > 0;
  }
  return true;
}

/**
 * Merge incoming tool input with previously received input so partial ACP
 * `tool_call` frames are enriched by subsequent `tool_call_update` frames.
 */
export function mergeToolInput(prev: unknown, next: unknown): unknown {
  if (!isNonEmptyInput(next)) return prev;
  if (!isNonEmptyInput(prev)) return next;
  const prevRec = parseRecord(prev);
  const nextRec = parseRecord(next);
  if (prevRec && nextRec) {
    return { ...prevRec, ...nextRec };
  }
  return next;
}

/**
 * Infer canonical platform ToolKind from ACP `kind` and/or tool `name`/`title`.
 */
export function inferToolKind(acpKind?: string, name?: string, title?: string): ToolKind {
  const k = (acpKind ?? "").trim().toLowerCase();
  const n = (name ?? "").trim().toLowerCase();
  const t = (title ?? "").trim().toLowerCase();

  // Check semantic special tools first
  if (QUESTION_NAMES.has(n) || n.includes("ask_user") || n.includes("question")) {
    return "question";
  }
  if (SUBAGENT_NAMES.has(n) || n.includes("subagent")) {
    return "subagent";
  }

  // Standard ACP ToolKind mapping
  if (k === "read") return "read";
  if (k === "edit" || k === "delete" || k === "move") return "edit";
  if (k === "execute") return "bash";
  if (k === "search") return "search";
  if (k === "fetch") return "fetch";

  // Fallback by tool name / title keywords
  const combined = `${n} ${t}`;
  if (n === "read" || n === "read_file" || n.includes("read_file") || combined.includes("read file")) {
    return "read";
  }
  if (n === "write" || n === "write_file" || n === "create_file" || n.startsWith("write_")) {
    return "write";
  }
  if (n === "edit" || n === "edit_file" || n.includes("replace") || n.includes("patch") || n.includes("edit")) {
    return "edit";
  }
  if (
    SHELL_NAMES.has(n) ||
    n.includes("bash") ||
    n.includes("shell") ||
    n.includes("exec") ||
    n.includes("command")
  ) {
    return "bash";
  }
  if (
    n.includes("grep") ||
    n.includes("glob") ||
    n.includes("search") ||
    n.includes("find") ||
    n.includes("list_dir") ||
    n.includes("ls")
  ) {
    return "search";
  }
  if (n.includes("fetch") || n.includes("curl") || n.includes("http") || n.includes("web")) {
    return "fetch";
  }
  if (n.startsWith("mcp__") || n.startsWith("mcp_")) {
    return "mcp";
  }
  return "other";
}

/**
 * Extract human-meaningful target strings (paths, commands, URLs, queries) from
 * ACP `locations` and structured tool `input`.
 */
export function extractToolTargets(input: unknown, locations?: unknown): string[] {
  const seen = new Set<string>();
  const targets: string[] = [];

  const push = (val: unknown) => {
    if (typeof val !== "string") return;
    const trimmed = val.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    targets.push(trimmed);
  };

  if (Array.isArray(locations)) {
    for (const loc of locations) {
      if (loc && typeof loc === "object") {
        const l = loc as AcpLocationLite;
        if (typeof l.path === "string" && l.path.trim()) {
          push(l.line && l.line > 0 ? `${l.path.trim()}:${l.line}` : l.path.trim());
        }
      } else if (typeof loc === "string") {
        push(loc);
      }
    }
  }

  const record = parseRecord(input);
  if (record) {
    for (const key of TARGET_KEYS) {
      let raw = record[key];
      if (raw === undefined) {
        const lower = key.toLowerCase();
        const matched = Object.keys(record).find((k) => k.toLowerCase() === lower);
        if (matched) raw = record[matched];
      }
      if (typeof raw === "string" && raw.trim()) {
        push(raw);
      }
    }
  }

  return targets;
}

/**
 * Build a compact unified diff patch when oldText/newText are provided directly
 * (common in ACP `diff` content blocks and Pi edit details).
 */
export function buildFileDiff(
  file: string,
  oldText: string | null | undefined,
  newText: string | null | undefined,
): FileDiffInfo | undefined {
  if (!file) return undefined;
  const oldStr = typeof oldText === "string" ? oldText : "";
  const newStr = typeof newText === "string" ? newText : "";
  if (oldStr === newStr && !newStr) return undefined;

  const oldLines = oldStr ? oldStr.replace(/\r\n/g, "\n").split("\n") : [];
  const newLines = newStr ? newStr.replace(/\r\n/g, "\n").split("\n") : [];
  if (oldLines.length > 0 && oldLines[oldLines.length - 1] === "") oldLines.pop();
  if (newLines.length > 0 && newLines[newLines.length - 1] === "") newLines.pop();

  const patchLines = [
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${oldLines.length > 0 ? 1 : 0},${oldLines.length} +${newLines.length > 0 ? 1 : 0},${newLines.length} @@`,
    ...oldLines.map((l) => `-${l}`),
    ...newLines.map((l) => `+${l}`),
  ];

  const status: FileDiffInfo["status"] =
    oldText == null && newStr ? "added" : !newStr && oldStr ? "deleted" : "modified";

  return {
    file,
    patch: patchLines.join("\n"),
    additions: newLines.length,
    deletions: oldLines.length,
    status,
  };
}

/**
 * Extract readable text and structured file diffs from ACP `content` blocks.
 */
export function extractAcpContent(content: unknown): {
  text: string;
  files: FileDiffInfo[];
} {
  if (!Array.isArray(content)) return { text: "", files: [] };

  const textParts: string[] = [];
  const files: FileDiffInfo[] = [];

  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const block = item as Record<string, unknown>;
    const type = typeof block.type === "string" ? block.type : "";

    if (type === "diff" && typeof block.path === "string" && block.path.trim()) {
      const diff = buildFileDiff(
        block.path.trim(),
        typeof block.oldText === "string" ? block.oldText : null,
        typeof block.newText === "string" ? block.newText : "",
      );
      if (diff) files.push(diff);
    } else if (type === "content" && block.content && typeof block.content === "object") {
      const inner = block.content as Record<string, unknown>;
      if (inner.type === "text" && typeof inner.text === "string" && inner.text) {
        textParts.push(inner.text);
      }
    } else if (type === "text" && typeof block.text === "string" && block.text) {
      textParts.push(block.text);
    } else if (type === "terminal" && typeof block.terminalId === "string") {
      textParts.push(`[terminal: ${block.terminalId}]`);
    }
  }

  return { text: textParts.join("\n"), files };
}

/**
 * Format ACP `rawOutput` into readable text.
 */
export function formatToolOutput(rawOutput: unknown): string {
  if (rawOutput === null || rawOutput === undefined) return "";
  if (typeof rawOutput === "string") return rawOutput;
  if (typeof rawOutput === "object") {
    const rec = rawOutput as Record<string, unknown>;
    if (typeof rec.output === "string") return rec.output;
    if (typeof rec.stdout === "string" || typeof rec.stderr === "string") {
      return [rec.stdout, rec.stderr].filter((s) => typeof s === "string" && s.length > 0).join("\n");
    }
  }
  try {
    return JSON.stringify(rawOutput, null, 2);
  } catch {
    return String(rawOutput);
  }
}

/**
 * Extract FileDiffInfo[] from Pi tool result `details` if available.
 */
export function extractPiResultDiffs(details: unknown, input?: unknown): FileDiffInfo[] {
  if (!details || typeof details !== "object") return [];
  const rec = details as Record<string, unknown>;
  const files: FileDiffInfo[] = [];

  if (Array.isArray(rec.files)) {
    for (const item of rec.files) {
      if (!item || typeof item !== "object") continue;
      const f = item as Record<string, unknown>;
      if (typeof f.file !== "string" || !f.file) continue;
      const additions = typeof f.additions === "number" ? Math.max(0, f.additions) : 0;
      const deletions = typeof f.deletions === "number" ? Math.max(0, f.deletions) : 0;
      if (additions === 0 && deletions === 0 && typeof f.patch !== "string") continue;
      files.push({
        file: f.file,
        patch: typeof f.patch === "string" ? f.patch : undefined,
        additions,
        deletions,
      });
    }
    if (files.length > 0) return files;
  }

  if (typeof rec.diff === "string" && rec.diff.trim()) {
    const patch = rec.diff;
    let additions = 0;
    let deletions = 0;
    for (const line of patch.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
    }
    const target = extractToolTargets(input)[0] || "file";
    files.push({ file: target, patch, additions, deletions, status: "modified" });
  }

  return files;
}

export interface ToolUpdateInput {
  callId: string;
  name?: string;
  title?: string;
  acpKind?: string;
  input?: unknown;
  locations?: unknown;
  content?: unknown;
  rawOutput?: unknown;
  output?: string;
  files?: FileDiffInfo[];
  status?: ToolStatus;
  isError?: boolean;
}

/**
 * In-memory aggregator that merges incremental tool call / update frames per
 * `callId` so the final persisted terminal event carries complete information.
 */
export class ToolCallAggregator {
  private readonly items = new Map<string, NormalizedToolSnapshot>();

  upsert(update: ToolUpdateInput): NormalizedToolSnapshot {
    const callId = update.callId;
    const prev = this.items.get(callId);

    const name = (update.name?.trim() || prev?.name || update.title?.trim() || update.acpKind?.trim() || "tool");
    const title = update.title?.trim() || prev?.title;
    const input = mergeToolInput(prev?.input, update.input);
    const kind =
      update.acpKind || update.name || update.title
        ? inferToolKind(update.acpKind, name, title)
        : prev?.kind ?? inferToolKind(undefined, name, title);

    const targetSet = new Set<string>(prev?.targets ?? []);
    for (const t of extractToolTargets(input, update.locations)) {
      targetSet.add(t);
    }
    const targets = Array.from(targetSet);

    let output = prev?.output ?? "";
    const fileMap = new Map<string, FileDiffInfo>();
    for (const f of prev?.metadata?.files ?? []) {
      fileMap.set(f.file, f);
    }

    if (update.content !== undefined) {
      const extracted = extractAcpContent(update.content);
      if (extracted.text) output = extracted.text;
      for (const f of extracted.files) {
        fileMap.set(f.file, f);
      }
    }
    if (update.rawOutput !== undefined) {
      const formatted = formatToolOutput(update.rawOutput);
      if (formatted) output = formatted;
    }
    if (update.output !== undefined && update.output !== "") {
      output = update.output;
    }
    if (update.files && update.files.length > 0) {
      for (const f of update.files) {
        fileMap.set(f.file, f);
      }
    }

    const files = Array.from(fileMap.values());
    const status = update.status ?? prev?.status ?? "running";
    const isError = update.isError ?? (status === "failed" ? true : prev?.isError ?? false);

    const snapshot: NormalizedToolSnapshot = {
      callId,
      name,
      ...(title ? { title } : {}),
      kind,
      ...(targets.length > 0 ? { targets } : {}),
      ...(input !== undefined ? { input } : {}),
      ...(output !== "" ? { output } : {}),
      isError,
      status,
      ...(files.length > 0 ? { metadata: { files } } : {}),
    };

    this.items.set(callId, snapshot);
    return snapshot;
  }

  settle(callId: string): NormalizedToolSnapshot | undefined {
    const item = this.items.get(callId);
    this.items.delete(callId);
    return item;
  }

  flushPending(status: ToolStatus = "cancelled"): NormalizedToolSnapshot[] {
    const out: NormalizedToolSnapshot[] = [];
    for (const item of this.items.values()) {
      out.push({
        ...item,
        status,
        isError: status === "failed" ? true : item.isError,
      });
    }
    this.items.clear();
    return out;
  }
}
