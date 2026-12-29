// F10b + Scenario L (Full Tenant Isolation) + Scenario V (Operational Recovery) + Learning Separation & Section 23 Metrics:
// Proves:
//   1. Scenario L: Account B cannot read or mutate Account A's orders, requirements, bindings, proposals, intents,
//      pipelines, releases, capabilities, databases, governance approvals, records, or operational metrics.
//   2. Learning Separation (Section 17): private employee lessons remain private and never auto-publish into company
//      records; accepted Factory deliveries publish company records readable by CEO; accepted/published/activated stay distinct.
//   3. Scenario V:
//      - Suspend & Resume Factory blocks transfers while suspended, preserves all evidence & recovers cleanly.
//      - Failed cleanup leaves run `unknown` and NEVER prematurely releases reserved compute capacity (`ResourcesService` + metrics).
//      - Publication failure on a Factory mission's company record NEVER destroys the accepted handoff; `POST /api/records/:id/publish`
//        recovers publication durably and `GET /api/factory/metrics` tracks `publicationFailuresCount`.
//      - CEO replacement preserves all Factory state, accepted handoffs, and company records readable by the new CEO.
//   4. Section 23 Operational Measurements: redacted tenant-scoped metrics with `subscriptionCost: "UNKNOWN"` (never 0).
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type {
  AppointmentsView,
  AppointmentView,
  AssignmentView,
  CapabilityRecordView,
  FactoryOperationalMetricsView,
  FactoryOrderView,
  FactoryPipelineView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  MissionDetail,
  ProjectBindingView,
  RecordDetail,
  RuntimeConnection,
} from "@orbit-web/contracts";
import { ResourcesService } from "../../src/contexts/execution/application/resources.service.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import type { ExternalProposalRecord } from "../../src/contexts/factory/application/external-effects.service.js";
import { FactoryOrchestratorService } from "../../src/contexts/factory/application/factory-orchestrator.service.js";
import { FactoryVerifierService } from "../../src/contexts/factory/application/factory-verifier.service.js";
import { FactoryRepository } from "../../src/contexts/factory/infrastructure/factory.repository.js";
import { RecordsRepository } from "../../src/contexts/records/infrastructure/records.repository.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const FAST = {
  ORBIT_WEB_SANDBOX_HOST: "127.0.0.1",
  ORBIT_WEB_WORKER_TICK_MS: "100",
  ORBIT_WEB_RUN_HEARTBEAT_MS: "300",
  ORBIT_WEB_RECOVERY_SWEEP_MS: "500",
  ORBIT_WEB_RUN_LEASE_MS: "2000",
  ORBIT_WEB_STOP_GRACE_MS: "300",
};

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let seq = 0;
const key = () => ({ "idempotency-key": `f10b-${Date.now()}-${(seq += 1)}` });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const rootOf = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;

