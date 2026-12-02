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
//     path denies everything under it, matched against the path as the kernel resolves it: a rule written through a
//     link denies nothing) -- or, since 2026-12-02 (the second amendment), by its mode (AgyMode).
//   * The turn is one stdin line (`-p= --input-format stream-json`); `--conversation <id>` resumes, in the same home.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ProcessPort } from "../../infra/process/process.port.js";

// HOW A RUN OF agy IS STARTED: a Plan chat, or Autonomous -- every other run (ADR 0061, point 4, second amendment of
// 2026-12-02; observed on agy 1.5.21, on macOS and in a container hardened as Orbit Web's are):
//   plan    `--mode plan`. agy says it "has no effect while slash command expansion is disabled", and every run of Orbit
//           Web disables it: a Plan chat reads only because its agent is offered nothing that writes and its workspace is
//           mounted read-only (agy-chat.ts) -- not because of this flag.
//   auto    `--mode auto`: agy's own Auto mode (edits and safe commands approved, commands run in agy's terminal sandbox,
//           what cannot be undone still asked for -- and refused, headless), only where agy said it holds (agy-autonomy.ts).
//   bypass  `--dangerously-skip-permissions`: no approval asked at all. What the model is offered is still its agent's
//           alone, and a deny rule still holds (seen: a read, a write, an edit and an MCP call each refused). Only ever
//           inside a container of the run's own, which holds what it does.
//   default no mode flag: agy's own default (its Auto mode where agy offers it, its default mode elsewhere), nothing
//           approved but what the run's settings approve -- headless, the rest is refused. A run no container of its own
//           holds (an answer in Orbit Web's own place, an attempt on the development provider) starts so: never bypass.
export type AgyMode = "plan" | "auto" | "bypass" | "default";

const AGY_MODE_FLAGS: Readonly<Record<AgyMode, readonly string[]>> = {
  plan: ["--mode", "plan"],
  auto: ["--mode", "auto"],
  bypass: ["--dangerously-skip-permissions"],
  default: [],
};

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

// agy's own web search, by its built-in name. Observed on agy 1.5.21: an agent that names it is offered it beside what
// else it names, and nothing more; agy asks its own backend (the model's host -- no other host is reached), the search
// is approved headless in every mode, and the stream says it as itself (`tool`, `search_web`) when it opens and closes.
export const AGY_WEB_SEARCH = "search_web";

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
// settings and its mode; slash commands and skills are never expanded from what a person typed.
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
    ...AGY_MODE_FLAGS[o.mode],
    ...(o.conversationId !== null ? ["--conversation", o.conversationId] : []),
  ];
}

// The turn, as agy reads it from stdin (`--input-format stream-json`).
export const agyTurnLine = (text: string): string => `${JSON.stringify({ event: "user", message: { content: text } })}\n`;

// Where agy keeps a global agent in its home: `<home>/.gemini/config/agents/<name>/agent.md`.
export const AGY_AGENTS_DIR = [".gemini", "config", "agents"] as const;

// An agent named by its own content (`<prefix>-<digest>`): a changed prompt is a new agent. What is OBSERVED (agy-split.ts)
// is that content; a run writes it under the run's own name, in a HOME of the run's own.
export function contentAgent(prefix: string, a: Omit<AgyAgent, "name">): AgyAgent {
  const digest = createHash("sha256").update(agyAgentFile({ ...a, name: prefix })).digest("hex").slice(0, 16);
  return { ...a, name: `${prefix}-${digest}` };
}


// An answer holds no tool: nothing to approve, so nothing approved -- whatever would need a person is refused headless
// (in agy's Auto mode, or its default one). Started with every approval skipped it is still offered nothing that acts:
// observed under each mode it may start in (agy-split.ts), and a step of any tool stops it all the same.
export const AGY_TOOLLESS_SETTINGS: AgySettings = { toolPermission: "request-review", allow: [], deny: [] };

// ---- a run's own HOME ---------------------------------------------------------------------------------------------------
//
// What agy loads from its HOME is not all held by its agent (observed on agy 1.5.21): a global MCP server named in
// `~/.gemini/config/mcp_config.json` is started and offered even to an agent with `tools: []` and
// `inheritCustomizations: false` -- and a chat, whose commands run where the connection's home is mounted, could have
// written one there. So a run of agy that is not a chat (a research question, a CEO's answer, an employee's attempt)
// never runs in the connection's home: it gets a HOME of its own, made where it runs (a run sandbox's private tmpfs, the
// model plane's working directory) by that place's own node, holding a copy of the connection's sign-in and the run's
// agent -- nothing else. (Its sign-in, refreshed there, is left there: the connection keeps the one it has.)

