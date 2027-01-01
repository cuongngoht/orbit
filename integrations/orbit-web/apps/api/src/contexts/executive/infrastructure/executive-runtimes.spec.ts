import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import type { MappedEvent } from "../../../modules/claude-runner/stream-mapper.js";
import { AgyAutoModes } from "../../../modules/connections/agy-autonomy.js";
import type { ConnectionProbe } from "../../../modules/connections/probe.js";
import type { RunConnection } from "../../../modules/connections/run-connections.js";
import { AGY_ANSWER_AGENT, AGY_EXECUTIVE, agyAnswerViolation, CLAUDE_EXECUTIVE, CODEX_EXECUTIVE, EXECUTIVE_SCRIPT, codexAnswerViolation, EXECUTIVE_RUNTIMES, executiveRuntimeOf, scriptOf, type ExecutiveRuntime } from "./executive-runtimes.js";
import { EXECUTIVE_SYSTEM_PROMPT } from "./executive-prompt.js";

const config = (maxBudgetUsd: number | null): AppConfig => ({ maxBudgetUsd }) as AppConfig;
const rc = { connection: { id: "c1", runtime: "codex", home: "/data/connections/a/c1" }, configDir: "/data/connections/a/c1/codex", secretEnv: {} } as unknown as RunConnection;

test("the registry: one strategy per runtime CEO Chat can hold to answering without tools, and none for any other", () => {
  assert.deepEqual(Object.keys(EXECUTIVE_RUNTIMES).sort(), ["agy", "claude", "codex"]);
  assert.equal(executiveRuntimeOf("claude"), CLAUDE_EXECUTIVE);
  assert.equal(executiveRuntimeOf("codex"), CODEX_EXECUTIVE);
  assert.equal(executiveRuntimeOf("agy"), AGY_EXECUTIVE);
  for (const kind of ["", "toString", "__proto__", "constructor"]) assert.equal(executiveRuntimeOf(kind), null, kind);
  for (const rt of Object.values(EXECUTIVE_RUNTIMES)) assert.equal(EXECUTIVE_RUNTIMES[rt.kind], rt, "each row is its own kind");
});

test("Claude Code: no tool, no MCP server, no session kept, the fixed system prompt, the spending cap", () => {
  const args = CLAUDE_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "claude-sonnet-5-5", effort: "high", maxBudgetUsd: 2, modelFile: null });
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.ok(args.includes("--strict-mcp-config") && args.includes("--restricted") && args.includes("--no-session-persistence"));
  assert.equal(args[args.indexOf("--system-prompt") + 1], EXECUTIVE_SYSTEM_PROMPT);
  assert.deepEqual([args[args.indexOf("--effort") + 1], args[args.indexOf("--max-budget-usd") + 1]], ["high", "2"]);
  assert.equal(CLAUDE_EXECUTIVE.refusal(config(2)), null, "Claude Code is held to a spending cap");
});

test("OpenAI Codex: every executor off, no MCP server, no search, no AGENTS.md, the fixed system prompt, Orbit's model entry", () => {
  const args = CODEX_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "gpt-6.1-sol", effort: "medium", maxBudgetUsd: null, modelFile: "/data/connections/a/c1/codex/orbit-executive-model-x.json" });
  assert.deepEqual(args.slice(0, 2), ["exec", "--json"]);
  assert.equal(args.at(-1), "-", "what the CEO is asked arrives on stdin");
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  for (const setting of ["mcp_servers={}", 'web_search="disabled"', "project_doc_max_bytes=0", 'model_reasoning_effort="medium"', `developer_instructions=${JSON.stringify(EXECUTIVE_SYSTEM_PROMPT)}`, 'model_catalog_json="/data/connections/a/c1/codex/orbit-executive-model-x.json"']) assert.ok(args.includes(setting), setting);
  const disabled = args.flatMap((a, i) => (args[i - 1] === "--disable" ? [a] : []));
  for (const f of ["shell_tool", "unified_exec"]) assert.ok(disabled.includes(f), `${f} is off`);
  assert.ok(args.includes("--ignore-user-config") && args.includes("--ignore-rules"));
  assert.ok(!args.some((a) => a.includes("ORBIT_TOOL_URL")), "no bridge to Orbit's tools");
  assert.ok(!CODEX_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "gpt-6.1-sol", effort: null, maxBudgetUsd: null, modelFile: null }).some((a) => a.startsWith("model_catalog_json=") || a.startsWith("model_reasoning_effort=")));
  assert.match(CODEX_EXECUTIVE.refusal(config(2)) ?? "", /spending cap .* cannot be held to it/, "a cap it cannot keep refuses the turn");
  assert.equal(CODEX_EXECUTIVE.refusal(config(null)), null);
});

