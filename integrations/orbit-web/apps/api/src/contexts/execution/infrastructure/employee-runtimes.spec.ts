import assert from "node:assert/strict";
import { test } from "node:test";
import type { RuntimeCapabilities } from "@orbit-web/contracts";
import { AGY_STEP_RECALL_SCRIPT, agyAgentFile } from "../../../modules/connections/agy-agent.js";
import { AGY_EMPLOYEE_MODES, AGY_EMPLOYEE_SETTINGS, AGY_RUNTIME, agyEmployeeAgent, agyEmployeeMode, agyFold, agyRecalled, CLAUDE_RUNTIME, CODEX_EMPLOYEE_FEATURES_OFF, CODEX_RUNTIME, codexArgs, codexEnv, codexFold, emptyFacts, employeeReadiness, neutralizedCodexModel } from "./employee-runtimes.js";

const caps = (toolPlaneSplit: RuntimeCapabilities["toolPlaneSplit"]): RuntimeCapabilities => ({ start: "yes", stream: "yes", cancel: "yes", resume: "yes", usage: "yes", webSearch: "yes", toolPlaneSplit, pluginObservation: "yes" });
const input = { model: "gpt-5.5", effort: "high", webSearch: false, bridge: { command: "node", args: ["/opt/orbit-web/bridge/main.js"], env: { ORBIT_TOOL_URL: "http://orbit-web/api/runtime/tools", ORBIT_RUN_TOKEN: "t" } }, systemPrompt: "You are Ana.", sessionId: "s" };

