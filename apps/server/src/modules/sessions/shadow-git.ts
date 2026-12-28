import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const DEFAULT_TIMEOUT_MS = 5000;
const NON_GIT_EXCLUDES = [
  ".git/",
  "node_modules/",
  "dist/",
  "build/",
  "target/",
  ".next/",
  ".nuxt/",
  ".cache/",
  "coverage/",
];
const GIT_EXCLUDES = [".git/"];

export interface ShadowDiffFile {
  path: string;
  oldPath: string | null;
  status: "A" | "M" | "D" | "R";
  additions: number;
  deletions: number;
  isBinary: boolean;
}

export interface ShadowFileDiffDetail {
  originalContent: string;
  modifiedContent: string;
  isBinary: boolean;
}

interface GitExecResult {
  ok: boolean;
  stdout: Buffer;
  stderr: string;
  code: number | null;
  timedOut: boolean;
}

export function computeWorkspaceKey(cwd: string): string {
  return createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 16);
}

export function isGitWorkspace(cwd: string): boolean {
  try {
    return existsSync(join(resolve(cwd), ".git"));
  } catch {
    return false;
  }
}

export class ShadowGitService {
  private readonly baseDir: string;
  private readonly timeoutMs: number;
  private readonly mutexes = new Map<string, Promise<unknown>>();
  private availablePromise: Promise<boolean> | null = null;
  private readonly initializedRepos = new Set<string>();

  constructor(dataDir: string, opts?: { timeoutMs?: number }) {
    this.baseDir = join(dataDir, "shadow-git");
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  getWorkspaceKey(cwd: string): string {
    return computeWorkspaceKey(cwd);
  }

  getShadowDir(workspaceKey: string): string {
    return join(this.baseDir, workspaceKey);
  }

  private runWithLock<T>(workspaceKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.mutexes.get(workspaceKey) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => fn());
    const tail = next.finally(() => {
      if (this.mutexes.get(workspaceKey) === tail) {
        this.mutexes.delete(workspaceKey);
      }
    });
    this.mutexes.set(workspaceKey, tail);
    return next;
  }