// Where agy keeps a Google sign-in in its home (its file fallback: no keyring where Orbit Web runs).
export const AGY_LOGIN_FILE = [".gemini", "antigravity-cli", "antigravity-oauth-token"] as const;

// What a chat's commands could have made of the connection's home includes LINKS: anything Orbit Web reads or removes
// there is walked without following one (`lstat` at every step, the file itself opened O_NOFOLLOW), and only where
// the run runs -- a run sandbox or a model plane holds this connection's places alone, so even a link followed there
// reaches nothing of another account's.
const NO_LINK_READ = [
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  // The connection's sign-in: a plain file, every step to it a real directory, inside the connection's home -- or none.
  "function signIn(base) {",
  "  let p = base;",
  `  for (const part of ${JSON.stringify(AGY_LOGIN_FILE)}) {`,
  "    p = path.join(p, part);",
  '    if (fs.lstatSync(p).isSymbolicLink()) throw new Error("the sign-in is behind a link: refused");',
  "  }",
  '  if (!fs.lstatSync(p).isFile()) throw new Error("the sign-in is not a file: refused");',
  "  const real = fs.realpathSync(p);",
  '  if (!real.startsWith(fs.realpathSync(base) + path.sep)) throw new Error("the sign-in is outside the connection\'s home: refused");',
  "  const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);",
  "  try { return fs.readFileSync(fd); } finally { fs.closeSync(fd); }",
  "}",
];

// The script the run's own node runs: the HOME made anew (0700), the sign-in copied in (0600) -- read without following a
// link, from inside the connection's home -- the agent written, and an empty working directory beside them.
export const AGY_RUN_HOME_SCRIPT = [
  ...NO_LINK_READ,
  "const home = process.env.ORBIT_AGY_HOME;",
  "const given = signIn(process.env.ORBIT_AGY_CONNECTION_HOME);",
  "fs.rmSync(home, { recursive: true, force: true });",
  'const login = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");',
  "fs.mkdirSync(path.dirname(login), { recursive: true, mode: 0o700 });",
  "fs.writeFileSync(login, given, { mode: 0o600 });",
  'const agent = path.join(home, ".gemini", "config", "agents", process.env.ORBIT_AGY_AGENT_NAME, "agent.md");',
  "fs.mkdirSync(path.dirname(agent), { recursive: true, mode: 0o700 });",
  "fs.writeFileSync(agent, process.env.ORBIT_AGY_AGENT, { mode: 0o600 });",
  'fs.mkdirSync(path.join(home, "work"), { mode: 0o700 });',
].join("\n");

// What that script is told: where the HOME is made, the connection's home (as that place sees it), and the agent (its
// name a safe path segment: agyAgentName, contentAgent).
export function agyRunHomeEnv(o: { home: string; connectionHome: string; agent: AgyAgent }): Record<string, string> {
  if (!/^[a-z0-9-]{1,64}$/.test(o.agent.name)) throw new Error(`not an agent name Orbit Web makes: ${o.agent.name}`);
  return { ORBIT_AGY_HOME: o.home, ORBIT_AGY_CONNECTION_HOME: o.connectionHome, ORBIT_AGY_AGENT_NAME: o.agent.name, ORBIT_AGY_AGENT: agyAgentFile(o.agent) };
}

// The working directory a run in its own HOME starts in.
export const agyRunWorkdir = (home: string): string => `${home.replace(/\/+$/, "")}/work`;

// ---- a step agy did not name ----------------------------------------------------------------------------------------
//
// agy's stream can say a step as one nameless `unknown` line (observed on agy 1.5.21, in a model plane container: its MCP
// resource reader called on the bridge, no line naming it before) -- but agy's own RECORD of the conversation names every
// step: a SQLite file per conversation in the run's HOME, a `steps` row per step holding its type and, in its metadata (a
// protobuf message), field 4 for each tool it called (1 the call's id, 2 the tool's name, 3 its arguments). The names
// there are the names the stream uses when it does name a tool (`mcp_orbit_tools_<tool>`, `search_web`, `list_resources`).
export const AGY_CONVERSATIONS = [".gemini", "antigravity-cli", "conversations"] as const;

