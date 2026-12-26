// EMPLOYEE & DEPARTMENT PERFORMANCE (0.8.2, P7), end to end through HTTP on real PostgreSQL:
//   - Empty baseline returns honest null rates (never 0% or 100%) and zero counts;
//   - Real completed, reworked, late and cancelled missions plus an active experience note are reflected accurately
//     across GET /api/performance, GET /api/performance/departments/:id and GET /api/performance/employees/:id;
//   - Windows (7d, 30d, 90d, all) filter historical records, and invalid windows return 400;
//   - Missing and other-account departments/employees return 404;
//   - performance.read is enforced by governance policy (denying it refuses reads with 403 policy_denied and cites the
//     decision on the audit chain).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  DEFAULT_PRESETS,
  type Department,
  type DepartmentPerformance,
  type EmployeeDetail,
  type EmployeePerformance,
  type MissionAccepted,
  type MissionDetail,
  type OfficePerformance,
  type PolicyOverview,
  type RevisionView,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const DIR = "/work/.orbit/experience";
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });

function ok<T>(r: Reply): T {
  assert.ok(r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body as T;
}

const lesson = (title: string) =>
  `${JSON.stringify({ kind: "lesson", title, summary: `${title} summary.`, tags: ["ops"], evidence: [] }, null, 2)}\n---\nDetailed body for ${title}.\n`;

describe("employee and department performance (P7)", () => {
  let h: Harness;
  let b: Browser;
  let other: Browser;
  const sandbox = new FakeSandboxProvider();
  let engDept: Department;
  let opsDept: Department;
  let ana: EmployeeDetail;
  let binh: EmployeeDetail;
  const account = () => h.accountId as string;

  const mission = async (id: string) => ok<MissionDetail>(await b.get(`/api/missions/${id}`));

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    other = await h.as("other-perf");
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Perf Office" })).status, 200);
    engDept = ok<Department>(await b.send("POST", "/api/office/departments", { name: "Engineering" }));
    opsDept = ok<Department>(await b.send("POST", "/api/office/departments", { name: "Operations" }));

    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        for (const m of t.prompt.matchAll(/\[note:([a-z0-9-]+)\]/g)) {
          await t.call("write_file", { path: `${DIR}/${m[1]}.md`, content: lesson(`Lesson ${m[1] as string}`) });
        }
        await t.call("write_file", { path: "/output/report.md", content: "Report ready.\n" });
        await t.call("submit_handoff", { summary: "Done." });
      }),
    });

    const hire = async (name: string, departmentId: string): Promise<EmployeeDetail> => {
      const created = await b.send("POST", "/api/employees", {
        name,
        departmentId,
        profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
        resources: DEFAULT_PRESETS[0]?.profile,
        skipProbation: true,
        skipReason: "test",
      });
      assert.equal(created.status, 201);
      return eventually(async () => (await b.get(`/api/employees/${(created.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
    };
    ana = await hire("Ana", engDept.id);
    binh = await hire("Binh", opsDept.id);
  });

  after(async () => {
    await h.close();
  });

  test("empty baseline returns honest null rates and validates window and isolation", async () => {
    const office = ok<OfficePerformance>(await b.get("/api/performance"));
    assert.equal(office.window, "30d");
    assert.equal(office.company.assignments.completed, 0);
    assert.equal(office.company.resolvedCount, 0);
    assert.equal(office.company.completionRate, null);
    assert.equal(office.company.firstPassAcceptanceRate, null);
    assert.equal(office.company.onTimeRate, null);
    assert.equal(office.company.medianTurnaroundMs, null);
    assert.equal(office.departments.length, 2, "Engineering and Operations: the Software Factory is there only once the owner sets it up");

    const badWindow = await b.get("/api/performance?window=999d");
    assert.equal(badWindow.status, 400);

    const missingEmp = await b.get("/api/performance/employees/00000000-0000-4000-8000-000000000000");
    assert.equal(missingEmp.status, 404);
    const missingDept = await b.get("/api/performance/departments/00000000-0000-4000-8000-000000000000");
    assert.equal(missingDept.status, 404);

    // Cross-account isolation
    assert.equal((await other.get(`/api/performance/employees/${ana.id}`)).status, 404);
    assert.equal((await other.get(`/api/performance/departments/${engDept.id}`)).status, 404);
  });

  test("aggregates completed, reworked, deadline, cancelled work and active experiences across company, department and employee", async () => {
    const futureDeadline = new Date(Date.now() + 3_600_000).toISOString();

    // Mission 1 (Ana): completes first pass, on time, produces 1 active experience note.
    const c1 = await b.send("POST", "/api/missions", {
      title: "First-pass mission",
      goal: "Deliver clean report [note:perf-lesson]",
      targetEmployeeId: ana.id,
      whenBusy: "enqueue",
      deadline: futureDeadline,
      deliverables: [{ name: "report.md", required: true }],
      acceptanceCriteria: [],
    }, { "idempotency-key": "perf-m1-0001" });
    assert.ok(c1.status === 201 || c1.status === 202);
    const m1Id = (c1.body as MissionAccepted).missionId;
    await eventually(() => mission(m1Id), (m) => m.handoffs.length === 1 && m.assignments.some((a) => a.parentId === null && a.state === "AWAITING_ACCEPTANCE"), 15_000);
    await eventually(() => h.sql("SELECT state FROM intelligence.experiences WHERE account_id = $1 AND mission_id = $2", [account(), m1Id]), (rows) => rows.length === 1 && rows[0]?.state === "validated", 15_000);
    const m1 = await mission(m1Id);
    const a1 = m1.assignments.find((a) => a.parentId === null)!;
    ok(await b.send("POST", `/api/assignments/${a1.id}/accept`, { handoffDigest: m1.handoffs[0]!.digest }, ifMatch(a1.version)));
    await eventually(() => h.sql("SELECT state FROM intelligence.experiences WHERE account_id = $1 AND mission_id = $2", [account(), m1Id]), (rows) => rows[0]?.state === "active", 15_000);

    // Mission 2 (Ana): requires 1 revision before acceptance, then mark its deadline slightly before finished_at so it counts as late.
    const c2 = await b.send("POST", "/api/missions", {
      title: "Reworked mission",
      goal: "Deliver second report",
      targetEmployeeId: ana.id,
      whenBusy: "enqueue",
      deadline: futureDeadline,
      deliverables: [{ name: "report.md", required: true }],
      acceptanceCriteria: [],
    }, { "idempotency-key": "perf-m2-0002" });
    assert.ok(c2.status === 201 || c2.status === 202);
    const m2Id = (c2.body as MissionAccepted).missionId;
    await eventually(() => mission(m2Id), (m) => m.handoffs.length === 1 && m.assignments.some((a) => a.parentId === null && a.state === "AWAITING_ACCEPTANCE"), 15_000);
    const m2First = await mission(m2Id);
    const a2First = m2First.assignments.find((a) => a.parentId === null)!;
    ok(await b.send("POST", `/api/assignments/${a2First.id}/request-revision`, { handoffDigest: m2First.handoffs[0]!.digest, criteria: "Add summary section" }, ifMatch(a2First.version)));
    await eventually(() => mission(m2Id), (m) => m.handoffs.length === 2 && m.assignments.some((a) => a.parentId === null && a.state === "AWAITING_ACCEPTANCE"), 15_000);
    const m2Second = await mission(m2Id);
    const a2Second = m2Second.assignments.find((a) => a.parentId === null)!;
    const latestHandoff = m2Second.handoffs.find((ho) => ho.revision === 2) ?? m2Second.handoffs[m2Second.handoffs.length - 1]!;
    ok(await b.send("POST", `/api/assignments/${a2Second.id}/accept`, { handoffDigest: latestHandoff.digest }, ifMatch(a2Second.version)));
    await h.sql("UPDATE workforce.assignments SET deadline = finished_at - interval '10 seconds' WHERE account_id = $1 AND id = $2", [account(), a2Second.id]);

    // Mission 3 (Binh): submitted then cancelled by owner before acceptance.
    const c3 = await b.send("POST", "/api/missions", {
      title: "Cancelled mission",
      goal: "Cancel after handoff",
      targetEmployeeId: binh.id,
      whenBusy: "enqueue",
      deliverables: [{ name: "report.md", required: true }],
      acceptanceCriteria: [],
    }, { "idempotency-key": "perf-m3-0003" });
    assert.ok(c3.status === 201 || c3.status === 202);
    const m3Id = (c3.body as MissionAccepted).missionId;
    await eventually(() => mission(m3Id), (m) => m.assignments.some((a) => a.parentId === null && a.state === "AWAITING_ACCEPTANCE"), 15_000);
    const m3 = await mission(m3Id);
    const a3 = m3.assignments.find((a) => a.parentId === null)!;
    ok(await b.send("POST", `/api/assignments/${a3.id}/cancel`, { reason: "No longer needed" }, ifMatch(a3.version)));

    // Verify Employee performance (Ana): 2 completed, 1 first-pass, 1 on-time of 2 with deadline, 1 active experience.
    const anaPerf = ok<EmployeePerformance>(await b.get(`/api/performance/employees/${ana.id}?window=30d`));
    assert.equal(anaPerf.employeeName, "Ana");
    assert.equal(anaPerf.departmentId, engDept.id);
    assert.equal(anaPerf.metrics.assignments.completed, 2);
    assert.equal(anaPerf.metrics.assignments.cancelled, 0);
    assert.equal(anaPerf.metrics.resolvedCount, 2);
    assert.equal(anaPerf.metrics.completionRate, 1);
    assert.equal(anaPerf.metrics.firstPassAcceptanceRate, 0.5);
    assert.equal(anaPerf.metrics.revisionsPerCompleted, 1.5);
    assert.equal(anaPerf.metrics.withDeadlineCount, 2);
    assert.equal(anaPerf.metrics.onTimeCount, 1);
    assert.equal(anaPerf.metrics.onTimeRate, 0.5);
    assert.equal(anaPerf.metrics.runs.succeeded, 3);
    assert.equal(anaPerf.metrics.experiences.active, 1);
    assert.equal(anaPerf.metrics.experiences.taken, 1);
    assert.ok(anaPerf.metrics.medianTurnaroundMs !== null && anaPerf.metrics.medianTurnaroundMs >= 0);

    // Verify Department performance (Engineering) matches Ana.
    const engPerf = ok<DepartmentPerformance>(await b.get(`/api/performance/departments/${engDept.id}?window=30d`));
    assert.equal(engPerf.departmentName, "Engineering");
    assert.equal(engPerf.metrics.assignments.completed, 2);
    assert.equal(engPerf.metrics.firstPassAcceptanceRate, 0.5);
    assert.equal(engPerf.employees.length, 1);
    assert.equal(engPerf.employees[0]?.employeeId, ana.id);

    // Verify Company overview: 2 completed + 1 cancelled = 3 resolved → completionRate = 2/3.
    const officePerf = ok<OfficePerformance>(await b.get("/api/performance?window=all"));
    assert.equal(officePerf.window, "all");
    assert.equal(officePerf.company.assignments.completed, 2);
    assert.equal(officePerf.company.assignments.cancelled, 1);
    assert.equal(officePerf.company.resolvedCount, 3);
    assert.equal(officePerf.company.completionRate, 0.6667);
    assert.equal(officePerf.company.experiences.active, 1);
    assert.equal(officePerf.departments.find((d) => d.departmentId === opsDept.id)?.completed, 0);
    assert.equal(officePerf.departments.find((d) => d.departmentId === opsDept.id)?.resolvedCount, 1);
    assert.equal(officePerf.departments.find((d) => d.departmentId === opsDept.id)?.completionRate, 0);

    // Window filtering: push Mission 1 back 45 days → 7d/30d drop it, 90d/all keep it.
    await h.sql("UPDATE workforce.assignments SET finished_at = now() - interval '45 days', updated_at = now() - interval '45 days' WHERE account_id = $1 AND id = $2", [account(), a1.id]);
    const w30 = ok<EmployeePerformance>(await b.get(`/api/performance/employees/${ana.id}?window=30d`));
    const w90 = ok<EmployeePerformance>(await b.get(`/api/performance/employees/${ana.id}?window=90d`));
    assert.equal(w30.metrics.assignments.completed, 1);
    assert.equal(w90.metrics.assignments.completed, 2);
  });

  test("performance.read is enforced by governance policy and records its decision on the audit chain", async () => {
    const current = ok<PolicyOverview>(await b.get("/api/governance/policy")).effective as RevisionView;
    const draft = ok<RevisionView>(await b.send("POST", "/api/governance/revisions", {
      document: {
        ...(current.document as Constitution),
        rules: [...(current.document as Constitution).rules, { id: "deny-performance-read", action: "performance.read", effect: "deny" }],
      },
    }));
    ok(await b.send("POST", `/api/governance/revisions/${draft.id}/validate`, {}));
    const read = ok<RevisionView>(await b.get(`/api/governance/revisions/${draft.id}`));
    ok(await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: current.id, acknowledgedRisk: read.impact?.risk ?? "high" }));

    const deniedOffice = await b.get("/api/performance");
    assert.equal(deniedOffice.status, 403);
    assert.equal((deniedOffice.body as { error?: { code?: string } }).error?.code, "policy_denied");

    const deniedEmp = await b.get(`/api/performance/employees/${ana.id}`);
    assert.equal(deniedEmp.status, 403);
    const errObj = (deniedEmp.body as { error?: { code?: string; details?: { decisionId?: string } } }).error;
    assert.equal(errObj?.code, "policy_denied");
    const decisionId = errObj?.details?.decisionId ?? "";
    assert.ok(decisionId.length > 0, JSON.stringify(deniedEmp.body));
    const rows = await h.sql("SELECT event_type, outcome FROM governance.audit_events WHERE account_id = $1 AND decision_id = $2 ORDER BY seq", [account(), decisionId]);
    assert.ok(rows.some((r) => r.event_type === "policy.decision" && r.outcome === "deny"), JSON.stringify(rows));
  });
});