  private runGit(args: string[], opts?: { cwd?: string; timeoutMs?: number }): Promise<GitExecResult> {
    const timeoutMs = opts?.timeoutMs ?? this.timeoutMs;
    return new Promise<GitExecResult>((resolvePromise) => {
      let settled = false;
      let timedOut = false;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];

      let child: ReturnType<typeof spawn>;
      try {
        child = spawn("git", args, {
          cwd: opts?.cwd,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: "0",
            GIT_OPTIONAL_LOCKS: "0",
          },
        });
      } catch (err) {
        resolvePromise({
          ok: false,
          stdout: Buffer.alloc(0),
          stderr: err instanceof Error ? err.message : String(err),
          code: null,
          timedOut: false,
        });
        return;
      }

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, timeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });

      const finish = (code: number | null, errMsg?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise({
          ok: !timedOut && code === 0,
          stdout: Buffer.concat(stdoutChunks),
          stderr: errMsg ?? Buffer.concat(stderrChunks).toString("utf8"),
          code,
          timedOut,
        });
      };

      const proc = child as unknown as {
        on: (event: string, listener: (...args: any[]) => void) => void;
      };
      proc.on("error", (err: Error) => {
        finish(null, err.message);
      });
      proc.on("close", (code: number | null) => {
        finish(code);
      });
    });
  }

  async isAvailable(): Promise<boolean> {
    if (!this.availablePromise) {
      this.availablePromise = this.runGit(["--version"], { timeoutMs: this.timeoutMs }).then(
        (res) => res.ok,
      );
    }
    return this.availablePromise;
  }

  private async ensureInitialized(cwd: string, workspaceKey: string): Promise<string | null> {
    const shadowDir = this.getShadowDir(workspaceKey);
    const excludePath = join(shadowDir, "info", "exclude");
    const desiredExclude = `${(isGitWorkspace(cwd) ? GIT_EXCLUDES : NON_GIT_EXCLUDES).join("\n")}\n`;

    if (this.initializedRepos.has(workspaceKey) && existsSync(join(shadowDir, "HEAD"))) {
      try {
        const current = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
        if (current !== desiredExclude) {
          mkdirSync(join(shadowDir, "info"), { recursive: true });
          writeFileSync(excludePath, desiredExclude, "utf8");
        }
      } catch {
        // ignore exclude refresh errors
      }
      return shadowDir;
    }

    mkdirSync(shadowDir, { recursive: true });
    if (!existsSync(join(shadowDir, "HEAD"))) {
      const initRes = await this.runGit(["init", "--bare", shadowDir]);
      if (!initRes.ok) return null;
    }

    const cfg1 = await this.runGit([`--git-dir=${shadowDir}`, "config", "core.quotepath", "false"]);
    const cfg2 = await this.runGit([`--git-dir=${shadowDir}`, "config", "core.autocrlf", "false"]);
    const cfg3 = await this.runGit([`--git-dir=${shadowDir}`, "config", "gc.auto", "0"]);
    if (!cfg1.ok || !cfg2.ok || !cfg3.ok) return null;

    try {
      mkdirSync(join(shadowDir, "info"), { recursive: true });
      writeFileSync(excludePath, desiredExclude, "utf8");
    } catch {
      return null;
    }

    this.initializedRepos.add(workspaceKey);
    return shadowDir;
  }

  async captureTree(cwd: string): Promise<string | null> {
    if (!cwd || !existsSync(cwd)) return null;
    if (!(await this.isAvailable())) return null;

    const absCwd = resolve(cwd);
    const workspaceKey = computeWorkspaceKey(absCwd);

    return this.runWithLock(workspaceKey, async () => {
      const shadowDir = await this.ensureInitialized(absCwd, workspaceKey);
      if (!shadowDir) return null;

      // Refresh index against current work-tree (respects workspace .gitignore when Git repo).
      const addRes = await this.runGit(
        [`--git-dir=${shadowDir}`, `--work-tree=${absCwd}`, "add", "-A"],
        { cwd: absCwd },
      );
      if (!addRes.ok) return null;

      const treeRes = await this.runGit([`--git-dir=${shadowDir}`, "write-tree"], { cwd: absCwd });
      if (!treeRes.ok) return null;

      const hash = treeRes.stdout.toString("utf8").trim();
      return /^[0-9a-f]{40}$/i.test(hash) ? hash : null;
    });
  }

  async pinTurnRefs(
    workspaceKeyOrCwd: string,
    turnId: string,
    beforeTree: string,
    afterTree: string,
  ): Promise<boolean> {
    if (!turnId || !beforeTree || !afterTree) return false;
    if (!(await this.isAvailable())) return false;

    const workspaceKey = /^[0-9a-f]{16}$/i.test(workspaceKeyOrCwd)
      ? workspaceKeyOrCwd
      : computeWorkspaceKey(workspaceKeyOrCwd);
    const shadowDir = this.getShadowDir(workspaceKey);
    if (!existsSync(join(shadowDir, "HEAD"))) return false;

    return this.runWithLock(workspaceKey, async () => {
      const r1 = await this.runGit([
        `--git-dir=${shadowDir}`,
        "update-ref",
        `refs/turns/${turnId}/before`,
        beforeTree,
      ]);
      const r2 = await this.runGit([
        `--git-dir=${shadowDir}`,
        "update-ref",
        `refs/turns/${turnId}/after`,
        afterTree,
      ]);
      return r1.ok && r2.ok;
    });
  }

  async deleteTurnRefs(workspaceKey: string, turnIds: string[]): Promise<void> {
    if (!workspaceKey || turnIds.length === 0) return;
    if (!(await this.isAvailable())) return;

    const shadowDir = this.getShadowDir(workspaceKey);
    if (!existsSync(join(shadowDir, "HEAD"))) return;

    await this.runWithLock(workspaceKey, async () => {
      for (const turnId of turnIds) {
        if (!turnId) continue;
        await this.runGit([`--git-dir=${shadowDir}`, "update-ref", "-d", `refs/turns/${turnId}/before`]);
        await this.runGit([`--git-dir=${shadowDir}`, "update-ref", "-d", `refs/turns/${turnId}/after`]);
      }
    });
  }

  async diffTrees(cwd: string, beforeTree: string, afterTree: string): Promise<ShadowDiffFile[]> {
    if (!beforeTree || !afterTree || beforeTree === afterTree) return [];
    if (!(await this.isAvailable())) return [];

    const workspaceKey = computeWorkspaceKey(cwd);
    const shadowDir = this.getShadowDir(workspaceKey);
    if (!existsSync(join(shadowDir, "HEAD"))) return [];

    const rawRes = await this.runGit([
      `--git-dir=${shadowDir}`,
      "diff",
      "-M",
      "--raw",
      "-z",
      beforeTree,
      afterTree,
    ]);
    if (!rawRes.ok) return [];

    const numstatRes = await this.runGit([
      `--git-dir=${shadowDir}`,
      "diff",
      "-M",
      "--numstat",
      "-z",
      beforeTree,
      afterTree,
    ]);
    if (!numstatRes.ok) return [];

    const entries = parseRawDiffZ(rawRes.stdout.toString("utf8"));
    const stats = parseNumstatZ(numstatRes.stdout.toString("utf8"));

    return entries.map((entry) => {
      const stat = stats.get(entry.path);
      return {
        path: entry.path,
        oldPath: entry.oldPath,
        status: entry.status,
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        isBinary: stat?.isBinary ?? false,
      };
    });
  }

  async readFileDiff(
    cwd: string,
    beforeTree: string,
    afterTree: string,
    filePath: string,
    options?: { oldPath?: string | null; status?: string; isBinary?: boolean },
  ): Promise<ShadowFileDiffDetail | null> {
    if (!(await this.isAvailable())) return null;
    if (options?.isBinary) {
      return { originalContent: "", modifiedContent: "", isBinary: true };
    }

    const workspaceKey = computeWorkspaceKey(cwd);
    const shadowDir = this.getShadowDir(workspaceKey);
    if (!existsSync(join(shadowDir, "HEAD"))) return null;

    const status = options?.status || "M";
    const oldTarget = options?.oldPath || filePath;

    let origBuf: Buffer = Buffer.alloc(0);
    let modBuf: Buffer = Buffer.alloc(0);

    if (status !== "A" && beforeTree) {
      const origRes = await this.runGit([`--git-dir=${shadowDir}`, "show", `${beforeTree}:${oldTarget}`]);
      if (origRes.ok) {
        origBuf = origRes.stdout;
      } else if (status === "D") {
        return null;
      }
    }

    if (status !== "D" && afterTree) {
      const modRes = await this.runGit([`--git-dir=${shadowDir}`, "show", `${afterTree}:${filePath}`]);
      if (modRes.ok) {
        modBuf = modRes.stdout;
      } else if (status === "A") {
        return null;
      }
    }

    const isBinary = looksBinary(origBuf) || looksBinary(modBuf);
    if (isBinary) {
      return { originalContent: "", modifiedContent: "", isBinary: true };
    }

    return {
      originalContent: origBuf.toString("utf8"),
      modifiedContent: modBuf.toString("utf8"),
      isBinary: false,
    };
  }
}

