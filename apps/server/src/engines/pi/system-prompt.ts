import { getSystemMessageText } from "@earendil-works/pi-ai";
import type { AgentsInstructionLayer, DiscoveredSkill } from "./skills.ts";
import type { PiCodingTool } from "./tools.ts";

export interface BuildPiSystemPromptInput {
  tools: PiCodingTool[];
  cwd?: string;
  model?: { id: string; name: string; provider: string };
  contextFiles?: AgentsInstructionLayer[];
  skills?: DiscoveredSkill[];
  appendSystemPrompt?: string;
}

function renderProjectContext(contextFiles: AgentsInstructionLayer[]): string {
  return [
    "Project-specific instructions and guidelines:",
    ...contextFiles.map(
      ({ path, content }) => `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
    ),
  ].join("\n\n");
}

function formatSkillsSection(skills: DiscoveredSkill[], hasRead: boolean, hasBash: boolean): string {
  if (skills.length === 0) return "";
  const readHint = hasRead
    ? "Use the read tool to load a skill's file when the task matches its description."
    : hasBash
      ? "Use bash to inspect a skill's file when the task matches its description."
      : "";
  const lines = [
    "The following skills provide specialized instructions for specific tasks.",
    ...(readHint ? [readHint] : []),
    "",
    "<available_skills>",
    ...skills.map(
      (s) =>
        `  <skill>\n    <name>${s.name}</name>\n    <description>${s.description || "(no description)"}</description>\n    <location>${s.path}</location>\n  </skill>`,
    ),
    "</available_skills>",
  ];
  return lines.join("\n");
}

function buildRules(tools: PiCodingTool[]): string {
  const rules: string[] = [];
  const seen = new Set<string>();
  const addRule = (rule: string) => {
    const normalized = rule.trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    rules.push(normalized);
  };

  const names = new Set(tools.map((t) => t.name));
  if (names.has("bash") && !names.has("grep") && !names.has("find") && !names.has("ls")) {
    addRule("Use bash for file operations like ls, rg, find");
  }

  for (const tool of tools) {
    for (const rule of tool.promptGuidelines ?? []) {
      addRule(rule);
    }
  }

  addRule("Be concise in your responses");
  addRule("Show file paths clearly when working with files");

  return rules.map((r) => `- ${r}`).join("\n");
}

function renderModel({ id, name, provider }: { id: string; name: string; provider: string }): string {
  const details = name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`;
  return `You are powered by the model ${name} (${details}).`;
}

/**
 * Mirrors @earendil-works/pi-coding-agent's default system prompt construction
 * (preamble, <tools>, <rules>, optional <addendum>, <project_context>, <skills>, <model>, <cwd>).
 */
export function buildPiSystemPrompt(input: BuildPiSystemPromptInput): string {
  const promptSections: Record<string, string> = {};

  promptSections.preamble =
    "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";

  const visibleTools = input.tools.filter((t) => Boolean(t.promptSnippet));
  const toolsList =
    visibleTools.length > 0
      ? visibleTools.map((t) => `- ${t.name}: ${t.promptSnippet}`).join("\n")
      : "(none)";
  promptSections.tools = `${toolsList}\n\nAdditional tools may be available.`;

  promptSections.rules = buildRules(input.tools);

  if (input.appendSystemPrompt?.trim()) {
    promptSections.addendum = input.appendSystemPrompt.trim();
  }

  if (input.contextFiles && input.contextFiles.length > 0) {
    // Higher precedence (project) appears last so the model honors project overrides
    const ordered = [...input.contextFiles].reverse();
    promptSections.project_context = renderProjectContext(ordered);
  }

  const names = new Set(input.tools.map((t) => t.name));
  if (input.skills && input.skills.length > 0 && (names.has("read") || names.has("bash"))) {
    const skillsText = formatSkillsSection(input.skills, names.has("read"), names.has("bash"));
    if (skillsText) promptSections.skills = skillsText;
  }

  if (input.model) {
    promptSections.model = renderModel(input.model);
  }

  if (input.cwd) {
    promptSections.cwd = input.cwd.replace(/\\/g, "/");
  }

  const sections: Record<string, string> = { preamble: promptSections.preamble };
  for (const [name, content] of Object.entries(promptSections)) {
    if (name !== "preamble") {
      sections[name] = `<${name}>\n${content}\n</${name}>`;
    }
  }

  return getSystemMessageText({ role: "system", content: "", sections, timestamp: 0 });
}
