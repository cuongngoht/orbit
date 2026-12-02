import assert from "node:assert/strict";
import { test } from "node:test";
import { agyAgentFile, agyAgentName, agyRunArgs, agyTurnLine } from "../connections/agy-agent.js";
import { agyChatAgent, agyChatSettings, agyChatTools, AgyStreamMapper, agyToolOf } from "./agy-chat.js";
import { lostConversation } from "./outcome.js";

const mapper = () => new AgyStreamMapper({ runId: "run-1", requestedModel: "gemini-4-neon-high", requestedEffort: "medium", requestedMode: "autonomous", resumed: false });
const push = (m: AgyStreamMapper, lines: unknown[]) => lines.flatMap((l) => m.push(l));

// What agy 1.5.21 printed for a real turn (this Mac's signed-in account, a scratch workspace): its text in pieces --
// the step's DONE carries the last piece, never the whole -- a tool step, and its result.
const step = (o: Record<string, unknown>) => ({ event: "step_update", step_update: { conversation_id: "c-1", ...o } });
const REAL = [
  { event: "init", conversation_id: "c-1", init: { cwd: "/w", agent: "orbit-chat-x", tools: ["ask_question", "view_file"], permission_mode: "request-review" } },
  step({ step_index: 0, state: "DONE", step_type: "user_input" }),
  step({ step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "mcp_orbit_tools_submit_h" }),
  step({ step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "andoff\nmcp_o" }),
  step({ step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "\n", duration_seconds: 5.7, usage: { input_tokens: 857, output_tokens: 746 } }),
  step({ step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "mcp_orbit_tools_orbit_echo", tool_info: { name: "mcp_orbit_tools_orbit_echo", parameters: { text: "hello" } } }),
  step({ step_index: 2, state: "DONE", step_type: "tool", tool_name: "mcp_orbit_tools_orbit_echo", tool_info: { name: "mcp_orbit_tools_orbit_echo", parameters: { text: "hello" }, output: "Created At: 2026-12-01T23:17:12+07:00\nCompleted At: 2026-12-01T23:17:14+07:00\nstub:orbit_echo" } }),
  step({ step_index: 3, state: "ACTIVE", step_type: "agent_response", text_delta: "DONE" }),
  step({ step_index: 3, state: "DONE", step_type: "agent_response", text_delta: "\n" }),
  { event: "result", result: { conversation_id: "c-1", status: "SUCCESS", response: "x", duration_seconds: 9.2, num_turns: 1, usage: { input_tokens: 2556, output_tokens: 770 } } },
];

test("agy's stream becomes the chat's events: the conversation, the text joined from its pieces, a tool, the result", () => {
  const m = mapper();
  const events = push(m, REAL);
  assert.deepEqual(m.init, { sessionId: "c-1", version: null, model: "gemini-4-neon-high", orbitLoaded: false });
  const started = events.find((e) => e.type === "session.started");
  assert.deepEqual(started?.type === "session.started" ? [started.data.runtime, started.data.claudeSessionId, started.data.permissionMode] : null, ["agy", "c-1", "request-review"]);
  const done = events.filter((e) => e.type === "message.completed").map((e) => (e.type === "message.completed" ? [e.data.messageId, e.data.text] : null));
  assert.deepEqual(done, [["run-1:1", "mcp_orbit_tools_submit_handoff\nmcp_o\n"], ["run-1:3", "DONE\n"]]);
  const deltas = events.filter((e) => e.type === "message.delta" && e.data.messageId === "run-1:1").map((e) => (e.type === "message.delta" ? [e.data.offset, e.data.text] : null));
  assert.deepEqual(deltas.map((d) => d?.[1]).join(""), "mcp_orbit_tools_submit_handoff\nmcp_o\n", "each piece once, at its offset");
  const tool = events.filter((e) => e.type === "tool.started" || e.type === "tool.completed");
  assert.deepEqual(tool.map((e) => e.type), ["tool.started", "tool.completed"]);
  assert.equal(tool[1]?.type === "tool.completed" ? tool[1].data.output : null, "stub:orbit_echo", "agy's time stamps are not the tool's output");
  assert.deepEqual(m.result, { subtype: "success", isError: false, text: "DONE\n", costUsd: null, turns: 1, durationMs: 9200, permissionDenials: 0 });
  assert.deepEqual(m.finish(), [], "nothing was left open");
  assert.equal(started?.type === "session.started" ? started.data.agyMode : null, undefined, "a run not started Autonomous names no mode");
});