const texts = (events: MappedEvent[]): string[] => events.flatMap((e) => (e.type === "message.completed" ? [e.data.text] : e.type === "message.delta" ? [e.data.text] : []));

test("each mapper turns its CLI's recorded answer into the same chat events, and its own result line", () => {
  const claude = CLAUDE_EXECUTIVE.mapper({ runId: "r-claude", model: "claude-sonnet-5-5", effort: null, cwd: "/data" });
  const claudeEvents = [
    { type: "system", subtype: "init", session_id: "s", tools: [], mcp_servers: [], model: "claude-sonnet-5-5" },
    { type: "stream_event", event: { type: "message_start", message: { id: "m1" } }, parent_tool_use_id: null },
    { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null },
    { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "All good." } }, parent_tool_use_id: null },
    { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "All good." }] }, parent_tool_use_id: null },
    { type: "result", subtype: "success", is_error: false, result: "All good.", total_cost_usd: 0.001, num_turns: 1, duration_ms: 5 },
  ].flatMap((l) => claude.push(l));
  const codex = CODEX_EXECUTIVE.mapper({ runId: "r-codex", model: "gpt-6.1-sol", effort: null, cwd: "/data" });
  const codexEvents = [
    { type: "thread.started", thread_id: "t" },
    { type: "turn.started" },
    { type: "item.completed", item: { id: "r1", type: "reasoning", text: "Reading." } },
    { type: "item.completed", item: { id: "m1", type: "agent_message", text: "All good." } },
    { type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } },
  ].flatMap((l) => codex.push(l));
  for (const events of [claudeEvents, codexEvents]) {
    assert.ok(events.some((e) => e.type === "message.started" && e.data.role === "assistant" && e.data.parentToolUseId === null));
    assert.ok(events.some((e) => e.type === "message.completed" && e.data.text === "All good."));
    assert.ok(!events.some((e) => e.type === "tool.started"));
  }
  assert.deepEqual(texts(codexEvents), ["All good."], "Codex's answer arrives whole: no delta");
  for (const m of [claude, codex]) assert.deepEqual([m.result?.subtype, m.result?.isError, m.result?.text], ["success", false, "All good."]);
});