test("an employee runs only where the installed CLI was OBSERVED to hold its model plane to Orbit's tools", () => {
  assert.equal(CLAUDE_RUNTIME.refusal({ label: "Claude", capabilities: caps("yes") }), null);
  assert.match(CLAUDE_RUNTIME.refusal({ label: "Claude", capabilities: caps("unknown") }) ?? "", /cannot run an AI employee here/);
  assert.match(CODEX_RUNTIME.refusal({ label: "Codex", capabilities: caps("unknown") }) ?? "", /not observed to be Orbit's alone; observed: unknown/);
  assert.equal(CODEX_RUNTIME.refusal({ label: "Codex", capabilities: caps("yes") }), null, "observed held: it runs");
  assert.match(AGY_RUNTIME.refusal({ label: "AGY", capabilities: caps("unknown") }) ?? "", /not observed to be Orbit's alone; observed: unknown/);
  assert.equal(AGY_RUNTIME.refusal({ label: "AGY", capabilities: caps("yes") }), null, "observed held: it runs");
});

test("whether a connection can run employees is ONE answer, with the reason a person acts on: connected, read from the account, held to Orbit's tools", () => {
  const catalog = { source: "account" as const, models: [{ id: "m", label: "M", description: null, efforts: [], autoMode: true }], recommended: "m", checkedAt: null };
  const of = (over: Partial<Parameters<typeof employeeReadiness>[0]>) => employeeReadiness({ runtime: "claude", label: "Claude", auth: "connected", reason: null, catalog, capabilities: caps("yes"), ...over });
  assert.deepEqual(of({}), { ready: true, reason: null, reasonCode: null });
  assert.deepEqual(of({ auth: "auth_required", reason: "The login expired." }), { ready: false, reason: "not connected (The login expired.)", reasonCode: "not_connected" });
  assert.deepEqual(of({ catalog: { ...catalog, source: "fallback" } }), { ready: false, reason: "its models were not read from the account", reasonCode: "catalog_not_from_account" });
  assert.deepEqual(of({ catalog: { ...catalog, models: [] } }), { ready: false, reason: "its account offers no model", reasonCode: "no_models" });
  assert.deepEqual(of({ capabilities: caps("unknown") }), { ready: false, reason: "its model plane is not held to Orbit's tools (Run without local tools: unknown)", reasonCode: "not_held" });
  assert.deepEqual(of({ runtime: "codex", label: "ChatGPT", capabilities: caps("unknown") }), { ready: false, reason: "its model plane is not held to Orbit's tools (Run without local tools: unknown)", reasonCode: "not_held" });
  assert.equal(of({ runtime: "agy", label: "Gemini" }).ready, true, "Antigravity, observed held, runs employees");
  assert.equal(of({ runtime: "agy", label: "Gemini", capabilities: caps("unknown") }).reasonCode, "not_held");
});

test("Codex's model plane, as observed on codex-cli 0.169.0: every local executor off, Orbit's bridge required and approved, the model's own entry Orbit's", () => {
  const args = codexArgs({ ...input, modelFile: "/workdir/.orbit-codex-model.json" });
  assert.deepEqual(args.slice(0, 8), ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only"]);
  const disabled: string[] = args.flatMap((a, i) => (a === "--disable" ? [args[i + 1] as string] : []));
  for (const f of ["shell_tool", "unified_exec", "code_mode_host", "multi_agent", "multi_agent_v2", "hooks", "plugins", "apps", "browser_use", "computer_use", "image_generation"]) assert.ok(disabled.includes(f), f);
  assert.deepEqual(disabled, [...CODEX_EMPLOYEE_FEATURES_OFF]);
  assert.ok(args.includes('web_search="disabled"'), "0.169.0 ignores tools.web_search: the mode is web_search");
  assert.ok(codexArgs({ ...input, webSearch: true, modelFile: "/m.json" }).includes('web_search="live"'));
  assert.ok(args.includes('model_reasoning_effort="high"'));
  assert.ok(args.includes('model_catalog_json="/workdir/.orbit-codex-model.json"'));
  const mcp = args.find((a) => a.startsWith("mcp_servers="));
  assert.equal(mcp, 'mcp_servers={orbit_tools={command="node",args=["/opt/orbit-web/bridge/main.js"],env={ORBIT_TOOL_URL="http://orbit-web/api/runtime/tools",ORBIT_RUN_TOKEN="t"},required=true,default_tools_approval_mode="approve"}}', "the whole table: no other server, the bridge required and its tools approved");
  assert.equal(args.at(-1), "-");
  assert.deepEqual(codexEnv({ HOME: "/run" }, "/connection", "sk-x"), { HOME: "/run", CODEX_HOME: "/connection/codex", CODEX_API_KEY: "sk-x" });
});

test("the model's own catalog entry is Orbit's for an employee: no patch tool, no code mode, no sub-agents, no search tool, text only", () => {
  const entry = { slug: "gpt-6.1-sol", base_instructions: "You are Codex.", apply_patch_tool_type: "freeform", tool_mode: "code_mode_only", multi_agent_version: "v2", experimental_supported_tools: ["clock"], node_repl_disabled: false, input_modalities: ["text", "image"], supports_search_tool: true, shell_type: "unified_exec" };
  const made = neutralizedCodexModel(entry);
  assert.deepEqual(made, { slug: "gpt-6.1-sol", base_instructions: "You are Codex.", experimental_supported_tools: [], node_repl_disabled: true, input_modalities: ["text"], supports_search_tool: false, shell_type: "unified_exec" });
  assert.equal(entry.tool_mode, "code_mode_only", "the entry read is left as it was");
});

test("Codex's stream fails closed: only Orbit's tools, the messages and the asked search pass; a warning is no violation", () => {
  let f = codexFold(emptyFacts(), { type: "thread.started", thread_id: "th_1" }, false);
  assert.equal(f.init?.sessionId, "th_1");
  f = codexFold(f, { type: "item.completed", item: { id: "w", type: "error", message: "Codex is ignoring 1 unrecognized configuration setting." } }, false);
  assert.equal(f.foreignTool, null, "an error item is Codex's warning");
  f = codexFold(f, { type: "item.started", item: { id: "r", type: "reasoning", text: "" } }, false);
  f = codexFold(f, { type: "item.completed", item: { id: "i1", type: "mcp_tool_call", server: "orbit_tools", tool: "write_file", status: "completed" } }, false);
  assert.equal(f.toolCalls, 1);
  f = codexFold(f, { type: "item.completed", item: { id: "i2", type: "agent_message", text: "Done." } }, false);
  f = codexFold(f, { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } }, false);
  assert.equal(f.result?.isError, false);
  assert.equal(f.result?.text, "Done.");
  assert.equal(f.foreignTool, null);
  assert.equal(codexFold(f, { type: "item.started", item: { id: "i3", type: "command_execution", command: "cat auth.json" } }, false).foreignTool, "command_execution");
  assert.equal(codexFold(f, { type: "item.started", item: { id: "i4", type: "file_change" } }, false).foreignTool, "file_change");
  assert.equal(codexFold(f, { type: "item.started", item: { id: "i5", type: "mcp_tool_call", server: "planted" } }, false).foreignTool, "mcp:planted");
  assert.equal(codexFold(f, { type: "item.started", item: { id: "i6", type: "web_search", query: "x" } }, false).foreignTool, "web_search");
  assert.equal(codexFold(f, { type: "item.started", item: { id: "i7", type: "collab_tool_call", tool: "spawn_agent" } }, false).foreignTool, "collab_tool_call", "a sub-agent would run tools of its own");
  assert.equal(codexFold(f, { type: "item.started", item: { id: "i8", type: "a_new_kind" } }, false).foreignTool, "a_new_kind", "an item nobody has seen is refused");
  assert.equal(codexFold(f, { type: "turn.failed", error: { message: "quota" } }, false).result?.isError, true);
});

test("Google Antigravity's model plane, as observed on agy 1.5.21: the attempt's own agent -- no tool of agy's, the bridge each of its tools by name, its calls approved", () => {
  const agent = agyEmployeeAgent(input, ["submit_handoff", "ask"]);
  assert.equal(agent.name, "orbit-employee-s");
  const file = agyAgentFile(agent);
  assert.match(file, /\ntools: \[\]\n/);
  assert.match(file, /\nexcludeDefaultComponents: true\n/);
  assert.match(file, /\ninheritCustomizations: false\n/);
  assert.match(file, /mcpServers: \[\{"name":"orbit_tools","command":"node","args":\["\/opt\/orbit-web\/bridge\/main.js"\],"env":\{"ORBIT_TOOL_URL":"http:\/\/orbit-web\/api\/runtime\/tools","ORBIT_RUN_TOKEN":"t"\},"tools":\{"submit_handoff":\{"eager":true\},"ask":\{"eager":true\}\}\}\]/);
  assert.match(file, /---\nYou are Ana\.\n$/);
  const args = AGY_RUNTIME.args(input);
  assert.deepEqual([args[args.indexOf("--agent") + 1], args[args.indexOf("--model") + 1]], ["orbit-employee-s", "gpt-5.5"]);
  assert.deepEqual(JSON.parse(args[args.indexOf("--settings") + 1] as string), { toolPermission: "request-review", permissions: { allow: ["mcp(orbit_tools/*)"], deny: [] } });
  assert.deepEqual(AGY_EMPLOYEE_SETTINGS.allow, ["mcp(orbit_tools/*)"]);
  // Autonomous: in a model plane container, every approval skipped (the container holds it); where nothing says it is one
  // -- the development provider runs the CLI beside Orbit Web -- agy's own default, the bridge approved by its allow
  // rule alone. Never agy's Auto mode.
  assert.deepEqual([args.includes("--dangerously-skip-permissions"), args.includes("--mode")], [false, false], "not said to be contained: never the bypass");
  const contained = AGY_RUNTIME.args({ ...input, contained: true });
  assert.deepEqual([contained.includes("--dangerously-skip-permissions"), contained.includes("--mode")], [true, false]);
  assert.deepEqual([agyEmployeeMode(true), agyEmployeeMode(false), AGY_EMPLOYEE_MODES], ["bypass", "default", ["bypass", "default"]]);
  assert.deepEqual(AGY_RUNTIME.env({ PATH: "/p" }, "/connection/agy", null), { PATH: "/p", HOME: "/connection/agy", BROWSER: "true", AGY_CLI_DISABLE_AUTO_UPDATE: "1" });
});

test("agy's stream, folded: the bridge's calls counted, its quiet tools let be, any other tool -- or a subagent -- a violation; its result ends the turn", () => {
  const step = (o: Record<string, unknown>) => ({ event: "step_update", step_update: { conversation_id: "c", ...o } });
  let f = agyFold(emptyFacts(), { event: "init", conversation_id: "c", init: { tools: ["run_command"] } });
  assert.equal(f.init?.sessionId, "c");
  f = agyFold(f, step({ step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "mcp_orbit_tools_submit_handoff" }));
  f = agyFold(f, step({ step_index: 1, state: "DONE", step_type: "tool", tool_name: "mcp_orbit_tools_submit_handoff" }));
  f = agyFold(f, step({ step_index: 2, state: "DONE", step_type: "tool", tool_name: "manage_task" }));
  assert.deepEqual([f.toolCalls, f.foreignTool], [1, null]);
  assert.equal(agyFold(f, step({ step_index: 3, state: "ACTIVE", step_type: "tool", tool_name: "run_command" })).foreignTool, "run_command");
  assert.equal(agyFold(f, step({ step_index: 3, state: "ACTIVE", step_type: "subagent" })).foreignTool, "subagent");
  const done = agyFold(f, { event: "result", result: { status: "SUCCESS", response: "Handed in.", num_turns: 3, duration_seconds: 2.5 } });
  assert.deepEqual(done.result, { costUsd: null, turns: 3, durationMs: 2500, isError: false, subtype: "success", text: "Handed in." });
  assert.equal(agyFold(f, { event: "result", result: { status: "ERROR", error: "quota", num_turns: 0 } }).result?.isError, true);
  // Fail closed: a kind of step nobody has seen, a tool with no name, a tool whose two names disagree.
  assert.equal(agyFold(f, step({ step_index: 4, state: "ACTIVE", step_type: "browser_action" })).foreignTool, "browser_action");
  assert.equal(agyFold(f, step({ step_index: 4, state: "ACTIVE", step_type: "tool" })).foreignTool, "a tool with no name");
  assert.equal(agyFold(f, step({ step_index: 4, state: "ACTIVE", step_type: "tool", tool_name: "mcp_orbit_tools_submit_handoff", tool_info: { name: "run_command" } })).foreignTool, "run_command");
  for (const kind of ["checkpoint", "error_message", "agent_response", "user_input"]) assert.equal(agyFold(f, step({ step_index: 5, state: "DONE", step_type: kind })).foreignTool, null, kind);
  // A quiet kind is quiet only for what it names: never seen naming a tool (agy 1.5.21, 355 lines), and held to every tool
  // it names when it does -- one Orbit did not give is a violation, Orbit's own is let be and not counted (its tool step is).
  for (const kind of ["checkpoint", "error_message", "agent_response", "user_input"]) {
    assert.equal(agyFold(f, step({ step_index: 5, state: "DONE", step_type: kind, tool_name: "run_command" })).foreignTool, "run_command", kind);
    const own = agyFold(f, step({ step_index: 5, state: "DONE", step_type: kind, tool_name: "mcp_orbit_tools_submit_handoff" }));
    assert.deepEqual([own.foreignTool, own.toolCalls], [null, f.toolCalls], kind);
  }
});

test("a line agy cannot name is the step its index opened as -- observed on agy 1.5.21, which closes its MCP resource reader so; with nothing opened there it is a violation", () => {
  const step = (o: Record<string, unknown>) => ({ event: "step_update", step_update: { conversation_id: "c", ...o } });
  // As an attempt's stream said it on a real account: the reader opens as itself, and closes `unknown`, nameless.
  let f = agyFold(emptyFacts(), step({ step_index: 25, state: "ACTIVE", step_type: "tool", tool_name: "list_resources", tool_info: { name: "list_resources", parameters: {} } }));
  f = agyFold(f, step({ step_index: 25, state: "DONE", step_type: "unknown", duration_seconds: 0.809882 }));
  assert.deepEqual([f.foreignTool, f.toolCalls], [null, 0]);
  // Whatever opened there: the bridge's call closed so is still the bridge's call, counted; words closed so are words.
  f = agyFold(f, step({ step_index: 26, state: "ACTIVE", step_type: "tool", tool_name: "mcp_orbit_tools_read_file" }));
  f = agyFold(f, step({ step_index: 26, state: "DONE", step_type: "unknown" }));
  f = agyFold(f, step({ step_index: 27, state: "ACTIVE", step_type: "agent_response", text_delta: "Reading." }));
  f = agyFold(f, step({ step_index: 27, state: "DONE", step_type: "unknown" }));
  assert.deepEqual([f.foreignTool, f.toolCalls], [null, 1]);
  // `unknown` where nothing opened is never judged by its silence: it waits for agy's own record of the step (agyRecalled,
  // the next test); with no index there is nothing to ask about, and it is a violation. A later line that NAMES something
  // is judged by what it names; a kind agy named is never taken for the step it is in.
  const waiting = agyFold(f, step({ step_index: 28, state: "DONE", step_type: "unknown" }));
  assert.deepEqual([waiting.foreignTool, waiting.unnamed], [null, [{ index: 28, conversationId: "c", done: true }]]);
  assert.equal(agyFold(f, step({ state: "DONE", step_type: "unknown" })).foreignTool, "unknown");
  assert.equal(agyFold(f, step({ step_index: 25, state: "DONE", step_type: "tool", tool_name: "run_command" })).foreignTool, "run_command");
  assert.equal(agyFold(f, step({ step_index: 25, state: "DONE", step_type: "unknown", tool_name: "run_command" })).foreignTool, "unknown");
  assert.equal(agyFold(f, step({ step_index: 25, state: "DONE", step_type: "subagent" })).foreignTool, "subagent");
});

test("a step agy never names is judged by agy's own record of it, by the rule a named step is held to -- observed on agy 1.5.21, which can say its MCP resource reader as one nameless `unknown` line", () => {
  const step = (o: Record<string, unknown>) => ({ event: "step_update", step_update: { conversation_id: "cc722e82", ...o } });
  const record = (type: number, ...names: string[]) => JSON.stringify({ type, names });
  // As an attempt's stream said it on a real account (conversation cc722e82, step 11): one line, nothing opened there --
  // and agy's record of that step: `list_resources`, called on the bridge.
  const f = agyFold(emptyFacts(), step({ step_index: 11, state: "DONE", step_type: "unknown", duration_seconds: 5.59035042 }));
  assert.deepEqual([f.foreignTool, f.unnamed], [null, [{ index: 11, conversationId: "cc722e82", done: true }]], "asked, never guessed");
  // What agy recorded decides, by the rule a named step is held to: its MCP resource reader is let be; the bridge's call
  // is counted; its web search only where the run may search; any other tool is a violation, by its name.
  const reader = agyRecalled(f, 11, record(132, "list_resources"), false);
  assert.deepEqual([reader.foreignTool, reader.toolCalls, reader.unnamed], [null, 0, []]);
  assert.equal(agyRecalled(f, 11, record(132, "mcp_orbit_tools_shell"), false).toolCalls, 1);
  assert.deepEqual([agyRecalled(f, 11, record(132, "search_web"), true).webSearches, agyRecalled(f, 11, record(132, "search_web"), false).foreignTool], [1, "search_web"]);
  assert.equal(agyRecalled(f, 11, record(132, "run_command"), false).foreignTool, "run_command");
  // Its type is its kind: the model's words and the person's turn are let be, as when the stream names them; a type
  // nobody has seen is a violation whatever names it carries -- the bridge's, even.
  for (const quiet of [record(15), record(14)]) assert.deepEqual([agyRecalled(f, 11, quiet, false).foreignTool, agyRecalled(f, 11, quiet, false).toolCalls], [null, 0]);
  // ...for what they name: never seen naming a tool (agy 1.5.21, 54 recorded), and held to every tool they name when they do.
  for (const type of [15, 14]) {
    assert.equal(agyRecalled(f, 11, record(type, "run_command"), false).foreignTool, "run_command", String(type));
    assert.deepEqual([agyRecalled(f, 11, record(type, "mcp_orbit_tools_shell"), false).foreignTool, agyRecalled(f, 11, record(type, "mcp_orbit_tools_shell"), false).toolCalls], [null, 0], String(type));
  }
  assert.equal(agyRecalled(f, 11, record(21, "mcp_orbit_tools_shell"), false).foreignTool, "a step agy did not name, recorded as type 21");
  assert.equal(agyRecalled(f, 11, record(90), false).foreignTool, "a step agy did not name, recorded as type 90");
  // Fail closed: a tool call that names no tool, and a record that could not be read or says nothing it can be read as.
  assert.equal(agyRecalled(f, 11, record(132), false).foreignTool, "a tool with no name");
  for (const unread of [null, "", "not json", "{}", '{"type":132,"names":[7]}']) assert.equal(agyRecalled(f, 11, unread, false).foreignTool, "a step agy did not name, whose record could not be read", String(unread));
  // A step first said ACTIVE: its later lines wait for the same record, it is asked about once, its call counted once.
  let g = agyFold(emptyFacts(), step({ step_index: 4, state: "ACTIVE", step_type: "unknown" }));
  g = agyFold(g, step({ step_index: 4, state: "ACTIVE", step_type: "unknown" }));
  assert.deepEqual(g.unnamed, [{ index: 4, conversationId: "cc722e82", done: false }]);
  const doneFirst = agyFold(g, step({ step_index: 4, state: "DONE", step_type: "unknown" }));
  assert.deepEqual(doneFirst.unnamed, [{ index: 4, conversationId: "cc722e82", done: true }], "done before its record came back");
  assert.equal(agyRecalled(doneFirst, 4, record(132, "mcp_orbit_tools_read_file"), false).toolCalls, 1);
  const recordFirst = agyRecalled(g, 4, record(132, "mcp_orbit_tools_read_file"), false);
  assert.equal(recordFirst.toolCalls, 0, "not done yet");
  const closed = agyFold(recordFirst, step({ step_index: 4, state: "DONE", step_type: "unknown" }));
  assert.deepEqual([closed.foreignTool, closed.toolCalls], [null, 1]);
  // The runtime asks the model plane: Orbit's own script, run by the plane's node, reading the attempt's own HOME.
  assert.equal(AGY_RUNTIME.recall?.script, AGY_STEP_RECALL_SCRIPT);
  assert.deepEqual(AGY_RUNTIME.recall?.env("/run/.orbit-agy-home", { index: 11, conversationId: "cc722e82", done: true }), { ORBIT_AGY_HOME: "/run/.orbit-agy-home", ORBIT_AGY_CONVERSATION: "cc722e82", ORBIT_AGY_STEP: "11" });
  assert.equal(AGY_RUNTIME.recall?.env("/run/.orbit-agy-home", { index: 11, conversationId: null, done: true }).ORBIT_AGY_CONVERSATION, "", "no conversation named: nothing the script will read");
  assert.equal(CLAUDE_RUNTIME.recall, undefined);
});

test("agy's own web search, given to an attempt only when its run may search: named in its agent, held to it in the stream, each search counted (observed on agy 1.5.21)", () => {
  assert.deepEqual(agyEmployeeAgent(input, ["submit_handoff"]).tools, []);
  const searching = agyEmployeeAgent(input, ["submit_handoff"], true);
  assert.deepEqual(searching.tools, ["search_web"]);
  const file = agyAgentFile(searching);
  assert.match(file, /\ntools: \["search_web"\]\n/);
  assert.match(file, /\nexcludeDefaultComponents: true\n/, "nothing else of agy's");
  // A search as a real account's stream says it: opened and closed as itself.
  const step = (o: Record<string, unknown>) => ({ event: "step_update", step_update: { conversation_id: "c", ...o } });
  const search = [step({ step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "search_web", tool_info: { name: "search_web", parameters: { query: "Node.js LTS" } } }), step({ step_index: 2, state: "DONE", step_type: "tool", tool_name: "search_web", tool_info: { name: "search_web", parameters: { query: "Node.js LTS" }, output: "Node.js 26" } })];
  const asked = search.reduce((f, l) => AGY_RUNTIME.fold(f, l, true), emptyFacts());
  assert.deepEqual([asked.foreignTool, asked.webSearches, asked.toolCalls], [null, 1, 0]);
  assert.equal(search.reduce((f, l) => AGY_RUNTIME.fold(f, l, false), emptyFacts()).foreignTool, "search_web", "a run that may not search: a violation");
});
