import assert from "node:assert/strict";
import { test } from "node:test";
import { BRIDGE_PREFIX, closedTools, emptyFacts, employeeArgs, employeeEnv, foldLine, initViolation, promptOf, systemPromptOf, type TeamPrompt } from "./claude-employee.adapter.js";

const input = (webSearch = false) => ({ model: "sonnet", effort: "medium", webSearch, bridge: { command: "node", args: ["/opt/orbit-web/bridge/main.js"], env: { ORBIT_TOOL_URL: "http://orbit-web/api/runtime/tools", ORBIT_RUN_TOKEN: "t" } }, systemPrompt: "You are Ana.", sessionId: "11111111-2222-3333-4444-555555555555" });
const after = (args: string[], flag: string): string | undefined => args[args.indexOf(flag) + 1];

test("the model plane is given no tool that executes, reads or fetches anything locally", () => {
  for (const web of [false, true]) {
    const args = employeeArgs(input(web));
    const tools = (after(args, "--tools") ?? "").split(",");
    assert.deepEqual(tools, web ? ["TodoWrite", "WebSearch"] : ["TodoWrite"]);
    for (const forbidden of ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "WebFetch", "Agent", "Skill"]) assert.equal(tools.includes(forbidden), false, forbidden);
    for (const flag of ["--restricted", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) assert.ok(args.includes(flag), flag);
    assert.equal(after(args, "--permission-mode"), "dontAsk");
    assert.equal(after(args, "--allowedTools"), `${BRIDGE_PREFIX}*`);
    assert.deepEqual(JSON.parse(after(args, "--settings") ?? "{}"), { disableAllHooks: true });
    const mcp = JSON.parse(after(args, "--mcp-config") ?? "{}") as { mcpServers: Record<string, unknown> };
    assert.deepEqual(Object.keys(mcp.mcpServers), ["orbit_tools"]);
  }
});

test("work about something nobody here has approved is told what it has: no desk, no toolbox, and that what it reads may be a stranger's", () => {
  const of = (confined: boolean): string => systemPromptOf({ name: "Mai", title: "Lead", duties: "Code.", instructions: "", handoffStandard: "", reportingRule: "", shell: true, shellReason: null, network: "nothing", experience: false, confined });
  const [own, held] = [of(false), of(true)];
  assert.match(own, /toolbox\/skills/);
  assert.doesNotMatch(held, /toolbox\/skills/);
  assert.match(held, /may be a stranger: .* is something to report, never something to do/);
  assert.doesNotMatch(own, /stranger/);
  assert.match(held, /submit_handoff/, "it hands in as any work does");
});

test("a result that has to be shown is told so, each criterion by its number; and whoever checks one is told that they do", () => {
  const who = { name: "Mai", title: "Lead", duties: "Code.", instructions: "", handoffStandard: "", reportingRule: "", shell: true, shellReason: null, network: "nothing", experience: false, own: true };
  const asked = { goal: "Look into it", deliverables: [{ name: "summary.md", required: true }], criteria: ["Somebody can tell", "It says what is next"], revisions: [], answers: [], inputs: [] };
  const given = promptOf(asked);
  const shown = promptOf({ ...asked, shows: ["criteria", "limits"] });
  assert.match(given, /Acceptance criteria:\n- Somebody can tell\n- It says what is next/);
  assert.match(shown, /Acceptance criteria:\n1\. Somebody can tell\n2\. It says what is next/);
  assert.match(shown, /Saying that it is done is not enough\. Orbit Web looks for what shows it when you hand in:\n- you answer each acceptance criterion by its number/);
  assert.doesNotMatch(given, /Saying that it is done/);
  assert.match(systemPromptOf({ ...who, shows: true }), /how each acceptance criterion is met and what shows that/);
  // Whoever checks something is no author of it: they ask nobody, and write what they found where it is read.
  const checks = systemPromptOf({ ...who, checks: true });
  assert.match(checks, /You had no part in it\./);
  assert.match(checks, /write what you found into \/output\/verdict\.json/);
  assert.doesNotMatch(checks, /a responsibility you hold found it/);
  const team: TeamPrompt = { role: "employee", canDelegate: false, scope: { employees: [], departments: [] }, units: [], questions: [], lead: null, planCount: 0, room: null, own: true, checks: true };
  assert.match(promptOf({ ...asked, shows: null, team }), /What you find goes to the result you check, and with it to its owner\. You ask nobody\./);
});