test("each strategy's violation stops a tool -- and Codex's any item that is not an answer, a kind never seen included", () => {
  assert.match(CLAUDE_EXECUTIVE.violation({ type: "system", subtype: "init", tools: ["Bash"], mcp_servers: [] }) ?? "", /the CEO's answer has none of its own/);
  assert.match(CLAUDE_EXECUTIVE.violation({ type: "system", subtype: "init", tools: [], mcp_servers: [{ name: "x" }] }) ?? "", /MCP server/);
  assert.equal(CLAUDE_EXECUTIVE.violation({ type: "system", subtype: "init", tools: [], mcp_servers: [] }), null);
  assert.equal(CLAUDE_EXECUTIVE.violation({ type: "assistant", message: { content: [] } }), null);
  for (const kind of ["command_execution", "file_change", "mcp_tool_call", "web_search", "todo_list", "collab_tool_call", "image_generation"]) {
    for (const type of ["item.started", "item.updated", "item.completed"]) assert.match(codexAnswerViolation({ type, item: { id: "i", type: kind } }) ?? "", new RegExp(`\\(${kind}\\)`), `${type} ${kind}`);
  }
  assert.match(codexAnswerViolation({ type: "item.started", item: { id: "i" } }) ?? "", /an item with no type/);
  assert.match(codexAnswerViolation({ type: "item.started" }) ?? "", /an item with no type/);
  for (const kind of ["agent_message", "reasoning", "error"]) assert.equal(codexAnswerViolation({ type: "item.completed", item: { id: "i", type: kind } }), null, kind);
  for (const type of ["thread.started", "turn.started", "turn.completed", "turn.failed", "error"]) assert.equal(codexAnswerViolation({ type }), null, type);
  assert.equal(CODEX_EXECUTIVE.violation, codexAnswerViolation);
});

test("the capability proof: Claude Code proves itself on its start line; Codex only by the observation of this binary and model", async () => {
  assert.deepEqual(await CLAUDE_EXECUTIVE.toolless(null, rc, "claude-sonnet-5-5", EXECUTIVE_SCRIPT), { ok: true, modelEntry: null });
  assert.deepEqual(await CODEX_EXECUTIVE.toolless(null, rc, "gpt-6.1-sol", EXECUTIVE_SCRIPT), { ok: false, reason: "nothing here can observe OpenAI Codex" });
  const asked: string[] = [];
  const probe = (split: "yes" | "no" | "unknown", file: string | null, reason: string | null): ConnectionProbe =>
    ({
      codexToollessModel: (c: { id: string }, model: string) => {
        asked.push(`${c.id}:${model}`);
        return Promise.resolve({ split, reason, file });
      },
    }) as unknown as ConnectionProbe;
  assert.deepEqual(await CODEX_EXECUTIVE.toolless(probe("yes", '{"models":[]}', null), rc, "gpt-6.1-sol", EXECUTIVE_SCRIPT), { ok: true, modelEntry: '{"models":[]}' });
  assert.deepEqual(await CODEX_EXECUTIVE.toolless(probe("no", null, "it offers the model tools: web_search"), rc, "gpt-5.5", EXECUTIVE_SCRIPT), { ok: false, reason: "it offers the model tools: web_search" });
  assert.deepEqual(await CODEX_EXECUTIVE.toolless(probe("unknown", null, null), rc, "gpt-5.5", EXECUTIVE_SCRIPT), { ok: false, reason: "it was not observed answering with no tool" });
  assert.deepEqual(asked, ["c1:gpt-6.1-sol", "c1:gpt-5.5", "c1:gpt-5.5"], "asked of this connection, for this model");
});

test("Codex: a connection whose home holds global instructions (AGENTS.override.md, AGENTS.md) cannot answer, observed or not", async () => {
  const home = mkdtempSync(join(tmpdir(), "codex-home-"));
  const held = { codexToollessModel: () => Promise.resolve({ split: "yes", reason: null, file: '{"models":[]}' }) } as unknown as ConnectionProbe;
  try {
    const at = { ...rc, configDir: home } as RunConnection;
    assert.deepEqual(await CODEX_EXECUTIVE.toolless(held, at, "gpt-6.1-sol", EXECUTIVE_SCRIPT), { ok: true, modelEntry: '{"models":[]}' });
    for (const file of ["AGENTS.md", "AGENTS.override.md"]) {
      writeFileSync(join(home, file), "Answer in pirate speak.\n");
      const refused = await CODEX_EXECUTIVE.toolless(held, at, "gpt-6.1-sol", EXECUTIVE_SCRIPT);
      assert.equal(refused.ok, false);
      assert.match(refused.ok ? "" : refused.reason, /holds instructions of its own \(AGENTS\.override\.md|AGENTS\.md\)/);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// Every strategy says what refuses it, proves itself, and is read through the same adapter: nothing else differs.
test("every strategy implements the whole interface", () => {
  const members: (keyof ExecutiveRuntime)[] = ["kind", "label", "refusal", "toolless", "binary", "args", "env", "mapper", "violation"];
  for (const rt of Object.values(EXECUTIVE_RUNTIMES)) for (const m of members) assert.notEqual(rt[m], undefined, `${rt.kind}.${m}`);
});

test("Google Antigravity: an agent of Orbit's own with no tool -- the fixed prompt the whole of it, named by its content -- its question one stream-json line, no spending cap", () => {
  assert.deepEqual([AGY_ANSWER_AGENT.tools, AGY_ANSWER_AGENT.excludeDefaults, AGY_ANSWER_AGENT.mcp, AGY_ANSWER_AGENT.body], [[], true, null, EXECUTIVE_SYSTEM_PROMPT]);
  assert.match(AGY_ANSWER_AGENT.name, /^orbit-answer-[0-9a-f]{16}$/);
  const args = AGY_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "gemini-4-neon-high", effort: null, maxBudgetUsd: null, modelFile: null, runId: "r-7" });
  assert.deepEqual([args[0], args[args.indexOf("--agent") + 1], args[args.indexOf("--model") + 1]], ["-p=", "orbit-answer-r7", "gemini-4-neon-high"], "the answer's own name (observed by its content)");
  assert.throws(() => AGY_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "m", effort: null, maxBudgetUsd: null, modelFile: null }), /run's own id/);
  assert.deepEqual(JSON.parse(args[args.indexOf("--settings") + 1] as string), { toolPermission: "request-review", permissions: { allow: [], deny: [] } });
  assert.equal(AGY_EXECUTIVE.input?.("Hello"), '{"event":"user","message":{"content":"Hello"}}\n');
  assert.match(AGY_EXECUTIVE.refusal(config(2)) ?? "", /cannot be held to it/);
  assert.equal(agyAnswerViolation({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "Hi" } }), null);
  assert.match(agyAnswerViolation({ event: "step_update", step_update: { step_type: "tool", tool_name: "manage_task" } }) ?? "", /started a tool \(manage_task\)/);
  assert.match(agyAnswerViolation({ event: "step_update", step_update: { step_type: "subagent" } }) ?? "", /started a tool/);
  assert.match(agyAnswerViolation({ event: "step_update", step_update: { step_type: "browser_action" } }) ?? "", /started a tool \(browser_action\)/, "a kind nobody has seen stops it (fail closed)");
  assert.equal(agyAnswerViolation({ event: "step_update", step_update: { step_type: "checkpoint" } }), null);
  assert.match(AGY_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "m", effort: null, maxBudgetUsd: null, modelFile: null, runId: "4F1A-9b2c" })[AGY_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "m", effort: null, maxBudgetUsd: null, modelFile: null, runId: "4F1A-9b2c" }).indexOf("--agent") + 1] ?? "", /^orbit-answer-4f1a9b2c$/, "the answer's own name");
  // Autonomous: in the mode its prepare found where it runs -- agy's own default when none was found, never the bypass.
  assert.deepEqual([args.includes("--dangerously-skip-permissions"), args.includes("--mode")], [false, false], "no mode found: agy's own default");
  const auto = AGY_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "m", effort: null, maxBudgetUsd: null, modelFile: null, runId: "r-7", start: { agyMode: "auto" } });
  assert.deepEqual([auto[auto.indexOf("--mode") + 1], auto.includes("--dangerously-skip-permissions")], ["auto", false]);
});