test("an Autonomous message's start line says the mode agy was started in: its Auto mode, or every approval skipped", () => {
  for (const agyMode of ["auto", "bypass"] as const) {
    const m = new AgyStreamMapper({ runId: "run-2", requestedModel: "gemini-4-neon-high", requestedEffort: "medium", requestedMode: "autonomous", resumed: true, agyMode });
    const started = m.push(REAL[0]).find((e) => e.type === "session.started");
    assert.deepEqual(started?.type === "session.started" ? [started.data.agyMode, started.data.requestedMode, started.data.resumed] : null, [agyMode, "autonomous", true]);
  }
});

test("a step that only closes with whitespace says nothing; an error, a refused tool and a cut-off run are said as they are", () => {
  const m = mapper();
  assert.deepEqual(m.push(step({ step_index: 5, state: "DONE", step_type: "agent_response", text_delta: "\n" })), []);
  const refused = push(m, [
    step({ step_index: 6, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "rm -rf /" } } }),
    step({ step_index: 6, state: "ERROR", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "rm -rf /" }, error: { type: "TOOL_ERROR", message: 'unknown tool: "run_command" — check spelling' } } }),
  ]);
  assert.deepEqual(refused.map((e) => e.type), ["tool.started", "tool.failed"]);
  assert.equal(refused[0]?.type === "tool.started" ? refused[0].data.title : null, "$ rm -rf /");
  push(m, [step({ step_index: 7, state: "ACTIVE", step_type: "agent_response", text_delta: "Half a sen" }), step({ step_index: 8, state: "ACTIVE", step_type: "tool", tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "/w/a" } } })]);
  const cut = m.finish();
  assert.deepEqual(cut.map((e) => [e.type, e.type === "message.completed" ? e.data.partial : e.type === "tool.failed" ? e.data.interrupted : null]), [["message.completed", true], ["tool.failed", true]]);
  m.push({ event: "result", result: { status: "ERROR", error: 'conversation "c-9" not found', num_turns: 0, duration_seconds: 0 } });
  assert.deepEqual([m.result?.isError, m.result?.subtype], [true, "error"]);
  assert.equal(lostConversation(m.result?.text ?? ""), true, "a conversation agy cannot find starts a new one");
});

test("a run's agent: the tools its policy and mode allow, Orbit's prompt with the governance note, nothing inherited", () => {
  assert.deepEqual(agyChatTools({ mode: "autonomous", execute: true, webTools: true }), ["read_file", "edit_file", "write_file", "run_command", "manage_task", "search_web"]);
  assert.deepEqual(agyChatTools({ mode: "autonomous", execute: false, webTools: false }), ["read_file", "edit_file", "write_file"], "no commands where the policy denies execution");
  assert.deepEqual(agyChatTools({ mode: "plan", execute: true, webTools: false }), ["read_file"], "Plan reads only");
  const name = agyAgentName("chat", "4F1A-9b2c-0000-4000-8000-0000000000ff");
  assert.equal(name, "orbit-chat-4f1a9b2c0000400080000000", "24 characters of the run id, lower case");
  const file = agyAgentFile(agyChatAgent({ name, policy: { mode: "plan", execute: true, webTools: false }, note: 'Say "no" -- then stop:\n---\nnot frontmatter' }));
  const [, front, ...body] = file.split("---\n");
  assert.equal(front, `name: "${name}"\ndescription: "Orbit Web's chat agent for one message."\nmainAgent: true\nsubagent: false\ninheritCustomizations: false\ntools: ["read_file"]\n`);
  assert.match(body.join("---\n"), /This is Plan mode: read and research, but change nothing\./);
  assert.match(body.join("---\n"), /Say "no" -- then stop:\n---\nnot frontmatter\n$/, "the note stays in the body, whatever it holds");
});