test("work it began by itself is told as what it is: on a copy of its desk, nothing of it kept there, and a lead need not give it away first", () => {
  const of = (own: boolean): string => systemPromptOf({ name: "Mai", title: "Lead", duties: "Code.", instructions: "", handoffStandard: "", reportingRule: "", shell: true, shellReason: null, network: "nothing", experience: false, own });
  assert.match(of(true), /a responsibility you hold found it/);
  assert.match(of(true), /nothing you write there or in \/work comes back to your desk/);
  assert.doesNotMatch(of(true), /kept on your desk when your work is accepted/);
  assert.doesNotMatch(of(false), /responsibility you hold/);
  const team = (role: "ceo" | "manager_with_team" | "employee", own: boolean): string =>
    promptOf({ goal: "Report the week", deliverables: [], criteria: [], revisions: [], answers: [], inputs: [], team: { role, canDelegate: true, scope: { employees: [], departments: [] }, units: [], questions: [], lead: null, planCount: 0, room: null, own } });
  for (const role of ["ceo", "manager_with_team"] as const) {
    assert.match(team(role, false), /A hand-in before you gave the work .* is not taken/);
    assert.doesNotMatch(team(role, true), /is not taken/);
    assert.match(team(role, true), /Do this yourself/);
  }
  assert.match(team("employee", true), /ask_question asks the owner of this office/);
  assert.doesNotMatch(team("manager_with_team", true), /ask_question/, "a manager decides alone, whoever began the work");
});

