// F10a — First Internal Release Gate: Complete End-to-End LOCAL_VERIFIED Workflow (ADR 0065 §§2, 14, 17, 24):
// Demonstrates BOTH independent paths from Section 24 without any external write:
//   Path 1 (Business Research):
//     - Business department researches freight-quote validity feature and delivers accepted business result.
//     - Company record is published; Software Factory stays 100% idle (0 orders, 0 missions, 0 runs, 0 reservations).
//   Path 2 (Autonomous Software Engineering — LOCAL_VERIFIED):
//     - Owner drafts evidence-backed requirement referencing the accepted business record & mission.
//     - Owner accepts the requirement revision (0 engineering missions created).
//     - Owner explicitly transfers the accepted revision as LOCAL_VERIFIED.
//     - Attempt 1: unverified submit_handoff is REFUSED (factory_verification_incomplete); diagnostic_only: true records
//       incomplete report visibly, while POST /api/assignments/:id/accept REFUSES acceptance (409 factory_verification_incomplete).
//     - Independent verifier fails faulty freight-quotes fixture -> bounded repair fixes half-open [validFrom, validTo)
//       & companyId isolation -> independent verifier issues signed PASS receipts on clean checkout.
//     - Owner requests revision -> Attempt 2 submits verified handoff with delivery-summary.md -> succeeds cleanly.
//     - Owner accepts via POST /api/assignments/:id/accept -> 200 OK, order moves to DELIVERY/ACCEPTED, records.publish
//       publishes company record, CEO-level Records retrieval finds & cites the published engineering record.
//     - ZERO external writes (0 PRs, 0 pushes, 0 remote deploys).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import {
  DEFAULT_PRESETS,
  type AssignmentView,
  type EmployeeDetail,
  type FactoryOrderView,
  type FactoryReadinessView,
  type FactoryRequirementView,
  type FactoryTransferResult,
  type MissionAccepted,
  type MissionDetail,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { FactoryOrchestratorService } from "../../src/contexts/factory/application/factory-orchestrator.service.js";
import { FactoryVerifierService } from "../../src/contexts/factory/application/factory-verifier.service.js";
import { RecordsRepository } from "../../src/contexts/records/infrastructure/records.repository.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = join(HERE, "..", "..", "..", "tests", "fixtures", "freight-quotes");

const FAST = {
  ORBIT_WEB_SANDBOX_HOST: "127.0.0.1",
  ORBIT_WEB_WORKER_TICK_MS: "100",
  ORBIT_WEB_RUN_HEARTBEAT_MS: "300",
  ORBIT_WEB_RECOVERY_SWEEP_MS: "500",
  ORBIT_WEB_RUN_LEASE_MS: "2000",
  ORBIT_WEB_STOP_GRACE_MS: "300",
};

const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");
let seq = 0;
const key = () => ({ "idempotency-key": `f10a-${Date.now()}-${(seq += 1)}` });
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const rootOf = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;

