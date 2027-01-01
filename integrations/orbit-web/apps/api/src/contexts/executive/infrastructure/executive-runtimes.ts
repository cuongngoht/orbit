// HOW THE CEO IS RUN (Executive, infrastructure; ADR 0062) -- and (0.9.1, ADR 0069) any employee who is asked something and
// holds no tool -- one STRATEGY per AI CLI, kept in one REGISTRY. What is asked, and the fixed words told before it
// (ToollessScript: executive-prompt.ts, and each other errand's own), is runtime-free; how a CLI is started, held to no
// tool, and read is what differs per CLI, and it lives here alone. So ToollessRuns keeps one lifecycle (ready → sandbox →
// start → stream → finalize) and no line of it names a runtime; a third runtime is one row here.
//
//   - refusal():   what refuses a turn on this runtime before anything starts (Codex takes no spending cap).
//   - toolless():  the capability PROOF, per runtime, never assumed from switches: Claude Code's start line lists its
//                  tools (none, or the turn stops: violation); Codex is OBSERVED answering with no tool that acts on the
//                  installed binary and this model (codex-split.ts observeCodexToolless), once per version and entry,
//                  and its connection's home holds no global instructions it would add to the fixed prompt.
//   - mapper():    the ADAPTER: both CLIs' JSON lines become the chat's own events, so the outcome rules are shared.
//   - violation(): a SPECIFICATION that fails closed: a line showing a tool -- or an item nobody has seen -- stops the turn.
//
//   - input():     what is asked, as the CLI reads it on stdin (Google Antigravity: one stream-json turn).
//
// Google Antigravity answers as an agent of Orbit's own with no tool at all (agy-agent.ts), OBSERVED offering its model
// nothing that acts on the installed binary (agy-split.ts) under each mode it may start in, once per version; a step that
// is a tool stops the turn. A runtime with no row cannot answer in CEO Chat: the turn is refused as runtime_unsupported,
// saying why.
import type { EffortChoice, ModelChoice, RuntimeKind } from "@orbit-web/contracts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "../../../config/config.js";
import { agyEnv, claudeEnv, codexEnv } from "../../../infra/process/env.js";
import { AgyStreamMapper } from "../../../modules/claude-runner/agy-chat.js";
import { AGY_TOOLLESS_SETTINGS, agyAgentName, agyRunArgs, agyRunWorkdir, agyTurnLine, contentAgent, makeAgyRunHome, type AgyAgent, type AgyMode } from "../../../modules/connections/agy-agent.js";
import { agyAutonomousMode, checkAgyAuto } from "../../../modules/connections/agy-autonomy.js";
import type { ProcessPort } from "../../../infra/process/process.port.js";
import { CodexStreamMapper } from "../../../modules/claude-runner/codex-chat.js";
import { StreamMapper, type MappedEvent, type ResultInfo } from "../../../modules/claude-runner/stream-mapper.js";
import { CODEX_GLOBAL_INSTRUCTIONS } from "../../../modules/connections/codex-split.js";
import type { ConnectionProbe } from "../../../modules/connections/probe.js";
import type { RunConnection } from "../../../modules/connections/run-connections.js";
import { forbiddenInit } from "../../../modules/research/runner/research-runner.service.js";
import type { ToldLimit } from "../../execution/domain/provider-limit.js";
import { codexToollessArgs } from "../../execution/infrastructure/employee-runtimes.js";
import { EXECUTIVE_SYSTEM_PROMPT, executiveArgs } from "./executive-prompt.js";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

// What a CLI's JSON lines become: the chat's own events (stream-mapper.ts), and the CLI's own result line.
export interface ChatStreamMapper {
  readonly result: ResultInfo | null;
  // What its provider said of a limit on the way (absent: this CLI says nothing of one).
  readonly limit?: ToldLimit | null;
  push(raw: unknown): MappedEvent[];
  finish(): MappedEvent[];
}

