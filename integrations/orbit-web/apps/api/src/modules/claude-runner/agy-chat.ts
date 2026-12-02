// A CHAT ON GOOGLE ANTIGRAVITY -- pure: the agent one message's run is started as, its settings, and its stream-json
// events read into the chat's own events (the ones a Claude Code chat's stream becomes: stream-mapper.ts). Observed on
// agy 1.5.21 (ADR 0061, point 4, amendment of 2026-12-02; agy-agent.ts):
//
//   * The run is its OWN agent (a name no repository can know): the model is offered exactly the tools the account's
//     policy and the chat's mode give it -- read, edit and write the workspace; run commands only where execution is
//     allowed; search the web only where the web tools are on; in Plan, read only -- and nothing of a person's or the
//     repository's own customizations: no skills, rules, plugins, subagents, MCP servers or hooks.
//   * It runs only in a sandbox of the run's own (a container holding this chat's places and nothing else of Orbit
//     Web's), with `always-proceed`: the container holds what it does, as Codex's container run is held. Its file tools
//     are still denied the connection's home (its Google sign-in) and the control plane's rooms.
//   * An Autonomous message starts in agy's own Auto mode where agy says Auto holds for the connection in the run's
//     sandbox, and with every approval skipped (`--dangerously-skip-permissions`) where it does not -- in a container,
//     which has no user namespaces for agy's terminal sandbox, always the latter (agy-autonomy.ts). A Plan message starts
//     in `--mode plan`. Each keeps the same tools and the same deny rules, which hold in every mode (observed).
//   * Each message is one `agy -p`; the next resumes its conversation (its id is kept as the chat's CLI session).
import type { EffortChoice, ModeChoice, ModelChoice } from "@orbit-web/contracts";
import { redactSecrets } from "../../infra/security/redact.js";
import type { AgyAgent, AgySettings } from "../connections/agy-agent.js";
import { DeltaRedactor } from "./delta-redactor.js";
import type { InitInfo, MappedEvent, ResultInfo } from "./stream-mapper.js";
import { TEXT_LIMIT, TOOL_INPUT_LIMIT, TOOL_OUTPUT_LIMIT } from "./stream-mapper.js";

export interface AgyChatPolicy {
  mode: "autonomous" | "plan";
  // What the account's policy allows the run: commands at all, and the provider's own web search.
  execute: boolean;
  webTools: boolean;
}

// agy's own tools a chat's run is offered (agy's names), as its policy and mode allow.
export function agyChatTools(p: AgyChatPolicy): string[] {
  const web = p.webTools ? ["search_web"] : [];
  if (p.mode === "plan") return ["read_file", ...web];
  return ["read_file", "edit_file", "write_file", ...(p.execute ? ["run_command", "manage_task"] : []), ...web];
}

const BASE_PROMPT = [
  "You are Google Antigravity, working for the user in their project -- the current working directory -- through Orbit Web.",
  "Read the code before you change it. Make the change the user asks for, and only that. When you can, check your work with the project's own commands.",
  "Say plainly what you did, and what you did not verify.",
].join("\n");

const PLAN_PROMPT = "This is Plan mode: read and research, but change nothing. End with the plan you propose, for the user to approve.";

// The run's agent: Orbit's prompt (and the governance note the account's policy gives the run), the tools its policy
// allows, nothing inherited.
export function agyChatAgent(o: { name: string; policy: AgyChatPolicy; note: string | null }): AgyAgent {
  const body = [BASE_PROMPT, ...(o.policy.mode === "plan" ? [PLAN_PROMPT] : []), ...(o.note !== null && o.note.trim() !== "" ? [o.note.trim()] : [])].join("\n\n");
  return { name: o.name, description: "Orbit Web's chat agent for one message.", tools: agyChatTools(o.policy), excludeDefaults: false, mcp: null, body };
}

// The run's settings, in every mode: its tools proceed (the run's own container holds them); its file tools never reach
// `denied` -- agy's rules are categories, not tool names: `write_file(<dir>)` refuses edit_file and write_file alike under
// it (observed on agy 1.5.21, also with every approval skipped) -- and no MCP server is reached at all (`mcp(*)`): a chat
// has none. Its commands are held by the container alone, as a Claude Code chat's are (these rules are the file tools'
// defence in depth).
export const agyChatSettings = (denied: readonly string[]): AgySettings => ({ toolPermission: "always-proceed", allow: [], deny: [...denied.flatMap((d) => [`read_file(${d})`, `write_file(${d})`]), "mcp(*)"] });