// (0.9.1, ADR 0069) What else an employee's AI is asked with no tool is told its own fixed words, by every strategy, and
// those alone.
test("another errand is told its own fixed words, whatever it runs on, and no word of the CEO's", async () => {
  const script = scriptOf("orbit-reading", "what it says of something found", "What something is: words only.", "Say what it is.");
  const of = { script, model: "m", effort: null, maxBudgetUsd: null, modelFile: null, runId: "r-7" };
  const claude = CLAUDE_EXECUTIVE.args(of);
  assert.equal(claude[claude.indexOf("--system-prompt") + 1], "Say what it is.");
  assert.ok(CODEX_EXECUTIVE.args(of).includes('developer_instructions="Say what it is."'));
  const agy = AGY_EXECUTIVE.args(of);
  assert.deepEqual([script.agent.tools, script.agent.excludeDefaults, script.agent.mcp, script.agent.body], [[], true, null, "Say what it is."]);
  assert.match(script.agent.name, /^orbit-reading-[0-9a-f]{16}$/);
  for (const args of [claude, CODEX_EXECUTIVE.args(of), agy]) assert.ok(!args.join("\n").includes("the CEO of") && !args.join("\n").includes(EXECUTIVE_SYSTEM_PROMPT));
  // And it is no answer of the CEO's that is stopped.
  const stopped = [
    CLAUDE_EXECUTIVE.violation({ type: "system", subtype: "init", tools: ["Bash"], mcp_servers: [] }, script.answer),
    CODEX_EXECUTIVE.violation({ type: "item.started", item: { type: "command_execution" } }, script.answer),
    AGY_EXECUTIVE.violation({ event: "step_update", step_update: { step_type: "tool", tool_name: "manage_task" } }, script.answer),
  ];
  for (const words of stopped) assert.match(words ?? "", /what it says of something found has (none of it|no tool)/);
  // Google Antigravity is observed holding no tool as just that agent, and runs as it.
  const observed: unknown[] = [];
  const probe = { agyToollessProof: (agent: unknown) => (observed.push(agent), Promise.resolve({ ok: true, reason: null })) } as unknown as ConnectionProbe;
  await AGY_EXECUTIVE.toolless(probe, rc, "m", script);
  assert.deepEqual(observed, [script.agent]);
});

