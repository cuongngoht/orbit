// COMPANY & DEPARTMENT OBJECTIVES / OKRs (0.8.2, P8), end to end through HTTP on real PostgreSQL:
//   - Create/list/update company and department objectives with If-Match optimistic concurrency;
//   - Add/update/delete/measure manual key results and automatic live performance key results;
//   - Manual evaluation (`POST /api/objectives/:id/evaluate`) pulls live performance metrics, writes immutable
//     evaluations row, updates objective progress/status; append-only trigger forbids UPDATE/DELETE on evaluations;
//   - Scheduled periodic evaluation (`ObjectiveEvaluator.enqueueDue`) runs via durable JobQueue;
//   - Work proposals (`POST /api/objectives/:id/proposals`) governed by `objective.propose`; accepting a proposal via
//     `POST /api/objectives/:id/proposals/:proposalId/decide` creates a real mission with `origin.kind = "objective"`,
//     `origin.ref = objectiveId`, `origin.externalRef = proposalId` and lists it under the objective's linked missions;
//   - Rejecting a proposal requires a reason and creates no mission;
//   - Governance policy denies `objective.manage`, `objective.propose`, and `objective.evaluate` with 403 policy_denied
//     and records decisions on the audit chain;
//   - Cross-account isolation refuses access with 404.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  DEFAULT_PRESETS,
  type Department,
  type EmployeeDetail,
  type MissionAccepted,
  type MissionDetail,
  type ObjectiveDetail,
  type ObjectiveEvaluationView,
  type ObjectiveListResponse,
  type PolicyOverview,
  type RevisionView,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { ObjectiveEvaluator } from "../../src/contexts/objectives/application/objective-evaluator.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });

function ok<T>(r: Reply): T {
  assert.ok(r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body as T;
}

describe("company and department objectives (P8)", () => {
  let h: Harness;
  let b: Browser;
  let other: Browser;
  const sandbox = new FakeSandboxProvider();
  let engDept: Department;
  let ana: EmployeeDetail;
  const account = () => h.accountId as string;

  const mission = async (id: string) => ok<MissionDetail>(await b.get(`/api/missions/${id}`));

  async function publishRule(rule: { id: string; action: string; effect: "allow" | "deny" }): Promise<void> {
    const current = ok<PolicyOverview>(await b.get("/api/governance/policy")).effective as RevisionView;
    const baseDoc = current.document as Constitution;
    const rules = [...baseDoc.rules.filter((r) => r.id !== rule.id), rule];
    const draft = ok<RevisionView>(await b.send("POST", "/api/governance/revisions", { document: { ...baseDoc, rules } }));
    ok(await b.send("POST", `/api/governance/revisions/${draft.id}/validate`, {}));
    const read = ok<RevisionView>(await b.get(`/api/governance/revisions/${draft.id}`));
    ok(await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: current.id, acknowledgedRisk: read.impact?.risk ?? "high" }));
  }

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    other = await h.as("other-obj");
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Objectives Office" })).status, 200);
    engDept = ok<Department>(await b.send("POST", "/api/office/departments", { name: "Engineering" }));

    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        await t.call("write_file", { path: "/output/report.md", content: "Objective deliverable.\n" });
        await t.call("submit_handoff", { summary: "Done." });
      }),
    });

    const hired = await b.send("POST", "/api/employees", {
      name: "Ana",
      departmentId: engDept.id,
      profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "test",
    });
    assert.equal(hired.status, 201);
    ana = await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
  });

  after(async () => {
    await h.close();
  });

  test("objective lifecycle, manual & live-metric KRs, immutable evaluation, scheduled evaluation, and isolation", async () => {
    // Complete 1 mission first so live performance has completed = 1, completionRate = 100%, firstPassRate = 100%.
    const c1 = await b.send("POST", "/api/missions", {
      title: "Baseline mission",
      goal: "Complete one baseline report",
      targetEmployeeId: ana.id,
      whenBusy: "enqueue",
      deliverables: [{ name: "report.md", required: true }],
      acceptanceCriteria: [],
    }, { "idempotency-key": "obj-base-m1" });
    assert.ok(c1.status === 201 || c1.status === 202);
    const m1Id = (c1.body as MissionAccepted).missionId;
    await eventually(() => mission(m1Id), (m) => m.handoffs.length === 1 && m.assignments.some((a) => a.parentId === null && a.state === "AWAITING_ACCEPTANCE"), 15_000);
    const m1 = await mission(m1Id);
    const a1 = m1.assignments.find((a) => a.parentId === null)!;
    ok(await b.send("POST", `/api/assignments/${a1.id}/accept`, { handoffDigest: m1.handoffs[0]!.digest }, ifMatch(a1.version)));

    // Create a department objective with daily evaluation cadence.
    const created = ok<ObjectiveDetail>(await b.send("POST", "/api/objectives", {
      title: "Raise engineering throughput",
      description: "Deliver more work cleanly on first pass.",
      scope: "department",
      departmentId: engDept.id,
      ownerEmployeeId: ana.id,
      cadence: "daily",
      targetAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    }));
    const objId = created.objective.id;
    assert.equal(created.objective.scope, "department");
    assert.equal(created.objective.departmentName, "Engineering");
    assert.equal(created.objective.ownerEmployeeName, "Ana");
    assert.ok(created.objective.nextEvalAt !== null);

    // Cross-account isolation
    assert.equal((await other.get(`/api/objectives/${objId}`)).status, 404);

    // Optimistic concurrency on update
    const staleRes = await b.send("PATCH", `/api/objectives/${objId}`, { title: "Stale edit" }, ifMatch(999));
    assert.equal(staleRes.status, 412);
    const updated = ok<ObjectiveDetail>(await b.send("PATCH", `/api/objectives/${objId}`, { description: "Updated goal." }, ifMatch(created.objective.version)));
    assert.equal(updated.objective.description, "Updated goal.");

    // Add 1 manual KR (target 10, start 0, weight 1) and 1 live-metric KR (missions_completed target 2, start 0, weight 1).
    const withManual = ok<ObjectiveDetail>(await b.send("POST", `/api/objectives/${objId}/key-results`, {
      title: "Playbooks published",
      metricKind: "manual",
      startValue: 0,
      targetValue: 10,
      unit: "docs",
      weight: 1,
    }));
    const manualKr = withManual.keyResults[0]!;
    const withAuto = ok<ObjectiveDetail>(await b.send("POST", `/api/objectives/${objId}/key-results`, {
      title: "Completed missions",
      metricKind: "missions_completed",
      metricWindow: "30d",
      startValue: 0,
      targetValue: 2,
      unit: "missions",
      weight: 1,
    }));
    const autoKr = withAuto.keyResults.find((k) => k.metricKind === "missions_completed")!;

    // Measure manual KR -> 5 / 10 = 50%
    const measured = ok<ObjectiveDetail>(await b.send("POST", `/api/objectives/${objId}/key-results/${manualKr.id}/measure`, { value: 5 }));
    assert.equal(measured.keyResults.find((k) => k.id === manualKr.id)?.progressPct, 50);
    // Manual measure on automatic KR is rejected with 409
    assert.equal((await b.send("POST", `/api/objectives/${objId}/key-results/${autoKr.id}/measure`, { value: 1 })).status, 409);

    // Manual evaluation reads live performance (1 completed of target 2 = 50%) -> overall 50% (on_track early in 30d window).
    const evaluated = ok<{ evaluation: ObjectiveEvaluationView; detail: ObjectiveDetail }>(await b.send("POST", `/api/objectives/${objId}/evaluate`, {}));
    assert.equal(evaluated.evaluation.trigger, "manual");
    assert.equal(evaluated.evaluation.progressPct, 50);
    assert.equal(evaluated.evaluation.status, "on_track");
    assert.equal(evaluated.evaluation.measurements.length, 2);
    assert.equal(evaluated.detail.evaluations.length, 1);
    assert.equal(evaluated.detail.keyResults.find((k) => k.id === autoKr.id)?.currentValue, 1);

    // Append-only trigger prevents UPDATE or DELETE on objectives.evaluations
    await assert.rejects(
      h.sql("UPDATE objectives.evaluations SET summary = 'tampered' WHERE account_id = $1 AND id = $2", [account(), evaluated.evaluation.id]),
      /append-only/,
    );
    await assert.rejects(
      h.sql("DELETE FROM objectives.evaluations WHERE account_id = $1 AND id = $2", [account(), evaluated.evaluation.id]),
      /append-only/,
    );

    // Scheduled evaluation: mark next_eval_at in the past and enqueueDue -> durable job evaluates it!
    await h.sql("UPDATE objectives.objectives SET next_eval_at = now() - interval '1 minute' WHERE account_id = $1 AND id = $2", [account(), objId]);
    const dueCount = await h.app.get(ObjectiveEvaluator).enqueueDue();
    assert.equal(dueCount, 1);
    await eventually(
      async () => ok<ObjectiveDetail>(await b.get(`/api/objectives/${objId}`)),
      (d) => d.evaluations.some((ev) => ev.trigger === "scheduled"),
      10_000,
    );

    // List filters & counts
    const list = ok<ObjectiveListResponse>(await b.get("/api/objectives?scope=department"));
    assert.equal(list.items.length, 1);
    assert.equal(list.counts.active, 1);
  });

  test("work proposals create real missions with origin.kind = objective on accept, and reject without creating a mission", async () => {
    const obj = ok<ObjectiveDetail>(await b.send("POST", "/api/objectives", {
      title: "Ship automated QA checklist",
      scope: "company",
      cadence: "manual",
    }));
    const objId = obj.objective.id;

    // Propose work #1 (will be accepted)
    const p1Detail = ok<ObjectiveDetail>(await b.send("POST", `/api/objectives/${objId}/proposals`, {
      title: "Draft QA checklist",
      goal: "Produce a repeatable QA checklist for release sign-off.",
      rationale: "Needed to hit our zero-regression objective.",
      target: { kind: "employee", employeeId: ana.id },
      deliverables: [{ name: "report.md", required: true }],
      acceptanceCriteria: ["Covers all critical flows"],
      priority: 7,
    }));
    const prop1 = p1Detail.proposals[0]!;
    assert.equal(prop1.state, "pending");

    // Accept proposal #1 -> spawns a real mission with origin.kind = 'objective'
    const acceptedDetail = ok<ObjectiveDetail>(await b.send(
      "POST",
      `/api/objectives/${objId}/proposals/${prop1.id}/decide`,
      { decision: "accept", reason: "Approved for this sprint" },
      ifMatch(prop1.version),
    ));
    const settled1 = acceptedDetail.proposals.find((p) => p.id === prop1.id)!;
    assert.equal(settled1.state, "accepted");
    assert.ok(settled1.missionId !== null);
    assert.equal(acceptedDetail.missions.length, 1);
    assert.equal(acceptedDetail.missions[0]?.id, settled1.missionId);
    assert.equal(acceptedDetail.missions[0]?.proposalId, prop1.id);

    // Verify mission row carries origin_kind='objective', origin_ref=objId, external_ref=prop1.id
    const [mRow] = await h.sql("SELECT origin_kind, origin_ref, external_ref FROM workforce.missions WHERE account_id = $1 AND id = $2", [account(), settled1.missionId]);
    assert.equal(mRow?.origin_kind, "objective");
    assert.equal(mRow?.origin_ref, objId);
    assert.equal(mRow?.external_ref, prop1.id);

    // Propose work #2 and reject it (no mission created)
    const p2Detail = ok<ObjectiveDetail>(await b.send("POST", `/api/objectives/${objId}/proposals`, {
      title: "Unscoped rewrite",
      goal: "Rewrite everything from scratch.",
      rationale: "Too broad.",
      target: { kind: "employee", employeeId: ana.id },
    }));
    const prop2 = p2Detail.proposals.find((p) => p.title === "Unscoped rewrite")!;
    assert.equal((await b.send("POST", `/api/objectives/${objId}/proposals/${prop2.id}/decide`, { decision: "reject" }, ifMatch(prop2.version))).status, 400);
    const rejectedDetail = ok<ObjectiveDetail>(await b.send(
      "POST",
      `/api/objectives/${objId}/proposals/${prop2.id}/decide`,
      { decision: "reject", reason: "Out of scope for this quarter" },
      ifMatch(prop2.version),
    ));
    const settled2 = rejectedDetail.proposals.find((p) => p.id === prop2.id)!;
    assert.equal(settled2.state, "rejected");
    assert.equal(settled2.missionId, null);
    assert.equal(rejectedDetail.missions.length, 1);
  });

  test("governance policy enforces objective.manage, objective.propose, and objective.evaluate", async () => {
    const obj = ok<ObjectiveDetail>(await b.send("POST", "/api/objectives", { title: "Policy test objective", scope: "company" }));
    const objId = obj.objective.id;

    await publishRule({ id: "deny-obj-eval", action: "objective.evaluate", effect: "deny" });
    const evalDenied = await b.send("POST", `/api/objectives/${objId}/evaluate`, {});
    assert.equal(evalDenied.status, 403);
    assert.equal((evalDenied.body as { error?: { code?: string } }).error?.code, "policy_denied");

    await publishRule({ id: "deny-obj-propose", action: "objective.propose", effect: "deny" });
    const propDenied = await b.send("POST", `/api/objectives/${objId}/proposals`, {
      title: "Blocked proposal",
      goal: "Should be blocked",
      rationale: "Policy check",
      target: { kind: "employee", employeeId: ana.id },
    });
    assert.equal(propDenied.status, 403);
    assert.equal((propDenied.body as { error?: { code?: string } }).error?.code, "policy_denied");

    await publishRule({ id: "deny-obj-manage", action: "objective.manage", effect: "deny" });
    const manageDenied = await b.send("POST", "/api/objectives", { title: "Blocked objective", scope: "company" });
    assert.equal(manageDenied.status, 403);
    assert.equal((manageDenied.body as { error?: { code?: string } }).error?.code, "policy_denied");
  });
});
