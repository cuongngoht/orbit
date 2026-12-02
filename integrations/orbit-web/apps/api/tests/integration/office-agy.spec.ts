// AN EMPLOYEE ON GOOGLE ANTIGRAVITY, end to end through the real API: an Antigravity connection whose installed binary is
// OBSERVED to hold an employee's agent to Orbit's tools (no tool of agy's own, Orbit's bridge its one MCP server) is
// offered for employees; an employee is hired on it, given work, and its agy (a stand-in speaking agy 1.5.21's
// stream-json) runs as the attempt's own agent -- written into the model plane beside it, every one of the run's tools
// named to its model -- and hands in through Orbit's own tools. A step its stream says without naming it is judged by
// agy's own record of it, read in the model plane. A binary seen offering tools of its own runs no employee.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type EmployeeDetail, type MissionAccepted, type MissionDetail, type RuntimeConnection } from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { homeOf, homePath } from "../../src/infra/connections/homes.js";
import { AGY_AGENTS_DIR, AGY_LOGIN_FILE } from "../../src/modules/connections/agy-agent.js";
import { AGY_STEP, agyRecord } from "../../src/testing/agy-record.js";
import { program, type Call, type FakeChild, type FakeProcessPort } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const code = (r: { body: unknown }): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;
const AGY_HELP = "Usage of antigravity:\n  --agent  Agent for the current CLI session\n  --conversation  Resume a previous conversation by ID\n  --output-format  Output format for print mode\n  --print  Run a single prompt non-interactively\n";
const flag = (args: readonly string[], name: string): string | null => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? null) : null);
// A Google sign-in, as agy keeps it in its HOME (its file fallback: no keyring where Orbit Web runs).
const SIGN_IN = '{"token":{"access_token":"ya29.employee"},"auth_method":"consumer"}';

// agy, as the control plane asks it: its version, help and models -- and the observation, which answers Orbit's
// stand-in model with what this binary offers: what the observed agent names in its `tools` (agy 1.5.21 offers what an
// agent names) and `offered`. The tools each observed agent named are kept in `named`.
function agyControl(fake: FakeProcessPort, offered: string[], named: string[][] = []): void {
  fake
    // Never the agy of the machine running the test: a command not faked here is "not installed".
    .on(program("agy"), { run: { code: null, spawnError: "ENOENT" } })
    .on(program("agy", "--version"), { run: { stdout: "1.5.21\n" } })
    .on(program("agy", "--help"), { run: { stdout: AGY_HELP } })
    // Signed in: it lists the account's models -- and keeps its sign-in in the HOME it was run with, wherever that is.
    .on(program("agy", "models"), {
      run: (call) => {
        const login = join(call.env.HOME as string, ...AGY_LOGIN_FILE);
        mkdirSync(dirname(login), { recursive: true });
        writeFileSync(login, SIGN_IN, { mode: 0o600 });
        return { stdout: "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\n" };
      },
    })
    .on(program("agy", "-p="), {
      run: async (call) => {
        const base = call.env.GOOGLE_GEMINI_BASE_URL;
        if (base === undefined) return { code: 1, stderr: "not an observation" };
        const agent = readFileSync(join(call.env.HOME as string, ...AGY_AGENTS_DIR, flag(call.args, "--agent") ?? "", "agent.md"), "utf8");
        const own = JSON.parse(/\ntools: (.*)\n/.exec(agent)?.[1] ?? "[]") as string[];
        named.push(own);
        await (await fetch(`${base}/v1beta/models/x:streamGenerateContent?alt=sse`, { method: "POST", body: JSON.stringify({ systemInstruction: { parts: [{ text: "x" }] }, tools: [{ functionDeclarations: [...own, ...offered].map((name) => ({ name })) }] }) })).text();
        return { code: 0 };
      },
    });
}