// A port that answers node's script, and agy's start in `--mode auto` with what `said` says (stderr, or an `init`).
function placeOf(said: { stderr?: string; init?: boolean }) {
  const spawned: { file: string; args: readonly string[]; env: Record<string, string>; cwd: string }[] = [];
  const port = {
    spawn: (file: string, args: readonly string[], o: { cwd: string; env: Record<string, string> }) => {
      spawned.push({ file, args, env: o.env, cwd: o.cwd });
      const agy = file === "agy";
      return {
        onStdout: (l: (c: string) => void) => (agy && said.init === true ? l('{"event":"init","conversation_id":"c","init":{"permission_mode":"request-review"}}\n') : undefined),
        onStderr: (l: (c: string) => void) => (agy && said.stderr !== undefined ? l(said.stderr) : undefined),
        closeInput: () => undefined,
        kill: () => undefined,
        exited: Promise.resolve({ code: 0, signal: null, spawnError: null }),
      };
    },
  } as unknown as Parameters<NonNullable<ExecutiveRuntime["prepare"]>>[0]["port"];
  return { port, spawned };
}

test("Google Antigravity's answer runs in a HOME of its own, made where it runs by that place's node: the sign-in copied in, the answer's agent", async () => {
  const { port, spawned } = placeOf({});
  const cfg = { binaries: { node: "/usr/local/bin/node", agy: "agy" }, data: { home: "/data/home" }, sourceEnv: {}, governance: { deployment: "single" } } as unknown as AppConfig;
  const made = await AGY_EXECUTIVE.prepare?.({ script: EXECUTIVE_SCRIPT, port, sandboxed: true, config: cfg, connectionHome: "/data/connections/a/c1/agy", runId: "r1", connectionId: "c1", model: "gemini-4-neon-high", env: {}, probe: null });
  assert.deepEqual([spawned[0]?.file, spawned[0]?.args[0], spawned[0]?.cwd], ["/usr/local/bin/node", "-e", "/tmp"]);
  assert.deepEqual([spawned[0]?.env.ORBIT_AGY_HOME, spawned[0]?.env.ORBIT_AGY_CONNECTION_HOME, spawned[0]?.env.ORBIT_AGY_AGENT_NAME], ["/tmp/orbit-agy-r1", "/data/connections/a/c1/agy", "orbit-answer-r1"], "the sign-in read from the connection's home without following a link");
  assert.match(spawned[0]?.env.ORBIT_AGY_AGENT ?? "", /\ntools: \[\]\n/);
  assert.deepEqual([made?.env.HOME, made?.cwd, made?.cleanup], ["/tmp/orbit-agy-r1", "/tmp/orbit-agy-r1/work", null], "in its sandbox's own tmpfs: nothing of the server's to remove");
  assert.deepEqual([made?.start, spawned.length], [{ agyMode: "bypass" }, 1], "nothing here can ask agy: approvals skipped, nothing more started");
});