// The script the model plane's node runs to read one step's record: read-only, beside agy's own connection (the run goes
// on), the step looked for again for a second while agy may still be writing it. It prints `{"type", "names"}` -- or ends
// non-zero having read nothing: a conversation id that is not a plain name, no such file, no such step.
export const AGY_STEP_RECALL_SCRIPT = [
  'const { DatabaseSync } = require("node:sqlite");',
  'const path = require("node:path");',
  'const id = process.env.ORBIT_AGY_CONVERSATION ?? "";',
  "const index = Number(process.env.ORBIT_AGY_STEP);",
  "if (!/^[A-Za-z0-9-]{1,64}$/.test(id) || !Number.isInteger(index) || index < 0) process.exit(2);",
  `const db = new DatabaseSync(path.join(process.env.ORBIT_AGY_HOME ?? "", ...${JSON.stringify(AGY_CONVERSATIONS)}, id + ".db"), { readOnly: true });`,
  'db.exec("PRAGMA busy_timeout = 2000");',
  'const read = db.prepare("SELECT step_type, metadata FROM steps WHERE idx = ?");',
  "let row = read.get(index);",
  "for (let i = 0; row === undefined && i < 10; i += 1) {",
  "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);",
  "  row = read.get(index);",
  "}",
  "if (row === undefined) process.exit(3);",
  // A protobuf message, read only as far as it says: varints, and the length-delimited fields a tool call is made of.
  "function varint(b, at) {",
  "  let v = 0, s = 0, c = 0;",
  "  do { c = b[at.i] ?? 0; at.i += 1; v += (c & 0x7f) * 2 ** s; s += 7; } while (c >= 0x80 && at.i < b.length);",
  "  return v;",
  "}",
  "function fields(b) {",
  "  const at = { i: 0 }, out = [];",
  "  while (at.i < b.length) {",
  "    const key = varint(b, at), f = Math.floor(key / 8), t = key % 8;",
  "    if (t === 0) out.push([f, varint(b, at)]);",
  "    else if (t === 2) { const n = varint(b, at); out.push([f, b.subarray(at.i, at.i + n)]); at.i += n; }",
  "    else if (t === 1) at.i += 8;",
  "    else if (t === 5) at.i += 4;",
  "    else return out;",
  "  }",
  "  return out;",
  "}",
  "const calls = fields(new Uint8Array(row.metadata ?? [])).filter(([f, v]) => f === 4 && v instanceof Uint8Array);",
  'const names = calls.map(([, call]) => fields(call).find(([f, v]) => f === 2 && v instanceof Uint8Array)).filter((n) => n !== undefined).map(([, n]) => Buffer.from(n).toString("utf8"));',
  "process.stdout.write(JSON.stringify({ type: Number(row.step_type), names }));",
].join("\n");

// What that script is told: the run's HOME (as the model plane sees it), the conversation and the step. A conversation
// the stream did not name is no name at all, and the script reads nothing.
export function agyStepRecallEnv(o: { home: string; conversationId: string; index: number }): Record<string, string> {
  return { ORBIT_AGY_HOME: o.home, ORBIT_AGY_CONVERSATION: o.conversationId, ORBIT_AGY_STEP: String(o.index) };
}

// A CHAT runs in the connection's home (its conversation is resumed from there), and its commands run where that home is
// mounted. What agy would load from there that its agent does not hold -- a global MCP server, global hooks, a plugin,
// settings -- Orbit Web never writes: it is removed before each chat's run, and the chat's settings deny every MCP call.
export const AGY_HOME_CUSTOMIZATIONS = [
  [".gemini", "config", "mcp_config.json"],
  [".gemini", "config", "hooks.json"],
  [".gemini", "config", "plugins"],
  [".gemini", "antigravity-cli", "settings.json"],
] as const;