// What agy reports as steps that are neither words nor a tool: they say nothing to the chat. Any other kind of step is
// shown as what it is -- a tool -- so research, which runs none, stops at it (fail closed).
export const AGY_QUIET_STEPS = new Set(["user_input", "checkpoint"]);

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const bounded = (text: string, max: number): { text: string; truncated: boolean } => (text.length > max ? { text: redactSecrets(text.slice(0, max)), truncated: true } : { text: redactSecrets(text), truncated: false });
const firstLine = (s: string, max = 120): string => {
  const line = s.split("\n")[0] ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

// What agy puts before a tool's output: when it was made and finished -- not the tool's.
const stamps = (output: string): string => output.replace(/^(?:Created At: [^\n]*\n)?(?:Completed At: [^\n]*\n)?/, "");

// One of agy's tools, as the chat's timeline names it.
export function agyToolOf(name: string, params: Json): { name: string; title: string } {
  const path = str(params.Path) ?? "";
  if (name === "run_command") return { name: "Shell", title: `$ ${firstLine(str(params.CommandLine) ?? "")}` };
  if (name === "read_file") return { name: "Read", title: `Read ${path}` };
  if (name === "write_file") return { name: "Write", title: `Write ${path}` };
  if (name === "edit_file") return { name: "Edit", title: `Edit ${path}` };
  if (name === "search_web") return { name: "WebSearch", title: `Search the web: ${firstLine(str(params.query) ?? "", 80)}` };
  return { name, title: name };
}

interface OpenText {
  raw: string;
  sent: number;
  redactor: DeltaRedactor;
}

export class AgyStreamMapper {
  init: InitInfo | null = null;
  result: ResultInfo | null = null;
  private readonly texts = new Map<string, OpenText>();
  private readonly tools = new Set<string>();
  private lastText: string | null = null;

  // `agyMode`: the mode an Autonomous chat's message was started in (its run-start line says it); absent for any other run.
  constructor(private readonly o: { runId: string; requestedModel: ModelChoice; requestedEffort: EffortChoice; requestedMode: ModeChoice; resumed: boolean; agyMode?: "auto" | "bypass" }) {}

  push(event: unknown): MappedEvent[] {
    if (!isRecord(event)) return [];
    if (event.event === "init" && isRecord(event.init)) return this.onInit(str(event.conversation_id) ?? "", event.init);
    if (event.event === "step_update" && isRecord(event.step_update)) return this.onStep(event.step_update);
    if (event.event === "result" && isRecord(event.result)) return this.onResult(event.result);
    return [];
  }

  // The run ended: a message cut off keeps what it said, and a tool that never finished is said to have been cut off.
  finish(): MappedEvent[] {
    const out: MappedEvent[] = [];
    for (const [messageId, open] of this.texts) out.push(this.completed(messageId, open.raw, true));
    this.texts.clear();
    for (const toolUseId of this.tools) out.push({ type: "tool.failed", data: { toolUseId, output: "The run ended before this tool reported a result.", truncated: false, isError: true, interrupted: true, parentToolUseId: null } });
    this.tools.clear();
    return out;
  }

  private onInit(conversationId: string, init: Json): MappedEvent[] {
    const model = str(init.model) ?? this.o.requestedModel;
    this.init = { sessionId: conversationId, version: null, model, orbitLoaded: false };
    return [
      {
        type: "session.started",
        data: { runtime: "agy", claudeSessionId: conversationId, claudeCodeVersion: null, model, requestedModel: this.o.requestedModel, requestedEffort: this.o.requestedEffort, requestedMode: this.o.requestedMode, permissionMode: str(init.permission_mode), plugins: [], orbitLoaded: false, orbitVersion: null, resumed: this.o.resumed, ...(this.o.agyMode !== undefined ? { agyMode: this.o.agyMode } : {}) },
      },
    ];
  }

  private stepId(step: Json): string {
    return `${this.o.runId}:${num(step.step_index) ?? 0}`;
  }

  private onStep(step: Json): MappedEvent[] {
    const type = str(step.step_type) ?? "a step with no type";
    if (type === "agent_response") return this.onText(this.stepId(step), step);
    if (type === "error_message") {
      if (str(step.state) === "ACTIVE") return [];
      const text = str(step.text_delta) ?? (isRecord(step.tool_info) && isRecord(step.tool_info.error) ? str(step.tool_info.error.message) : null);
      return text === null || text.trim() === "" ? [] : [{ type: "run.notice", data: { kind: "info", message: redactSecrets(text).slice(0, 500) } }];
    }
    if (AGY_QUIET_STEPS.has(type)) return [];
    // A tool, a subagent -- or a kind of step nobody has seen: said as a tool (by its own name, else its kind).
    return this.onTool(this.stepId(step), type === "tool" ? step : { ...step, tool_name: str(step.tool_name) ?? type });
  }

  // A step's text, in the pieces agy sends; its DONE carries the last piece, never the whole.
  private onText(messageId: string, step: Json): MappedEvent[] {
    const out: MappedEvent[] = [];
    const piece = str(step.text_delta) ?? "";
    let open = this.texts.get(messageId);
    if (open === undefined) {
      // A step that is done before it said anything but whitespace (agy's closing newline) says nothing.
      if (str(step.state) !== "ACTIVE" && piece.trim() === "") return [];
      open = { raw: "", sent: 0, redactor: new DeltaRedactor() };
      this.texts.set(messageId, open);
      out.push({ type: "message.started", data: { messageId, role: "assistant", parentToolUseId: null } });
    }
    if (piece.length > 0 && open.raw.length + piece.length <= TEXT_LIMIT) {
      open.raw += piece;
      const masked = open.redactor.push(piece);
      if (masked.length > 0) {
        out.push({ type: "message.delta", data: { messageId, offset: open.sent, text: masked } });
        open.sent += masked.length;
      }
    }
    if (str(step.state) === "ACTIVE") return out;
    this.texts.delete(messageId);
    return [...out, this.completed(messageId, open.raw, false)];
  }

  private completed(messageId: string, raw: string, partial: boolean): MappedEvent {
    const text = bounded(raw, TEXT_LIMIT);
    if (!partial) this.lastText = text.text;
    return { type: "message.completed", data: { messageId, role: "assistant", text: text.text, parentToolUseId: null, partial, truncated: text.truncated } };
  }

  private onTool(toolUseId: string, step: Json): MappedEvent[] {
    const info = isRecord(step.tool_info) ? step.tool_info : {};
    const raw = str(info.name) ?? str(step.tool_name) ?? "tool";
    const params = isRecord(info.parameters) ? info.parameters : {};
    const tool = agyToolOf(raw, params);
    const out: MappedEvent[] = [];
    if (!this.tools.has(toolUseId)) {
      this.tools.add(toolUseId);
      const input = bounded(JSON.stringify(params, null, 2), TOOL_INPUT_LIMIT);
      out.push({ type: "tool.started", data: { toolUseId, name: tool.name, title: redactSecrets(tool.title), input: input.text, inputTruncated: input.truncated, parentToolUseId: null, agent: null } });
    }
    const state = str(step.state);
    if (state === "ACTIVE") return out;
    this.tools.delete(toolUseId);
    const error = isRecord(info.error) ? (str(info.error.message) ?? "The tool failed.") : null;
    const output = bounded(error ?? stamps(str(info.output) ?? ""), TOOL_OUTPUT_LIMIT);
    const failed = error !== null || state === "ERROR";
    const data = { toolUseId, output: output.text, truncated: output.truncated, isError: failed, interrupted: false, parentToolUseId: null };
    out.push(failed ? { type: "tool.failed", data } : { type: "tool.completed", data });
    return out;
  }

  // agy's own result line: SUCCESS, or the error it ended with (its words, masked and bounded).
  private onResult(r: Json): MappedEvent[] {
    const status = str(r.status) ?? "UNKNOWN";
    const seconds = num(r.duration_seconds);
    const turns = num(r.num_turns);
    const durationMs = seconds === null ? null : Math.round(seconds * 1000);
    if (status === "SUCCESS") this.result = { subtype: "success", isError: false, text: this.lastText ?? redactSecrets(str(r.response) ?? "").slice(0, TEXT_LIMIT), costUsd: null, turns, durationMs, permissionDenials: 0 };
    else this.result = { subtype: status.toLowerCase(), isError: true, text: redactSecrets(str(r.error) ?? `Google Antigravity ended with ${status}.`).slice(0, 2000), costUsd: null, turns, durationMs, permissionDenials: 0 };
    return [];
  }
}
