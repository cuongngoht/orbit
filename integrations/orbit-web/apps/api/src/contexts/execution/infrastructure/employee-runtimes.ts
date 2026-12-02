// THE RUNTIMES AN EMPLOYEE CAN RUN ON (Execution): one adapter per AI CLI -- how its model plane is started, what its
// stream says, and what its first line must report (fail closed). Each adapter also says, from what was OBSERVED of the
// connection's installed binary (its capability probe, never documentation), whether an employee may run on it at all:
// the model plane must be held to Orbit's tools -- no built-in tool that executes, reads or writes locally beside the
// login -- or nothing starts.
//
//   claude  Claude Code: implemented (claude-employee.adapter.ts); its capability `toolPlaneSplit` is "yes" when the
//           installed binary lists --tools, --restricted and --strict-mcp-config.
//   codex   OpenAI Codex: `codex exec --json`, held as OBSERVED on codex-cli 0.169.0 (a stand-in model provider on the
//           loopback recorded every tool the binary offers a model): every feature that runs, writes or reads locally
//           switched off, the model's catalog entry Orbit's own (no patch tool, no code mode, no sub-agents, no tool
//           search, text only -- so its image viewer refuses every call), Orbit's bridge the one MCP server, required
//           and approved. Its capability `toolPlaneSplit` is "yes" only once that observation held for the account's
//           models (modules/connections/codex-split.ts); until then its employees are refused, with that reason.
//   agy     Google Antigravity: `agy -p` as an agent of Orbit's own written into the model plane's working directory
//           (agy-agent.ts): no tool of agy's own, Orbit's bridge its one MCP server with every tool offered by name,
//           nothing of a person's or a home's inherited -- Autonomous: with every approval skipped in a model plane
//           container, in agy's own default (the bridge approved by its allow rule) where no container holds it
//           (agyEmployeeMode). Its capability `toolPlaneSplit` is "yes" only once the installed binary was OBSERVED,
//           started each of those ways, offering such an agent's model the bridge's tools alone
//           (modules/connections/agy-split.ts); until then its employees are refused, with that reason. A tool step
//           that is not the bridge's is a violation (the worker stops it). Its own web search is given only to a run
//           that may search, named in its agent; its capability `webSearch` is "yes" only once an agent naming it was
//           observed the same way, offered it beside the bridge's tools and nothing else.
import type { AuthState, ConnectionCatalog, EmployeeReadiness, RuntimeCapabilities, RuntimeKind } from "@orbit-web/contracts";
import type { ConnectionFacts } from "../../workforce/infrastructure/connections.reader.js";
import { runtimeDirIn } from "../../../infra/connections/homes.js";
import { AGY_STEP_RECALL_SCRIPT, AGY_WEB_SEARCH, agyAgentName, agyRunArgs, agyStepRecallEnv, agyTurnLine, type AgyAgent, type AgyMode, type AgySettings } from "../../../modules/connections/agy-agent.js";
import { emptyFacts, employeeArgs, employeeEnv, foldLine, initViolation, type EmployeeRunInput, type OpenedStep, type StreamFacts, type UnnamedStep } from "./claude-employee.adapter.js";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export interface EmployeeRuntime {
  readonly runtime: RuntimeKind;
  // Why an employee cannot run on this connection here (null: it can).
  refusal(c: Pick<ConnectionFacts, "label" | "capabilities">): string | null;
  // The program's name on the model plane's PATH.
  readonly program: string;
  args(o: EmployeeRunInput): string[];
  // The attempt's prompt as the CLI reads it on stdin, given the args above (Google Antigravity: one stream-json turn).
  input(prompt: string): string;
  env(base: Record<string, string>, home: string, apiKey: string | null): Record<string, string>;
  // Whether a stream line is the one the first check reads, and what that check says.
  isInit(line: Json): boolean;
  initViolation(line: Json, webSearch: boolean): string | null;
  fold(facts: StreamFacts, line: Json, webSearch: boolean): StreamFacts;
  // A step the stream said without naming it, asked of the CLI's own record: the script the model plane's node runs and
  // what it is told (the run's HOME, the step), and the facts once the record is read (null: it could not be). Only a
  // runtime whose stream can leave a step unnamed has one -- Google Antigravity's.
  readonly recall?: { script: string; env(home: string, step: UnnamedStep): Record<string, string>; judged(facts: StreamFacts, step: UnnamedStep, record: string | null, webSearch: boolean): StreamFacts };
}