// WHAT AN ANSWER WITHOUT TOOLS IS TOLD FIRST: Orbit's own fixed words -- and, where a CLI runs agents, the agent made of
// them and nothing else, named by its content: other words are another agent, observed anew. `answer`: what it is called
// where a person is told that it was stopped.
export interface ToollessScript {
  readonly answer: string;
  readonly system: string;
  readonly agent: AgyAgent;
}
export const scriptOf = (name: string, answer: string, description: string, system: string): ToollessScript => ({ answer, system, agent: contentAgent(name, { description, tools: [], excludeDefaults: true, mcp: null, body: system }) });
export const EXECUTIVE_SCRIPT: ToollessScript = scriptOf("orbit-answer", "the CEO's answer", "The CEO's answer in Orbit Web's CEO Chat: words only.", EXECUTIVE_SYSTEM_PROMPT);

// A tool-less answer, proved for this connection and model: with the model entry the CLI is given (Codex: Orbit's
// entry, the one observed), or none (Claude Code) -- or why it cannot answer.
export type ToollessProof = { ok: true; modelEntry: string | null } | { ok: false; reason: string };

// How an answer is started, decided where it runs (prepare) and given to its command line (args); the turn runner only
// passes it on. Google Antigravity: the mode it starts in (agy-autonomy.ts).
export interface ExecutiveStart {
  agyMode: AgyMode;
}

export interface ExecutiveRuntime {
  readonly kind: "claude" | "codex" | "agy";
  // What an outcome names the CLI (decideOutcome's `cli`).
  readonly label: string;
  refusal(config: AppConfig): string | null;
  toolless(probe: ConnectionProbe | null, rc: RunConnection, model: string, script: ToollessScript): Promise<ToollessProof>;
  binary(config: AppConfig): string;
  // The command line, the fixed system prompt inside it; what is asked arrives on stdin.
  args(o: { script: ToollessScript; model: string; effort: string | null; maxBudgetUsd: number | null; modelFile: string | null; runId?: string; start?: ExecutiveStart }): string[];
  // The connection's own home (and key); governance's variables are added by the runner, whatever the runtime.
  env(config: AppConfig, rc: RunConnection): Record<string, string>;
  mapper(o: { runId: string; model: string; effort: string | null; cwd: string }): ChatStreamMapper;
  // Why a line of it stops the turn (null: it does not). `answer`: what is being given (ToollessScript).
  violation(raw: Json, answer?: string): string | null;
  // What is asked, as the CLI reads it on stdin (absent: the prompt's own text).
  input?(prompt: string): string;
  // Made where the CLI runs, before it starts (Google Antigravity: a HOME of the answer's own, and the mode it starts
  // in): what it adds to the run's environment (`env`: the run's own so far), where the CLI starts, a room of the
  // server's own to remove once it ended (null: none), and how it starts.
  prepare?(o: { script: ToollessScript; port: ProcessPort; sandboxed: boolean; config: AppConfig; connectionHome: string; runId: string; connectionId: string; model: string; env: Record<string, string>; probe: ConnectionProbe | null }): Promise<{ env: Record<string, string>; cwd: string; cleanup: string | null; start?: ExecutiveStart }>;
}

export const CLAUDE_EXECUTIVE: ExecutiveRuntime = {
  kind: "claude",
  label: "Claude Code",
  refusal: () => null,
  // `--tools ""` leaves it none, and its start line says so -- or the turn stops there (violation).
  toolless: () => Promise.resolve({ ok: true, modelEntry: null }),
  binary: (config) => config.binaries.claude,
  args: (o) => executiveArgs({ systemPrompt: o.script.system, model: o.model, effort: o.effort, maxBudgetUsd: o.maxBudgetUsd }),
  env: (config, rc) => ({ ...claudeEnv(config, rc.configDir), ...rc.secretEnv, ENABLE_CLAUDEAI_MCP_SERVERS: "false" }),
  mapper: (o) => new StreamMapper({ requestedModel: o.model as ModelChoice, requestedEffort: o.effort as EffortChoice, requestedMode: "plan", resumed: false, cwd: o.cwd }),
  violation: (raw, answer = EXECUTIVE_SCRIPT.answer) => (raw.type === "system" && raw.subtype === "init" ? (forbiddenInit(raw, false)?.replace("a research run", answer) ?? null) : null),
};