// The attempt's agy in the model plane: it reads its turn from stdin (`turns`), finds the bridge in the agent it was
// started as (written beside it), calls Orbit's tools as its model would, and says so in agy's own stream -- keeping its
// record of the conversation in its HOME (`home`: a model plane path, on this disk), where each of the `steps()` its
// stream says without naming them is a call of `unnamed()` (null: no record of it at all). Each run a conversation of
// its own; a run stopped does nothing more.
interface AgyScript {
  home: (path: string) => string;
  unnamed: () => string | null;
  steps: () => number;
  conversations: string[];
}
function scriptedAgyEmployee(agents: Map<string, string>, turns: string[], o: AgyScript): (child: FakeChild, call: Call) => void {
  return (child, call) => {
    let stopped = false;
    child.onSignal((signal) => {
      stopped = true;
      child.exit(null, signal);
    });
    let input = "";
    child.onInput((text) => (input += text));
    child.onInputClosed(() => {
      void (async () => {
        // Its turn, read as agy reads it with `--input-format stream-json`: one JSON event per line. A line that is not
        // one ends the run as agy ended it on the deployment.
        for (const line of input.split("\n").filter((l) => l.trim() !== "")) {
          let event: { event?: unknown; message?: { content?: unknown } };
          try {
            event = JSON.parse(line) as typeof event;
          } catch {
            child.line({ event: "result", result: { status: "ERROR", error: `failed to decode stream input: invalid character '${line.trim()[0]}' looking for beginning of value` } });
            child.exit(1);
            return;
          }
          if (event.event === "user" && typeof event.message?.content === "string") turns.push(event.message.content);
        }
        const file = agents.get(flag(call.args, "--agent") ?? "") ?? "";
        const servers = JSON.parse(/\nmcpServers: (.*)\n/.exec(file)?.[1] ?? "[]") as { env: { ORBIT_TOOL_URL: string; ORBIT_RUN_TOKEN: string } }[];
        const bridge = servers[0]?.env;
        const conversation = `c-emp-${o.conversations.length + 1}`;
        o.conversations.push(conversation);
        const record = agyRecord(o.home(call.env.HOME ?? ""), conversation);
        try {
          const step = (s: Record<string, unknown>) => child.line({ event: "step_update", step_update: { conversation_id: conversation, ...s } });
          child.line({ event: "init", conversation_id: conversation, init: { cwd: call.cwd, agent: flag(call.args, "--agent"), tools: ["view_file"], permission_mode: "request-review" } });
          let n = 0;
          // agy's own web search, when its agent names it: a search, opened and closed as itself.
          if (/\ntools: \["search_web"\]\n/.test(file)) {
            n += 1;
            record.step(n, AGY_STEP.GENERIC, ["search_web"]);
            step({ step_index: n, state: "ACTIVE", step_type: "tool", tool_name: "search_web", tool_info: { name: "search_web", parameters: { query: "the facts" } } });
            step({ step_index: n, state: "DONE", step_type: "tool", tool_name: "search_web", tool_info: { name: "search_web", parameters: { query: "the facts" }, output: "The facts." } });
          }
          const use = async (name: string, args: Record<string, unknown>) => {
            if (stopped) return;
            n += 1;
            record.step(n, AGY_STEP.GENERIC, [`mcp_orbit_tools_${name}`]);
            step({ step_index: n, state: "ACTIVE", step_type: "tool", tool_name: `mcp_orbit_tools_${name}`, tool_info: { name: `mcp_orbit_tools_${name}`, parameters: args } });
            const res = await fetch(`${bridge?.ORBIT_TOOL_URL}/call`, { method: "POST", headers: { "content-type": "application/json", "x-orbit-run-token": bridge?.ORBIT_RUN_TOKEN ?? "", "x-orbit-web": "1" }, body: JSON.stringify({ name, arguments: args }) });
            step({ step_index: n, state: "DONE", step_type: "tool", tool_name: `mcp_orbit_tools_${name}`, tool_info: { name: `mcp_orbit_tools_${name}`, parameters: args, output: await res.text() } });
          };
          await use("write_file", { path: "/output/report.md", content: "Done on Antigravity.\n" });
          // Its MCP resource reader, as agy 1.5.21 says it on a real account: opened as itself, closed `unknown`, nameless.
          n += 1;
          record.step(n, AGY_STEP.GENERIC, ["list_resources"]);
          step({ step_index: n, state: "ACTIVE", step_type: "tool", tool_name: "list_resources", tool_info: { name: "list_resources", parameters: {} } });
          step({ step_index: n, state: "DONE", step_type: "unknown", duration_seconds: 0.81 });
          // ... and as it can also say it: ONE nameless `unknown` line, nothing opened at its index before -- what the step
          // was is in agy's own record, and only there.
          const recorded = o.unnamed();
          for (let k = 0; k < o.steps(); k += 1) {
            n += 1;
            if (recorded !== null) record.step(n, AGY_STEP.GENERIC, [recorded]);
            step({ step_index: n, state: "DONE", step_type: "unknown", duration_seconds: 5.59 });
          }
          // Its hand-in at once: it reaches Orbit's tools while that step is still being judged.
          await use("submit_handoff", { summary: "Done on Antigravity." });
          if (stopped) return;
          step({ step_index: n + 1, state: "DONE", step_type: "agent_response", text_delta: "Handed in." });
          child.line({ event: "result", result: { conversation_id: conversation, status: "SUCCESS", response: "Handed in.", duration_seconds: 3, num_turns: 3, usage: { input_tokens: 10, output_tokens: 5 } } });
          child.exit(0);
        } finally {
          record.close();
        }
      })();
    });
  };
}