const notSplit = (label: string, how: string): string => `${label} cannot run an AI employee here: its model plane could not be held to Orbit's tools (${how}), and Orbit Web never runs a CLI's login beside tools that execute locally.`;

export const CLAUDE_RUNTIME: EmployeeRuntime = {
  runtime: "claude",
  program: "claude",
  refusal: (c) => (c.capabilities.toolPlaneSplit === "yes" ? null : notSplit(`The Claude Code connection "${c.label}"`, `its installed CLI does not list --tools, --restricted and --strict-mcp-config (observed: ${c.capabilities.toolPlaneSplit})`)),
  args: employeeArgs,
  input: (prompt) => prompt,
  env: employeeEnv,
  isInit: (line) => line.type === "system" && line.subtype === "init",
  initViolation,
  fold: foldLine,
};

// ---- OpenAI Codex: `codex exec --json` ---------------------------------------------------------------------------------

const toml = (v: unknown): string => JSON.stringify(v);
const CODEX_BRIDGE = "orbit_tools";

// Every feature of codex-cli 0.169.0 that runs, writes or reads something locally, or brings tools of its own (`codex
// features list`): switched off for an employee's model plane.
export const CODEX_EMPLOYEE_FEATURES_OFF = [
  "shell_tool",
  "unified_exec",
  "unified_exec_tty",
  "shell_snapshot",
  "code_mode_host",
  "code_mode_host_grpc",
  "apps",
  "plugins",
  "remote_plugin",
  "hooks",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "image_generation",
  "multi_agent",
  "multi_agent_v2",
  "goals",
  "skill_mcp_dependency_install",
  "sleep_tool",
] as const;

// Where a model plane holds Orbit's catalog entry for the model it runs (in the CLI's own working directory).
export const CODEX_MODEL_FILE = ".orbit-codex-model.json";

type Entry = Record<string, unknown>;

// A model's own catalog entry (`codex debug models`), made Orbit's for an employee: the fields that give the model a tool
// of Codex's own are removed or turned off -- the patch tool, code mode (which runs the model's code and calls the
// other tools from it), sub-agents, the deferred tool search (Orbit's tools are offered as they are), and images (its
// image viewer then refuses every call before reading anything). Everything else stays the model's.
export function neutralizedCodexModel(entry: Entry): Entry {
  const { apply_patch_tool_type: _patch, tool_mode: _mode, multi_agent_version: _agents, ...rest } = entry;
  return { ...rest, experimental_supported_tools: [], node_repl_disabled: true, input_modalities: ["text"], supports_search_tool: false };
}

// The bridge as Codex's one MCP server: the whole table set, so no other server is read; required, so a bridge that
// cannot start or list its tools ends the session before any model is asked; its tools approved, as Orbit holds them.
function bridgeTable(o: EmployeeRunInput): string {
  const env = Object.entries(o.bridge.env).map(([k, v]) => `${k}=${toml(v)}`).join(",");
  return `mcp_servers={${CODEX_BRIDGE}={command=${toml(o.bridge.command)},args=${toml(o.bridge.args)},env={${env}},required=true,default_tools_approval_mode="approve"}}`;
}

export function codexArgs(o: EmployeeRunInput): string[] {
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    "--sandbox",
    "read-only",
    "--model",
    o.model,
    ...(o.effort !== null ? ["-c", `model_reasoning_effort=${toml(o.effort)}`] : []),
    ...CODEX_EMPLOYEE_FEATURES_OFF.flatMap((f) => ["--disable", f]),
    "-c",
    `web_search=${toml(o.webSearch ? "live" : "disabled")}`,
    "-c",
    bridgeTable(o),
    ...(o.modelFile ? ["-c", `model_catalog_json=${toml(o.modelFile)}`] : []),
    "-c",
    `developer_instructions=${toml(o.systemPrompt)}`,
    // The task on stdin.
    "-",
  ];
}

