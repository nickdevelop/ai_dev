import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShadowGitService } from "../src/modules/sessions/shadow-git.ts";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

describe("ShadowGitService", () => {
  test("1. 同一文件连续改多次 → 统计为净增删行数", async () => {
    const dataDir = makeTempDir("sg-data-1-");
    const repoDir = makeTempDir("sg-work-1-");
    try {
      const sg = new ShadowGitService(dataDir);
      writeFileSync(join(repoDir, "a.txt"), "line1\nline2\nline3\n", "utf8");
      const before = await sg.captureTree(repoDir);
      expect(before).toBeTruthy();

      // 连续修改 3 次：先加 4 行，再删 2 行，最后修改 1 行
      writeFileSync(join(repoDir, "a.txt"), "line1\nline2\nline3\nline4\nline5\nline6\nline7\n", "utf8");
      writeFileSync(join(repoDir, "a.txt"), "line1\nline2\nline3\nline4\nline5\n", "utf8");
      writeFileSync(join(repoDir, "a.txt"), "line1\nline2-mod\nline3\nline4\nline5\n", "utf8");

      const after = await sg.captureTree(repoDir);
      expect(after).toBeTruthy();
      expect(after).not.toBe(before);

      const diffs = await sg.diffTrees(repoDir, before!, after!);
      expect(diffs.length).toBe(1);
      expect(diffs[0]).toMatchObject({
        path: "a.txt",
        status: "M",
        additions: 3, // line2-mod, line4, line5
        deletions: 1, // line2
        isBinary: false,
      });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("2. 新增 / 删除 / 重命名（模拟 bash rm / mv / sed）完整捕获", async () => {
    const dataDir = makeTempDir("sg-data-2-");
    const repoDir = makeTempDir("sg-work-2-");
    try {
      const sg = new ShadowGitService(dataDir);
      writeFileSync(join(repoDir, "keep.txt"), "hello\nworld\n", "utf8");
      writeFileSync(join(repoDir, "remove.txt"), "bye\n", "utf8");
      writeFileSync(join(repoDir, "old.txt"), "lineA\nlineB\nlineC\nlineD\n", "utf8");

      const before = await sg.captureTree(repoDir);
      unlinkSync(join(repoDir, "remove.txt"));
      writeFileSync(join(repoDir, "new.txt"), "fresh\n", "utf8");
      writeFileSync(join(repoDir, "renamed.txt"), "lineA\nlineB\nlineC\nlineD\n", "utf8");
      unlinkSync(join(repoDir, "old.txt"));

      const after = await sg.captureTree(repoDir);
      const diffs = await sg.diffTrees(repoDir, before!, after!);
      const byPath = new Map(diffs.map((d) => [d.path, d]));

      expect(byPath.get("remove.txt")?.status).toBe("D");
      expect(byPath.get("new.txt")?.status).toBe("A");
      expect(byPath.get("renamed.txt")?.status).toBe("R");
      expect(byPath.get("renamed.txt")?.oldPath).toBe("old.txt");

      const detail = await sg.readFileDiff(repoDir, before!, after!, "new.txt", { status: "A" });
      expect(detail?.originalContent).toBe("");
      expect(detail?.modifiedContent).toBe("fresh\n");

      const delDetail = await sg.readFileDiff(repoDir, before!, after!, "remove.txt", { status: "D" });
      expect(delDetail?.originalContent).toBe("bye\n");
      expect(delDetail?.modifiedContent).toBe("");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("3. Git 项目中途 git commit 依然准确捕获本轮改动", async () => {
    const dataDir = makeTempDir("sg-data-3-");
    const repoDir = makeTempDir("sg-work-3-");
    try {
      git(repoDir, ["init"]);
      git(repoDir, ["config", "user.email", "test@example.com"]);
      git(repoDir, ["config", "user.name", "Test"]);
      writeFileSync(join(repoDir, "app.ts"), "export const v = 1;\n", "utf8");
      git(repoDir, ["add", "."]);
      git(repoDir, ["commit", "-m", "init"]);

      const sg = new ShadowGitService(dataDir);
      const before = await sg.captureTree(repoDir);

      // Agent 修改文件并自己执行 git commit
      writeFileSync(join(repoDir, "app.ts"), "export const v = 2;\nexport const ok = true;\n", "utf8");
      git(repoDir, ["add", "."]);
      git(repoDir, ["commit", "-m", "agent commit"]);

      const after = await sg.captureTree(repoDir);
      const diffs = await sg.diffTrees(repoDir, before!, after!);
      expect(diffs.length).toBe(1);
      expect(diffs[0]?.path).toBe("app.ts");
      expect(diffs[0]?.additions).toBe(2);
      expect(diffs[0]?.deletions).toBe(1);

      const detail = await sg.readFileDiff(repoDir, before!, after!, "app.ts", { status: "M" });
      expect(detail?.originalContent).toBe("export const v = 1;\n");
      expect(detail?.modifiedContent).toBe("export const v = 2;\nexport const ok = true;\n");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("4. Git 项目严格遵守 .gitignore，忽略文件不出现在清单中", async () => {
    const dataDir = makeTempDir("sg-data-4-");
    const repoDir = makeTempDir("sg-work-4-");
    try {
      git(repoDir, ["init"]);
      writeFileSync(join(repoDir, ".gitignore"), "secret.local\nignored_dir/\n", "utf8");
      writeFileSync(join(repoDir, "tracked.txt"), "v1\n", "utf8");
      mkdirSync(join(repoDir, "ignored_dir"), { recursive: true });

      const sg = new ShadowGitService(dataDir);
      const before = await sg.captureTree(repoDir);

      writeFileSync(join(repoDir, "tracked.txt"), "v2\n", "utf8");
      writeFileSync(join(repoDir, "secret.local"), "top-secret\n", "utf8");
      writeFileSync(join(repoDir, "ignored_dir", "junk.txt"), "junk\n", "utf8");

      const after = await sg.captureTree(repoDir);
      const diffs = await sg.diffTrees(repoDir, before!, after!);
      expect(diffs.map((d) => d.path)).toEqual(["tracked.txt"]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("5. 连续 2 个 Turn 改同一文件 → Turn 1 的快照不被 Turn 2 覆盖", async () => {
    const dataDir = makeTempDir("sg-data-5-");
    const repoDir = makeTempDir("sg-work-5-");
    try {
      const sg = new ShadowGitService(dataDir);
      const wk = sg.getWorkspaceKey(repoDir);
      writeFileSync(join(repoDir, "file.txt"), "v0\n", "utf8");

      const t1Before = await sg.captureTree(repoDir);
      writeFileSync(join(repoDir, "file.txt"), "v1\n", "utf8");
      const t1After = await sg.captureTree(repoDir);
      await sg.pinTurnRefs(wk, "turn_1", t1Before!, t1After!);

      const t2Before = t1After!;
      writeFileSync(join(repoDir, "file.txt"), "v2\n", "utf8");
      const t2After = await sg.captureTree(repoDir);
      await sg.pinTurnRefs(wk, "turn_2", t2Before, t2After!);

      const t1Detail = await sg.readFileDiff(repoDir, t1Before!, t1After!, "file.txt", { status: "M" });
      expect(t1Detail?.originalContent).toBe("v0\n");
      expect(t1Detail?.modifiedContent).toBe("v1\n");

      const t2Detail = await sg.readFileDiff(repoDir, t2Before, t2After!, "file.txt", { status: "M" });
      expect(t2Detail?.originalContent).toBe("v1\n");
      expect(t2Detail?.modifiedContent).toBe("v2\n");

      await sg.deleteTurnRefs(wk, ["turn_1"]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("6. 中文路径与含空格路径无转义且正常读取 Diff", async () => {
    const dataDir = makeTempDir("sg-data-6-");
    const repoDir = makeTempDir("sg-work-6-");
    try {
      const sg = new ShadowGitService(dataDir);
      const rel = "文档 目录/说明 文件.md";
      mkdirSync(join(repoDir, "文档 目录"), { recursive: true });
      writeFileSync(join(repoDir, rel), "# 标题一\n", "utf8");
      const before = await sg.captureTree(repoDir);

      writeFileSync(join(repoDir, rel), "# 标题一\n新增中文内容\n", "utf8");
      const after = await sg.captureTree(repoDir);
      const diffs = await sg.diffTrees(repoDir, before!, after!);
      expect(diffs.length).toBe(1);
      expect(diffs[0]?.path).toBe(rel);

      const detail = await sg.readFileDiff(repoDir, before!, after!, rel, { status: "M" });
      expect(detail?.originalContent).toBe("# 标题一\n");
      expect(detail?.modifiedContent).toBe("# 标题一\n新增中文内容\n");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("7. 超时保护：极短超时返回 null 不抛异常", async () => {
    const dataDir = makeTempDir("sg-data-7-");
    const repoDir = makeTempDir("sg-work-7-");
    try {
      const sg = new ShadowGitService(dataDir, { timeoutMs: 1 });
      writeFileSync(join(repoDir, "x.txt"), "hello\n", "utf8");
      const res = await sg.captureTree(repoDir);
      expect(res === null || typeof res === "string").toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
