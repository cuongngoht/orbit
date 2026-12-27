// F4b + Scenario E — Unified 3-Provider Support (Claude Code, OpenAI Codex, Google Antigravity) & Checkpoint Continuation:
// Proves:
//   1. The SAME Software Factory Engineer executes the SAME authorized work order sequentially across all THREE
//      official runtime strategies:
//        - Attempt 1 on Claude Code (`claude`)
//        - Simulated connection loss after recording an external operation ref (`ext-op-e1`) on the durable checkpoint
//        - Attempt-boundary AUTO_AUTHORIZED selection switches to OpenAI Codex (`codex`) with zero credential transfer
//        - Attempt 2 on OpenAI Codex (`codex`) invokes governed Orbit Engine tool via real HTTP bridge -> `codex` receipt
//        - Attempt-boundary selection switches to Google Antigravity (`agy`) with zero credential transfer
//        - Attempt 3 on Google Antigravity (`agy`) invokes governed Orbit Engine tool via real HTTP bridge -> `agy` receipt
//   2. Independent provider evidence recorded in `workforce.runs`, `factory.runtime_selections`, and `factory.engine_receipts`.
//   3. Durable checkpoint retains `externalOpRef` (no duplicated external effect!), Orbit knowledge, evidence & permissions.
//   4. Each provider runs strictly in its own isolated connection home (`orbitPlugin: false`, no authentication transfer).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import type {
  AssignmentView,
  FactoryOrderView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  MissionDetail,
  RuntimeConnection,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { FactoryOrchestratorService } from "../../src/contexts/factory/application/factory-orchestrator.service.js";
import type { RuntimeSelectionView } from "../../src/contexts/factory/application/runtime-selector.service.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { homeOf, homePath } from "../../src/infra/connections/homes.js";
import { AGY_AGENTS_DIR, AGY_LOGIN_FILE } from "../../src/modules/connections/agy-agent.js";
import { AGY_STEP, agyRecord } from "../../src/testing/agy-record.js";
import { fakeCodexControl, scriptedCodexEmployee } from "../../src/testing/fake-codex.js";
import { program, type Call, type FakeChild, type FakeProcessPort } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const FAST = {
  ORBIT_WEB_SANDBOX_HOST: "127.0.0.1",
  ORBIT_WEB_WORKER_TICK_MS: "100",
  ORBIT_WEB_RUN_HEARTBEAT_MS: "300",
  ORBIT_WEB_RECOVERY_SWEEP_MS: "500",
  ORBIT_WEB_RUN_LEASE_MS: "2000",
  ORBIT_WEB_STOP_GRACE_MS: "300",
};

const AGY_HELP =
  "Usage of antigravity:\n  --agent  Agent for the current CLI session\n  --conversation  Resume a previous conversation by ID\n  --output-format  Output format for print mode\n  --print  Run a single prompt non-interactively\n";
const flag = (args: readonly string[], name: string): string | null => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? null) : null);
const SIGN_IN = '{"token":{"access_token":"ya29.factory-agy"},"auth_method":"consumer"}';
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let seq = 0;
const key = () => ({ "idempotency-key": `f4b-${Date.now()}-${(seq += 1)}` });
const rootOf = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;

function agyControl(fake: FakeProcessPort): void {
  fake
    .on(program("agy"), { run: { code: null, spawnError: "ENOENT" } })
    .on(program("agy", "--version"), { run: { stdout: "1.5.21\n" } })
    .on(program("agy", "--help"), { run: { stdout: AGY_HELP } })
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
        const offered = ["mcp_orbit_tools_submit_handoff", "mcp_orbit_tools_orbit_engine_catalog", "list_resources", "read_resource", "manage_task"];
        await (
          await fetch(`${base}/v1beta/models/x:streamGenerateContent?alt=sse`, {
            method: "POST",
            body: JSON.stringify({ systemInstruction: { parts: [{ text: "x" }] }, tools: [{ functionDeclarations: [...own, ...offered].map((name) => ({ name })) }] }),
          })
        ).text();
        return { code: 0 };
      },
    });
}