// A codex that answers with NO tool that acts (a CEO's answer in CEO Chat): an employee's codex without Orbit's bridge --
// no MCP server at all, the provider's search off, no project instructions read (AGENTS.md) -- with the fixed system
// prompt as developer instructions and Orbit's neutralized entry for its model. It is held to that only once the
// installed binary was OBSERVED so (codex-split.ts observeCodexToolless), never from these switches alone.
export function codexToollessArgs(o: { model: string; effort: string | null; systemPrompt: string; modelFile: string | null }): string[] {
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    "--sandbox",
    "read-only",
    "--model",
    o.model,
    ...(o.effort !== null ? ["-c", `model_reasoning_effort=${toml(o.effort)}`] : []),
    ...CODEX_EMPLOYEE_FEATURES_OFF.flatMap((f) => ["--disable", f]),
    "-c",
    `web_search=${toml("disabled")}`,
    "-c",
    "mcp_servers={}",
    "-c",
    "project_doc_max_bytes=0",
    ...(o.modelFile ? ["-c", `model_catalog_json=${toml(o.modelFile)}`] : []),
    "-c",
    `developer_instructions=${toml(o.systemPrompt)}`,
    // The question on stdin.
    "-",
  ];
}

export const codexEnv = (base: Record<string, string>, home: string, apiKey: string | null): Record<string, string> => ({ ...base, CODEX_HOME: runtimeDirIn(home, "codex"), ...(apiKey !== null ? { CODEX_API_KEY: apiKey } : {}) });

// The items an employee's Codex may show: its messages and reasoning, its plan list, its warnings (`error` items), Orbit's
// tools -- and the provider's own search when the run was given it. Anything else, an item nobody has seen above all, is
// a violation (the worker stops it): a command, a file change, a sub-agent, another MCP server.
const QUIET_ITEMS = new Set(["agent_message", "reasoning", "todo_list", "error"]);

// One event of `codex exec --json`, folded.
export function codexFold(facts: StreamFacts, line: Json, webSearch: boolean): StreamFacts {
  if (line.type === "thread.started") return { ...facts, init: { model: null, version: null, sessionId: typeof line.thread_id === "string" ? line.thread_id : null, tools: [], plugins: [], mcpServers: [] } };
  if ((line.type === "item.started" || line.type === "item.updated" || line.type === "item.completed") && isRecord(line.item)) {
    const item = line.item;
    const type = String(item.type);
    if (item.type === "mcp_tool_call") {
      if (item.server !== CODEX_BRIDGE) return { ...facts, foreignTool: `mcp:${String(item.server)}` };
      return line.type === "item.completed" ? { ...facts, toolCalls: facts.toolCalls + 1 } : facts;
    }
    if (item.type === "web_search") {
      if (!webSearch) return { ...facts, foreignTool: "web_search" };
      return line.type === "item.completed" ? { ...facts, webSearches: facts.webSearches + 1 } : facts;
    }
    if (!QUIET_ITEMS.has(type)) return { ...facts, foreignTool: type };
    if (item.type === "agent_message" && line.type === "item.completed" && typeof item.text === "string") return { ...facts, result: { costUsd: null, turns: facts.result?.turns ?? null, durationMs: null, isError: false, subtype: null, text: item.text.slice(0, 2000) } };
    return facts;
  }
  if (line.type === "turn.completed") return { ...facts, result: { costUsd: null, turns: (facts.result?.turns ?? 0) + 1, durationMs: null, isError: false, subtype: "completed", text: facts.result?.text ?? null } };
  if (line.type === "turn.failed") {
    const message = isRecord(line.error) ? String(line.error.message ?? "") : String(line.message ?? "");
    return { ...facts, result: { costUsd: null, turns: facts.result?.turns ?? null, durationMs: null, isError: true, subtype: "failed", text: message.slice(0, 500) } };
  }
  return facts;
}

export const CODEX_RUNTIME: EmployeeRuntime = {
  runtime: "codex",
  program: "codex",
  refusal: (c) => (c.capabilities.toolPlaneSplit === "yes" ? null : notSplit(`OpenAI Codex ("${c.label}")`, `the tools its installed CLI offers a model were not observed to be Orbit's alone; observed: ${c.capabilities.toolPlaneSplit}`)),
  args: codexArgs,
  input: (prompt) => prompt,
  env: codexEnv,
  isInit: (line) => line.type === "thread.started",
  // Codex's first line names no tool list: what it may do is held by every later line (codexFold).
  initViolation: () => null,
  fold: codexFold,
};

// ---- Google Antigravity: `agy -p` as an agent of Orbit's own ---------------------------------------------------------

export const AGY_BRIDGE = "orbit_tools";