// The script a chat's own sandbox runs before agy starts (never the server: there, a link a chat made would reach every
// account's data): every customization above removed, the run's agent written -- each step under the home walked
// without following a link (a link where a directory should be is removed, never followed); and, after the run, its
// agent removed the same way.
export const AGY_CHAT_PREP_SCRIPT = [
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  "const home = process.env.ORBIT_AGY_HOME;",
  // A directory under the home, made where it is missing; a link or a file where it should be is removed first.
  "function dirOf(parts) {",
  "  let p = home;",
  "  for (const part of parts) {",
  "    p = path.join(p, part);",
  "    let st = null;",
  "    try { st = fs.lstatSync(p); } catch { st = null; }",
  "    if (st !== null && !st.isDirectory()) { fs.rmSync(p, { force: true }); st = null; }",
  "    if (st === null) fs.mkdirSync(p, { mode: 0o700 });",
  "  }",
  "  return p;",
  "}",
  // A path under the home removed; a link on the way there is removed itself, never followed.
  "function removeUnder(parts) {",
  "  let p = home;",
  "  for (let i = 0; i < parts.length; i += 1) {",
  "    p = path.join(p, parts[i]);",
  "    let st;",
  "    try { st = fs.lstatSync(p); } catch { return; }",
  "    if (i < parts.length - 1 && !st.isDirectory()) { if (st.isSymbolicLink()) fs.rmSync(p, { force: true }); return; }",
  "  }",
  "  fs.rmSync(p, { recursive: true, force: true });",
  "}",
  'const agentDir = [".gemini", "config", "agents", process.env.ORBIT_AGY_AGENT_NAME];',
  'if (process.env.ORBIT_AGY_STEP === "after") { removeUnder(agentDir); process.exit(0); }',
  "for (const c of JSON.parse(process.env.ORBIT_AGY_SCRUB)) removeUnder(c);",
  'const file = path.join(dirOf(agentDir), "agent.md");',
  "fs.rmSync(file, { force: true });",
  'fs.writeFileSync(file, process.env.ORBIT_AGY_AGENT, { mode: 0o600, flag: "wx" });',
].join("\n");

// What that script is told: the connection's home (as the sandbox sees it), the agent, and whether it is before the run
// or after it.
export function agyChatPrepEnv(o: { home: string; agent: AgyAgent; step: "before" | "after" }): Record<string, string> {
  if (!/^[a-z0-9-]{1,64}$/.test(o.agent.name)) throw new Error(`not an agent name Orbit Web makes: ${o.agent.name}`);
  return { ORBIT_AGY_HOME: o.home, ORBIT_AGY_AGENT_NAME: o.agent.name, ORBIT_AGY_AGENT: agyAgentFile(o.agent), ORBIT_AGY_SCRUB: JSON.stringify(AGY_HOME_CUSTOMIZATIONS), ORBIT_AGY_STEP: o.step };
}

// Runs one of these scripts with `node` where the run's programs run; what went wrong, or null.
export async function runAgyScript(port: ProcessPort, o: { node: string; cwd: string; script: string; env: Record<string, string> }): Promise<string | null> {
  const child = port.spawn(o.node, ["-e", o.script], { cwd: o.cwd, env: o.env });
  child.closeInput();
  const exit = await child.exited;
  return exit.code === 0 ? null : exit.spawnError ?? (exit.signal !== null ? `stopped by ${exit.signal}` : `exit ${String(exit.code)}`);
}

// Makes a run's own HOME where its programs run (`port`): the run sandbox's private tmpfs, or with no sandbox a room of
// the server's own (removed by the caller once the run ended). Its path -- or why it could not be made.
export async function makeAgyRunHome(port: ProcessPort, o: { node: string; sandboxed: boolean; serverHome: string; runId: string; connectionHome: string; agent: AgyAgent }): Promise<{ home: string } | { error: string }> {
  const home = o.sandboxed ? `/tmp/orbit-agy-${o.runId}` : join(o.serverHome, "agy-runs", o.runId);
  if (!o.sandboxed) mkdirSync(join(o.serverHome, "agy-runs"), { recursive: true, mode: 0o700 });
  const child = port.spawn(o.node, ["-e", AGY_RUN_HOME_SCRIPT], { cwd: o.sandboxed ? "/tmp" : o.serverHome, env: agyRunHomeEnv({ home, connectionHome: o.connectionHome, agent: o.agent }) });
  child.closeInput();
  const exit = await child.exited;
  if (exit.code === 0) return { home };
  return { error: `Google Antigravity's sign-in could not be given to the run (${exit.spawnError ?? (exit.signal !== null ? `stopped by ${exit.signal}` : `exit ${String(exit.code)}`)}): nothing was run.` };
}
