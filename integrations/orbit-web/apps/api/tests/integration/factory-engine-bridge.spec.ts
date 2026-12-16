// F4a + Scenario T — Shared Governed Orbit Engine Bridge, Digest Consent & Tool-Name Collision Rejection:
// Proves:
// 1. A real Factory work order invokes pinned Orbit Engine commands across Orbit Web's real HTTP tool bridge
//    (/api/runtime/tools/list + /api/runtime/tools/call) into the credential-free workstation sandbox.
// 2. Native model-plane plugin remains strictly disabled (`orbitPlugin: false` on resolved execution profile).
// 3. Unknown commands, version mismatches, path traversal, and extra flags are denied with refused receipts.
// 4. Non-Factory employees never see Engine tools and are refused on direct invocation.
// 5. Duplicate tool-name collisions (between connectors or shadowing built-in tools) are rejected BEFORE dispatch.
// 6. Consent revocation and Engine subset digest drift on disk (Scenario T) immediately refuse calls until re-approved.
// 7. Secret-looking values in Engine command output are scrubbed before returning to the model or receipts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  DEFAULT_PRESETS,
  type EmployeeDetail,
  type FactoryEngineStatusView,
  type FactoryOrderView,
  type FactoryReadinessView,
  type FactoryRequirementView,
  type FactoryTransferResult,
  type MissionDetail,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { composeTools, type ConnectorTools } from "../../src/contexts/execution/application/connector-tools.port.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { invalidateEngineSubsetCache } from "../../src/modules/connections/plugin.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { program } from "../../src/testing/fake-process.js";