// What the bridge's calls need: approved (headless, nothing else is -- agy refuses what would need a person).
export const AGY_EMPLOYEE_SETTINGS: AgySettings = { toolPermission: "request-review", allow: [`mcp(${AGY_BRIDGE}/*)`], deny: [] };

// The mode an attempt starts in, never agy's Auto mode (what Auto would make of the bridge's calls could not be observed:
// agy offered Auto to no account an observation could use; and a model plane container is where agy says Auto cannot
// run anyway, agy-autonomy.ts). In a container of its own -- every model plane the allocator makes: Autonomous, with
// every approval skipped, the container holding what it does. Anywhere else -- the development provider runs the CLI
// beside Orbit Web, nothing holding it: agy's own default, the bridge's calls approved by the allow rule alone and the
// rest refused -- never the bypass. Observed on agy 1.5.21: in either mode the model is offered the bridge's tools and
// nothing else, and the bridge's call is approved.
export const agyEmployeeMode = (contained: boolean): AgyMode => (contained ? "bypass" : "default");
export const AGY_EMPLOYEE_MODES: readonly AgyMode[] = [agyEmployeeMode(true), agyEmployeeMode(false)];

// The agent an attempt runs as: Orbit's system prompt the whole of it, no tool of agy's own -- but its web search, for a
// run that may search -- the bridge its one MCP server (each of its tools offered by name, its environment the
// bridge's), nothing inherited. Its name is the attempt's own.
export function agyEmployeeAgent(o: Pick<EmployeeRunInput, "bridge" | "systemPrompt" | "sessionId">, tools: readonly string[], webSearch = false): AgyAgent {
  return { name: agyAgentName("employee", o.sessionId), description: "An Orbit Web employee's attempt: Orbit's tools only.", tools: webSearch ? [AGY_WEB_SEARCH] : [], excludeDefaults: true, mcp: { name: AGY_BRIDGE, command: o.bridge.command, args: o.bridge.args, env: o.bridge.env, tools: [...tools] }, body: o.systemPrompt };
}

// What an attempt's model may be offered besides the bridge's tools: this conversation's background tasks (nothing it is
// offered can start one) and the two MCP resource readers (they reach the bridge alone).
const AGY_QUIET_TOOLS = new Set(["manage_task", "list_resources", "read_resource"]);

// The kinds of step that are not an action: words, the person's turn, a checkpoint, an error said. Any other kind -- a
// subagent, or one nobody has seen -- is a violation (fail closed).
const AGY_QUIET_STEPS = new Set(["user_input", "agent_response", "checkpoint", "error_message"]);

// What agy calls a step it cannot name. Observed on agy 1.5.21 on a real account: its MCP resource reader's step opens
// as itself (`tool`, `list_resources`) and closes as this, at the same step_index, naming nothing -- such a line is the
// step its index opened as, judged when it opened. And in a model plane container the same reader, called on the bridge,
// was said as ONE such line, nothing opened before it: a step that is never named is judged by agy's own record of it
// (agyRecalled), which names every step -- never by its silence, and never let be unread.
const AGY_UNNAMED = "unknown";

// What a step said without a name waits as, at its index, until its record is read.
const AGY_RECALLING: OpenedStep = { kind: "a step whose record is being read", names: [] };

const agyStepOf = (s: Json): OpenedStep => ({ kind: typeof s.step_type === "string" ? s.step_type : "a step with no type", names: [s.tool_name, isRecord(s.tool_info) ? s.tool_info.name : undefined].filter((n): n is string => typeof n === "string") });

// A step, judged: every tool it names, whatever its kind, is the bridge's, one of the quiet tools, or -- for a run that
// may search -- agy's web search, by BOTH names it carries, or it is a violation. A kind that is not an action lets be
// what it names so (never seen naming anything); a tool must name one (a call of the bridge's and a search counted once
// done); any other kind is a violation.
function agyJudged(facts: StreamFacts, step: OpenedStep, done: boolean, webSearch: boolean): StreamFacts {
  const quiet = AGY_QUIET_STEPS.has(step.kind);
  if (!quiet && step.kind !== "tool") return { ...facts, foreignTool: step.kind };
  if (!quiet && step.names.length === 0) return { ...facts, foreignTool: "a tool with no name" };
  const foreign = step.names.find((n) => !n.startsWith(`mcp_${AGY_BRIDGE}_`) && !AGY_QUIET_TOOLS.has(n) && !(webSearch && n === AGY_WEB_SEARCH));
  if (foreign !== undefined) return { ...facts, foreignTool: foreign };
  if (quiet || !done) return facts;
  if (step.names.every((n) => n.startsWith(`mcp_${AGY_BRIDGE}_`))) return { ...facts, toolCalls: facts.toolCalls + 1 };
  return step.names.every((n) => n === AGY_WEB_SEARCH) ? { ...facts, webSearches: facts.webSearches + 1 } : facts;
}