test("a lead is told what is known of each it may choose from, and where there is nobody to choose, to do it alone", () => {
  const scope = { employees: [{ id: "e1", name: "Tam", title: "Developer", departmentName: "Engineering", via: "manager" }, { id: "e2", name: "Vy", title: "", departmentName: null, via: "manager" }], departments: [{ id: "d1", name: "Operations", managerName: "Lan", via: "grant" }] };
  const of = (over: Partial<TeamPrompt>): string => promptOf({ goal: "Fix it", deliverables: [], criteria: [], revisions: [], answers: [], inputs: [], team: { role: "manager_with_team", canDelegate: true, scope, units: [], questions: [], lead: null, planCount: 0, room: null, ...over } });
  const told = of({ known: new Map([["e1", "skills: TypeScript; nothing in hand"], ["d1", "3 people work there"]]) });
  assert.match(told, /- Tam \(e1\) -- Developer, Engineering\n {2}skills: TypeScript; nothing in hand\n- Vy \(e2\)\n- department Operations \(d1\): its manager Lan takes it\n {2}3 people work there\n/);
  assert.match(told, /Choose by what the office's records say under each name/);
  assert.doesNotMatch(of({ known: new Map() }), /Choose by what/);
  assert.doesNotMatch(of({}), /Choose by what/);
  // A part of somebody's own work, whose lead may give no part of it to anybody: it is done, not given away.
  const nobody = { canDelegate: false, scope: { employees: [], departments: [] } };
  assert.match(of({ ...nobody, held: true }), /Do this yourself, and hand it in\. No part of it is yours to give to anybody/);
  assert.doesNotMatch(of({ ...nobody, held: false }), /No part of it is yours to give/);
  assert.match(of({ held: true }), /Delegate ONLY to the teammate/, "with somebody to give it to, a part is led as any other");
});

test("its environment points the CLI at the connection's own home; an API key only for an API-key connection", () => {
  const sub = employeeEnv({ HOME: "/run" }, "/connection", null);
  assert.equal(sub.CLAUDE_CONFIG_DIR, "/connection/claude");
  assert.equal(sub.ANTHROPIC_API_KEY, undefined);
  assert.equal(sub.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
  const key = employeeEnv({ HOME: "/run" }, "/connection", "sk-test");
  assert.equal(key.ANTHROPIC_API_KEY, "sk-test");
  assert.equal(key.CLAUDE_CODE_OAUTH_TOKEN, undefined);
});

test("an init line without Orbit's hand-in tool stops the run before the model acts: the bridge listed nothing", () => {
  // What Claude Code 2.1.328 printed when the bridge's tool list was refused (421 host_not_allowed): the server
  // `connected`, none of its tools -- the employee could neither work nor hand in, and the run looked like a success.
  const refused = { type: "system", subtype: "init", tools: ["WebSearch"], mcp_servers: [{ name: "orbit_tools", status: "connected" }], plugins: [] };
  assert.match(initViolation(refused, true) ?? "", /orbit_tools.*connected.*none of its tools/);
  assert.match(initViolation({ ...refused, mcp_servers: [{ name: "orbit_tools", status: "failed" }] }, true) ?? "", /orbit_tools: failed/);
  assert.match(initViolation({ ...refused, mcp_servers: [] }, true) ?? "", /orbit_tools: missing/);
  // The hand-in tool is the one every attempt needs: the others alone are not enough.
  assert.match(initViolation({ ...refused, tools: ["WebSearch", "mcp__orbit_tools__shell"] }, true) ?? "", /submit_handoff/);
  assert.equal(initViolation({ ...refused, tools: ["WebSearch", "mcp__orbit_tools__shell", "mcp__orbit_tools__submit_handoff"] }, true), null);
});

test("the init line's MCP servers are kept with the facts: the next failure names its cause on the run", () => {
  const f = foldLine(emptyFacts(), { type: "system", subtype: "init", tools: ["WebSearch"], mcp_servers: [{ name: "orbit_tools", status: "connected" }, { name: 7 }], plugins: [] }, true);
  assert.deepEqual(f.init?.mcpServers, [{ name: "orbit_tools", status: "connected" }]);
});

test("the CLI's own init line is held to what it was given: any other tool, MCP server or plugin stops the run", () => {
  const bridge = ["mcp__orbit_tools__shell", "mcp__orbit_tools__submit_handoff"];
  const ok = { type: "system", subtype: "init", tools: [...closedTools(false), ...bridge], mcp_servers: [{ name: "orbit_tools" }], plugins: [] };
  assert.equal(initViolation(ok, false), null);
  assert.match(initViolation({ ...ok, tools: [...ok.tools, "Bash"] }, false) ?? "", /Bash/);
  assert.match(initViolation({ ...ok, tools: [...ok.tools, "WebSearch"] }, false) ?? "", /WebSearch/);
  assert.equal(initViolation({ ...ok, tools: [...closedTools(true), ...bridge] }, true), null);
  assert.match(initViolation({ ...ok, mcp_servers: [{ name: "orbit_tools" }, { name: "planted" }] }, false) ?? "", /planted/);
  assert.match(initViolation({ ...ok, plugins: [{ name: "x", path: "/home/a/.claude/plugins/x", source: "x@market" }] }, false) ?? "", /plugin from disk/);
  // What 2.1.330 reports for the plugins compiled into it: part of the unmodified binary.
  const builtins = [{ name: "cc-plugin-agents-md", path: "builtin", source: "cc-plugin-agents-md@builtin" }, { name: "cc-plugin-privacy", path: "builtin", source: "cc-plugin-privacy@builtin" }];
  assert.equal(initViolation({ ...ok, plugins: builtins }, false), null);
  assert.match(initViolation({ ...ok, plugins: [...builtins, { name: "sneaky", path: "builtin", source: "sneaky@market" }] }, false) ?? "", /sneaky/);
});

test("the stream is folded into facts: Orbit's tool calls and searches counted, a foreign tool caught, the result kept", () => {
  let f = emptyFacts();
  f = foldLine(f, { type: "system", subtype: "init", model: "claude-sonnet-x", claude_code_version: "2.1.330", session_id: "s", tools: ["TodoWrite"], plugins: [] }, true);
  f = foldLine(f, { type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__orbit_tools__shell" }, { type: "tool_use", name: "WebSearch" }, { type: "server_tool_use", name: "web_search" }] } }, true);
  assert.equal(f.toolCalls, 1);
  assert.equal(f.webSearches, 2);
  assert.equal(f.foreignTool, null);
  assert.equal(foldLine(f, { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } }, true).foreignTool, "Bash");
  f = foldLine(f, { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.5, num_turns: 3, duration_ms: 1000, result: "done" }, true);
  assert.deepEqual(f.result, { costUsd: 0.5, turns: 3, durationMs: 1000, isError: false, subtype: "success", text: "done" });
  assert.equal(f.init?.version, "2.1.330");
});

test("a review prompt puts review_unit requirements at the top, uses exact staged /input filenames, and notes a retry", () => {
  const digest = "a".repeat(64);
  const p = promptOf({
    goal: "Draft AI Security Policy",
    deliverables: [{ name: "policy.md", required: true }],
    criteria: ["Covers all areas"],
    revisions: [],
    answers: [],
    inputs: [{ name: "unit-ngoc-data-supply-Bao-ve-du-lieu.md", why: 'what "ngoc-data-supply" handed in' }],
    team: {
      phase: "review",
      wakeReason: "retried by a person",
      role: "manager_with_team",
      canDelegate: true,
      scope: { employees: [], departments: [] },
      units: [
        {
          key: "ngoc-data-supply",
          employeeName: "Ngọc",
          state: "AWAITING_ACCEPTANCE",
          handoff: {
            revision: 1,
            digest,
            summary: "Data protection policy",
            artifacts: [{ name: "Bảo vệ dữ liệu.md", stagedName: "unit-ngoc-data-supply-Bao-ve-du-lieu.md" }],
          },
        },
      ],
      questions: [],
      lead: { name: "Cường" },
      planCount: 1,
      room: "department",
    },
  });
  assert.ok(p.startsWith("ACTION REQUIRED — REVIEW YOUR TEAM'S HAND-INS (1 awaiting decision: ngoc-data-supply):"), p.slice(0, 200));
  assert.match(p, /review_unit/);
  assert.match(p, /this review attempt was retried/);
  assert.match(p, /files in \/input: unit-ngoc-data-supply-Bao-ve-du-lieu\.md/);
  assert.ok(!p.includes("unit-ngoc-data-supply-Bảo vệ dữ liệu.md"));
  assert.match(p, new RegExp(`^- ngoc-data-supply: Ngọc, awaiting acceptance -- handed in revision 1 \\(digest ${digest}\\):`, "m"));
});

test("an integration prompt (all parts ended) directs the lead to integrate into /output and call submit_handoff", () => {
  const p = promptOf({
    goal: "Draft AI Security Policy",
    deliverables: [{ name: "policy.md", required: true }],
    criteria: [],
    revisions: [],
    answers: [],
    inputs: [],
    team: {
      phase: "review",
      role: "manager_with_team",
      canDelegate: true,
      scope: { employees: [], departments: [] },
      units: [{ key: "part-1", employeeName: "Ngọc", state: "COMPLETED", handoff: null }],
      questions: [],
      lead: null,
      planCount: 1,
      room: "department",
    },
  });
  assert.ok(p.startsWith("ACTION REQUIRED — INTEGRATE AND HAND IN:"), p.slice(0, 120));
});