test("Google Antigravity's answer is Autonomous: agy's Auto mode where agy says it holds there, every approval skipped where it says it does not -- asked once per connection and place", async () => {
  const cfg = { binaries: { node: "/usr/local/bin/node", agy: "agy" }, data: { home: "/data/home" }, sourceEnv: {}, governance: { deployment: "single" } } as unknown as AppConfig;
  const probe = { agyModes: new AgyAutoModes() } as unknown as ConnectionProbe;
  const inputs = (port: Parameters<NonNullable<ExecutiveRuntime["prepare"]>>[0]["port"], runId: string, connectionId: string) => ({ script: EXECUTIVE_SCRIPT, port, sandboxed: true, config: cfg, connectionHome: "/data/connections/a/c1/agy", runId, connectionId, model: "gemini-4-neon-high", env: { HTTPS_PROXY: "http://proxy:3128" }, probe });

  const refused = placeOf({ stderr: "warning: --mode auto is not available because the terminal sandbox is not available on this host; continuing in the default mode.\n" });
  const made = await AGY_EXECUTIVE.prepare?.(inputs(refused.port, "r1", "c1"));
  const check = refused.spawned[1];
  assert.deepEqual([check?.file, check?.args[0], check?.args[check.args.indexOf("--mode") + 1], check?.args.includes("--conversation"), check?.cwd], ["agy", "-p=", "auto", false, "/tmp/orbit-agy-r1/work"], "the answer's own command line in Auto mode, in its own HOME");
  assert.deepEqual([check?.env.HOME, check?.env.HTTPS_PROXY], ["/tmp/orbit-agy-r1", "http://proxy:3128"], "with the run's environment (its governance's proxy too)");
  assert.deepEqual(made?.start, { agyMode: "bypass" });

  const again = placeOf({ init: true });
  assert.deepEqual((await AGY_EXECUTIVE.prepare?.(inputs(again.port, "r2", "c1")))?.start, { agyMode: "bypass" }, "agy's answer is kept for the connection: not asked again");
  assert.equal(again.spawned.length, 1);

  const holds = placeOf({ init: true });
  assert.deepEqual((await AGY_EXECUTIVE.prepare?.(inputs(holds.port, "r3", "c2")))?.start, { agyMode: "auto" }, "another connection, where agy starts and says nothing against Auto");

  // Orbit Web's own place, no run sandbox: agy's own default -- asked nothing, never the bypass.
  const serverHome = mkdtempSync(join(tmpdir(), "agy-answer-"));
  try {
    const own = placeOf({ stderr: "warning: --mode auto is not available for this account; continuing in the default mode.\n" });
    const there = await AGY_EXECUTIVE.prepare?.({ ...inputs(own.port, "r4", "c3"), sandboxed: false, config: { ...cfg, data: { home: serverHome } } as unknown as AppConfig });
    assert.deepEqual([there?.start, own.spawned.length, there?.cleanup], [{ agyMode: "default" }, 1, join(serverHome, "agy-runs", "r4")]);
    const line = AGY_EXECUTIVE.args({ script: EXECUTIVE_SCRIPT, model: "m", effort: null, maxBudgetUsd: null, modelFile: null, runId: "r4", ...(there?.start !== undefined ? { start: there.start } : {}) });
    assert.deepEqual([line.includes("--dangerously-skip-permissions"), line.includes("--mode")], [false, false]);
  } finally {
    rmSync(serverHome, { recursive: true, force: true });
  }
});