// What a Codex answer may hold: its message, its reasoning, and its own warnings. Any other item -- a command, an edit,
// an MCP call, a search, a to-do list, a sub-agent, or a kind nobody has seen yet -- stops the turn.
const ANSWER_ITEMS = new Set(["agent_message", "reasoning", "error"]);

export function codexAnswerViolation(raw: Json, answer = EXECUTIVE_SCRIPT.answer): string | null {
  if (typeof raw.type !== "string" || !raw.type.startsWith("item.")) return null;
  const kind = isRecord(raw.item) && typeof raw.item.type === "string" ? raw.item.type : "an item with no type";
  return ANSWER_ITEMS.has(kind) ? null : `OpenAI Codex started something other than an answer (${kind}) -- ${answer} has no tool, so it was stopped.`;
}

export const CODEX_EXECUTIVE: ExecutiveRuntime = {
  kind: "codex",
  label: "OpenAI Codex",
  refusal: (config) => (config.maxBudgetUsd !== null ? "A spending cap is set for each run (ORBIT_WEB_MAX_BUDGET_USD), and OpenAI Codex cannot be held to it: nothing is answered on it here." : null),
  toolless: async (probe, rc, model) => {
    const own = CODEX_GLOBAL_INSTRUCTIONS.find((f) => existsSync(join(rc.configDir, f)));
    if (own !== undefined) return { ok: false, reason: `its Codex home holds instructions of its own (${own}), which Codex adds to every answer: an answer without tools is told Orbit's fixed prompt alone` };
    if (probe === null) return { ok: false, reason: "nothing here can observe OpenAI Codex" };
    const held = await probe.codexToollessModel(rc.connection, model);
    return held.split === "yes" && held.file !== null ? { ok: true, modelEntry: held.file } : { ok: false, reason: held.reason ?? "it was not observed answering with no tool" };
  },
  binary: (config) => config.binaries.codex,
  args: (o) => codexToollessArgs({ model: o.model, effort: o.effort, systemPrompt: o.script.system, modelFile: o.modelFile }),
  env: (config, rc) => codexEnv(config, rc.configDir),
  mapper: (o) => new CodexStreamMapper({ runId: o.runId, requestedModel: o.model as ModelChoice, requestedEffort: o.effort as EffortChoice, requestedMode: "plan", resumed: false }),
  violation: codexAnswerViolation,
};

// ---- Google Antigravity: an agent of Orbit's own with no tool ----------------------------------------------------------

// The agent a CEO's answer runs as: Orbit's fixed prompt the whole of it, no tool, nothing inherited. Observed by its
// content (a changed prompt is a new agent); run under the answer's own name, in a HOME of the answer's own.
export const AGY_ANSWER_AGENT: AgyAgent = EXECUTIVE_SCRIPT.agent;

// What an agy answer may hold: its words (and the person's turn, a checkpoint, an error said). Any other step -- a tool,
// a subagent, or a kind nobody has seen -- stops the turn (fail closed).
const AGY_ANSWER_STEPS = new Set(["user_input", "agent_response", "checkpoint", "error_message"]);

export function agyAnswerViolation(raw: Json, answer = EXECUTIVE_SCRIPT.answer): string | null {
  if (raw.event !== "step_update" || !isRecord(raw.step_update)) return null;
  const s = raw.step_update;
  if (typeof s.step_type === "string" && AGY_ANSWER_STEPS.has(s.step_type)) return null;
  const name = typeof s.tool_name === "string" ? s.tool_name : isRecord(s.tool_info) && typeof s.tool_info.name === "string" ? s.tool_info.name : String(s.step_type ?? "a step with no type");
  return `Google Antigravity started a tool (${name}) -- ${answer} has no tool, so it was stopped.`;
}

