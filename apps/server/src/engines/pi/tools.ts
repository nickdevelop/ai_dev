import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { resolveSafeProjectPath } from "../../infra/fs-guard";
import { killProcessTree } from "../../infra/process-tree";
import { spawnCompat } from "../../infra/runtime.ts";

export interface CodingToolsContext {
  projectRoot: string;
}

export interface PiCodingTool extends AgentTool<any> {
  promptSnippet: string;
  promptGuidelines?: string[];
}

export const DEFAULT_MAX_LINES = 2000;
export const DEFAULT_MAX_BYTES = 50 * 1024; // 50KB (matches @earendil-works/pi-coding-agent)

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function truncateHead(
  content: string,
  maxLines = DEFAULT_MAX_LINES,
  maxBytes = DEFAULT_MAX_BYTES,
): {
  content: string;
  truncated: boolean;
  truncatedBy: "lines" | "bytes" | null;
  totalLines: number;
  outputLines: number;
  totalBytes: number;
  outputBytes: number;
} {
  const totalBytes = Buffer.byteLength(content, "utf8");
  const lines = content.split("\n");
  const totalLines = lines.length;
  if (totalLines <= maxLines && totalBytes <= maxBytes) {
    return {
      content,
      truncated: false,
      truncatedBy: null,
      totalLines,
      outputLines: totalLines,
      totalBytes,
      outputBytes: totalBytes,
    };
  }

  const out: string[] = [];
  let outBytes = 0;
  let truncatedBy: "lines" | "bytes" = "lines";

  for (let i = 0; i < lines.length && i < maxLines; i++) {
    const line = lines[i] ?? "";
    const lineBytes = Buffer.byteLength(line, "utf8") + (i > 0 ? 1 : 0);
    if (outBytes + lineBytes > maxBytes) {
      truncatedBy = "bytes";
      break;
    }
    out.push(line);
    outBytes += lineBytes;
  }

  return {
    content: out.join("\n"),
    truncated: true,
    truncatedBy,
    totalLines,
    outputLines: out.length,
    totalBytes,
    outputBytes: outBytes,
  };
}

function truncateTail(
  content: string,
  maxLines = DEFAULT_MAX_LINES,
  maxBytes = DEFAULT_MAX_BYTES,
): {
  content: string;
  truncated: boolean;
  totalLines: number;
  outputLines: number;
  totalBytes: number;
  outputBytes: number;
} {
  const totalBytes = Buffer.byteLength(content, "utf8");
  const lines = content.split("\n");
  const totalLines = lines.length;
  if (totalLines <= maxLines && totalBytes <= maxBytes) {
    return {
      content,
      truncated: false,
      totalLines,
      outputLines: totalLines,
      totalBytes,
      outputBytes: totalBytes,
    };
  }

  const out: string[] = [];
  let outBytes = 0;
  for (let i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
    const line = lines[i] ?? "";
    const lineBytes = Buffer.byteLength(line, "utf8") + (out.length > 0 ? 1 : 0);
    if (outBytes + lineBytes > maxBytes) break;
    out.unshift(line);
    outBytes += lineBytes;
  }

  return {
    content: out.join("\n"),
    truncated: true,
    totalLines,
    outputLines: out.length,
    totalBytes,
    outputBytes: outBytes,
  };
}

function textResult(text: string, isError = false, details: Record<string, unknown> = {}) {
  return {
    content: [{ type: "text" as const, text }],
    details,
    isError,
  };
}

/**
 * Normalizes edit tool arguments: accepts Pi's native `edits: [{ oldText, newText }]`
 * and also falls back gracefully to legacy top-level `{ oldText, newText }`.
 */
function normalizeEditArgs(params: {
  path: string;
  edits?: Array<{ oldText: string; newText: string }>;
  oldText?: string;
  newText?: string;
}): Array<{ oldText: string; newText: string }> {
  if (Array.isArray(params.edits) && params.edits.length > 0) {
    return params.edits;
  }
  if (typeof params.oldText === "string" && typeof params.newText === "string") {
    return [{ oldText: params.oldText, newText: params.newText }];
  }
  return [];
}

/**
 * Pi coding agent default coding tools (mirrors @earendil-works/pi-coding-agent createCodingTools):
 * `read`, `bash`, `edit`, `write`.
 */
