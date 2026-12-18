// SCENARIO D (F3): Maximum Authorized Resource Allocation (MAX_AUTHORIZED) on real PostgreSQL + AdmissionService.
// Verifies:
//   D1. Synthetic account (6000m/12288MiB budget, 8000m/16384MiB host, 500m/1024MiB model plane, 5000m/10240MiB ceiling)
//       admits Software Factory run at exact 5500m/11264MiB total (5000m/10240MiB tool + 500m/1024MiB model plane),
//       with exact agreement across workforce.compute_reservations, workforce.runs.resources.requested, and workforce.budgets.
//   D2. Budget change takes effect at the NEXT admission pass (already admitted run stays pinned; next attempt recomputes).
//   D3. Checkpoint & release frees full MAX_AUTHORIZED compute so a subsequent independent verifier run admits with zero deadlock.
//   D4. Impossible per-employee ceiling below viable minimum marks run unschedulable (never clamped upward).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type {
  AiConnectionsView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
} from "@orbit-web/contracts";
import { AdmissionService } from "../../src/contexts/execution/application/admission.service.js";
import { ResourcesService, SYSTEM_ACCOUNT } from "../../src/contexts/execution/application/resources.service.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ENV = {
  ORBIT_WEB_CAPACITY_CPU: "8",
  ORBIT_WEB_CAPACITY_MEMORY: "16g",
  ORBIT_WEB_CAPACITY_RESERVE_CPU: "0%",
  ORBIT_WEB_CAPACITY_RESERVE_MEMORY: "0%",
  ORBIT_WEB_MODEL_PLANE_CLAUDE_CPU: "500m",
  ORBIT_WEB_MODEL_PLANE_CLAUDE_MEMORY: "1024m",
  // Long worker tick so tests explicitly drive admission passes and verify exact reservation snapshots deterministically.
  ORBIT_WEB_WORKER_TICK_MS: "600000",
};