// One line of a step: when it names nothing and agy said it could not name it, judged as the step its index opened as --
// or, with nothing named there, left to agy's record of it; else judged as it stands. A step's first line is what it
// opened as.
function agyStepLine(facts: StreamFacts, s: Json, webSearch: boolean): StreamFacts {
  const index = typeof s.step_index === "number" ? s.step_index : null;
  const own = agyStepOf(s);
  const opened = index === null ? undefined : facts.opened[index];
  const nameless = own.kind === AGY_UNNAMED && own.names.length === 0;
  if (nameless && index !== null && (opened === undefined || opened === AGY_RECALLING)) return agyUnnamed(facts, index, s);
  const judged = agyJudged(facts, nameless && opened !== undefined ? opened : own, s.state === "DONE", webSearch);
  return index === null || opened !== undefined || judged.foreignTool !== null ? judged : { ...judged, opened: { ...judged.opened, [index]: own } };
}

// A step said without a name, nothing named at its index: asked of agy's record once; a later line of it, still nameless,
// says only whether it is done.
function agyUnnamed(facts: StreamFacts, index: number, s: Json): StreamFacts {
  const done = s.state === "DONE";
  if (facts.unnamed.some((u) => u.index === index)) return { ...facts, unnamed: facts.unnamed.map((u) => (u.index === index ? { ...u, done: u.done || done } : u)) };
  return { ...facts, opened: { ...facts.opened, [index]: AGY_RECALLING }, unnamed: [...facts.unnamed, { index, conversationId: typeof s.conversation_id === "string" ? s.conversation_id : null, done }] };
}

// What agy's record calls a step, as its stream says a step's kind (CORTEX_STEP_TYPE; observed on agy 1.5.21, the record
// beside the stream of four runs): every tool call -- the bridge's, its search, its resource readers -- a GENERIC step, the
// model's words a PLANNER_RESPONSE, the person's turn a USER_INPUT. Any other type is a kind nobody has seen: a
// violation, whatever names it carries (fail closed).
const AGY_RECORDED_KINDS: Readonly<Record<number, string>> = { 132: "tool", 15: "agent_response", 14: "user_input" };

// agy's record of a step it said without a name -- `{"type", "names"}` as the model plane's script printed it, or null when
// it could not be read -- judged by the rule a named step is held to (agyJudged), its type its kind: its call counted
// once, whichever came first, its record or the line that said it done. A record that could not be read is a violation
// (fail closed), and so is a tool call that names no tool. Once judged, the step is what its record says, for any later
// line of it.
export function agyRecalled(facts: StreamFacts, index: number, record: string | null, webSearch: boolean): StreamFacts {
  const asked = facts.unnamed.find((u) => u.index === index);
  const rest = { ...facts, unnamed: facts.unnamed.filter((u) => u.index !== index) };
  const read = agyRecordOf(record);
  if (read === null) return { ...rest, foreignTool: "a step agy did not name, whose record could not be read" };
  const step: OpenedStep = { kind: AGY_RECORDED_KINDS[read.type] ?? `a step agy did not name, recorded as type ${read.type}`, names: read.names };
  return agyJudged({ ...rest, opened: { ...rest.opened, [index]: step } }, step, asked?.done === true, webSearch);
}

function agyRecordOf(text: string | null): { type: number; names: string[] } | null {
  try {
    const r = JSON.parse(text ?? "") as unknown;
    return isRecord(r) && typeof r.type === "number" && Array.isArray(r.names) && r.names.every((n) => typeof n === "string") ? { type: r.type, names: r.names as string[] } : null;
  } catch {
    return null;
  }
}