const hire = (b: Browser, connectionId: string, o: { name?: string; webSearch?: boolean } = {}) =>
  b.send("POST", "/api/employees", {
    name: o.name ?? "Linh",
    profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "agy", connectionId, model: "gemini-4-neon-high", effort: null, webSearch: o.webSearch ?? false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false },
    resources: DEFAULT_PRESETS[0]?.profile,
    skipProbation: true,
    skipReason: "a test employee",
  });

describe("an employee on Google Antigravity", () => {
  let h: Harness;
  let b: Browser;
  let agy: RuntimeConnection;
  const sandbox = new FakeSandboxProvider();
  const written: Call[] = [];
  const agents = new Map<string, string>();
  const turns: string[] = [];
  const named: string[][] = [];
  const conversations: string[] = [];
  // What agy's record says the step its stream did not name was, and how many such steps it says; a test sets them for
  // its own attempt.
  let unnamed: string | null = "list_resources";
  let unnamedSteps = 1;
  // The model plane as the allocator makes it: the connection's whole home mounted at its /connection (the fake's
  // modelPlaneHome), and a working directory of its own at /run (its modelPlaneCwd) -- here, a directory on disk.
  const plane = mkdtempSync(join(tmpdir(), "orbit-agy-plane-"));
  const inPlane = (p: string): string => {
    if (p === "/connection" || p.startsWith("/connection/")) return homePath(h.config, homeOf(h.accountId as string, agy.id)) + p.slice("/connection".length);
    if (p === "/run" || p.startsWith("/run/")) return plane + p.slice("/run".length);
    return p;
  };

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    agyControl(h.fake, ["mcp_orbit_tools_submit_handoff", "list_resources", "read_resource", "manage_task"], named);
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Agy office" })).status, 200);
    // The model plane: its node makes the attempt's own HOME (the sign-in copied in, the agent written) -- Orbit's own
    // script, run for real on those mounts, so a sign-in looked for anywhere but where the connection keeps it fails
    // here as it would there; its agy works through Orbit's tools.
    sandbox.cli.on(program("node", "-e"), {
      spawn: (child, call) => {
        written.push(call);
        if (call.env.ORBIT_AGY_AGENT_NAME !== undefined) agents.set(call.env.ORBIT_AGY_AGENT_NAME, call.env.ORBIT_AGY_AGENT ?? "");
        const env = Object.fromEntries(Object.entries(call.env).map(([k, v]) => [k, inPlane(v)]));
        const ran = spawnSync(process.execPath, call.args, { cwd: plane, env, encoding: "utf8" });
        // What it printed comes back as the plane's runner sends it -- a step's record a moment later, as from a busy
        // plane, so what the run asks meanwhile meets its tools held.
        const answer = (): void => {
          if (ran.stdout !== "") child.stdout(ran.stdout);
          child.exit(ran.status ?? 1);
        };
        if (call.env.ORBIT_AGY_STEP === undefined) answer();
        else setTimeout(answer, 400);
      },
    });
    sandbox.cli.on(program("agy", "-p="), { spawn: scriptedAgyEmployee(agents, turns, { home: inPlane, unnamed: () => unnamed, steps: () => unnamedSteps, conversations }) });
    const made = await b.send("POST", "/api/connections", { runtime: "agy", method: "subscription" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    agy = made.body as RuntimeConnection;
  });

  after(async () => {
    await h?.close();
    rmSync(plane, { recursive: true, force: true });
  });

  test("its binary observed holding an employee's agent to Orbit's tools, the connection is offered for employees", async () => {
    assert.deepEqual([agy.auth, agy.catalog.source], ["connected", "account"]);
    assert.deepEqual([agy.capabilities.start, agy.capabilities.resume, agy.capabilities.toolPlaneSplit], ["yes", "yes", "yes"]);
    assert.deepEqual(agy.employeeReady, { ready: true, reason: null, reasonCode: null });
    // Its own web search, observed the same way: an employee's agent that names it is offered it beside Orbit's tools,
    // and nothing else -- so an employee may be given it.
    assert.equal(agy.capabilities.webSearch, "yes");
    assert.deepEqual([...new Set(named.map((t) => JSON.stringify(t)))].sort(), ["[\"search_web\"]", "[]"]);
    const observed = h.fake.callsOf(program("agy", "-p=")).find((c) => c.env.GOOGLE_GEMINI_BASE_URL !== undefined) as Call;
    assert.equal(flag(observed.args, "--agent"), "orbit-employee-observation", "observed as an employee's agent");
    // Observed started each way an attempt may start: every approval skipped (a model plane container), and agy's own
    // default (a model plane no container holds).
    const modes = h.fake.callsOf(program("agy", "-p=")).filter((c) => c.env.GOOGLE_GEMINI_BASE_URL !== undefined).map((c) => (c.args.includes("--dangerously-skip-permissions") ? "bypass" : (flag(c.args, "--mode") ?? "default")));
    assert.deepEqual([...new Set(modes)].sort(), ["bypass", "default"]);
    assert.match(observed.env.GOOGLE_GEMINI_BASE_URL ?? "", /^http:\/\/127\.0\.0\.1:\d+$/, "its model a stand-in on the loopback");
    assert.equal(observed.env.HTTPS_PROXY, "http://127.0.0.1:9", "nothing else leaves this machine");
  });

  test("hired on Antigravity, given work, it runs as the attempt's own agent and hands in through Orbit's tools", async () => {
    const hired = await hire(b, agy.id);
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    const e = await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
    const given = await b.send("POST", "/api/missions", { title: "A report", goal: "Write the report.", targetEmployeeId: e.id, whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, { "idempotency-key": "agy-mission-1" });
    assert.equal(given.status, 201, JSON.stringify(given.body));
    const id = (given.body as MissionAccepted).missionId;
    // How the attempt ended, said in its own words when it did not succeed.
    const [ended] = await eventually(() => h.sql("SELECT state, detail FROM workforce.runs WHERE account_id = $1 AND employee_id = $2", [h.accountId as string, e.id]), (rows) => ["succeeded", "failed", "interrupted", "cancelled"].includes(String(rows[0]?.state)), 15_000);
    assert.equal(ended?.state, "succeeded", String(ended?.detail));
    const m = await eventually(async () => (await b.get(`/api/missions/${id}`)).body as MissionDetail, (x) => x.handoffs.length === 1, 15_000);
    assert.equal(m.handoffs[0]?.summary, "Done on Antigravity.");
    // The work reached agy as its one turn: a stream-json line whose content is the attempt's prompt.
    assert.equal(turns.length, 1);
    assert.match(turns[0] ?? "", /Goal:\nWrite the report\./);
    // The attempt's own HOME, made in the model plane's working directory by the plane's own node: the connection's
    // sign-in copied in, the agent -- no tool of agy's, the bridge each tool by name -- and nothing of the connection's
    // home (which a chat's commands could have written); agy runs there.
    const run = sandbox.cli.callsOf(program("agy", "-p=")).at(-1) as Call;
    const name = flag(run.args, "--agent") ?? "";
    assert.match(name, /^orbit-employee-[a-z0-9]{24}$/);
    const file = written.find((c) => c.env.ORBIT_AGY_AGENT_NAME === name) as Call;
    assert.ok(file, "the attempt's HOME was made by the plane's own node");
    assert.equal(file.env.ORBIT_AGY_HOME, "/run/.orbit-agy-home", "in the model plane's own working directory");
    assert.equal(run.env.HOME, "/run/.orbit-agy-home", "agy runs in that HOME, never the connection's");
    assert.equal(readFileSync(join(inPlane(run.env.HOME ?? ""), ...AGY_LOGIN_FILE), "utf8"), SIGN_IN, "the sign-in the connection's agy keeps, copied in (read without following a link)");
    assert.equal(readFileSync(join(inPlane(run.env.HOME ?? ""), ".gemini", "config", "agents", name, "agent.md"), "utf8"), file.env.ORBIT_AGY_AGENT, "the attempt's agent, where agy finds it");
    const agent = file.env.ORBIT_AGY_AGENT ?? "";
    assert.match(agent, /\ntools: \[\]\n/);
    assert.match(agent, /\nexcludeDefaultComponents: true\n/);
    for (const tool of ["submit_handoff", "write_file", "shell"]) assert.ok(agent.includes(`"${tool}":{"eager":true}`), `the bridge's ${tool} named to the model`);
    assert.equal(run.env.AGY_CLI_DISABLE_AUTO_UPDATE, "1");
    assert.deepEqual(JSON.parse(flag(run.args, "--settings") ?? "{}"), { toolPermission: "request-review", permissions: { allow: ["mcp(orbit_tools/*)"], deny: [] } });
    // Autonomous: its model plane a container of its own, every approval skipped -- and agy is never asked about its
    // Auto mode for an attempt.
    assert.deepEqual([run.args.includes("--dangerously-skip-permissions"), run.args.includes("--mode")], [true, false]);
    assert.equal(sandbox.cli.callsOf(program("agy", "-p=")).filter((c) => c.args.includes("--mode")).length, 0);
    // The hand-in is recorded while the CLI still runs; the run settles once it has exited.
    const [r] = await eventually(() => h.sql("SELECT state, observed FROM workforce.runs WHERE account_id = $1 AND employee_id = $2", [h.accountId as string, e.id]), (rows) => rows[0]?.state !== "running");
    assert.equal(r?.state, "succeeded");
    assert.equal((r?.observed as { toolCalls: number }).toolCalls, 2, "the resource reader it called -- named, or only in its record -- is no call of the bridge's");
    // The step its stream never named was asked of agy's own record once, by the plane's node, in agy's HOME.
    const asked = written.filter((c) => c.env.ORBIT_AGY_CONVERSATION === conversations.at(-1));
    assert.deepEqual(asked.map((c) => [c.env.ORBIT_AGY_HOME, c.env.ORBIT_AGY_STEP]), [["/run/.orbit-agy-home", "3"]]);
  });

  test("an employee that may search runs with agy's own web search: named in its agent, each search counted", async () => {
    const hired = await hire(b, agy.id, { name: "Mai", webSearch: true });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    const e = await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
    const given = await b.send("POST", "/api/missions", { title: "A search", goal: "Look it up.", targetEmployeeId: e.id, whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, { "idempotency-key": "agy-mission-2" });
    assert.equal(given.status, 201, JSON.stringify(given.body));
    const [r] = await eventually(() => h.sql("SELECT state, detail, observed FROM workforce.runs WHERE account_id = $1 AND employee_id = $2", [h.accountId as string, e.id]), (rows) => ["succeeded", "failed", "interrupted", "cancelled"].includes(String(rows[0]?.state)), 15_000);
    assert.equal(r?.state, "succeeded", String(r?.detail));
    assert.deepEqual([(r?.observed as { webSearches: number }).webSearches, (r?.observed as { toolCalls: number }).toolCalls], [1, 2]);
    const run = sandbox.cli.callsOf(program("agy", "-p=")).at(-1) as Call;
    const agent = written.find((c) => c.env.ORBIT_AGY_AGENT_NAME === flag(run.args, "--agent"))?.env.ORBIT_AGY_AGENT ?? "";
    assert.match(agent, /\ntools: \["search_web"\]\n/, "its search named in the attempt's agent");
    assert.match(agent, /\nexcludeDefaultComponents: true\n/, "and nothing else of agy's");
  });

  // An attempt whose agy says `steps` steps without naming them and records each as `recorded`: how its first run ended,
  // and how many hand-ins it made.
  const attemptWith = async (name: string, recorded: string | null, steps = 1): Promise<{ state: unknown; detail: unknown; handoffs: number }> => {
    unnamed = recorded;
    unnamedSteps = steps;
    try {
      const hired = await hire(b, agy.id, { name });
      assert.equal(hired.status, 201, JSON.stringify(hired.body));
      const e = await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
      const given = await b.send("POST", "/api/missions", { title: `Work for ${name}`, goal: "Write the report.", targetEmployeeId: e.id, whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, { "idempotency-key": `agy-unnamed-${name}` });
      assert.equal(given.status, 201, JSON.stringify(given.body));
      const [r] = await eventually(() => h.sql("SELECT id, state, detail FROM workforce.runs WHERE account_id = $1 AND employee_id = $2 ORDER BY attempt_no LIMIT 1", [h.accountId as string, e.id]), (rows) => ["succeeded", "failed", "interrupted", "cancelled"].includes(String(rows[0]?.state)), 15_000);
      const [handed] = await h.sql("SELECT count(*)::int AS n FROM workforce.handoffs WHERE account_id = $1 AND run_id = $2", [h.accountId as string, String(r?.id)]);
      return { state: r?.state, detail: r?.detail, handoffs: Number(handed?.n) };
    } finally {
      unnamed = "list_resources";
      unnamedSteps = 1;
    }
  };

  test("a step agy's stream never names that its record says was a tool of agy's own stops the run, as a named one would -- and what it asked meanwhile never lands", async () => {
    const r = await attemptWith("Khoa", "run_command");
    assert.deepEqual(r, { state: "failed", detail: "The model plane used a tool Orbit Web did not give it (run_command): the run was stopped. (isolation not established)", handoffs: 0 });
  });

  test("a step agy's stream never names, with no record of it to read, stops the run: what could not be judged is never let be", async () => {
    const r = await attemptWith("Lan", null);
    assert.deepEqual(r, { state: "failed", detail: "The model plane used a tool Orbit Web did not give it (a step agy did not name, whose record could not be read): the run was stopped. (isolation not established)", handoffs: 0 });
  });

  test("a run whose stream says more steps without naming them than Orbit Web reads is stopped, each read in its plane bounded", async () => {
    const r = await attemptWith("Vy", "list_resources", 17);
    assert.deepEqual(r, { state: "failed", detail: "The model plane used a tool Orbit Web did not give it (more than 16 steps its stream did not name): the run was stopped. (isolation not established)", handoffs: 0 });
    // Its steps are the only ones said without a name past index 4 (3 to 19): none was read once it was refused.
    assert.deepEqual(written.filter((c) => Number(c.env.ORBIT_AGY_STEP) >= 5).map((c) => c.env.ORBIT_AGY_STEP), []);
  });
});

describe("an Antigravity binary seen offering tools of its own", () => {
  let h: Harness;
  let b: Browser;

  before(async () => {
    h = await startHarness({ env: FAST });
    agyControl(h.fake, ["mcp_orbit_tools_submit_handoff", "run_command", "manage_task"]);
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Agy office" })).status, 200);
  });

  after(async () => {
    await h?.close();
  });

  test("its connection is not offered for employees, and a hire on it is refused with what was seen", async () => {
    const c = (await b.send("POST", "/api/connections", { runtime: "agy", method: "subscription" })).body as RuntimeConnection;
    assert.equal(c.capabilities.toolPlaneSplit, "no");
    assert.notEqual(c.capabilities.webSearch, "yes", "nor its search");
    assert.equal(c.employeeReady.reasonCode, "not_held");
    const hired = await hire(b, c.id);
    assert.equal(hired.status, 422, JSON.stringify(hired.body));
    assert.equal(code(hired), "runtime_cannot_run_employees");
  });
});
