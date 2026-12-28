import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  createLocalBashOperations,
  DEFAULT_MAX_BYTES,
  truncateTail,
} from "@earendil-works/pi-coding-agent";

export interface SessionBashResult {
  output: string;
  exitCode: number | null;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
  fullOutputError?: string;
  durationMs: number;
}

export interface SessionBashItem {
  command: string;
  cwd: string;
  output: string;
  exitCode: number | null;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
}

// Strip ANSI escape sequences for clean UI rendering & LLM context.
const ANSI_RE =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

function sanitizeOutputChunk(raw: string): string {
  return raw.replace(ANSI_RE, "").replace(/\r/g, "");
}

/**
 * Execute a user-triggered shell command (`!` / `!!`) directly in the session
 * workspace using Pi SDK's exported `createLocalBashOperations` and `truncateTail`.
 */
export async function runSessionBashCommand(
  command: string,
  cwd: string,
  options?: {
    signal?: AbortSignal;
    onChunk?: (chunk: string) => void;
  },
): Promise<SessionBashResult> {
  const startedAt = Date.now();
  const operations = createLocalBashOperations();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let totalBytes = 0;
  let exitCode: number | null = null;
  let acceptingOutput = true;

  const onData = (data: Buffer | Uint8Array) => {
    if (!acceptingOutput) return;
    totalBytes += data.length;
    const text = sanitizeOutputChunk(decoder.decode(data, { stream: true }));
    if (!text) return;
    chunks.push(text);
    options?.onChunk?.(text);
  };

  try {
    const res = await operations.exec(command, cwd, {
      onData,
      signal: options?.signal,
    });
    exitCode = res.exitCode;
  } catch (err) {
    if (!options?.signal?.aborted) {
      acceptingOutput = false;
      throw err;
    }
  }

  acceptingOutput = false;
  const cancelled = options?.signal?.aborted ?? false;
  const tail = sanitizeOutputChunk(decoder.decode());
  if (tail) {
    chunks.push(tail);
    options?.onChunk?.(tail);
  }

  const fullOutput = chunks.join("");
  const truncation = truncateTail(fullOutput, { maxBytes: DEFAULT_MAX_BYTES });
  let fullOutputPath: string | undefined;
  let fullOutputError: string | undefined;

  if (truncation.truncated || totalBytes > DEFAULT_MAX_BYTES) {
    try {
      const logPath = join(tmpdir(), `pi-bash-${randomUUID().slice(0, 8)}.log`);
      writeFileSync(logPath, fullOutput, "utf8");
      fullOutputPath = logPath;
    } catch (err) {
      fullOutputError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    output: truncation.content,
    exitCode,
    cancelled,
    truncated: truncation.truncated,
    fullOutputPath,
    fullOutputError,
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeOutputTag(text: string): string {
  return text.replaceAll("</output>", "<\\/output>");
}

/**
 * Formats pending user-executed `!` commands for deferred delivery to ACP
 * backends as a leading text ContentBlock.
 */
export function formatPendingBashForAcp(items: SessionBashItem[], maxBytes = 64 * 1024): string {
  if (items.length === 0) return "";

  const blocks: string[] = [];
  let totalBytes = 0;
  let omitted = 0;

  // Prefer the most recent commands when total output exceeds the budget.
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    const attrs = [
      `exit_code="${item.exitCode ?? "null"}"`,
      `cwd="${escapeXmlAttr(item.cwd)}"`,
      ...(item.cancelled ? ['cancelled="true"'] : []),
      ...(item.truncated ? ['truncated="true"'] : []),
      ...(item.fullOutputPath
        ? [`full_output_path="${escapeXmlAttr(item.fullOutputPath)}"`]
        : []),
    ].join(" ");
    const lines = [`<command ${attrs}>`, `$ ${item.command}`];
    if (item.output) {
      lines.push("<output>", escapeOutputTag(item.output), "</output>");
    } else {
      lines.push("(no output)");
    }
    lines.push("</command>");
    const block = lines.join("\n");
    const blockBytes = Buffer.byteLength(block, "utf8");
    if (blocks.length > 0 && totalBytes + blockBytes > maxBytes) {
      omitted = i + 1;
      break;
    }
    blocks.unshift(block);
    totalBytes += blockBytes;
  }

  const note =
    "Executed directly by the user before this message. Use as context; do not re-run unless asked.";
  const header =
    omitted > 0
      ? `<user_shell_commands note="${note}" omitted_earlier="${omitted}">`
      : `<user_shell_commands note="${note}">`;
  return [header, ...blocks, "</user_shell_commands>"].join("\n");
}
