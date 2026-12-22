import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface AgentsInstructionLayer {
  layer: "project" | "data";
  path: string;
  content: string;
}

export interface DiscoveredSkill {
  name: string;
  description: string;
  layer: "project" | "user" | "data";
  path: string;
  body: string;
}

/**
 * Two-layer AGENTS.md loader (strictly `<projectRoot>/AGENTS.md` > `<dataDir>/AGENTS.md`).
 * Intentionally does NOT read `~/.agents/AGENTS.md` per platform architecture.
 */
export function loadAgentsInstructions(projectRoot: string | null | undefined, dataDir: string): {
  combined: string;
  layers: AgentsInstructionLayer[];
} {
  const candidates: Array<{ layer: "project" | "data"; path: string }> = [];
  if (projectRoot) {
    candidates.push({ layer: "project", path: join(projectRoot, "AGENTS.md") });
  }
  candidates.push({ layer: "data", path: join(dataDir, "AGENTS.md") });

  const layers: AgentsInstructionLayer[] = [];
  for (const c of candidates) {
    if (existsSync(c.path)) {
      const content = readFileSync(c.path, "utf8").trim();
      if (content) {
        layers.push({ layer: c.layer, path: c.path, content });
      }
    }
  }

  // Higher precedence (project) appears last or explicitly labeled so model honors overrides
  const ordered = [...layers].reverse();
  const combined = ordered
    .map((l) => `<!-- AGENTS.md (${l.layer}: ${l.path}) -->\n${l.content}`)
    .join("\n\n");

  return { combined, layers };
}

function parseFrontmatter(raw: string): { name?: string; description?: string; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { body: raw.trim() };

  const yamlBlock = match[1] ?? "";
  const body = (match[2] ?? "").trim();
  let name: string | undefined;
  let description: string | undefined;

  for (const line of yamlBlock.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (key === "name" && val) name = val;
    if (key === "description" && val) description = val;
  }

  return { name, description, body };
}

/**
 * Three-layer Skills discovery:
 * 1. `<projectRoot>/.skills` (highest precedence)
 * 2. `~/.agents/skills`
 * 3. `<dataDir>/skills` (lowest precedence)
 */
export function discoverSkills(
  projectRoot: string | null | undefined,
  dataDir: string,
  homeDir: string = homedir()
): DiscoveredSkill[] {
  const dirs: Array<{ layer: "project" | "user" | "data"; dir: string }> = [];
  if (projectRoot) {
    dirs.push({ layer: "project", dir: join(projectRoot, ".skills") });
  }
  dirs.push({ layer: "user", dir: join(homeDir, ".agents", "skills") });
  dirs.push({ layer: "data", dir: join(dataDir, "skills") });

  const seen = new Map<string, DiscoveredSkill>();

  for (const { layer, dir } of dirs) {
    if (!existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      const entryPath = join(dir, entry);
      let skillFile: string | null = null;
      try {
        const st = statSync(entryPath);
        if (st.isDirectory()) {
          const candidate = join(entryPath, "SKILL.md");
          if (existsSync(candidate)) skillFile = candidate;
        } else if (st.isFile() && entry.endsWith(".md")) {
          skillFile = entryPath;
        }
      } catch {
        continue;
      }

      if (!skillFile) continue;
      const raw = readFileSync(skillFile, "utf8");
      const parsed = parseFrontmatter(raw);
      const name = parsed.name || entry.replace(/\.md$/, "");
      if (seen.has(name)) continue;

      seen.set(name, {
        name,
        description: parsed.description || "",
        layer,
        path: skillFile,
        body: parsed.body,
      });
    }
  }

  return Array.from(seen.values());
}

export function buildSkillsPromptSection(skills: DiscoveredSkill[]): string {
  if (skills.length === 0) return "";
  const lines = [
    "## Available Skills",
    "When a task matches one of the skills below, follow its instructions or read its full SKILL.md:",
    ...skills.map((s) => `- **${s.name}** (${s.layer}): ${s.description || "(no description)"} — \`${s.path}\``),
  ];
  return lines.join("\n");
}