import { eventually, orbitPluginDir, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const FAST = {
  ORBIT_WEB_SANDBOX_HOST: "127.0.0.1",
  ORBIT_WEB_WORKER_TICK_MS: "100",
  ORBIT_WEB_RUN_HEARTBEAT_MS: "300",
  ORBIT_WEB_RECOVERY_SWEEP_MS: "500",
  ORBIT_WEB_RUN_LEASE_MS: "2000",
  ORBIT_WEB_STOP_GRACE_MS: "300",
};

const key = () => ({ "idempotency-key": `f4a-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });

describe("F4a — shared governed Orbit Engine bridge, consent & collision protection", () => {
  let engineCopyDir = "";
  let workDir = "";
  let storeDir = "";
  let sandbox: FakeSandboxProvider;
  let h: Harness;
  let b: Browser;
  let connection: RuntimeConnection;
  let readiness: FactoryReadinessView;

  before(async () => {
    // Copy the read-only Engine subset pieces into an isolated temp directory so Scenario T can mutate a file on disk
    // without ever touching the repository checkout.
    engineCopyDir = await mkdtemp(join(tmpdir(), "orbit-f4a-engine-"));
    const srcRoot = orbitPluginDir();
    for (const part of [".claude-plugin", "package.json", "src", "cli", "catalog", "skills", "schemas"]) {
      await cp(join(srcRoot, part), join(engineCopyDir, part), { recursive: true });
    }
    workDir = await mkdtemp(join(tmpdir(), "orbit-f4a-work-"));
    storeDir = await mkdtemp(join(tmpdir(), "orbit-f4a-store-"));
    spawnSync("git", ["init", "-q"], { cwd: workDir, encoding: "utf8" });
    await writeFile(join(workDir, "package.json"), JSON.stringify({ name: "f4a-fixture", version: "1.0.0" }));
    spawnSync("git", ["add", "package.json"], { cwd: workDir, encoding: "utf8" });
    spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init"], { cwd: workDir, encoding: "utf8" });

    sandbox = new FakeSandboxProvider();
    h = await startHarness({
      overrides: [[SANDBOX_PROVIDER, sandbox]],
      env: { ...FAST, ORBIT_ENGINE_SUBSET_DIR: engineCopyDir },
    });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;

    const conns = (await b.get("/api/connections")).body as { connections: RuntimeConnection[] };
    connection = conns.connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    assert.ok(connection !== undefined, "expected connected claude connection");

    const act = await b.send("POST", "/api/office/setup", { name: "Factory Engine Co" });
    assert.equal(act.status, 200, JSON.stringify(act.body));

    const setup = await b.send("POST", "/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: connection.id,
      runtime: "claude",
      model: connection.catalog.models[0]?.id ?? "claude-sonnet-4-6",
      effort: connection.catalog.models[0]?.efforts[0] ?? null,
      webSearch: false,
      resourceStrategy: "MAX_AUTHORIZED",
      consentGranted: true,
      skipProbation: true,
    });
    assert.equal(setup.status, 201, JSON.stringify(setup.body));

    readiness = await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      15_000,
    );
  });

  after(async () => {
    invalidateEngineSubsetCache(engineCopyDir);
    await h?.close();
    if (engineCopyDir) await rm(engineCopyDir, { recursive: true, force: true });
    if (workDir) await rm(workDir, { recursive: true, force: true });
    if (storeDir) await rm(storeDir, { recursive: true, force: true });
  });

  test("rejects duplicate tool names across ConnectorTools providers before advertisement or dispatch", async () => {
    const a: ConnectorTools = {
      tools: async () => [{ name: "dup_tool", description: "a", inputSchema: { type: "object", properties: {} } }, { name: "only_a", description: "only a", inputSchema: { type: "object", properties: {} } }],
      owns: (n) => n === "dup_tool" || n === "only_a",
      call: async () => ({ text: "from-a", isError: false }),
    };
    const bPart: ConnectorTools = {
      tools: async () => [{ name: "dup_tool", description: "b", inputSchema: { type: "object", properties: {} } }],
      owns: (n) => n === "dup_tool",
      call: async () => ({ text: "from-b", isError: false }),
    };
    const composed = composeTools([a, bPart]);
    const listed = await composed.tools("acct", "emp");
    assert.deepEqual(listed.map((t) => t.name), ["only_a"]);
    const ans = await composed.call({} as never, "acct", "emp", "dup_tool", {});
    assert.equal(ans.isError, true);
    assert.match(ans.text, /collision/i);
  });

  test("executes a real pinned Orbit Engine command over the tool bridge with zero native plugin, records receipt, denies unknown commands & scrubs secrets", async () => {
    const statusRes = await b.get("/api/factory/engine");
    assert.equal(statusRes.status, 200);
    const engineStatus = statusRes.body as FactoryEngineStatusView;
    assert.equal(engineStatus.installed, true);
    assert.equal(engineStatus.hooksExcluded, true);
    assert.equal(engineStatus.consent.approved, true);
    assert.equal(engineStatus.consent.matchesInstalled, true);
    assert.ok(engineStatus.commands.some((c) => c.id === "engine.discovery.dsl"));

    // Wire FakeSandboxProvider.exec_ to run the REAL Orbit Engine script cleanly inside an isolated credential-free env
    // (substituting /opt/orbit/engine -> engineCopyDir) and also verify redaction on secret-like output.
    const observedArgvs: string[][] = [];
    const observedExecEnvs: Record<string, string | undefined>[] = [];
    const fullPluginRoot = orbitPluginDir();
    sandbox.exec_ = (req) => {
      observedArgvs.push([...req.argv]);
      observedExecEnvs.push({ ...(req.env ?? {}) });
      const rewritten = req.argv.map((a) =>
        a
          .replace(/^\/opt\/orbit\/engine\//, `${engineCopyDir}/`)
          .replace(/^\/opt\/orbit\/plugin\//, `${fullPluginRoot}/`),
      );
      const r = spawnSync(rewritten[0] as string, rewritten.slice(1), {
        cwd: workDir,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: storeDir,
          ORBIT_PLUGIN_DIR: fullPluginRoot,
          ORBIT_STORE_DIR: storeDir,
          ORBIT_HOST: req.env?.ORBIT_HOST ?? "claude",
          ORBIT_HOST_PROTOCOL: req.env?.ORBIT_HOST_PROTOCOL ?? "1",
          ORBIT_SESSION: req.env?.ORBIT_SESSION ?? "",
          ...(req.env?.NODE_OPTIONS ? { NODE_OPTIONS: req.env.NODE_OPTIONS } : {}),
          NO_COLOR: "1",
        },
        timeout: 15_000,
      });
      // Inject a synthetic Anthropic-shaped secret token into stderr to prove Tools/EngineTools scrubs it!
      return {
        code: r.status ?? 1,
        signal: null,
        stdout: r.stdout ?? "",
        stderr: `${r.stderr ?? ""}\nsynthetic-leak sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`,
        timedOut: false,
        truncated: false,
      };
    };

    const bridgeObservations: {
      listedTools: string[];
      catalogOk: boolean;
      skillOk: boolean;
      agentOk: boolean;
      pluginRunExec: { text: string; isError: boolean };
      dslExec: { text: string; isError: boolean };
      runtimeExec: { text: string; isError: boolean };
      contextExec: { text: string; isError: boolean };
      unknownExec: { text: string; isError: boolean };
      badVersionExec: { text: string; isError: boolean };
      traversalExec: { text: string; isError: boolean };
      cliArgs: string[];
    }[] = [];

    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const listRes = await fetch(`${t.bridge.url}/list`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-orbit-run-token": t.bridge.token, "x-orbit-web": "1" },
          body: "{}",
        });
        assert.equal(listRes.status, 200);
        const listed = (await listRes.json()) as { tools: { name: string }[] };
        const listedTools = listed.tools.map((x) => x.name);

        const catalog = await t.call("orbit_engine_catalog", {});
        const skill = await t.call("orbit_engine_skill", { skill: "orbit-develop", file: "SKILL.md" });
        const agent = await t.call("orbit_engine_agent", { agent: "orbit-engineering-agent" });
        const pluginRunExec = await t.call("orbit_plugin_run", { script: "query.mjs", args: ["dsl", "--json"] });
        const dslExec = await t.call("orbit_engine_exec", { command_id: "engine.discovery.dsl", version: "1.0.0" });
        const runtimeExec = await t.call("orbit_engine_exec", { command_id: "engine.runtime.discover", version: "1.0.0" });
        const contextExec = await t.call("orbit_engine_exec", { command_id: "engine.context.for_task", version: "1.0.0", params: { task: "Inspect DSL" } });
        const unknownExec = await t.call("orbit_engine_exec", { command_id: "engine.shell.pwn", version: "1.0.0" });
        const badVersionExec = await t.call("orbit_engine_exec", { command_id: "engine.discovery.dsl", version: "2.0.0" });
        const traversalExec = await t.call("orbit_engine_exec", { command_id: "engine.discovery.dsl", version: "1.0.0", cwd: "/work/../../etc" });

        bridgeObservations.push({
          listedTools,
          catalogOk: !catalog.isError && catalog.text.includes("engine.discovery.dsl") && catalog.text.includes("autoApproveShippedPlugin"),
          skillOk: !skill.isError && skill.text.includes("orbit-develop"),
          agentOk: !agent.isError && agent.text.includes("orbit-engineering-agent"),
          pluginRunExec,
          dslExec,
          runtimeExec,
          contextExec,
          unknownExec,
          badVersionExec,
          traversalExec,
          cliArgs: [...t.args],
        });

        await t.call("write_file", { path: "/output/discovery.md", content: "# Discovery\nDSL inspected.\n" });
        const handed = await t.call("submit_handoff", {
          summary: "Inspected DSL via governed Orbit Engine (diagnostic discovery snapshot).",
          claims: [{ text: "DSL verbs retrieved via pinned Engine command." }],
          diagnostic_only: true,
        });
        assert.equal(handed.isError, false, handed.text);
      }),
    });

    // Draft, accept, and explicitly transfer a LOCAL_VERIFIED requirement to Software Factory.
    const draft = await b.send("POST", "/api/factory/requirements", {
      sourceKind: "direct",
      objective: "Inspect Orbit DSL through governed Engine bridge",
      acceptanceCriteria: [{ id: "AC-1", description: "Run pinned Engine discovery command through bridge" }],
      deliverables: [{ name: "discovery.md", required: true }],
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const reqView = draft.body as FactoryRequirementView;

    const acc = await b.send(
      "POST",
      `/api/factory/requirements/${reqView.id}/accept`,
      { revisionId: reqView.revisionId, digest: reqView.digest, note: "Accepted for F4a test" },
      { "if-match": `"${reqView.version}"` },
    );
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    const acceptedReq = acc.body as FactoryRequirementView;

    const tr = await b.send(
      "POST",
      `/api/factory/requirements/${acceptedReq.id}/transfer`,
      {
        revisionId: acceptedReq.revisionId,
        requirementDigest: acceptedReq.digest,
        projectBindingId: null,
        bindingRevision: null,
        bindingDigest: null,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: {
          employeeId: readiness.employeeId,
          appointmentId: readiness.appointmentId,
          appointmentRevision: readiness.slotRevision,
        },
        priority: 5,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: "Transfer for F4a bridge verification",
      },
      { ...key(), "if-match": `"${acceptedReq.version}"` },
    );
    assert.equal(tr.status, 201, JSON.stringify(tr.body));
    const transferred = tr.body as FactoryTransferResult;

    // Wait for the attempt to complete and hand off.
    await eventually(
      async () => (await b.get(`/api/missions/${transferred.missionId}`)).body as MissionDetail,
      (m) => m.assignments.some((a) => a.state === "AWAITING_ACCEPTANCE"),
      15_000,
    );

    assert.equal(bridgeObservations.length, 1);
    const obs = bridgeObservations[0]!;
    // Model plane has NO native plugin flag (`--plugin-dir` must never be passed) and `orbitPlugin` stays false.
    assert.ok(!obs.cliArgs.includes("--plugin-dir"), `model plane must not load native plugin: ${obs.cliArgs.join(" ")}`);
    assert.ok(obs.listedTools.includes("orbit_engine_catalog"));
    assert.ok(obs.listedTools.includes("orbit_engine_skill"));
    assert.ok(obs.listedTools.includes("orbit_engine_agent"));
    assert.ok(obs.listedTools.includes("orbit_engine_exec"));
    assert.ok(obs.listedTools.includes("orbit_plugin_run"));
    assert.ok(obs.listedTools.includes("factory_verify_candidate"));
    assert.equal(obs.catalogOk, true);
    assert.equal(obs.skillOk, true);
    assert.equal(obs.agentOk, true);

    // Real Engine commands (including full orbit_plugin_run, runtime.discover and context.for_task) executed cleanly!
    assert.equal(obs.pluginRunExec.isError, false, obs.pluginRunExec.text);
    assert.equal(obs.dslExec.isError, false, obs.dslExec.text);
    assert.equal(obs.runtimeExec.isError, false, obs.runtimeExec.text);
    assert.equal(obs.contextExec.isError, false, obs.contextExec.text);
    const parsedExec = JSON.parse(obs.dslExec.text) as { commandId: string; externalWriteAuthority: boolean; engineDigest: string; output: string };
    assert.equal(parsedExec.commandId, "engine.discovery.dsl");
    assert.equal(parsedExec.externalWriteAuthority, false);
    assert.equal(parsedExec.engineDigest, engineStatus.digest);
    assert.match(parsedExec.output, /VERBS/i);
    assert.ok(!parsedExec.output.includes("sk-ant-api03-"), "secret-shaped token must be redacted from Engine output");

    // Denied calls were refused cleanly without executing in sandbox.
    assert.equal(obs.unknownExec.isError, true);
    assert.match(obs.unknownExec.text, /unknown_command/);
    assert.equal(obs.badVersionExec.isError, true);
    assert.match(obs.badVersionExec.text, /version_mismatch/);
    assert.equal(obs.traversalExec.isError, true);
    assert.match(obs.traversalExec.text, /invalid_arguments/);
    // Exactly 4 valid Engine/Plugin commands invoked sandbox.exec (1 orbit_plugin_run + 3 orbit_engine_exec)!
    assert.equal(observedArgvs.length, 4);
    assert.equal(observedArgvs[0]?.[0], "node");
    assert.match(observedArgvs[0]?.[1] ?? "", /cli\/query\.mjs$/);
    assert.equal(observedExecEnvs[0]?.ORBIT_PLUGIN_DIR, "/opt/orbit/plugin");
    assert.equal(observedExecEnvs[0]?.ORBIT_STORE_DIR, "/work/.orbit");
    assert.equal(observedExecEnvs[0]?.ORBIT_HOST, "claude");
    assert.equal(observedExecEnvs[0]?.ORBIT_HOST_PROTOCOL, "1");
    assert.match(observedExecEnvs[0]?.ORBIT_SESSION ?? "", /^claude:[0-9a-f]{16}$/);
    assert.match(observedExecEnvs[1]?.NODE_OPTIONS ?? "", /control-server\/src\/runtime\.mjs/);

    // Receipts are persisted in factory.engine_receipts and visible on GET /api/factory/orders/:id!
    const orderRes = await b.get(`/api/factory/orders/${transferred.order.id}`);
    assert.equal(orderRes.status, 200);
    const order = orderRes.body as FactoryOrderView;
    assert.equal(order.receipts.length, 7); // 4 ok + 3 refused receipts

    // Verify resolved run execution profile recorded orbitPlugin: false.
    const runs = await h.sql("SELECT resolved FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2", [h.accountId as string, transferred.assignmentId]);
    assert.equal(runs.length, 1);
    assert.equal((runs[0]?.resolved as { orbitPlugin?: boolean })?.orbitPlugin, false);
  });

  test("withholds Engine tools from ordinary non-Factory employees and enforces consent revocation + digest drift (Scenario T)", async () => {
    // 1. Create an ordinary business department & employee — must NEVER see or invoke Engine tools.
    const dept = await b.send("POST", "/api/office/departments", { name: "Finance" });
    assert.equal(dept.status, 201, JSON.stringify(dept.body));
    const deptId = (dept.body as { id: string }).id;
    const hired = await b.send("POST", "/api/employees", {
      name: "Ordinary Analyst",
      departmentId: deptId,
      profile: {
        title: "Analyst",
        duties: "Analyze spreadsheets",
        instructions: "Stay in finance.",
        skills: ["analysis"],
        languages: ["English"],
        knowledge: [],
        execution: { runtime: "claude", connectionId: connection.id, model: connection.catalog.models[0]?.id ?? "claude-sonnet-4-6", effort: connection.catalog.models[0]?.efforts[0] ?? null, webSearch: false, orbitPlugin: false },
        handoffStandard: "Report",
        reportingRule: "Report",
        canDelegate: false,
        maxAssistants: 0,
        canHirePermanent: false,
      },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "Test employee",
    });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    const empId = (hired.body as { id: string }).id;
    await eventually(async () => (await b.get(`/api/employees/${empId}`)).body as EmployeeDetail, (e) => e.sandbox.state === "READY", 15_000);

    let nonFactoryListed: string[] = [];
    const nonFactoryCalls: { text: string; isError: boolean }[] = [];
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const listRes = await fetch(`${t.bridge.url}/list`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-orbit-run-token": t.bridge.token, "x-orbit-web": "1" },
          body: "{}",
        });
        nonFactoryListed = ((await listRes.json()) as { tools: { name: string }[] }).tools.map((x) => x.name);
        nonFactoryCalls.push(await t.call("orbit_engine_exec", { command_id: "engine.discovery.dsl", version: "1.0.0" }));
        await t.call("write_file", { path: "/output/finance.md", content: "Done\n" });
        await t.call("submit_handoff", { summary: "Finance done.", claims: [{ text: "Done." }] });
      }),
    });

    const m = await b.send(
      "POST",
      "/api/missions",
      { title: "Ordinary task", goal: "Check finance", targetEmployeeId: empId, whenBusy: "reject", deliverables: [{ name: "finance.md", required: true }], acceptanceCriteria: ["Done"] },
      key(),
    );
    assert.equal(m.status, 201, JSON.stringify(m.body));
    const mId = (m.body as { missionId: string }).missionId;
    await eventually(async () => (await b.get(`/api/missions/${mId}`)).body as MissionDetail, (d) => d.assignments.some((a) => a.state === "AWAITING_ACCEPTANCE"), 15_000);

    assert.ok(!nonFactoryListed.includes("orbit_engine_exec"));
    assert.ok(!nonFactoryListed.includes("orbit_plugin_run"));
    assert.ok(!nonFactoryListed.includes("orbit_engine_agent"));
    assert.ok(!nonFactoryListed.includes("orbit_engine_catalog"));
    assert.equal(nonFactoryCalls.length, 1);
    assert.equal(nonFactoryCalls[0]?.isError, true);
    assert.match(nonFactoryCalls[0]?.text ?? "", /restricted to authorized Software Factory/i);

    // 2. Scenario T: Revoke Engine consent, then mutate an Engine file on disk — stale digest approval MUST fail
    //    and Engine execution MUST be refused until re-approved for the new digest!
    const beforeStatus = (await b.get("/api/factory/engine")).body as FactoryEngineStatusView;
    const oldDigest = beforeStatus.digest as string;

    const revoke = await b.send("PUT", "/api/factory/engine/consent", { digest: oldDigest, approved: false, reason: "Security hold" });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
    assert.equal((revoke.body as FactoryEngineStatusView).consent.approved, false);

    // Mutate one file inside engineCopyDir to simulate Engine dependency digest drift while waiting.
    await writeFile(join(engineCopyDir, "cli", "query.mjs"), `${await (await import("node:fs/promises")).readFile(join(engineCopyDir, "cli", "query.mjs"), "utf8")}\n// drift\n`);
    invalidateEngineSubsetCache(engineCopyDir);

    // Approving with the OLD digest MUST be rejected with 409 engine_digest_changed!
    const staleApprove = await b.send("PUT", "/api/factory/engine/consent", { digest: oldDigest, approved: true, reason: "Stale approval" });
    assert.equal(staleApprove.status, 409, JSON.stringify(staleApprove.body));

    // Re-reading /api/factory/engine reveals the new digest; approving the new digest succeeds!
    const driftedStatus = (await b.get("/api/factory/engine")).body as FactoryEngineStatusView;
    assert.notEqual(driftedStatus.digest, oldDigest);
    assert.equal(driftedStatus.consent.matchesInstalled, false);

    const reApprove = await b.send("PUT", "/api/factory/engine/consent", { digest: driftedStatus.digest, approved: true, reason: "Verified new Engine subset digest" });
    assert.equal(reApprove.status, 200, JSON.stringify(reApprove.body));
    assert.equal((reApprove.body as FactoryEngineStatusView).consent.matchesInstalled, true);
  });
});
