import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppRuntime } from "../src/app.ts";

describe("skills management API", () => {
  let rootDir = "";
  let dataDir = "";
  let homeDir = "";
  let runtime: AppRuntime;
  let cookie = "";
  let csrf = "";

  async function req(method: string, path: string, body?: unknown, useCsrf = true) {
    const headers: Record<string, string> = {};
    if (cookie) headers["Cookie"] = cookie;
    if (useCsrf && csrf && method !== "GET" && method !== "HEAD") {
      headers["X-CSRF-Token"] = csrf;
    }
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return runtime.app.request(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  beforeAll(async () => {
    rootDir = mkdtempSync(join(tmpdir(), "dev-platform-skills-test-"));
    dataDir = join(rootDir, "data");
    homeDir = join(rootDir, "home");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(homeDir, ".agents", "skills"), { recursive: true });

    runtime = createApp({ dataDir, homeDir, adminPassword: "secret-password" });
    const loginRes = await runtime.app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "secret-password" }),
    });
    expect(loginRes.status).toBe(200);
    const setCookies = loginRes.headers.getSetCookie?.() ?? [];
    cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
    const payload = (await loginRes.json()) as { csrfToken?: string };
    csrf = payload.csrfToken ?? "";
  });

  afterAll(() => {
    runtime?.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  test("CSRF is enforced on write endpoints", async () => {
    const res = await req("POST", "/api/skills", { id: "no-csrf-skill" }, false);
    expect(res.status).toBe(403);
  });

  test("returns built-in assistant workspace backed by ~/.agents/skills", async () => {
    const res = await req("GET", "/api/skills/workspace");
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      assistantProjectId: number;
      assistantBackend: string;
      rootPath: string;
    };
    expect(data.assistantProjectId).toBeGreaterThan(0);
    expect(data.assistantBackend).toBe("builtin");
    expect(data.rootPath).toBe(join(homeDir, ".agents", "skills"));
  });

  test("creates, lists, inspects tree, edits file preserving frontmatter, and manages nested nodes", async () => {
    const createRes = await req("POST", "/api/skills", {
      id: "demo-skill",
      name: "Demo Skill",
      description: "A test skill",
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as any;
    expect(created.id).toBe("demo-skill");
    expect(created.enabled).toBe(true);
    expect(created.directory).toBe("~/.agents/skills/demo-skill/");

    const listRes = await req("GET", "/api/skills");
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as any;
    expect(listData.skills.some((s: any) => s.id === "demo-skill")).toBe(true);

    // Save SKILL.md with extra custom frontmatter fields preserved verbatim
    const customContent = [
      "---",
      "name: Demo Skill",
      "description: Updated description",
      "license: MIT",
      "allowed-tools: Bash Read",
      "---",
      "",
      "# Demo Skill",
      "Updated body.",
    ].join("\n");
    const saveRes = await req("PUT", "/api/skills/demo-skill/file", {
      path: "SKILL.md",
      content: customContent,
    });
    expect(saveRes.status).toBe(200);

    const readRes = await req("GET", "/api/skills/demo-skill/file?path=SKILL.md");
    expect(readRes.status).toBe(200);
    const readData = (await readRes.json()) as any;
    expect(readData.content).toBe(customContent);

    // Create dir + nested file + rename + delete node
    const dirRes = await req("POST", "/api/skills/demo-skill/dirs", { path: "scripts" });
    expect(dirRes.status).toBe(201);

    const nestedRes = await req("PUT", "/api/skills/demo-skill/file", {
      path: "scripts/hello.sh",
      content: "#!/usr/bin/env bash\necho hi\n",
      createOnly: true,
    });
    expect(nestedRes.status).toBe(200);

    const renameRes = await req("POST", "/api/skills/demo-skill/nodes/rename", {
      oldPath: "scripts/hello.sh",
      newName: "greet.sh",
    });
    expect(renameRes.status).toBe(200);

    const treeRes = await req("GET", "/api/skills/demo-skill/tree");
    expect(treeRes.status).toBe(200);
    const tree = (await treeRes.json()) as any;
    const scriptsNode = tree.nodes.find((n: any) => n.name === "scripts");
    expect(scriptsNode).toBeTruthy();
    expect(scriptsNode.children.some((c: any) => c.name === "greet.sh")).toBe(true);

    const delNodeRes = await req("DELETE", "/api/skills/demo-skill/nodes?path=scripts/greet.sh");
    expect(delNodeRes.status).toBe(200);
  });

  test("toggles skill between ~/.agents/skills and ~/.agents/skills-disabled", async () => {
    const disableRes = await req("POST", "/api/skills/demo-skill/toggle", { enabled: false });
    expect(disableRes.status).toBe(200);
    const disabled = (await disableRes.json()) as any;
    expect(disabled.enabled).toBe(false);
    expect(disabled.directory).toBe("~/.agents/skills-disabled/demo-skill/");
    expect(existsSync(join(homeDir, ".agents", "skills", "demo-skill"))).toBe(false);
    expect(existsSync(join(homeDir, ".agents", "skills-disabled", "demo-skill"))).toBe(true);

    const enableRes = await req("POST", "/api/skills/demo-skill/toggle", { enabled: true });
    expect(enableRes.status).toBe(200);
    const enabled = (await enableRes.json()) as any;
    expect(enabled.enabled).toBe(true);
    expect(enabled.directory).toBe("~/.agents/skills/demo-skill/");
    expect(existsSync(join(homeDir, ".agents", "skills", "demo-skill"))).toBe(true);
  });

  test("blocks path traversal outside skill directory", async () => {
    const res = await req("GET", "/api/skills/demo-skill/file?path=../../secret.txt");
    expect(res.status).toBe(400);
  });

  test("deleting a symlink skill only unlinks the symlink without removing source repo", async () => {
    const externalRepo = join(rootDir, "external-skill-repo");
    mkdirSync(externalRepo, { recursive: true });
    writeFileSync(join(externalRepo, "SKILL.md"), "---\nname: Linked\ndescription: symlinked\n---\n");
    const linkPath = join(homeDir, ".agents", "skills", "linked-skill");
    symlinkSync(externalRepo, linkPath, "dir");

    const delRes = await req("DELETE", "/api/skills/linked-skill");
    expect(delRes.status).toBe(200);
    const delData = (await delRes.json()) as any;
    expect(delData.deleted).toBe(true);
    expect(delData.wasSymlink).toBe(true);
    expect(existsSync(linkPath)).toBe(false);
    expect(existsSync(join(externalRepo, "SKILL.md"))).toBe(true);
    expect(readFileSync(join(externalRepo, "SKILL.md"), "utf-8")).toContain("Linked");
  });
});