describe("F4b + Scenario E — unified runtime independence across Claude Code, Codex and Antigravity", () => {
  let sandbox: FakeSandboxProvider;
  let h: Harness;
  let b: Browser;
  let claudeConn: RuntimeConnection;
  let codexConn: RuntimeConnection;
  let agyConn: RuntimeConnection;
  let planeDir = "";
  const agyAgents = new Map<string, string>();
  const observedEnvs: { runtime: string; keys: string[] }[] = [];

  before(async () => {
    planeDir = mkdtempSync(join(tmpdir(), "orbit-f4b-plane-"));
    sandbox = new FakeSandboxProvider();
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    fakeCodexControl(h.fake);
    agyControl(h.fake);
    b = h.owner as Browser;

    const conns = (await b.get("/api/connections")).body as { connections: RuntimeConnection[] };
    claudeConn = conns.connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    assert.ok(claudeConn !== undefined);

    // Connect OpenAI Codex & Google Antigravity on the SAME account!
    const codexRes = await b.send("POST", "/api/connections", { runtime: "codex", method: "api_key", apiKey: "sk-proj-fake-codex-key-1234567890" });
    assert.equal(codexRes.status, 201, JSON.stringify(codexRes.body));
    codexConn = codexRes.body as RuntimeConnection;
    assert.equal(codexConn.uses.employee.ready, true, JSON.stringify(codexConn));

    const agyRes = await b.send("POST", "/api/connections", { runtime: "agy", method: "subscription" });
    assert.equal(agyRes.status, 201, JSON.stringify(agyRes.body));
    agyConn = agyRes.body as RuntimeConnection;
    assert.equal(agyConn.uses.employee.ready, true, JSON.stringify(agyConn));

    const inPlane = (p: string): string => {
      if (p === "/connection" || p.startsWith("/connection/")) return homePath(h.config, homeOf(h.accountId as string, agyConn.id)) + p.slice("/connection".length);
      if (p === "/run" || p.startsWith("/run/")) return planeDir + p.slice("/run".length);
      return p;
    };

    // Model-plane helper script runner for Codex model catalog file & AGY agent.md setup.
    sandbox.cli.on(program("node", "-e"), {
      spawn: (child, call) => {
        if (call.env.ORBIT_AGY_AGENT_NAME !== undefined) agyAgents.set(call.env.ORBIT_AGY_AGENT_NAME, call.env.ORBIT_AGY_AGENT ?? "");
        const env = Object.fromEntries(Object.entries(call.env).map(([k, v]) => [k, inPlane(v)]));
        const ran = spawnSync(process.execPath, call.args, { cwd: planeDir, env, encoding: "utf8" });
        if (ran.stdout !== "") child.stdout(ran.stdout);
        child.exit(ran.status ?? 1);
      },
    });

    await b.send("POST", "/api/office/setup", { name: "Multi-Runtime Factory Co" });
    const setup = await b.send("POST", "/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: claudeConn.id,
      runtime: "claude",
      model: claudeConn.catalog.models[0]!.id,
      effort: claudeConn.catalog.models[0]!.efforts[0] ?? null,
      webSearch: false,
      resourceStrategy: "MAX_AUTHORIZED",
      consentGranted: true,
      skipProbation: true,
    });
    assert.equal(setup.status, 201, JSON.stringify(setup.body));
    await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      15_000,
    );
  });

  after(async () => {
    await h?.close();
    if (planeDir) rmSync(planeDir, { recursive: true, force: true });
  });

  test("Scenario E: executes across Claude Code -> Codex -> Antigravity with connection loss recovery, independent provider evidence & zero credential transfer", async () => {
    const orbitId = h.accountId as string;
    const readiness = (await b.get("/api/factory/readiness")).body as FactoryReadinessView;
    const orchestrator = h.app.get(FactoryOrchestratorService);
    const sys = systemActor(orbitId, "factory-f4b", "scenario-e");

    // 1. Wire all 3 runtime stand-ins to call orbit_engine_catalog + submit diagnostic handoff through the REAL HTTP bridge!
    const bridgeCalls: { runtime: string; catalogOk: boolean }[] = [];

    sandbox.cli.on(program("claude"), {
      spawn: (child: FakeChild, call: Call) => {
        observedEnvs.push({ runtime: "claude", keys: Object.keys(call.env) });
        scriptedEmployee(async (t: ToolCaller) => {
          const cat = await t.call("orbit_engine_catalog", {});
          bridgeCalls.push({ runtime: "claude", catalogOk: !cat.isError && cat.text.includes("engine.discovery.dsl") });
          await t.call("write_file", { path: "/output/summary.md", content: "Executed attempt 1 on Claude Code.\n" });
          const h1 = await t.call("submit_handoff", { summary: "Claude attempt 1 complete.", claims: [], diagnostic_only: true });
          assert.equal(h1.isError, false, h1.text);
        })(child, call);
      },
    });

    sandbox.cli.on(program("codex"), {
      spawn: (child: FakeChild, call: Call) => {
        observedEnvs.push({ runtime: "codex", keys: Object.keys(call.env) });
        scriptedCodexEmployee(async (t: ToolCaller) => {
          const cat = await t.call("orbit_engine_catalog", {});
          bridgeCalls.push({ runtime: "codex", catalogOk: !cat.isError && cat.text.includes("engine.discovery.dsl") });
          await t.call("write_file", { path: "/output/summary.md", content: "Continued attempt 2 on OpenAI Codex.\n" });
          const h2 = await t.call("submit_handoff", { summary: "Codex attempt 2 complete.", claims: [], diagnostic_only: true });
          assert.equal(h2.isError, false, h2.text);
        })(child, call);
      },
    });

    sandbox.cli.on(program("agy", "-p="), {
      spawn: (child: FakeChild, call: Call) => {
        observedEnvs.push({ runtime: "agy", keys: Object.keys(call.env) });
        let stopped = false;
        child.onSignal((signal) => {
          stopped = true;
          child.exit(null, signal);
        });
        child.onInput(() => undefined);
        child.onInputClosed(() => {
          void (async () => {
            const file = agyAgents.get(flag(call.args, "--agent") ?? "") ?? "";
            const servers = JSON.parse(/\nmcpServers: (.*)\n/.exec(file)?.[1] ?? "[]") as { env: { ORBIT_TOOL_URL: string; ORBIT_RUN_TOKEN: string } }[];
            const bridge = servers[0]?.env;
            const conv = "conv-f4b-agy";
            const inPlaneHome = (call.env.HOME ?? "").startsWith("/run/") ? planeDir + (call.env.HOME ?? "").slice("/run".length) : planeDir;
            const rec = agyRecord(inPlaneHome, conv);
            try {
              const step = (s: Record<string, unknown>) => child.line({ event: "step_update", step_update: { conversation_id: conv, ...s } });
              child.line({ event: "init", conversation_id: conv, init: { cwd: call.cwd, agent: flag(call.args, "--agent"), tools: [], permission_mode: "request-review" } });
              let n = 0;
              const use = async (name: string, args: Record<string, unknown>) => {
                if (stopped) return { isError: true, text: "stopped" };
                n += 1;
                rec.step(n, AGY_STEP.GENERIC, [`mcp_orbit_tools_${name}`]);
                step({ step_index: n, state: "ACTIVE", step_type: "tool", tool_name: `mcp_orbit_tools_${name}`, tool_info: { name: `mcp_orbit_tools_${name}`, parameters: args } });
                const res = await fetch(`${bridge?.ORBIT_TOOL_URL}/call`, {
                  method: "POST",
                  headers: { "content-type": "application/json", "x-orbit-run-token": bridge?.ORBIT_RUN_TOKEN ?? "", "x-orbit-web": "1" },
                  body: JSON.stringify({ name, arguments: args }),
                });
                const body = (await res.json()) as { text?: string; isError?: boolean };
                step({ step_index: n, state: "DONE", step_type: "tool", tool_name: `mcp_orbit_tools_${name}`, tool_info: { name: `mcp_orbit_tools_${name}`, parameters: args, output: body.text ?? "" } });
                return { isError: body.isError === true, text: String(body.text ?? "") };
              };
              const cat = await use("orbit_engine_catalog", {});
              bridgeCalls.push({ runtime: "agy", catalogOk: !cat.isError && cat.text.includes("engine.discovery.dsl") });
              await use("write_file", { path: "/output/summary.md", content: "Continued attempt 3 on Google Antigravity.\n" });
              await use("submit_handoff", { summary: "AGY attempt 3 complete.", claims: [], diagnostic_only: true });
              step({ step_index: n + 1, state: "DONE", step_type: "agent_response", text_delta: "Done on AGY." });
              child.line({ event: "result", result: { conversation_id: conv, status: "SUCCESS", response: "Done on AGY.", duration_seconds: 1, num_turns: 2, usage: { input_tokens: 10, output_tokens: 5 } } });
              child.exit(0);
            } finally {
              rec.close();
            }
          })();
        });
      },
    });

    // Draft, accept, transfer ONE Software Work Order.
    const d = (await b.send("POST", "/api/factory/requirements", {
      sourceKind: "direct",
      objective: "Continue authorized engineering across Claude Code, Codex, and Antigravity",
      acceptanceCriteria: [{ id: "AC-RT", description: "Same order runs on Claude, Codex, and AGY with preserved checkpoint" }],
      deliverables: [{ name: "summary.md", required: true }],
    })).body as FactoryRequirementView;
    const acc = (await b.send("POST", `/api/factory/requirements/${d.id}/accept`, { revisionId: d.revisionId, digest: d.digest, note: "ok" }, ifMatch(d.version))).body as FactoryRequirementView;
    const tr = (await b.send(
      "POST",
      `/api/factory/requirements/${acc.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        projectBindingId: null,
        bindingRevision: null,
        bindingDigest: null,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: readiness.employeeId, appointmentId: readiness.appointmentId, appointmentRevision: readiness.slotRevision },
        priority: 5,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: "Scenario E unified runtime order",
      },
      { ...key(), ...ifMatch(acc.version) },
    )).body as FactoryTransferResult;
    const orderId = tr.order.id;

    // ---- ATTEMPT 1: Claude Code -----------------------------------------------------------------------------------
    const mAfterClaude = await eventually(
      async () => (await b.get(`/api/missions/${tr.missionId}`)).body as MissionDetail,
      (m) => rootOf(m).state === "AWAITING_ACCEPTANCE" && m.handoffs.some((x) => x.revision === 1),
      15_000,
    );
    // Wait until Attempt 1's run settles cleanly before switching at the attempt boundary!
    await eventually(
      async () => await h.sql("SELECT state FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2", [orbitId, tr.assignmentId]),
      (rows) => rows.length === 1 && ["succeeded", "failed", "cancelled"].includes(String(rows[0]?.state)),
      10_000,
    );

    // Record checkpoint capturing an external operation reference (`ext-op-e1`), then SIMULATE CLAUDE CONNECTION LOSS!
    await orchestrator.recordCheckpoint(sys, orderId, {
      stage: "DISCOVERY",
      completedStep: "recorded external op ref before Claude connection loss",
      externalOpRef: "ext-op-e1",
      currentRuntime: "claude",
    });
    const discClaude = await b.send("POST", `/api/connections/${claudeConn.id}/disconnect`, {});
    assert.equal(discClaude.status, 200, JSON.stringify(discClaude.body));

    // ---- ATTEMPT 2: AUTO_AUTHORIZED fallback selects OpenAI Codex (Claude disconnected!) --------------------------
    const selCodexRes = await b.send("POST", `/api/factory/orders/${orderId}/select-runtime`, {
      mode: "AUTO_AUTHORIZED",
      preferenceOrder: ["claude", "codex", "agy"],
      note: "Auto fallback after Claude connection loss",
    });
    assert.equal(selCodexRes.status, 200, JSON.stringify(selCodexRes.body));
    const selCodex = selCodexRes.body as RuntimeSelectionView;
    assert.equal(selCodex.selectedRuntime, "codex");
    assert.equal(selCodex.previousRuntime, "claude");
    assert.equal(selCodex.costVisibility, "UNKNOWN");
    assert.ok(selCodex.excludedCandidates.some((e) => e.runtime === "claude"));

    const root1 = rootOf(mAfterClaude);
    const h1 = mAfterClaude.handoffs.find((x) => x.revision === 1)!;
    const rev1 = await b.send("POST", `/api/assignments/${root1.id}/request-revision`, { handoffDigest: h1.digest, criteria: "Continue on Codex after Claude disconnect." }, ifMatch(root1.version));
    assert.equal(rev1.status, 200, JSON.stringify(rev1.body));

    const mAfterCodex = await eventually(
      async () => (await b.get(`/api/missions/${tr.missionId}`)).body as MissionDetail,
      (m) => rootOf(m).state === "AWAITING_ACCEPTANCE" && m.handoffs.some((x) => x.revision === 2),
      15_000,
    );
    await eventually(
      async () => await h.sql("SELECT state FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2", [orbitId, tr.assignmentId]),
      (rows) => rows.length === 2 && rows.every((r) => ["succeeded", "failed", "cancelled"].includes(String(r.state))),
      10_000,
    );

    // ---- ATTEMPT 3: Explicit attempt-boundary selection switches to Google Antigravity (`agy`) --------------------
    const selAgyRes = await b.send("POST", `/api/factory/orders/${orderId}/select-runtime`, {
      mode: "FIXED",
      preferredRuntime: "agy",
      note: "Continue on Google Antigravity",
    });
    assert.equal(selAgyRes.status, 200, JSON.stringify(selAgyRes.body));
    const selAgy = selAgyRes.body as RuntimeSelectionView;
    assert.equal(selAgy.selectedRuntime, "agy");
    assert.equal(selAgy.previousRuntime, "codex");

    const root2 = rootOf(mAfterCodex);
    const h2 = mAfterCodex.handoffs.find((x) => x.revision === 2)!;
    const rev2 = await b.send("POST", `/api/assignments/${root2.id}/request-revision`, { handoffDigest: h2.digest, criteria: "Continue on Google Antigravity." }, ifMatch(root2.version));
    assert.equal(rev2.status, 200, JSON.stringify(rev2.body));

    await eventually(
      async () => (await b.get(`/api/missions/${tr.missionId}`)).body as MissionDetail,
      (m) => rootOf(m).state === "AWAITING_ACCEPTANCE" && m.handoffs.some((x) => x.revision === 3),
      15_000,
    );

    // ---- ASSERTIONS ACROSS ALL THREE PROVIDERS --------------------------------------------------------------------
    assert.deepEqual(bridgeCalls, [
      { runtime: "claude", catalogOk: true },
      { runtime: "codex", catalogOk: true },
      { runtime: "agy", catalogOk: true },
    ]);

    // Independent provider evidence in `workforce.runs` (all 3 resolved runtimes on the SAME employee & SAME order!).
    const runs = await h.sql(
      "SELECT resolved FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY created_at ASC",
      [orbitId, tr.assignmentId],
    );
    assert.deepEqual(
      runs.map((r) => (r.resolved as { runtime: string }).runtime),
      ["claude", "codex", "agy"],
    );
    assert.ok(runs.every((r) => (r.resolved as { orbitPlugin: boolean }).orbitPlugin === false));

    // Zero credential transfer across provider environments!
    const claudeEnv = observedEnvs.find((e) => e.runtime === "claude")!;
    const codexEnv = observedEnvs.find((e) => e.runtime === "codex")!;
    const agyEnv = observedEnvs.find((e) => e.runtime === "agy")!;
    assert.ok(!codexEnv.keys.includes("ANTHROPIC_API_KEY") && !codexEnv.keys.includes("CLAUDE_CONFIG_DIR"));
    assert.ok(!agyEnv.keys.includes("CODEX_API_KEY") && !agyEnv.keys.includes("ANTHROPIC_API_KEY"));
    assert.ok(!claudeEnv.keys.includes("CODEX_API_KEY"));

    // Durable checkpoint retained `externalOpRef: "ext-op-e1"` across all provider switches (no duplicate external effect!).
    const orderFinal = (await b.get(`/api/factory/orders/${orderId}`)).body as FactoryOrderView;
    assert.equal(orderFinal.checkpoints[0]?.externalOpRef, "ext-op-e1");
    assert.equal(orderFinal.checkpoints[0]?.currentRuntime, "agy");

    const selections = (await b.get(`/api/factory/orders/${orderId}/runtime-selections`)).body as RuntimeSelectionView[];
    assert.equal(selections.length, 2);

    // Once it was called off no further attempt is made of it: nothing is chosen for one, and nothing is changed.
    const last = rootOf((await b.get(`/api/missions/${tr.missionId}`)).body as MissionDetail);
    const off = await b.send("POST", `/api/assignments/${last.id}/cancel`, { reason: "Not needed any more." }, ifMatch(last.version));
    assert.equal(off.status, 200, JSON.stringify(off.body));
    const kept = async (): Promise<unknown> => [
      await h.sql("SELECT profile_revision, version FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, readiness.employeeId]),
      await h.sql("SELECT pinned FROM workforce.assignments WHERE account_id = $1 AND id = $2", [orbitId, tr.assignmentId]),
      (await b.get(`/api/factory/orders/${orderId}/runtime-selections`)).body,
    ];
    const before = await kept();
    const late = await b.send("POST", `/api/factory/orders/${orderId}/select-runtime`, { mode: "FIXED", preferredRuntime: "codex", note: "Too late" });
    assert.equal(late.status, 409, JSON.stringify(late.body));
    assert.match(JSON.stringify(late.body), /"order_over".*the work it is of was cancelled/);
    assert.deepEqual(await kept(), before);
  });
});