test("a run's command line and settings: its turn on stdin, its own agent, its file tools never reaching a sign-in", () => {
  const settings = agyChatSettings(["/data/connections", "/data/app"]);
  // `write_file(<dir>)` refuses edit_file too: agy's rules are categories, not tool names (observed on agy 1.5.21).
  assert.deepEqual(settings, { toolPermission: "always-proceed", allow: [], deny: ["read_file(/data/connections)", "write_file(/data/connections)", "read_file(/data/app)", "write_file(/data/app)", "mcp(*)"] });
  const args = agyRunArgs({ model: "gemini-4-neon-high", agent: "orbit-chat-a", settings, conversationId: "c-1", mode: "plan" });
  assert.deepEqual(args.slice(0, 5), ["-p=", "--input-format", "stream-json", "--output-format", "stream-json"], "the prompt flag holds no prompt: the turn is the stdin line");
  assert.deepEqual(args.slice(-4), ["--mode", "plan", "--conversation", "c-1"]);
  assert.deepEqual(JSON.parse(args[args.indexOf("--settings") + 1] as string), { toolPermission: "always-proceed", permissions: { allow: [], deny: settings.deny } });
  assert.ok(args.includes("--disable-slash-commands"));
  // Autonomous, at the same place in the line: agy's Auto mode where agy said it holds -- or every approval skipped, with
  // no mode beside it (agy's default carries the run); the same settings, deny rules and all, either way.
  const auto = agyRunArgs({ model: "gemini-4-neon-high", agent: "orbit-chat-a", settings, conversationId: "c-1", mode: "auto" });
  assert.deepEqual(auto.slice(-4), ["--mode", "auto", "--conversation", "c-1"]);
  const bypass = agyRunArgs({ model: "gemini-4-neon-high", agent: "orbit-chat-a", settings, conversationId: null, mode: "bypass" });
  assert.deepEqual([bypass[0], bypass.at(-1), bypass.includes("--mode")], ["-p=", "--dangerously-skip-permissions", false]);
  assert.deepEqual(JSON.parse(bypass[bypass.indexOf("--settings") + 1] as string), { toolPermission: "always-proceed", permissions: { allow: [], deny: settings.deny } });
  assert.equal(agyTurnLine('Say "hi"\nthen go.'), '{"event":"user","message":{"content":"Say \\"hi\\"\\nthen go."}}\n');
  assert.deepEqual(agyToolOf("edit_file", { Path: "/w/a.ts" }), { name: "Edit", title: "Edit /w/a.ts" });
});

test("a kind of step nobody has seen is said as a tool -- so research, which runs none, stops at it (fail closed); a checkpoint says nothing", () => {
  const m = mapper();
  assert.deepEqual(m.push(step({ step_index: 1, state: "DONE", step_type: "checkpoint" })), []);
  const odd = m.push(step({ step_index: 2, state: "ACTIVE", step_type: "browser_action" }));
  assert.deepEqual(odd.map((e) => (e.type === "tool.started" ? [e.type, e.data.name] : [e.type])), [["tool.started", "browser_action"]]);
  const sub = m.push(step({ step_index: 3, state: "ACTIVE", step_type: "subagent", tool_name: "invoke_subagent" }));
  assert.deepEqual(sub.map((e) => (e.type === "tool.started" ? e.data.name : e.type)), ["invoke_subagent"]);
});