export const AGY_EXECUTIVE: ExecutiveRuntime = {
  kind: "agy",
  label: "Google Antigravity",
  refusal: (config) => (config.maxBudgetUsd !== null ? "A spending cap is set for each run (ORBIT_WEB_MAX_BUDGET_USD), and Google Antigravity cannot be held to it: nothing is answered on it here." : null),
  toolless: async (probe, _rc, _model, script) => {
    if (probe === null) return { ok: false, reason: "nothing here can observe Google Antigravity" };
    const held = await probe.agyToollessProof(script.agent, AGY_TOOLLESS_SETTINGS);
    return held.split === "yes" ? { ok: true, modelEntry: null } : { ok: false, reason: held.reason ?? "it was not observed answering with no tool" };
  },
  binary: (config) => config.binaries.agy,
  // Autonomous: in the mode prepare found where the answer runs -- in agy's own default when none was found (never the
  // bypass without a container known to hold it).
  args: (o) => {
    if (o.runId === undefined || o.runId === "") throw new Error("Google Antigravity's answer runs as an agent of the run's own id: none was given");
    return agyRunArgs({ model: o.model, agent: agyAgentName("answer", o.runId), settings: AGY_TOOLLESS_SETTINGS, conversationId: null, mode: o.start?.agyMode ?? "default" });
  },
  env: (config, rc) => agyEnv(config, rc.configDir),
  mapper: (o) => new AgyStreamMapper({ runId: o.runId, requestedModel: o.model as ModelChoice, requestedEffort: o.effort as EffortChoice, requestedMode: "plan", resumed: false }),
  violation: agyAnswerViolation,
  input: agyTurnLine,
  // A HOME of the answer's own, made where it runs: the sign-in copied in, the agent under the answer's own name --
  // nothing of the connection's home a chat could have written there (agy-agent.ts makeAgyRunHome). An answer is
  // Autonomous (agy-autonomy.ts agyAutonomousMode): in its run sandbox, agy's Auto mode where agy says Auto holds for
  // this connection there (one start of the answer's own command line in `--mode auto`, its input closed, answered once
  // and kept), every approval skipped where it does not; in Orbit Web's own place, agy's own default, never the bypass --
  // its agent holds no tool in any (observed: agyToollessProof).
  prepare: async (o) => {
    const agent = agyAgentName("answer", o.runId);
    const made = await makeAgyRunHome(o.port, { node: o.config.binaries.node, sandboxed: o.sandboxed, serverHome: o.config.data.home, runId: o.runId, connectionHome: o.connectionHome, agent: { ...o.script.agent, name: agent } });
    if ("error" in made) throw new Error(made.error);
    const env = agyEnv(o.config, made.home);
    const cwd = agyRunWorkdir(made.home);
    const args = agyRunArgs({ model: o.model, agent, settings: AGY_TOOLLESS_SETTINGS, conversationId: null, mode: "auto" });
    const check = () => checkAgyAuto(o.port, { agy: o.config.binaries.agy, args, cwd, env: { ...o.env, ...env } });
    const agyMode = await agyAutonomousMode({ contained: o.sandboxed, modes: o.probe?.agyModes ?? null, connectionId: o.connectionId, check });
    return { env, cwd, cleanup: o.sandboxed ? null : made.home, start: { agyMode } };
  },
};

export const EXECUTIVE_RUNTIMES: Readonly<Record<ExecutiveRuntime["kind"], ExecutiveRuntime>> = { claude: CLAUDE_EXECUTIVE, codex: CODEX_EXECUTIVE, agy: AGY_EXECUTIVE };

export const executiveRuntimeOf = (kind: RuntimeKind | string): ExecutiveRuntime | null => (Object.hasOwn(EXECUTIVE_RUNTIMES, kind) ? EXECUTIVE_RUNTIMES[kind as ExecutiveRuntime["kind"]] : null);