describe("Scenario D: MAX_AUTHORIZED resource allocation, pinned accounting, budget update & deadlock-free release", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let ready: FactoryReadinessView;

  before(async () => {
    h = await startHarness({ env: ENV });
    b = h.owner as Browser;
    accountId = (h.user as { accountId: string }).accountId;
    await b.send("POST", "/api/office/setup", { name: "Resource Co" });

    // Configure exact synthetic host capacity (8000 mCPU, 16384 MiB usable) and account budget (6000 mCPU, 12288 MiB, perEmployee 5000 mCPU / 10240 MiB).
    await h.sql(
      `UPDATE workforce.capacity
          SET usable = jsonb_set(jsonb_set(usable, '{cpuMillis}', '8000'::jsonb), '{memoryMiB}', '16384'::jsonb)
        WHERE account_id = $1`,
      [SYSTEM_ACCOUNT],
    );
    await h.sql(
      `UPDATE workforce.budgets
          SET cpu_millis = 6000,
              memory_mib = 12288,
              max_concurrent = 2,
              per_employee = jsonb_set(jsonb_set(per_employee, '{cpuMillis}', '5000'::jsonb), '{memoryMiB}', '10240'::jsonb),
              authorized = jsonb_set(
                jsonb_set(
                  jsonb_set(authorized, '{cpuMillis}', '6000'::jsonb),
                  '{memoryMiB}', '12288'::jsonb
                ),
                '{perEmployee}',
                jsonb_set(jsonb_set(per_employee, '{cpuMillis}', '5000'::jsonb), '{memoryMiB}', '10240'::jsonb)
              )
        WHERE account_id = $1`,
      [accountId],
    );

    const conn = ((await b.get("/api/connections")).body as AiConnectionsView).connections[0];
    assert.ok(conn !== undefined);
    const model = conn.catalog.models[0];
    assert.ok(model !== undefined);
    const eng = await b.send("POST", "/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: conn.id,
      runtime: "claude",
      model: model.id,
      effort: model.efforts[0] ?? null,
      resourceStrategy: "MAX_AUTHORIZED",
      consentGranted: true,
    });
    assert.equal(eng.status, 201, JSON.stringify(eng.body));
    ready = await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (v) => v.status === "READY",
    );
  });

  after(async () => {
    await h?.close();
  });

  test("D1, D2 & D3: MAX_AUTHORIZED reserves exact 5500m/11264MiB, agrees across DB/run evidence, releases cleanly, and recomputes after budget change", async () => {
    const admission = h.app.get(AdmissionService);
    const resources = h.app.get(ResourcesService);
    assert.deepEqual(resources.modelPlane("claude"), { cpuMillis: 500, memoryMiB: 1024 });

    const draft = (
      await b.send("POST", "/api/factory/requirements", {
        sourceKind: "direct",
        objective: "Build maximum authorized resource test feature",
        functionalRequirements: ["Run with max authorized compute"],
        nonFunctionalRequirements: [],
        acceptanceCriteria: [{ id: "AC-1", description: "Admitted with 5500m/11264MiB total" }],
        constraints: [],
        exclusions: [],
        risks: [],
        deliverables: [{ name: "report.md", required: true }],
      })
    ).body as FactoryRequirementView;
    const acc = (
      await b.send("POST", `/api/factory/requirements/${draft.id}/accept`, { revisionId: draft.revisionId, digest: draft.digest }, { "if-match": `"${draft.version}"` })
    ).body as FactoryRequirementView;

    const transferred = await b.send(
      "POST",
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
      },
      { "idempotency-key": "scenario-d-transfer-1", "if-match": `"${acc.version}"` },
    );
    assert.equal(transferred.status, 201, JSON.stringify(transferred.body));
    const order = transferred.body as FactoryTransferResult;

    // Wait for admission (either worker kick or explicit pass) so run enters starting/running with pinned reservation.
    await admission.pass("test-worker", { agingMinutes: 30, guardMinutes: 60 }, 60_000);
    const runRow = (await h.sql("SELECT id, state, resources FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY attempt_no DESC LIMIT 1", [accountId, order.assignmentId]))[0];
    assert.ok(runRow !== undefined);
    const runId = String(runRow.id);
    const resRow = (await h.sql("SELECT cpu_millis, memory_mib, model_plane FROM workforce.compute_reservations WHERE account_id = $1 AND run_id = $2", [accountId, runId]))[0];
    assert.ok(resRow !== undefined, "compute reservation must exist");
    assert.equal(Number(resRow.cpu_millis), 5500, "total reserved CPU must be 5000 tool + 500 model plane = 5500 mCPU");
    assert.equal(Number(resRow.memory_mib), 11264, "total reserved memory must be 10240 tool + 1024 model plane = 11264 MiB");

    const requested = (runRow.resources as { requested: { strategy?: string; cpuMillis: number; memoryMiB: number; modelPlane: { cpuMillis: number; memoryMiB: number } } }).requested;
    assert.equal(requested.strategy, "MAX_AUTHORIZED");
    assert.equal(requested.cpuMillis, 5000);
    assert.equal(requested.memoryMiB, 10240);
    assert.deepEqual(requested.modelPlane, { cpuMillis: 500, memoryMiB: 1024 });

    const reserved = await resources.reserved(accountId);
    assert.equal(reserved.cpuMillis, 5500);
    assert.equal(reserved.memoryMiB, 11264);

    // D3: Release compute reservation (as checkpoint-before-verifier does) -> reserved drops to 0 cleanly, idempotently.
    await h.sql("UPDATE workforce.runs SET state = 'succeeded', ended_at = now() WHERE account_id = $1 AND id = $2", [accountId, runId]);
    assert.equal(await admission.release(accountId, runId, "checkpoint before verification"), true);
    assert.equal(await admission.release(accountId, runId, "duplicate release"), false, "release is idempotent");
    const afterRelease = await resources.reserved(accountId);
    assert.deepEqual([afterRelease.cpuMillis, afterRelease.memoryMiB, afterRelease.running], [0, 0, 0]);

    // D2: Lower account CPU budget to 4000 mCPU -> next admission pass recomputes MAX_AUTHORIZED to 3500 tool + 500 model = 4000 total!
    await h.sql("UPDATE workforce.budgets SET cpu_millis = 4000 WHERE account_id = $1", [accountId]);
    const nextRunId = "00000000-0000-4000-8000-00000000d002";
    await h.sql(
      `INSERT INTO workforce.runs (id, account_id, assignment_id, employee_id, attempt_no, state, dispatch_key, fence, requested, priority, purpose, scheduling_class, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 2, 'requested', 'd-next-pass', 1, '{"runtime":"claude"}'::jsonb, 5, 'work', 'NEW_WORK', now(), now())`,
      [nextRunId, accountId, order.assignmentId, ready.employeeId],
    );
    await admission.pass("test-worker", { agingMinutes: 30, guardMinutes: 60 }, 60_000);
    const nextRes = (await h.sql("SELECT cpu_millis, memory_mib FROM workforce.compute_reservations WHERE account_id = $1 AND run_id = $2", [accountId, nextRunId]))[0];
    assert.equal(Number(nextRes?.cpu_millis), 4000, "recomputed to 3500 tool + 500 model = 4000 mCPU after budget drop");
    assert.equal(Number(nextRes?.memory_mib), 11264);

    // Clean up second run before D4.
    await h.sql("UPDATE workforce.runs SET state = 'succeeded', ended_at = now() WHERE account_id = $1 AND id = $2", [accountId, nextRunId]);
    await admission.release(accountId, nextRunId, "done");

    // D4: Lower perEmployee CPU ceiling below viable minimum (200 mCPU < 250 mCPU) -> next run is marked unschedulable (never clamped!).
    await h.sql(
      `UPDATE workforce.budgets SET per_employee = jsonb_set(per_employee, '{cpuMillis}', '200'::jsonb) WHERE account_id = $1`,
      [accountId],
    );
    const badRunId = "00000000-0000-4000-8000-00000000d003";
    await h.sql(
      `INSERT INTO workforce.runs (id, account_id, assignment_id, employee_id, attempt_no, state, dispatch_key, fence, requested, priority, purpose, scheduling_class, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 3, 'requested', 'd-impossible-ceiling', 1, '{"runtime":"claude"}'::jsonb, 5, 'work', 'NEW_WORK', now(), now())`,
      [badRunId, accountId, order.assignmentId, ready.employeeId],
    );
    await admission.pass("test-worker", { agingMinutes: 30, guardMinutes: 60 }, 60_000);
    const badRun = (await h.sql("SELECT state, waiting_code FROM workforce.runs WHERE account_id = $1 AND id = $2", [accountId, badRunId]))[0];
    assert.equal(badRun?.state, "unschedulable");
    assert.equal(badRun?.waiting_code, "below_minimum_cpu");
  });
});