function looksBinary(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function parseRawDiffZ(output: string): Array<{
  path: string;
  oldPath: string | null;
  status: "A" | "M" | "D" | "R";
}> {
  const tokens = output.split("\0");
  const result: Array<{ path: string; oldPath: string | null; status: "A" | "M" | "D" | "R" }> = [];
  let i = 0;
  while (i < tokens.length) {
    const meta = tokens[i];
    i += 1;
    if (!meta || !meta.startsWith(":")) continue;
    const parts = meta.split(/\s+/);
    const rawStatus = parts[4] ?? "M";
    const code = rawStatus[0] ?? "M";
    if (code === "R" || code === "C") {
      const oldPath = tokens[i] ?? "";
      const newPath = tokens[i + 1] ?? "";
      i += 2;
      if (newPath) {
        result.push({ path: newPath, oldPath: oldPath || null, status: "R" });
      }
    } else {
      const filePath = tokens[i] ?? "";
      i += 1;
      if (!filePath) continue;
      const status: "A" | "M" | "D" = code === "A" ? "A" : code === "D" ? "D" : "M";
      result.push({ path: filePath, oldPath: null, status });
    }
  }
  return result;
}

function parseNumstatZ(
  output: string,
): Map<string, { additions: number; deletions: number; isBinary: boolean }> {
  const map = new Map<string, { additions: number; deletions: number; isBinary: boolean }>();
  const tokens = output.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const entry = tokens[i];
    i += 1;
    if (!entry) continue;
    const tab1 = entry.indexOf("\t");
    if (tab1 < 0) continue;
    const tab2 = entry.indexOf("\t", tab1 + 1);
    if (tab2 < 0) continue;

    const addStr = entry.slice(0, tab1);
    const delStr = entry.slice(tab1 + 1, tab2);
    const restPath = entry.slice(tab2 + 1);
    const isBinary = addStr === "-" || delStr === "-";
    const additions = isBinary ? 0 : Number.parseInt(addStr, 10) || 0;
    const deletions = isBinary ? 0 : Number.parseInt(delStr, 10) || 0;

    if (restPath === "") {
      // Rename format in -z numstat: "<add>\t<del>\t\0<oldPath>\0<newPath>\0"
      const _oldPath = tokens[i] ?? "";
      const newPath = tokens[i + 1] ?? "";
      i += 2;
      if (newPath) {
        map.set(newPath, { additions, deletions, isBinary });
      }
    } else {
      map.set(restPath, { additions, deletions, isBinary });
    }
  }
  return map;
}
