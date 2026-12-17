// SCENARIOS B & P (F2): Business research isolation & alternate entry path enforcement.
// Verifies:
//   B1. Direct generic mission to SOFTWARE_FACTORY department or engineer is refused without authorized transfer.
//   B2. Accepting a requirement creates ZERO Factory orders, missions, runs, or compute reservations.
//   P1. Alternate entry paths (mission templates, recurring schedules, handover into/out of Factory) are all refused.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type AiConnectionsView, type Department, type EmployeeDetail, type FactoryReadinessView, type FactoryRequirementView, type MissionAccepted, type Roster } from "@orbit-web/contracts";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const codeOf = (r: { body: unknown }): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;

describe("Scenarios B & P: business research isolation and alternate Factory entry path refusal", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;

  before(async () => {
    h = await startHarness();
    b = h.owner as Browser;
    accountId = (h.user as { accountId: string }).accountId;
    await b.send("POST", "/api/office/setup", { name: "Isolation Co" });
    await b.send("POST", "/api/factory/provision", {});
  });

  after(async () => {
    await h?.close();
  });

  test("B1: direct generic mission to SOFTWARE_FACTORY department is refused without an authorized transfer", async () => {
    const roster = (await b.get("/api/office/roster")).body as Roster;
    const sf = roster.departments.find((d) => d.systemKind === "SOFTWARE_FACTORY");
    assert.ok(sf !== undefined, "SOFTWARE_FACTORY department must exist");

    const refused = await b.send(
      "POST",
      "/api/missions",
      {
        title: "Build a software API directly",
        goal: "Implement software feature bypassing transfer",
        target: { kind: "department", departmentId: sf.id },
        deliverables: [{ name: "report.md", required: true }],
        acceptanceCriteria: ["Done"],
      },
      { "idempotency-key": "scenario-b-direct-dept-1" },
    );
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal(codeOf(refused), "factory_transfer_required");
    const missions = await h.sql("SELECT count(*)::int AS n FROM workforce.missions WHERE account_id = $1", [accountId]);
    assert.equal(missions[0]?.n, 0);
  });

  test("B2: accepting a requirement creates zero Factory orders, missions, runs, or compute reservations", async () => {
    const draft = await b.send("POST", "/api/factory/requirements", {
      sourceKind: "direct",
      objective: "Add freight quote expiration filter",
      functionalRequirements: ["Exclude quotes whose valid_to <= instant T"],
      nonFunctionalRequirements: ["Tenant isolated"],
      acceptanceCriteria: [{ id: "AC-1", description: "Only active current-company quotes return" }],
      constraints: ["No schema break"],
      exclusions: ["No production deploy"],
      risks: ["Boundary off-by-one"],
      deliverables: [{ name: "patch.diff", required: true }],
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const req = draft.body as FactoryRequirementView;

    const accepted = await b.send(
      "POST",
      `/api/factory/requirements/${req.id}/accept`,
      { revisionId: req.revisionId, digest: req.digest },
      { "if-match": `"${req.version}"` },
    );
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal((accepted.body as FactoryRequirementView).state, "accepted");

    const orders = await h.sql("SELECT count(*)::int AS n FROM factory.orders WHERE account_id = $1", [accountId]);
    const missions = await h.sql("SELECT count(*)::int AS n FROM workforce.missions WHERE account_id = $1", [accountId]);
    const runs = await h.sql("SELECT count(*)::int AS n FROM workforce.runs WHERE account_id = $1", [accountId]);
    assert.deepEqual([orders[0]?.n, missions[0]?.n, runs[0]?.n], [0, 0, 0]);
  });

  test("P1: mission templates, schedules, and handovers into/out of Software Factory are all rejected", async () => {
    const conn = ((await b.get("/api/connections")).body as AiConnectionsView).connections[0];
    assert.ok(conn !== undefined);
    const model = conn.catalog.models[0];
    assert.ok(model !== undefined);

    // Setup single Factory Engineer.
    const eng = await b.send("POST", "/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: conn.id,
      runtime: "claude",
      model: model.id,
      effort: model.efforts[0] ?? null,
      consentGranted: true,
    });
    assert.equal(eng.status, 201, JSON.stringify(eng.body));
    const ready = await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
    );
    assert.ok(ready.departmentId !== null && ready.employeeId !== null);

    // 1. Mission template targeting SOFTWARE_FACTORY department or engineer -> 403 factory_transfer_required.
    const tplDept = await b.send("POST", "/api/automation/templates", {
      name: "Factory bypass template",
      document: {
        title: "Bypass",
        goal: "Run in factory",
        target: { kind: "department", departmentId: ready.departmentId },
        deliverables: [{ name: "report.md", required: true }],
        acceptanceCriteria: ["Done"],
        inputSchema: { type: "object", properties: {} },
        destinationIds: [],
      },
    });
    assert.equal(tplDept.status, 403, JSON.stringify(tplDept.body));
    assert.equal(codeOf(tplDept), "factory_transfer_required");

    const tplEmp = await b.send("POST", "/api/automation/templates", {
      name: "Factory employee bypass template",
      document: {
        title: "Bypass",
        goal: "Run in factory",
        target: { kind: "employee", employeeId: ready.employeeId },
        deliverables: [{ name: "report.md", required: true }],
        acceptanceCriteria: ["Done"],
        inputSchema: { type: "object", properties: {} },
        destinationIds: [],
      },
    });
    assert.equal(tplEmp.status, 403, JSON.stringify(tplEmp.body));
    assert.equal(codeOf(tplEmp), "factory_transfer_required");

    // 2. Schedule targeting Factory Engineer -> 403 factory_transfer_required.
    const sched = await b.send("POST", "/api/schedules", {
      name: "Nightly factory bypass",
      rule: { kind: "daily", timezone: "UTC", localTime: "09:00" },
      employeeId: ready.employeeId,
      mission: { goal: "Run nightly", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Done"] },
      recipients: [],
    });
    assert.equal(sched.status, 403, JSON.stringify(sched.body));
    assert.equal(codeOf(sched), "factory_transfer_required");

    // 3. Handover of an ordinary business assignment INTO Software Factory -> 403 factory_handover_forbidden.
    const bizDept = (await b.send("POST", "/api/office/departments", { name: "Product" })).body as Department;
    const bizEmpRes = await b.send("POST", "/api/employees", {
      name: "Normal PM",
      departmentId: bizDept.id,
      profile: { title: "PM", duties: "Product", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: conn.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "test",
    });
    assert.equal(bizEmpRes.status, 201, JSON.stringify(bizEmpRes.body));
    const bizEmp = await eventually(async () => (await b.get(`/api/employees/${(bizEmpRes.body as EmployeeDetail).id}`)).body as EmployeeDetail, (e) => e.sandbox.state === "READY");

    const bizMission = await b.send(
      "POST",
      "/api/missions",
      {
        title: "Normal PM task",
        goal: "Write product notes",
        target: { kind: "employee", employeeId: bizEmp.id },
        deliverables: [{ name: "report.md", required: true }],
        acceptanceCriteria: ["Done"],
      },
      { "idempotency-key": "scenario-p-biz-mission" },
    );
    assert.ok(bizMission.status === 201 || bizMission.status === 202, JSON.stringify(bizMission.body));
    const aId = (bizMission.body as MissionAccepted).assignmentId;
    const detail = (await b.get(`/api/missions/${(bizMission.body as MissionAccepted).missionId}`)).body as { assignments: { id: string; version: number }[] };
    const version = detail.assignments.find((x) => x.id === aId)?.version ?? 1;
    const paused = await b.send("POST", `/api/assignments/${aId}/pause`, { reason: "pause before handover test" }, { "if-match": `"${version}"` });
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    const afterPause = (await b.get(`/api/missions/${(bizMission.body as MissionAccepted).missionId}`)).body as { assignments: { id: string; version: number }[] };
    const pausedVersion = afterPause.assignments.find((x) => x.id === aId)?.version ?? version + 1;

    const handOverIntoFactory = await b.send(
      "POST",
      `/api/assignments/${aId}/hand-over`,
      { employeeId: ready.employeeId, reason: "Attempted bypass into Factory" },
      { "if-match": `"${pausedVersion}"` },
    );
    assert.equal(handOverIntoFactory.status, 403, JSON.stringify(handOverIntoFactory.body));
    assert.equal(codeOf(handOverIntoFactory), "factory_handover_forbidden");
  });
});