export function createCodingTools(ctx: CodingToolsContext): PiCodingTool[] {
  const readTool: PiCodingTool = {
    name: "read",
    label: "read",
    description: `Read the contents of a file. Output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete.`,
    promptSnippet: "Read file contents",
    promptGuidelines: ["Use read to examine files instead of cat or sed."],
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the file to read (relative or absolute)" },
        offset: { type: "number", description: "Line number to start reading from (1-indexed)" },
        limit: { type: "number", description: "Maximum number of lines to read" },
      },
      required: ["path"],
    },
    async execute(_id, params: { path: string; offset?: number; limit?: number }) {
      const target = resolveSafeProjectPath(ctx.projectRoot, params.path);
      if (!existsSync(target)) return textResult(`File not found: ${params.path}`, true);
      if (statSync(target).isDirectory()) return textResult(`Path is a directory, not a file: ${params.path}`, true);

      const raw = readFileSync(target, "utf8");
      const allLines = raw.split(/\r?\n/);
      const totalFileLines = allLines.length;
      const startLine = params.offset ? Math.max(0, Math.floor(params.offset) - 1) : 0;
      const startLineDisplay = startLine + 1;

      if (startLine >= totalFileLines) {
        return textResult(`Offset ${params.offset} is beyond end of file (${totalFileLines} lines total)`, true);
      }

      let selectedContent: string;
      let userLimitedLines: number | undefined;
      if (params.limit !== undefined && params.limit > 0) {
        const endLine = Math.min(startLine + Math.floor(params.limit), totalFileLines);
        selectedContent = allLines.slice(startLine, endLine).join("\n");
        userLimitedLines = endLine - startLine;
      } else {
        selectedContent = allLines.slice(startLine).join("\n");
      }

      const trunc = truncateHead(selectedContent);
      let outputText = trunc.content;

      if (trunc.truncated) {
        const endLineDisplay = startLineDisplay + trunc.outputLines - 1;
        const nextOffset = endLineDisplay + 1;
        if (trunc.truncatedBy === "lines") {
          outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`;
        } else {
          outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Use offset=${nextOffset} to continue.]`;
        }
      } else if (userLimitedLines !== undefined && startLine + userLimitedLines < totalFileLines) {
        const remaining = totalFileLines - (startLine + userLimitedLines);
        const nextOffset = startLine + userLimitedLines + 1;
        outputText += `\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`;
      }

      return textResult(outputText);
    },
  };

  const bashTool: PiCodingTool = {
    name: "bash",
    label: "bash",
    description: `Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Optionally provide a timeout in seconds.`,
    promptSnippet: "Execute bash commands (ls, grep, find, etc.)",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Bash command to execute" },
        timeout: { type: "number", description: "Timeout in seconds (optional, no default timeout)" },
      },
      required: ["command"],
    },
    async execute(_id, params: { command: string; timeout?: number }, signal) {
      const timeoutMs =
        typeof params.timeout === "number" && params.timeout > 0
          ? Math.min(Math.max(Math.round(params.timeout * 1000), 1000), 600_000)
          : 120_000;

      const shellCmd =
        process.platform === "win32"
          ? ["cmd.exe", "/d", "/s", "/c", params.command]
          : ["bash", "-c", params.command];

      const proc = spawnCompat(shellCmd, {
        cwd: ctx.projectRoot,
        stdout: "pipe",
        stderr: "pipe",
      });

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (proc.pid) void killProcessTree(proc.pid);
      }, timeoutMs);

      const onAbort = () => {
        if (proc.pid) void killProcessTree(proc.pid);
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);

        const combined = [stdout, stderr].filter(Boolean).join(stdout && stderr && !stdout.endsWith("\n") ? "\n" : "");
        const trunc = truncateTail(combined);
        let outputText = trunc.content || "(no output)";
        if (trunc.truncated) {
          const startLine = trunc.totalLines - trunc.outputLines + 1;
          outputText += `\n\n[Showing lines ${startLine}-${trunc.totalLines} of ${trunc.totalLines} (${formatSize(trunc.totalBytes)} total).]`;
        }

        if (signal?.aborted) {
          return textResult(`${outputText}\n\nCommand aborted`, true);
        }
        if (timedOut) {
          return textResult(`${outputText}\n\nCommand timed out after ${Math.round(timeoutMs / 1000)} seconds`, true);
        }
        if (exitCode !== 0) {
          return textResult(`${outputText}\n\nCommand exited with code ${exitCode}`, true);
        }
        return textResult(outputText, false);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };

  const editTool: PiCodingTool = {
    name: "edit",
    label: "edit",
    description:
      "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file, including whitespace and indentation. Keep matches short and merge nearby changes instead of including large unchanged blocks. All edits are validated against the original file before any change is written.",
    promptSnippet:
      "Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
    promptGuidelines: [
      "Use edit for targeted changes. Batch changes to one file in a single call.",
      "Each edits[].oldText must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.",
    ],
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the file to edit (relative or absolute)" },
        edits: {
          type: "array",
          description: "One or more targeted replacements. Each edit is matched against the original file, not incrementally.",
          items: {
            type: "object",
            properties: {
              oldText: { type: "string", description: "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edit.oldText in the same call." },
              newText: { type: "string", description: "Replacement text for this edit." },
            },
            required: ["oldText", "newText"],
          },
        },
      },
      required: ["path", "edits"],
    },
    async execute(
      _id,
      params: {
        path: string;
        edits?: Array<{ oldText: string; newText: string }>;
        oldText?: string;
        newText?: string;
      },
    ) {
      const target = resolveSafeProjectPath(ctx.projectRoot, params.path);
      if (!existsSync(target)) return textResult(`File not found: ${params.path}`, true);

      const edits = normalizeEditArgs(params);
      if (edits.length === 0) {
        return textResult("edits must contain at least one replacement.", true);
      }

      const rawOriginal = readFileSync(target, "utf8");
      const hasCrLf = rawOriginal.includes("\r\n");
      const original = rawOriginal.replace(/\r\n/g, "\n");

      const matched: Array<{ index: number; length: number; newText: string; editIdx: number }> = [];
      for (let i = 0; i < edits.length; i++) {
        const edit = edits[i];
        const normalizedOld = edit.oldText.replace(/\r\n/g, "\n");
        const normalizedNew = edit.newText.replace(/\r\n/g, "\n");
        if (!normalizedOld) {
          return textResult(`edits[${i}].oldText must not be empty in ${params.path}.`, true);
        }
        const firstIdx = original.indexOf(normalizedOld);
        if (firstIdx === -1) {
          return textResult(`Could not find edits[${i}].oldText in ${params.path}. The old text must match exactly including all whitespace and newlines.`, true);
        }
        const secondIdx = original.indexOf(normalizedOld, firstIdx + 1);
        if (secondIdx !== -1) {
          return textResult(`Found multiple occurrences of edits[${i}].oldText in ${params.path}. Please provide more context to make it unique.`, true);
        }
        matched.push({ index: firstIdx, length: normalizedOld.length, newText: normalizedNew, editIdx: i });
      }

      matched.sort((a, b) => a.index - b.index);
      for (let i = 1; i < matched.length; i++) {
        const prev = matched[i - 1];
        const curr = matched[i];
        if (prev.index + prev.length > curr.index) {
          return textResult(`edits[${prev.editIdx}] and edits[${curr.editIdx}] overlap in ${params.path}. Merge them into one edit.`, true);
        }
      }

      let updated = original;
      for (let i = matched.length - 1; i >= 0; i--) {
        const m = matched[i];
        updated = updated.slice(0, m.index) + m.newText + updated.slice(m.index + m.length);
      }

      if (updated === original) {
        return textResult(`No changes made to ${params.path}. The replacement produced identical content.`, true);
      }

      const finalContent = hasCrLf ? updated.replace(/\n/g, "\r\n") : updated;
      writeFileSync(target, finalContent, "utf8");
      return textResult(`Successfully replaced ${edits.length} ${edits.length === 1 ? "block" : "blocks"} in ${params.path}.`);
    },
  };

  const writeTool: PiCodingTool = {
    name: "write",
    label: "write",
    description:
      "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
    promptSnippet: "Create or overwrite files",
    promptGuidelines: ["Use write only for new files or complete rewrites."],
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the file to write (relative or absolute)" },
        content: { type: "string", description: "Content to write to the file" },
      },
      required: ["path", "content"],
    },
    async execute(_id, params: { path: string; content: string }) {
      const target = resolveSafeProjectPath(ctx.projectRoot, params.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, params.content, "utf8");
      return textResult(`Successfully wrote ${Buffer.byteLength(params.content, "utf8")} bytes to ${params.path}`);
    },
  };

  return [readTool, bashTool, editTool, writeTool];
}