// One event of agy's stream-json, folded: each step as above (`webSearch`: whether the run may search); its answer is the
// last thing it said; its result line ends the turn.
export function agyFold(facts: StreamFacts, line: Json, webSearch = false): StreamFacts {
  if (line.event === "init") return { ...facts, init: { model: null, version: null, sessionId: typeof line.conversation_id === "string" ? line.conversation_id : null, tools: [], plugins: [], mcpServers: [] } };
  if (line.event === "step_update" && isRecord(line.step_update)) return agyStepLine(facts, line.step_update, webSearch);
  if (line.event === "result" && isRecord(line.result)) {
    const r = line.result;
    const ok = r.status === "SUCCESS";
    const text = typeof (ok ? r.response : r.error) === "string" ? String(ok ? r.response : r.error).slice(0, ok ? 2000 : 500) : null;
    const seconds = typeof r.duration_seconds === "number" ? r.duration_seconds : null;
    return { ...facts, result: { costUsd: null, turns: typeof r.num_turns === "number" ? r.num_turns : null, durationMs: seconds === null ? null : Math.round(seconds * 1000), isError: !ok, subtype: typeof r.status === "string" ? r.status.toLowerCase() : null, text } };
  }
  return facts;
}

export const AGY_RUNTIME: EmployeeRuntime = {
  runtime: "agy",
  program: "agy",
  refusal: (c) => (c.capabilities.toolPlaneSplit === "yes" ? null : notSplit(`Google Antigravity ("${c.label}")`, `the tools its installed CLI offers an employee's model were not observed to be Orbit's alone; observed: ${c.capabilities.toolPlaneSplit}`)),
  // The attempt's agent is written beside it first (the worker): its name is the attempt's own.
  args: (o) => agyRunArgs({ model: o.model, agent: agyAgentName("employee", o.sessionId), settings: AGY_EMPLOYEE_SETTINGS, conversationId: null, mode: agyEmployeeMode(o.contained === true) }),
  // Its args read the turn as stream-json: the prompt is one line of it, never the bare text.
  input: agyTurnLine,
  env: (base, home) => ({ ...base, HOME: home, BROWSER: "true", AGY_CLI_DISABLE_AUTO_UPDATE: "1" }),
  isInit: (line) => line.event === "init",
  // agy's first line lists the same tools whatever a run holds: what it may do is held by its agent (observed) and by
  // every later line (agyFold).
  initViolation: () => null,
  fold: (facts, line, webSearch) => agyFold(facts, line, webSearch),
  // A step its stream said without a name is read back from agy's own record of it, in the model plane (agy-agent.ts), and
  // judged by the rule every step is held to.
  recall: {
    script: AGY_STEP_RECALL_SCRIPT,
    env: (home, step) => agyStepRecallEnv({ home, conversationId: step.conversationId ?? "", index: step.index }),
    judged: (facts, step, record, webSearch) => agyRecalled(facts, step.index, record, webSearch),
  },
};

export const EMPLOYEE_RUNTIMES: Record<RuntimeKind, EmployeeRuntime> = { claude: CLAUDE_RUNTIME, codex: CODEX_RUNTIME, agy: AGY_RUNTIME };

// WHETHER A CONNECTION CAN RUN EMPLOYEES, and the reason a person acts on when it cannot -- one answer for the page that
// offers it (AI Connections, Hire) and the same facts hire and dispatch hold a run to (usable + the runtime's refusal):
// connected, its models read from the account (never a fallback list), and its model plane observed held to Orbit's
// tools.
export function employeeReadiness(c: { runtime: RuntimeKind; label: string; auth: AuthState; reason: string | null; catalog: ConnectionCatalog; capabilities: RuntimeCapabilities }): EmployeeReadiness {
  if (c.auth !== "connected") return { ready: false, reason: `not connected (${c.reason ?? "its CLI says it is not signed in"})`, reasonCode: "not_connected" };
  if (c.catalog.source !== "account") return { ready: false, reason: "its models were not read from the account", reasonCode: "catalog_not_from_account" };
  if (c.catalog.models.length === 0) return { ready: false, reason: "its account offers no model", reasonCode: "no_models" };
  if (EMPLOYEE_RUNTIMES[c.runtime].refusal(c) !== null) return { ready: false, reason: `its model plane is not held to Orbit's tools (Run without local tools: ${c.capabilities.toolPlaneSplit})`, reasonCode: "not_held" };
  return { ready: true, reason: null, reasonCode: null };
}

export { emptyFacts };