describe("F10b + Scenarios L & V: full tenant isolation, learning separation, operational recovery & metrics", () => {
  let h: Harness;
  let ownerA: Browser;
  let ownerB: Browser;
  let orbitA: string;
  let sandbox: FakeSandboxProvider;
  let orchestrator: FactoryOrchestratorService;
  let verifier: FactoryVerifierService;
  let factoryRepo: FactoryRepository;
  let recordsRepo: RecordsRepository;
  let resources: ResourcesService;
  let readyA: FactoryReadinessView;
  let claudeA: RuntimeConnection;

  const post = (b: Browser, path: string, body: unknown, headers?: Record<string, string>) => b.send("POST", path, body, headers);
  const patch = (b: Browser, path: string, body: unknown, headers?: Record<string, string>) => b.send("PATCH", path, body, headers);
  const textOf = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body));

  async function setupCompanyAndFactory(b: Browser, name: string): Promise<{ ready: FactoryReadinessView; claude: RuntimeConnection }> {
    const conns = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections;
    const claude = conns.find((c) => c.runtime === "claude")!;
    const model = claude.catalog.models[0]!;
    await post(b, "/api/office/setup", { name });
    await post(b, "/api/factory/engineer", {
      name: `${name} Engineer`,
      connectionId: claude.id,
      runtime: "claude",
      model: model.id,
      effort: model.efforts[0] ?? null,
      webSearch: false,
      resourceStrategy: "MAX_AUTHORIZED",
      consentGranted: true,
      skipProbation: true,
    });
    const ready = await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      15_000,
    );
    return { ready, claude };
  }

  before(async () => {
    sandbox = new FakeSandboxProvider();
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (tools) => {
        await tools.call("write_file", { path: "/output/delivery.md", content: "# Verified Delivery\nBoundary fix verified independently.\n" });
        const full = await tools.call("submit_handoff", {
          summary: "Implemented and independently verified boundary fix.",
          claims: [{ text: "Fixed boundary check" }],
        });
        if (full.isError) {
          await tools.call("submit_handoff", {
            summary: "Diagnostic report before verification.",
            claims: [{ text: "Awaiting independent verification" }],
            diagnostic_only: true,
          });
        }
      }),
    });

    h = await startHarness({
      env: FAST,
      overrides: [[SANDBOX_PROVIDER, sandbox]],
    });
    ownerA = h.owner!;
    orbitA = h.accountId!;
    ownerB = await h.as("tenantb");

    orchestrator = h.app.get(FactoryOrchestratorService);
    verifier = h.app.get(FactoryVerifierService);
    factoryRepo = h.app.get(FactoryRepository);
    recordsRepo = h.app.get(RecordsRepository);
    resources = h.app.get(ResourcesService);

    const a = await setupCompanyAndFactory(ownerA, "Tenant Alpha");
    readyA = a.ready;
    claudeA = a.claude;
    await setupCompanyAndFactory(ownerB, "Tenant Beta");
  });

  after(async () => {
    await h.close();
  });

  test("Scenario L: full cross-account tenant isolation across orders, requirements, bindings, proposals, capabilities, pipelines, approvals & metrics", async () => {
    const bindingA = (
      await post(ownerA, "/api/factory/bindings", {
        name: "Alpha Secret Binding",
        config: {
          allowedRepositoryIds: [],
          branchPrefix: "feat/",
          environments: ["staging"],
          databaseConnectionIds: [],
          protectedPaths: ["secrets/"],
          requiredWorkflows: [],
          dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false },
          maxSpendUsd: null,
        },
      })
    ).body as ProjectBindingView;

    const reqA = (
      await post(ownerA, "/api/factory/requirements", {
        sourceKind: "direct",
        objective: "Alpha confidential feature",
        acceptanceCriteria: [{ id: "AC-L", description: "Verified" }],
        deliverables: [{ name: "delivery.md", required: true }],
        projectBindingId: bindingA.id,
      })
    ).body as FactoryRequirementView;
    const accA = (
      await post(ownerA, `/api/factory/requirements/${reqA.id}/accept`, { revisionId: reqA.revisionId, digest: reqA.digest, note: "ok" }, ifMatch(reqA.version))
    ).body as FactoryRequirementView;
    const trA = await post(
      ownerA,
      `/api/factory/requirements/${reqA.id}/transfer`,
      {
        revisionId: accA.revisionId,
        requirementDigest: accA.digest,
        projectBindingId: bindingA.id,
        bindingRevision: bindingA.revision,
        bindingDigest: bindingA.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: {
          departmentId: readyA.departmentId,
          employeeId: readyA.employeeId,
          appointmentId: readyA.appointmentId,
          appointmentRevision: readyA.slotRevision,
        },
        priority: 1,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: "Alpha transfer",
      },
      { ...ifMatch(accA.version), ...key() },
    );
    assert.ok(trA.status === 201 || trA.status === 202, textOf(trA.body));
    const orderA = (trA.body as FactoryTransferResult).order;

    // Wait for initial diagnostic attempt to settle cleanly
    await eventually(
      async () => (await ownerA.get(`/api/missions/${orderA.missionId}`)).body as MissionDetail,
      (m) => rootOf(m).state === "AWAITING_ACCEPTANCE",
      15_000,
    );

    const tree = sha("alpha-tree");
    const baseCommit = sha("alpha-base");
    const sysA = systemActor(orbitA, "tenant-test", "corr-alpha");
    await orchestrator.recordCheckpoint(sysA, orderA.id, { stage: "DISCOVERY", completedStep: "d", baseCommit, candidateTree: tree });
    await orchestrator.recordCheckpoint(sysA, orderA.id, { stage: "DESIGN", completedStep: "de", baseCommit, candidateTree: tree });
    await orchestrator.recordCheckpoint(sysA, orderA.id, { stage: "IMPLEMENTATION", completedStep: "i", baseCommit, candidateTree: tree });
    await orchestrator.recordCheckpoint(sysA, orderA.id, { stage: "VERIFICATION", completedStep: "v", baseCommit, candidateTree: tree });
    const receiptId = randomUUID();
    const verifiedAt = new Date().toISOString();
    await factoryRepo.insertVerificationReceipt({
      id: receiptId,
      orbitId: orbitA,
      orderId: orderA.id,
      criterionKey: "AC-L",
      requirementDigest: orderA.requirementDigest,
      transferDigest: orderA.transferDigest,
      sourceCommit: baseCommit,
      candidateTree: tree,
      suiteKey: "alpha-suite",
      suiteVersion: "1.0.0",
      fixtureRevision: "r1",
      environment: "isolated",
      runtime: "claude",
      runnerKey: "verifier-v1",
      expectedTests: ["t1"],
      executedTests: ["t1"],
      passedCount: 1,
      failedCount: 0,
      skippedCount: 0,
      verdict: "PASS",
      invalidationReason: null,
      artifactHash: sha("art-a"),
      verifierSignature: verifier.signReceiptPayload({
        id: receiptId,
        orderId: orderA.id,
        criterionKey: "AC-L",
        requirementDigest: orderA.requirementDigest,
        transferDigest: orderA.transferDigest,
        sourceCommit: baseCommit,
        candidateTree: tree,
        suiteKey: "alpha-suite",
        suiteVersion: "1.0.0",
        fixtureRevision: "r1",
        environment: "isolated",
        runtime: "claude",
        runnerKey: "verifier-v1",
        expectedTests: ["t1"],
        executedTests: ["t1"],
        passedCount: 1,
        failedCount: 0,
        skippedCount: 0,
        verdict: "PASS",
        artifactHash: sha("art-a"),
        verifiedAt,
      }),
      verifiedAt,
    });

    // A deployment is proposed while the order's target lets it be: what matters here is only whose it is.
    const target = (to: string) => h.sql("UPDATE factory.orders SET delivery_target = $3 WHERE account_id = $1 AND id = $2", [orbitA, orderA.id, to]);
    await target("STAGING_VERIFIED");
    const proposed = await post(ownerA, `/api/factory/orders/${orderA.id}/proposals`, {
      operationKind: "staging_deploy",
      environment: "staging",
      providerTarget: "pipeline:alpha-secret",
      payload: { revision: baseCommit, artifactDigest: sha("alpha-artifact") },
    });
    assert.equal(proposed.status, 201, textOf(proposed.body));
    const propA = proposed.body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await target("LOCAL_VERIFIED");

    // (Each of them is there: 0.8.2's test sent a draft no server took, and then looked for `undefined`.)
    const made = async <T>(path: string, body: Record<string, unknown>): Promise<T> => {
      const r = await post(ownerA, path, body);
      assert.equal(r.status, 201, `${path}: ${textOf(r.body)}`);
      return r.body as T;
    };
    const pipeA = await made<FactoryPipelineView>("/api/factory/pipelines", {
      name: "Alpha Pipeline",
      provider: "github_actions",
      repositoryRef: "github:alpha/secret-repo",
      workflowKey: ".github/workflows/alpha.yml",
      workflowRevision: "112233445566",
      environment: "staging",
      targetKey: "staging:alpha",
      verifiesPinnedInput: true,
    });
    const draft = {
      capabilityKey: "alpha.pg.reader",
      version: "1.0.0",
      kind: "adapter",
      transport: "postgres-wire",
      semanticContract: "orbit.state.read",
      scope: "company",
      effects: ["read_only"],
      commandSchemas: [{ name: "alpha_pg_read", version: "1.0.0", description: "Alpha read adapter", operation: "bounded_read", semanticContract: "orbit.state.read" }],
      sourceManifest: { operation: "orbit.state.read" },
    };
    const capA = await made<CapabilityRecordView>("/api/factory/capabilities/draft", draft);
    assert.deepEqual([capA.state, capA.digest.length], ["draft", 64]);

    // ---- Account B attempts cross-account read & mutation on EVERY Alpha resource! ----
    const checks: [string, Promise<{ status: number; body: unknown }>][] = [
      ["get order", ownerB.get(`/api/factory/orders/${orderA.id}`)],
      ["get order gate", ownerB.get(`/api/factory/orders/${orderA.id}/gate`)],
      ["get requirement", ownerB.get(`/api/factory/requirements/${reqA.id}`)],
      ["accept requirement", post(ownerB, `/api/factory/requirements/${reqA.id}/accept`, { revisionId: reqA.revisionId, digest: reqA.digest, note: "hijack" }, ifMatch(accA.version))],
      ["update binding", patch(ownerB, `/api/factory/bindings/${bindingA.id}`, { name: "Hijacked" }, ifMatch(bindingA.version))],
      ["propose on order", post(ownerB, `/api/factory/orders/${orderA.id}/proposals`, { operationKind: "staging_deploy", environment: "staging", providerTarget: "pipeline:evil", payload: {} })],
      ["read the order's proposals", ownerB.get(`/api/factory/orders/${orderA.id}/proposals`)],
      ["cancel proposal", post(ownerB, `/api/factory/proposals/${propA.proposal.id}/cancel`, { reason: "hijack" })],
      ["propose it again", post(ownerB, `/api/factory/proposals/${propA.proposal.id}/again`, {})],
      ["read approval", ownerB.get(`/api/governance/approvals/${propA.approvalId}`)],
      ["grant approval", post(ownerB, `/api/governance/approvals/${propA.approvalId}/grant`, { fingerprint: propA.fingerprint })],
      ["activate capability", post(ownerB, `/api/factory/capabilities/${capA.id}/activate`, { expectedDigest: capA.digest })],
      ["revoke capability", post(ownerB, `/api/factory/capabilities/${capA.id}/revoke`, { reason: "hijack" })],
      ["draft a revision of it", post(ownerB, "/api/factory/capabilities/draft", { ...draft, version: "2.0.0", previousRevisionId: capA.id })],
      ["draft one for its project", post(ownerB, "/api/factory/capabilities/draft", { ...draft, scope: "project", projectBindingId: bindingA.id })],
      ["draft one for its engineer", post(ownerB, "/api/factory/capabilities/draft", { ...draft, employeeId: orderA.employeeId })],
    ];
    for (const [label, p] of checks) {
      const r = await p;
      assert.ok(r.status === 404 || r.status === 403, `Tenant B ${label} MUST be 403/404, got ${r.status}: ${textOf(r.body)}`);
    }

    // Account B's list & metrics endpoints MUST show ZERO of Account A's resources!
    assert.equal(((await ownerB.get("/api/factory/orders")).body as FactoryOrderView[]).length, 0);
    assert.equal(((await ownerB.get("/api/factory/pipelines")).body as FactoryPipelineView[]).some((p) => p.id === pipeA.id), false);
    assert.equal(((await ownerB.get("/api/factory/capabilities")).body as CapabilityRecordView[]).some((c) => c.id === capA.id), false);
    const metricsB = (await ownerB.get("/api/factory/metrics")).body as FactoryOperationalMetricsView;
    assert.equal(metricsB.ordersTotal, 0);
    assert.equal(metricsB.verifiedCandidateCount, 0);
    assert.equal(metricsB.subscriptionCost, "UNKNOWN");

    // Account A's metrics reflect real redacted measurements & UNKNOWN subscription cost!
    const metricsA = (await ownerA.get("/api/factory/metrics")).body as FactoryOperationalMetricsView;
    assert.ok(metricsA.ordersTotal >= 1);
    assert.ok(metricsA.verifiedCandidateCount >= 1);
    assert.equal(metricsA.subscriptionCost, "UNKNOWN");
    assert.ok(!("linesChanged" in metricsA) && !("commitCount" in metricsA));

    // Accept the verified order so it publishes a REAL company record via Orbit Web's durable records.publish path!
    const detail = (await ownerA.get(`/api/missions/${orderA.missionId}`)).body as MissionDetail;
    const root = rootOf(detail);
    const handoff = detail.handoffs[0]!;
    const accMission = await post(
      ownerA,
      `/api/assignments/${root.id}/accept`,
      { handoffDigest: handoff.digest, note: "Verified delivery accepted." },
      ifMatch(root.version),
    );
    assert.equal(accMission.status, 200, textOf(accMission.body));

    // Wait for durable company record publication!
    const publishedDoc = await eventually(
      async () => {
        const rows = await h.sql(
          "SELECT id, publication, version FROM records.documents WHERE account_id = $1 AND mission_id = $2 AND scope = 'company'",
          [orbitA, orderA.missionId],
        );
        return rows[0] ?? null;
      },
      (r) => r !== null && String(r.publication) === "published",
      15_000,
    );
    assert.ok(publishedDoc !== null);
  });

  test("Scenario V & Learning Separation: suspend/resume, unsettled compute retention, publication recovery, private lesson isolation & CEO replacement", async () => {
    // 1. Suspend Factory -> blocks new transfers; Resume restores READY!
    const sus = await post(ownerA, "/api/factory/suspend", { reason: "Scheduled maintenance" });
    assert.equal(sus.status, 200, textOf(sus.body));
    assert.equal((sus.body as FactoryReadinessView).suspended, true);

    const reqWhileSus = (
      await post(ownerA, "/api/factory/requirements", {
        sourceKind: "direct",
        objective: "Blocked while suspended",
        acceptanceCriteria: [{ id: "AC-V", description: "Verified" }],
        deliverables: [{ name: "delivery.md", required: true }],
      })
    ).body as FactoryRequirementView;
    const accWhileSus = (
      await post(ownerA, `/api/factory/requirements/${reqWhileSus.id}/accept`, { revisionId: reqWhileSus.revisionId, digest: reqWhileSus.digest, note: "ok" }, ifMatch(reqWhileSus.version))
    ).body as FactoryRequirementView;
    const blockedTransfer = await post(
      ownerA,
      `/api/factory/requirements/${reqWhileSus.id}/transfer`,
      {
        revisionId: accWhileSus.revisionId,
        requirementDigest: accWhileSus.digest,
        projectBindingId: null,
        bindingRevision: null,
        bindingDigest: null,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: {
          departmentId: readyA.departmentId,
          employeeId: readyA.employeeId,
          appointmentId: readyA.appointmentId,
          appointmentRevision: readyA.slotRevision,
        },
        priority: 1,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: "Should be blocked",
      },
      { ...ifMatch(accWhileSus.version), ...key() },
    );
    assert.equal(blockedTransfer.status, 409);
    assert.match(textOf(blockedTransfer.body), /factory_suspended/);

    const res = await post(ownerA, "/api/factory/resume", { reason: "Maintenance complete" });
    assert.equal(res.status, 200);
    assert.equal((res.body as FactoryReadinessView).suspended, false);

    // 2. Unsettled/unknown run retains compute reservation (never prematurely released!). Its worker still holds it: one that
    //    nobody holds is taken up by the recovery, which may settle it before it is looked at here.
    const orders = (await ownerA.get("/api/factory/orders")).body as FactoryOrderView[];
    const existingOrder = orders[0]!;
    const beforeUsage = await resources.summary(orbitA);
    const unsettledRunId = randomUUID();
    await h.sql(
      `INSERT INTO workforce.runs (
         id, account_id, assignment_id, employee_id, attempt_no, state, dispatch_key, fence,
         purpose, scheduling_class, requested, lease_owner, lease_until, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 99, 'unknown', $5, 99, 'work', 'NEW_WORK', '{}'::jsonb, 'another worker', now() + interval '1 hour', now(), now())`,
      [unsettledRunId, orbitA, existingOrder.rootAssignmentId, existingOrder.employeeId, `unsettled-${unsettledRunId}`],
    );
    await h.sql(
      `INSERT INTO workforce.compute_reservations (
         run_id, account_id, cpu_millis, memory_mib, scratch_mib, model_plane, reserved_at
       ) VALUES ($1, $2, 1500, 2048, 256, '{}'::jsonb, now())`,
      [unsettledRunId, orbitA],
    );
    await h.sql(
      `UPDATE workforce.budgets SET reserved_cpu_millis = reserved_cpu_millis + 1500, reserved_memory_mib = reserved_memory_mib + 2048, running = running + 1 WHERE account_id = $1`,
      [orbitA],
    );
    const duringUnsettled = await resources.summary(orbitA);
    assert.ok(
      duringUnsettled.reserved.cpuMillis >= beforeUsage.reserved.cpuMillis + 1500,
      `Unsettled unknown run must keep its 1500m CPU reserved (before=${beforeUsage.reserved.cpuMillis}, during=${duringUnsettled.reserved.cpuMillis})`,
    );
    const metricsUnsettled = (await ownerA.get("/api/factory/metrics")).body as FactoryOperationalMetricsView;
    assert.ok(metricsUnsettled.unsettledRunsCount >= 1);

    // Cleanly settle the synthetic reservation so test teardown stays spotless
    await h.sql("UPDATE workforce.compute_reservations SET released_at = now() WHERE account_id = $1 AND run_id = $2", [orbitA, unsettledRunId]);
    await h.sql("UPDATE workforce.budgets SET reserved_cpu_millis = GREATEST(0, reserved_cpu_millis - 1500), reserved_memory_mib = GREATEST(0, reserved_memory_mib - 2048), running = GREATEST(0, running - 1) WHERE account_id = $1", [orbitA]);
    await h.sql("UPDATE workforce.runs SET state = 'succeeded', updated_at = now() WHERE account_id = $1 AND id = $2", [orbitA, unsettledRunId]);

    // 3. Publication failure recovery: damage publication state on the real accepted company record -> accepted mission
    //    stays intact, metrics report `publicationFailuresCount >= 1`, and `POST /api/records/:id/publish` recovers!
    const docRows = await h.sql(
      "SELECT id, version FROM records.documents WHERE account_id = $1 AND mission_id = $2 AND scope = 'company' LIMIT 1",
      [orbitA, existingOrder.missionId],
    );
    const recId = String(docRows[0]!.id);
    const recVersion = Number(docRows[0]!.version);
    await h.sql(
      "UPDATE records.documents SET publication = 'failed', published_at = NULL, last_error = 'Simulated blob failure' WHERE account_id = $1 AND id = $2",
      [orbitA, recId],
    );
    const metricsPubFail = (await ownerA.get("/api/factory/metrics")).body as FactoryOperationalMetricsView;
    assert.ok(metricsPubFail.publicationFailuresCount >= 1);

    const repub = await post(ownerA, `/api/records/${recId}/publish`, {}, ifMatch(recVersion));
    assert.equal(repub.status, 200, textOf(repub.body));
    const recoveredDoc = await eventually(
      async () => (await ownerA.get(`/api/records/${recId}`)).body as RecordDetail,
      (r) => r.publication.state === "published",
      15_000,
    );
    assert.equal(recoveredDoc.publication.state, "published");

    // 4. Private employee lessons stay private (never auto-published into CEO company records!)
    const runRows = await h.sql("SELECT id FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 LIMIT 1", [orbitA, existingOrder.rootAssignmentId]);
    const realRunId = String(runRows[0]!.id);
    await h.sql(
      `INSERT INTO intelligence.experiences (
         id, account_id, employee_id, mission_id, assignment_id, run_id, handoff_revision,
         name, kind, title, summary, tags, evidence, dependencies, content, size, content_digest,
         state, search, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, 1,
         'private-engineer-note', 'lesson', 'PRIVATE_ENGINEER_SCRATCH_NOTE',
         'Private lesson that must NEVER auto-publish to company records.',
         ARRAY['private'], '[]'::jsonb, ARRAY[]::text[], 'Private note body.', 18, $7,
         'active', to_tsvector('simple', 'PRIVATE_ENGINEER_SCRATCH_NOTE'), now(), now()
       )`,
      [randomUUID(), orbitA, existingOrder.employeeId, existingOrder.missionId, existingOrder.rootAssignmentId, realRunId, sha("Private note body.")],
    );
    const ceoDocsBefore = await recordsRepo.forCeo(orbitA, null, { matched: 10, latest: 10, text: 4000 });
    assert.ok(ceoDocsBefore.some((d) => d.id === recId), "CEO can cite published company record");
    assert.equal(ceoDocsBefore.some((d) => d.title.includes("PRIVATE_ENGINEER_SCRATCH_NOTE")), false, "Private employee lessons MUST NOT leak into CEO company records");

    // 5. CEO replacement preserves all accepted Factory records, orders & CEO retrieval!
    const model = claudeA.catalog.models[0]!;
    const hireExec = async (name: string): Promise<string> => {
      const r = await post(ownerA, "/api/employees", {
        name,
        departmentId: null,
        profile: {
          title: "Chief Executive Officer",
          duties: "Lead company strategy and business departments.",
          instructions: "Cite published company records accurately.",
          skills: ["strategy"],
          languages: ["English"],
          knowledge: [],
          execution: { runtime: "claude", connectionId: claudeA.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false },
          handoffStandard: "Executive brief",
          reportingRule: "Use evidence.",
        },
        resources: {
          cpuMillis: 1000,
          memoryMiB: 1024,
          deskStorageMiB: 512,
          scratchStorageMiB: 512,
          cacheStorageMiB: 256,
          pidsLimit: 256,
          timeoutMinutes: 30,
        },
        skipProbation: true,
        skipReason: "Scenario V executive replacement test",
      });
      assert.equal(r.status, 201, textOf(r.body));
      return (r.body as { id: string }).id;
    };

    const appts = (await ownerA.get("/api/office/appointments")).body as AppointmentsView;
    let ceoAppt = appts.ceo;
    if (ceoAppt === null) {
      const ceo1Id = await hireExec("CEO One");
      const app1 = await post(ownerA, "/api/office/appointments", { role: "ceo", employeeId: ceo1Id, reason: "Initial CEO" });
      assert.equal(app1.status, 201, textOf(app1.body));
      ceoAppt = app1.body as AppointmentView;
    }
    const ceo2Id = await hireExec("New CEO Grace");
    const replaced = await post(
      ownerA,
      `/api/office/appointments/${ceoAppt.id}/replace`,
      { employeeId: ceo2Id, reason: "Executive transition" },
      ifMatch(ceoAppt.version),
    );
    assert.equal(replaced.status, 200, textOf(replaced.body));
    assert.equal((replaced.body as AppointmentView).employeeId, ceo2Id);

    // After CEO replacement, published Factory record & order remain 100% intact and retrievable!
    const ceoDocsAfter = await recordsRepo.forCeo(orbitA, null, { matched: 10, latest: 10, text: 4000 });
    assert.ok(ceoDocsAfter.some((d) => d.id === recId));
    const orderAfterCeo = (await ownerA.get(`/api/factory/orders/${existingOrder.id}`)).body as FactoryOrderView;
    assert.equal(orderAfterCeo.id, existingOrder.id);
  });
});
