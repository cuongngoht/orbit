// GOOGLE ANTIGRAVITY'S RUNS, AS ORBIT WEB HOLDS THEM: the custom agent a run is started as (and where it is placed), its
// per-run settings, its command line, and the one stdin line that is its turn. Observed on agy 1.5.21 (ADR 0061, point 4, amendment of
// 2026-12-02), never read from documentation alone:
//
//   * What the model is OFFERED is decided by the agent a run is started as (`--agent <name>`), a Markdown file whose
//     frontmatter names its `tools` (agy's built-in names; anything else is refused at start) and whose body becomes
//     the WHOLE system prompt Orbit gives. `tools: []` leaves the model `manage_task` alone (this conversation's
//     background tasks -- none exist without a tool that starts one); an `mcpServers` entry whose every tool is `eager`
//     adds exactly those tools (`mcp_<server>_<tool>`) and the two MCP resource readers, which reach that server alone.
//     A call of any tool not offered is refused by agy itself ("unknown tool"). `init.tools` in the stream lists the
//     same sixty names whatever is offered: it is never read as what a run holds.
//   * `inheritCustomizations: false` keeps everything of a person's or a repository's out: skills, rules, plugins,
//     subagents, MCP servers -- and a repository's hooks. A repository's agent of the SAME name wins over a global one,
//     so every run's agent has a name of its own (agyAgentName) that no repository can know.
//   * Headless, agy's default `request-review` refuses whatever would need a person's approval (an MCP call too); a run
//     is let through by `--settings` (never saved): an allow rule, or `always-proceed` with deny rules (a directory's
//     path denies everything under it).
//   * The turn is one stdin line (`-p= --input-format stream-json`); `--conversation <id>` resumes, in the same home.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type AgyMode = "plan" | null;

export interface AgyMcpServer {
  name: string;
  command: string;
  args: string[];
  // Its environment beside agy's own (which a stdio server inherits whole).
  env?: Record<string, string>;
  // The server's tools, each offered by name (eager).
  tools: string[];
}

export interface AgyAgent {
  name: string;
  description: string;
  // agy's built-in tools the model is offered (by agy's own names).
  tools: string[];
  // Orbit's system prompt is the whole of it: none of agy's default prompt sections.
  excludeDefaults: boolean;
  mcp: AgyMcpServer | null;
  // The system prompt.
  body: string;
}

// A run's own agent name: no repository can name an agent that takes its place.
export const agyAgentName = (kind: "chat" | "research" | "answer" | "employee", runId: string): string => `orbit-${kind}-${runId.replace(/[^A-Za-z0-9]/g, "").toLowerCase().slice(0, 24)}`;

// The agent's Markdown file. JSON values are YAML too (flow style): nothing a description or a path holds can break
// out of its field.
export function agyAgentFile(a: AgyAgent): string {
  const mcp = a.mcp === null ? [] : [`mcpServers: ${JSON.stringify([{ name: a.mcp.name, command: a.mcp.command, args: a.mcp.args, ...(a.mcp.env !== undefined ? { env: a.mcp.env } : {}), tools: Object.fromEntries(a.mcp.tools.map((t) => [t, { eager: true }])) }])}`];
  const front = [
    `name: ${JSON.stringify(a.name)}`,
    `description: ${JSON.stringify(a.description)}`,
    "mainAgent: true",
    "subagent: false",
    "inheritCustomizations: false",
    ...(a.excludeDefaults ? ["excludeDefaultComponents: true"] : []),
    `tools: ${JSON.stringify(a.tools)}`,
    ...mcp,
  ];
  return `---\n${front.join("\n")}\n---\n${a.body.trim()}\n`;
}

// A run's settings for this session only (`--settings`, never saved).
export interface AgySettings {
  toolPermission: "request-review" | "always-proceed";
  allow: string[];
  deny: string[];
}

export const agySettingsJson = (s: AgySettings): string => JSON.stringify({ toolPermission: s.toolPermission, permissions: { allow: s.allow, deny: s.deny } });

// The command line of one turn: print mode, its turn on stdin, its stream on stdout, as the run's own agent, with its own
// settings; slash commands and skills are never expanded from what a person typed.
export function agyRunArgs(o: { model: string; agent: string; settings: AgySettings; conversationId: string | null; mode: AgyMode }): string[] {
  return [
    "-p=",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--model",
    o.model,
    "--agent",
    o.agent,
    "--settings",
    agySettingsJson(o.settings),
    "--disable-slash-commands",
    ...(o.mode === "plan" ? ["--mode", "plan"] : []),
    ...(o.conversationId !== null ? ["--conversation", o.conversationId] : []),
  ];
}

// The turn, as agy reads it from stdin (`--input-format stream-json`).
export const agyTurnLine = (text: string): string => `${JSON.stringify({ event: "user", message: { content: text } })}\n`;

// Where agy keeps a global agent in its home: `<home>/.gemini/config/agents/<name>/agent.md`.
export const AGY_AGENTS_DIR = [".gemini", "config", "agents"] as const;

// An agent named by its own content (`<prefix>-<digest>`): a changed prompt is a new agent, so one written is never
// rewritten -- placed once, whole, in a connection's home.
export function contentAgent(prefix: string, a: Omit<AgyAgent, "name">): AgyAgent {
  const digest = createHash("sha256").update(agyAgentFile({ ...a, name: prefix })).digest("hex").slice(0, 16);
  return { ...a, name: `${prefix}-${digest}` };
}

export function placeAgyAgent(home: string, a: AgyAgent): void {
  const dir = join(home, ...AGY_AGENTS_DIR, a.name);
  const path = join(dir, "agent.md");
  if (existsSync(path)) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, agyAgentFile(a), { mode: 0o600 });
  renameSync(temp, path);
}

// An answer holds no tool: nothing to approve, so nothing approved -- whatever would need a person is refused headless.
export const AGY_TOOLLESS_SETTINGS: AgySettings = { toolPermission: "request-review", allow: [], deny: [] };