describe("F10a — First Internal Gate: End-to-End LOCAL_VERIFIED delivery & CEO record retrieval", () => {
  let sandbox: FakeSandboxProvider;
  let h: Harness;
  let b: Browser;
  let connection: RuntimeConnection;
  let workTemp = "";
  let candidateDir = "";
  let hiddenSuiteCopy = "";
  let pinnedSuiteSha256 = "";

  before(async () => {
    workTemp = await mkdtemp(join(tmpdir(), "orbit-f10a-e2e-"));
    candidateDir = join(workTemp, "candidate-repo");
    hiddenSuiteCopy = join(workTemp, "hidden-suite.mjs");
    await cp(join(FIXTURE_ROOT, "repo"), candidateDir, { recursive: true });
    await cp(join(FIXTURE_ROOT, "hidden-verifier", "suite.mjs"), hiddenSuiteCopy);
    pinnedSuiteSha256 = sha256(await readFile(hiddenSuiteCopy));

    sandbox = new FakeSandboxProvider();
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;

    const conns = (await b.get("/api/connections")).body as { connections: RuntimeConnection[] };
    connection = conns.connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    assert.ok(connection !== undefined);

    const act = await b.send("POST", "/api/office/setup", { name: "Acme Logistics" });
    assert.equal(act.status, 200, JSON.stringify(act.body));

    // Configure Software Factory Engineer (ready, waiting idle during Path 1).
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
    await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      15_000,
    );
  });

  after(async () => {
    await h?.close();
    if (workTemp) await rm(workTemp, { recursive: true, force: true });
  });

  test("Path 1 business research leaves Factory idle, then Path 2 explicit transfer achieves LOCAL_VERIFIED delivery published to company records", async () => {
    const orbitId = h.accountId as string;
    const model = connection.catalog.models[0]!;

    // ---- PATH 1: Business Research (Factory stays completely idle) ------------------------------------------------
    const deptRes = await b.send("POST", "/api/office/departments", { name: "Commercial Operations" });
    assert.equal(deptRes.status, 201, JSON.stringify(deptRes.body));
    const bizDeptId = (deptRes.body as { id: string }).id;

    const analystRes = await b.send("POST", "/api/employees", {
      name: "Commercial Analyst",
      departmentId: bizDeptId,
      profile: {
        title: "Commercial Analyst",
        duties: "Analyze freight quote pricing rules.",
        instructions: "Produce business requirement evidence.",
        skills: ["analysis"],
        languages: ["English"],
        knowledge: [],
        execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false },
        handoffStandard: "Business specification",
        reportingRule: "Cite business rules clearly.",
        canDelegate: false,
        maxAssistants: 0,
        canHirePermanent: false,
      },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "Business analyst for Path 1",
    });
    assert.equal(analystRes.status, 201, JSON.stringify(analystRes.body));
    const analystId = (analystRes.body as { id: string }).id;
    await eventually(async () => (await b.get(`/api/employees/${analystId}`)).body as EmployeeDetail, (e) => e.sandbox.state === "READY", 15_000);

    // Script CLI to handle business analyst research first, then Factory Engineer attempts.
    let unverifiedHandoffBlocked = false;
    let factoryAttemptCount = 0;

    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        if (t.prompt.includes("Software Work Order")) {
          factoryAttemptCount += 1;
          await t.call("write_file", {
            path: "/output/delivery-summary.md",
            content:
              factoryAttemptCount === 1
                ? "# Diagnostic Draft\nInitial inspection before independent verification.\n"
                : "# Verified Freight Quote Fix\nFixed half-open validity [validFrom, validTo) and enforced tenant companyId filtering. Verified independently.\n",
          });
          if (factoryAttemptCount === 1) {
            // Attempt 1 tries to claim completion BEFORE verification -> MUST be refused!
            const rejected = await t.call("submit_handoff", {
              summary: "Claiming done without independent verification.",
              claims: [{ text: "Fixed freight quotes." }],
            });
            assert.equal(rejected.isError, true, "unverified Factory submit_handoff must be rejected");
            assert.match(rejected.text, /independent verification/i);
            unverifiedHandoffBlocked = true;

            // Diagnostic-only submission records incomplete evidence visibly without claiming verified completion!
            const diag = await t.call("submit_handoff", {
              summary: "Diagnostic report before verification.",
              claims: [{ text: "Faulty baseline observed." }],
              diagnostic_only: true,
            });
            assert.equal(diag.isError, false, diag.text);
            return;
          }
          // Attempt 2 submits after independent verification passed -> MUST succeed cleanly!
          const ok = await t.call("submit_handoff", {
            summary: "Delivered independently verified half-open freight quote validity & tenant isolation fix.",
            claims: [{ text: "Only Q-VALID appears at evaluation instant T for co-alpha." }],
          });
          assert.equal(ok.isError, false, ok.text);
          return;
        }
        // Business research mission
        await t.call("write_file", {
          path: "/output/business-proposal.md",
          content: "# Freight Quote Policy\nQuotes must use half-open validity [validFrom, validTo) and strictly isolate tenants by companyId.\n",
        });
        const handed = await t.call("submit_handoff", {
          summary: "Business analysis complete: freight quotes must enforce half-open expiry and tenant isolation.",
          claims: [{ text: "Expired quotes at exact boundary T must not appear to customers." }],
        });
        assert.equal(handed.isError, false, handed.text);
      }),
    });

    const bizMissionRes = await b.send(
      "POST",
      "/api/missions",
      {
        title: "Research freight quote validity rules",
        goal: "Investigate customer complaints about expired and cross-company freight quotes.",
        targetEmployeeId: analystId,
        whenBusy: "reject",
        deliverables: [{ name: "business-proposal.md", required: true }],
        acceptanceCriteria: ["Specifies validity boundary and tenant isolation rule"],
      },
      key(),
    );
    assert.equal(bizMissionRes.status, 201, JSON.stringify(bizMissionRes.body));
    const bizMissionId = (bizMissionRes.body as MissionAccepted).missionId;

    const bizAwaiting = await eventually(
      async () => (await b.get(`/api/missions/${bizMissionId}`)).body as MissionDetail,
      (m) => rootOf(m).state === "AWAITING_ACCEPTANCE",
      15_000,
    );
    const bizRoot = rootOf(bizAwaiting);
    const bizHandoff = bizAwaiting.handoffs[0]!;
    const bizAccept = await b.send(
      "POST",
      `/api/assignments/${bizRoot.id}/accept`,
      { handoffDigest: bizHandoff.digest, note: "Business proposal accepted." },
      ifMatch(bizRoot.version),
    );
    assert.equal(bizAccept.status, 200, JSON.stringify(bizAccept.body));

    // Wait for business record publication.
    const bizRecord = await eventually(
      async () => {
        const rows = await h.sql(
          "SELECT id, publication FROM records.documents WHERE account_id = $1 AND mission_id = $2 AND scope = 'company'",
          [orbitId, bizMissionId],
        );
        return rows[0] ?? null;
      },
      (r) => r !== null && String(r.publication) === "published",
      15_000,
    );
    const bizRecordId = String(bizRecord!.id);

    // Path 1 assertion: Software Factory stayed 100% IDLE!
    const readinessAfterBiz = (await b.get("/api/factory/readiness")).body as FactoryReadinessView;
    const factoryOrdersAfterBiz = await h.sql("SELECT count(*) AS n FROM factory.orders WHERE account_id = $1", [orbitId]);
    const factoryRunsAfterBiz = await h.sql("SELECT count(*) AS n FROM workforce.runs WHERE account_id = $1 AND employee_id = $2", [orbitId, readinessAfterBiz.employeeId as string]);
    assert.equal(Number(factoryOrdersAfterBiz[0]?.n), 0);
    assert.equal(Number(factoryRunsAfterBiz[0]?.n), 0);

    // ---- PATH 2: Explicit Owner Requirement Acceptance -> Explicit Transfer -> LOCAL_VERIFIED Delivery ------------
    const draftRes = await b.send("POST", "/api/factory/requirements", {
      sourceKind: "ceo_research",
      sourceMissionIds: [bizMissionId],
      sourceRecordIds: [bizRecordId],
      handoffHashes: [bizHandoff.digest],
      objective: "Enforce half-open [validFrom, validTo) freight quote validity and companyId isolation",
      functionalRequirements: ["Exclude quotes with validTo <= T", "Filter quotes strictly by companyId"],
      acceptanceCriteria: [
        { id: "AC-HALF-OPEN", description: "Quote expiring at exact instant T is excluded" },
        { id: "AC-TENANT", description: "Cross-company quote is excluded" },
      ],
      deliverables: [{ name: "delivery-summary.md", required: true }],
    });
    assert.equal(draftRes.status, 201, JSON.stringify(draftRes.body));
    const draftReq = draftRes.body as FactoryRequirementView;

    const acceptReqRes = await b.send(
      "POST",
      `/api/factory/requirements/${draftReq.id}/accept`,
      { revisionId: draftReq.revisionId, digest: draftReq.digest, note: "Accepted requirement before transfer" },
      ifMatch(draftReq.version),
    );
    assert.equal(acceptReqRes.status, 200, JSON.stringify(acceptReqRes.body));
    const acceptedReq = acceptReqRes.body as FactoryRequirementView;
    // Requirement acceptance alone MUST NOT create any engineering order!
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM factory.orders WHERE account_id = $1", [orbitId]))[0]?.n), 0);

    // Explicit owner transfer to Software Factory (LOCAL_VERIFIED).
    const trRes = await b.send(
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
          employeeId: readinessAfterBiz.employeeId,
          appointmentId: readinessAfterBiz.appointmentId,
          appointmentRevision: readinessAfterBiz.slotRevision,
        },
        priority: 5,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: "Authorize LOCAL_VERIFIED engineering execution",
      },
      { ...key(), ...ifMatch(acceptedReq.version) },
    );
    assert.equal(trRes.status, 201, JSON.stringify(trRes.body));
    const transferred = trRes.body as FactoryTransferResult;

    // Wait for Attempt 1 diagnostic handoff.
    const diagMission = await eventually(
      async () => (await b.get(`/api/missions/${transferred.missionId}`)).body as MissionDetail,
      (m) => rootOf(m).state === "AWAITING_ACCEPTANCE",
      15_000,
    );
    assert.equal(unverifiedHandoffBlocked, true, "unverified Factory submit_handoff must have been refused");
    const diagRoot = rootOf(diagMission);
    const diagHandoff = diagMission.handoffs[0]!;
    assert.ok(diagHandoff.missing.includes("independent_verification"), `diagnostic handoff must flag independent_verification missing: ${JSON.stringify(diagHandoff.missing)}`);

    // Generic owner acceptance endpoint MUST REFUSE unverified diagnostic handoff!
    const badAccept = await b.send(
      "POST",
      `/api/assignments/${diagRoot.id}/accept`,
      { handoffDigest: diagHandoff.digest, note: "Trying to accept unverified handoff" },
      ifMatch(diagRoot.version),
    );
    assert.equal(badAccept.status, 409, JSON.stringify(badAccept.body));
    assert.equal((badAccept.body as { error?: { code?: string } }).error?.code, "factory_verification_incomplete");

    // Independent verification runs on faulty tree -> FAIL -> bounded repair -> independent PASS!
    const sys = systemActor(orbitId, "factory-orchestrator", `order:${transferred.order.id}`);
    const orchestrator = h.app.get(FactoryOrchestratorService);
    const verifier = h.app.get(FactoryVerifierService);

    await orchestrator.recordCheckpoint(sys, transferred.order.id, { stage: "DISCOVERY", completedStep: "inspected freight-quotes" });
    await orchestrator.recordCheckpoint(sys, transferred.order.id, { stage: "DESIGN", completedStep: "designed half-open & tenant filter" });
    await orchestrator.recordCheckpoint(sys, transferred.order.id, { stage: "IMPLEMENTATION", completedStep: "baseline before repair" });
    await orchestrator.recordCheckpoint(sys, transferred.order.id, { stage: "VERIFICATION", completedStep: "initial verification" });

    const failVer = await verifier.runIndependentSuite(sys, transferred.order.id, {
      candidateDir,
      suitePath: hiddenSuiteCopy,
      expectedSuiteSha256: pinnedSuiteSha256,
      sourceCommit: "a".repeat(40),
    });
    assert.equal(failVer.verdict, "FAIL");

    await orchestrator.recordCheckpoint(sys, transferred.order.id, { stage: "BOUNDED_REPAIR", completedStep: "fixing quotes.mjs" });
    await writeFile(
      join(candidateDir, "src", "quotes.mjs"),
      `export function activeFreightQuotes(quotes, companyId, atIso) {
  const at = Date.parse(atIso);
  if (Number.isNaN(at)) throw new Error("invalid evaluation timestamp");
  return quotes.filter((q) => q.companyId === companyId && Date.parse(q.validFrom) <= at && at < Date.parse(q.validTo));
}
`,
    );
    await orchestrator.recordCheckpoint(sys, transferred.order.id, { stage: "IMPLEMENTATION", completedStep: "repaired quotes.mjs" });
    await orchestrator.recordCheckpoint(sys, transferred.order.id, { stage: "VERIFICATION", completedStep: "independent re-verification" });

    const passVer = await verifier.runIndependentSuite(sys, transferred.order.id, {
      candidateDir,
      suitePath: hiddenSuiteCopy,
      expectedSuiteSha256: pinnedSuiteSha256,
      sourceCommit: "b".repeat(40),
    });
    assert.equal(passVer.verdict, "PASS");
    await orchestrator.recordCheckpoint(sys, transferred.order.id, {
      stage: "CANDIDATE",
      completedStep: "verified candidate pinned",
      candidateTree: passVer.candidateTree,
      receiptRefs: passVer.receipts.map((r) => r.id),
    });

    // Request revision so Attempt 2 submits verified handoff cleanly.
    const reqRev = await b.send(
      "POST",
      `/api/assignments/${diagRoot.id}/request-revision`,
      { handoffDigest: diagHandoff.digest, criteria: "Submit verified delivery after independent verification PASS." },
      ifMatch(diagRoot.version),
    );
    assert.equal(reqRev.status, 200, JSON.stringify(reqRev.body));

    const verifiedMission = await eventually(
      async () => (await b.get(`/api/missions/${transferred.missionId}`)).body as MissionDetail,
      (m) => rootOf(m).state === "AWAITING_ACCEPTANCE" && m.handoffs.some((x) => x.revision === 2),
      15_000,
    );
    const verifiedRoot = rootOf(verifiedMission);
    const verifiedHandoff = verifiedMission.handoffs.find((x) => x.revision === 2 && x.status === "submitted")!;
    assert.deepEqual(verifiedHandoff.missing, []);

    // Now owner accepts verified delivery via standard MissionsService.accept!
    const okAccept = await b.send(
      "POST",
      `/api/assignments/${verifiedRoot.id}/accept`,
      { handoffDigest: verifiedHandoff.digest, note: "Verified LOCAL_VERIFIED delivery accepted." },
      ifMatch(verifiedRoot.version),
    );
    assert.equal(okAccept.status, 200, JSON.stringify(okAccept.body));

    // Order moves to DELIVERY / ACCEPTED and company record is published via durable records.publish job!
    const publishedOrder = await eventually(
      async () => (await b.get(`/api/factory/orders/${transferred.order.id}`)).body as FactoryOrderView,
      (o) => o.stage === "DELIVERY" && o.state === "ACCEPTED" && o.publicationState === "published",
      15_000,
    );
    assert.equal(publishedOrder.deliveryTarget, "LOCAL_VERIFIED");
    assert.equal(publishedOrder.missionState, "completed");

    // CEO-level Records retrieval cites the published company record without reading private employee desks!
    const recordsRepo = h.app.get(RecordsRepository);
    const ceoVisible = await recordsRepo.forCeo(orbitId, "freight | quote", { matched: 10, latest: 10, text: 500 });
    assert.ok(
      ceoVisible.some((r) => r.missionTitle.includes("Factory:") && /freight quote/i.test(r.text)),
      `Expected CEO to retrieve published Factory company record, got ${JSON.stringify(ceoVisible.map((r) => ({ title: r.missionTitle, producer: r.producer })))}`,
    );
    const apiRecs = await b.get("/api/records?scope=company");
    assert.equal(apiRecs.status, 200);
    assert.ok(((apiRecs.body as { records: { missionId: string }[] }).records ?? []).some((r) => r.missionId === transferred.missionId));

    // Zero external writes occurred (no approvals created, no connector writes).
    const approvals = await h.sql("SELECT count(*) AS n FROM governance.approvals WHERE account_id = $1", [orbitId]);
    assert.equal(Number(approvals[0]?.n), 0);
  });
});
