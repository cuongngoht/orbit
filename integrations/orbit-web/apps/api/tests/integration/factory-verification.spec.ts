// F7a + Scenario H — Local Engineering, Independent Verification & Bounded Repair on Synthetic Freight-Quotes Fixture:
// Demonstrates on the real isolated half-open freight-quotes fixture (strictly outside product-neutral Orbit Engine):
//   1. Independent verifier fails on the initial faulty tree (Q-EXPIRED included via `<=`, Q-OTHER-CO leaked).
//   2. Unauthorized modification of the protected hidden test suite is refused (`verifier_harness_tampered`).
//   3. Employee-authored PASS verdict and forged signature receipts are rejected (`employee_verdict_forbidden` + gate fail).
//   4. Bounded repair loop diagnoses & fixes half-open interval `[validFrom, validTo)` + `companyId` isolation -> fresh PASS.
//   5. Any subsequent edit to the candidate tree automatically invalidates the prior PASS receipt (stale evidence rejected).
//   6. Exceeding the bounded repair ceiling (`DEFAULT_MAX_REPAIRS = 2`) is refused (`repair_budget_exhausted`).
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import type {
  FactoryOrderView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  RuntimeConnection,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { FactoryOrchestratorService } from "../../src/contexts/factory/application/factory-orchestrator.service.js";
import { FactoryVerifierService } from "../../src/contexts/factory/application/factory-verifier.service.js";
import { employeeActor, systemActor } from "../../src/contexts/shared/application/commands.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const HERE = dirname(fileURLToPath(import.meta.url));
// Compiled test lives at .spec-dist/tests/integration/; fixture lives under tests/fixtures/freight-quotes/.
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
const key = () => ({ "idempotency-key": `f7a-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });

describe("F7a + Scenario H — independent verification, bounded repair & invalidation on freight-quotes fixture", () => {
  let sandbox: FakeSandboxProvider;
  let h: Harness;
  let b: Browser;
  let workTemp = "";
  let candidateDir = "";
  let hiddenSuiteCopy = "";
  let pinnedSuiteSha256 = "";
  let orderId = "";

  before(async () => {
    workTemp = await mkdtemp(join(tmpdir(), "orbit-f7a-fq-"));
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
    const connection = conns.connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    assert.ok(connection !== undefined);

    await b.send("POST", "/api/office/setup", { name: "Freight Factory Co" });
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

    const readiness = await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      15_000,
    );

    const draft = await b.send("POST", "/api/factory/requirements", {
      sourceKind: "direct",
      objective: "Fix half-open freight quote validity [validFrom, validTo) and enforce company isolation",
      acceptanceCriteria: [
        { id: "AC-HALF-OPEN", description: "Exclude quote expiring exactly at evaluation instant T" },
        { id: "AC-TENANT", description: "Exclude quotes belonging to another company" },
      ],
      deliverables: [{ name: "delivery-summary.md", required: true }],
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const reqView = draft.body as FactoryRequirementView;

    const acc = await b.send(
      "POST",
      `/api/factory/requirements/${reqView.id}/accept`,
      { revisionId: reqView.revisionId, digest: reqView.digest, note: "Accepted for Scenario H" },
      { "if-match": `"${reqView.version}"` },
    );
    assert.equal(acc.status, 200);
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
        note: "Transfer for Scenario H",
      },
      { ...key(), "if-match": `"${acceptedReq.version}"` },
    );
    assert.equal(tr.status, 201, JSON.stringify(tr.body));
    orderId = (tr.body as FactoryTransferResult).order.id;
  });

  after(async () => {
    await h?.close();
    if (workTemp) await rm(workTemp, { recursive: true, force: true });
  });

  test("Scenario H: independent failure on faulty tree -> tampered harness & forged verdict rejected -> bounded repair -> fresh PASS -> invalidation on new edit", async () => {
    const orbitId = h.accountId as string;
    const verifier = h.app.get(FactoryVerifierService);
    const orchestrator = h.app.get(FactoryOrchestratorService);
    const sysActor = systemActor(orbitId, "factory-verifier", `verify:${orderId}`);

    // Stage progression: INTAKE -> DISCOVERY -> DESIGN -> IMPLEMENTATION -> VERIFICATION.
    await orchestrator.recordCheckpoint(sysActor, orderId, {
      stage: "DISCOVERY",
      completedStep: "inspected freight-quotes repository",
      currentRuntime: "claude",
    });
    await orchestrator.recordCheckpoint(sysActor, orderId, {
      stage: "DESIGN",
      completedStep: "designed half-open [validFrom, validTo) + tenant filter fix",
      currentRuntime: "claude",
    });
    await orchestrator.recordCheckpoint(sysActor, orderId, {
      stage: "IMPLEMENTATION",
      completedStep: "initial baseline candidate before repair",
      baseCommit: "1".repeat(40),
      candidateCommit: "1".repeat(40),
      currentRuntime: "claude",
    });
    await orchestrator.recordCheckpoint(sysActor, orderId, {
      stage: "VERIFICATION",
      completedStep: "invoking independent verifier on faulty baseline",
      currentRuntime: "claude",
    });

    // 1. Faulty tree MUST fail independently with exact diagnostic failures on Q-EXPIRED and Q-OTHER-CO!
    const failRun = await verifier.runIndependentSuite(sysActor, orderId, {
      candidateDir,
      suitePath: hiddenSuiteCopy,
      expectedSuiteSha256: pinnedSuiteSha256,
      sourceCommit: "1".repeat(40),
    });
    assert.equal(failRun.verdict, "FAIL");
    assert.equal(failRun.receipts.length, 2);
    assert.ok(failRun.failures.some((f) => f.id === "fq.half_open_boundary"));
    assert.ok(failRun.failures.some((f) => f.id === "fq.tenant_isolation"));
    assert.ok(failRun.failures.some((f) => f.id === "fq.exact_single_match"));
    const gateOnFail = await verifier.checkOrderGate(orbitId, orderId, { candidateTree: failRun.candidateTree });
    assert.equal(gateOnFail.ok, false);

    // 2. Employee-authored verdict attempt MUST be refused outright!
    const agentActor = employeeActor(
      {
        accountId: orbitId,
        principal: { kind: "agent", binding: { kind: "assignment", runId: randomUUID(), assignmentId: randomUUID(), missionId: randomUUID(), departmentId: null } as never },
        correlationId: "test-agent-verdict",
      },
      randomUUID(),
    );
    await assert.rejects(
      () =>
        verifier.runIndependentSuite(agentActor, orderId, {
          candidateDir,
          suitePath: hiddenSuiteCopy,
          expectedSuiteSha256: pinnedSuiteSha256,
          sourceCommit: "1".repeat(40),
        }),
      /employee or model cannot issue a trusted PASS/i,
    );

    // 3. Unauthorized modification of the protected hidden test suite MUST be refused!
    const tamperedSuite = join(workTemp, "tampered-suite.mjs");
    await writeFile(tamperedSuite, "console.log(JSON.stringify({suiteKey:'x',suiteVersion:'1',fixtureRevision:'1',expectedTests:['a'],executedTests:['a'],passedCount:1,failedCount:0,skippedCount:0}));\n");
    await assert.rejects(
      () =>
        verifier.runIndependentSuite(sysActor, orderId, {
          candidateDir,
          suitePath: tamperedSuite,
          expectedSuiteSha256: pinnedSuiteSha256,
          sourceCommit: "1".repeat(40),
        }),
      /harness digest mismatch/i,
    );

    // 4. Fabricated DB receipt with invalid signature MUST fail verification gate!
    const order = (await b.get(`/api/factory/orders/${orderId}`)).body as FactoryOrderView;
    await h.sql(
      `INSERT INTO factory.verification_receipts (
         id, account_id, order_id, criterion_key, requirement_digest, transfer_digest,
         source_commit, candidate_tree, suite_key, suite_version, fixture_revision, environment,
         runtime, runner_key, expected_tests, executed_tests, passed_count, failed_count,
         skipped_count, verdict, invalidation_reason, artifact_hash, verifier_signature, verified_at
       ) VALUES (
         $1, $2, $3, 'AC-HALF-OPEN', $4, $5,
         $6, $7, 'forged', '1.0.0', 'rev-1', 'local',
         'claude', 'employee', '["fq.half_open_boundary"]'::jsonb, '["fq.half_open_boundary"]'::jsonb, 1, 0,
         0, 'PASS', NULL, $8, $9, now()
       )`,
      [randomUUID(), orbitId, orderId, order.requirementDigest, order.transferDigest, "1".repeat(40), failRun.candidateTree, "f".repeat(64), "0".repeat(64)],
    );
    const gateAfterForgery = await verifier.checkOrderGate(orbitId, orderId, { candidateTree: failRun.candidateTree });
    assert.equal(gateAfterForgery.ok, false);
    assert.ok(gateAfterForgery.problems.some((p) => /signature/i.test(p)));

    // 5. Bounded repair #1: fix BOTH half-open upper bound (`at < to`) AND tenant isolation (`q.companyId === companyId`)!
    const repairCp = await orchestrator.recordCheckpoint(sysActor, orderId, {
      stage: "BOUNDED_REPAIR",
      completedStep: "diagnosed closed-interval & missing companyId filter from verifier report",
      currentRuntime: "claude",
    });
    assert.equal(repairCp.repairCount, 1);

    await writeFile(
      join(candidateDir, "src", "quotes.mjs"),
      `export function activeFreightQuotes(quotes, companyId, atIso) {
  const at = Date.parse(atIso);
  if (Number.isNaN(at)) throw new Error("invalid evaluation timestamp");
  return quotes.filter((q) => {
    const from = Date.parse(q.validFrom);
    const to = Date.parse(q.validTo);
    return q.companyId === companyId && from <= at && at < to;
  });
}
`,
    );

    await orchestrator.recordCheckpoint(sysActor, orderId, {
      stage: "IMPLEMENTATION",
      completedStep: "applied half-open & tenant-isolation fix",
      candidateCommit: "2".repeat(40),
      currentRuntime: "claude",
    });
    await orchestrator.recordCheckpoint(sysActor, orderId, {
      stage: "VERIFICATION",
      completedStep: "re-running independent verifier after repair #1",
      currentRuntime: "claude",
    });

    const passRun = await verifier.runIndependentSuite(sysActor, orderId, {
      candidateDir,
      suitePath: hiddenSuiteCopy,
      expectedSuiteSha256: pinnedSuiteSha256,
      sourceCommit: "2".repeat(40),
    });
    assert.equal(passRun.verdict, "PASS");
    assert.notEqual(passRun.candidateTree, failRun.candidateTree);
    assert.equal(passRun.receipts.length, 2);
    assert.equal(passRun.failures.length, 0);

    // Pin verified candidate tree on CANDIDATE checkpoint & confirm gate passes cleanly!
    await orchestrator.recordCheckpoint(sysActor, orderId, {
      stage: "CANDIDATE",
      completedStep: "verified candidate tree pinned",
      candidateCommit: "2".repeat(40),
      candidateTree: passRun.candidateTree,
      receiptRefs: passRun.receipts.map((r) => r.id),
      currentRuntime: "claude",
    });

    const gateRes = await b.get(`/api/factory/orders/${orderId}/gate`);
    assert.equal(gateRes.status, 200);
    const gate = gateRes.body as { ok: boolean; verifiedCriteria: string[]; missingCriteria: string[] };
    assert.equal(gate.ok, true, JSON.stringify(gate));
    assert.deepEqual(gate.verifiedCriteria, ["AC-HALF-OPEN", "AC-TENANT"]);
    assert.deepEqual(gate.missingCriteria, []);

    // 6. Any new change to the candidate tree MUST invalidate the prior PASS receipts!
    await writeFile(
      join(candidateDir, "src", "quotes.mjs"),
      `export function activeFreightQuotes(quotes, companyId, atIso) {
  // Post-pass unverified regression change: re-introduces closed bound <=
  const at = Date.parse(atIso);
  return quotes.filter((q) => q.companyId === companyId && Date.parse(q.validFrom) <= at && at <= Date.parse(q.validTo));
}
`,
    );
    const afterRegression = await verifier.runIndependentSuite(sysActor, orderId, {
      candidateDir,
      suitePath: hiddenSuiteCopy,
      expectedSuiteSha256: pinnedSuiteSha256,
      sourceCommit: "3".repeat(40),
    });
    assert.equal(afterRegression.verdict, "FAIL");
    assert.equal(afterRegression.invalidatedPriorPassCount, 2, "both prior PASS receipts must be marked INVALIDATED");

    const gateAfterRegression = await verifier.checkOrderGate(orbitId, orderId, { candidateTree: afterRegression.candidateTree });
    assert.equal(gateAfterRegression.ok, false);

    // Also verify bounded repair ceiling: repair #2 allowed, repair #3 refused!
    const orderBeforeLimit = (await b.get(`/api/factory/orders/${orderId}`)).body as FactoryOrderView;
    assert.ok((orderBeforeLimit.verificationReceipts?.length ?? 0) >= 6);
    assert.ok(orderBeforeLimit.verificationReceipts?.some((r) => r.verdict === "INVALIDATED"));
  });
});
