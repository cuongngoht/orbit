import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { FactoryOrderView } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import type { OfficeGovernance } from "../../shared/application/commands.js";
import type { Outbox } from "../../shared/infrastructure/outbox.js";
import { buildFactoryDeliveryReview, FACTORY_HANDOFF_EVIDENCE_HEADING } from "../domain/delivery-review.js";
import type { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FactoryVerifierService } from "./factory-verifier.service.js";

function sampleOrder(over: Partial<FactoryOrderView> = {}): FactoryOrderView {
  const base: FactoryOrderView = {
    id: "ord-1",
    requirementId: "req-1",
    sourceRevisionId: "rev-1",
    transferDecisionId: "td-1",
    missionId: "msn-1",
    rootAssignmentId: "asg-1",
    employeeId: "emp-sf",
    departmentId: "dept-sf",
    deliveryTarget: "PR_VERIFIED",
    requirementDigest: "a".repeat(64),
    transferDigest: "b".repeat(64),
    projectBindingId: "bind-1",
    bindingRevision: 1,
    mandatoryChecks: ["unit"],
    excludedStages: [],
    stage: "CANDIDATE",
    state: "EXECUTING",
    assignmentState: "RUNNING",
    missionState: "open",
    checkpoints: [
      {
        id: "cp-1",
        orderId: "ord-1",
        assignmentId: "asg-1",
        fence: 1,
        orderDigest: "b".repeat(64),
        requirementDigest: "a".repeat(64),
        stage: "CANDIDATE",
        completedStep: "Verified candidate pinned",
        nextPrecondition: null,
        candidateRef: "feat/phase0",
        baseCommit: "1".repeat(40),
        candidateCommit: "2".repeat(40),
        candidateTree: "3".repeat(40),
        inputPins: {},
        engineDigest: null,
        adapterDigests: {},
        receiptRefs: ["vr-1"],
        consumedBudgets: {},
        currentRuntime: "claude",
        waitingReason: null,
        pendingDecisionKey: null,
        externalOpRef: null,
        repairCount: 0,
        createdAt: "2026-12-18T08:00:00.000Z",
      },
    ],
    receipts: [],
    verificationReceipts: [
      {
        id: "vr-1",
        orderId: "ord-1",
        criterionKey: "AC-1",
        requirementDigest: "a".repeat(64),
        transferDigest: "b".repeat(64),
        sourceCommit: "1".repeat(40),
        candidateTree: "3".repeat(40),
        suiteKey: "control-plane-sandbox-verifier",
        suiteVersion: "1.0.0",
        fixtureRevision: "111111111111",
        environment: "sandbox-clean-archive",
        runtime: "claude",
        runnerKey: "sandbox-verifier-v22",
        expectedTests: ["build", "unit"],
        executedTests: ["build", "unit"],
        passedCount: 15,
        failedCount: 0,
        skippedCount: 0,
        verdict: "PASS",
        invalidationReason: null,
        artifactHash: "4".repeat(64),
        verifierSignature: "5".repeat(64),
        verifiedAt: "2026-12-18T08:01:00.000Z",
      },
    ],
    evidence: [
      {
        id: "ev-1",
        orderId: "ord-1",
        criterionKey: null,
        classification: "VERIFIED",
        sourceKind: "control_plane.sandbox_verification",
        environment: "sandbox-clean-archive",
        revision: "2".repeat(40),
        observedAt: "2026-12-18T08:01:00.000Z",
        freshnessSeconds: 86_400,
        redactedRef: "verify-artifact://4444",
        summary: "PASS on feat/phase0 (tree 333333333333): build (build): PASS [pass=1, fail=0, skip=0, exit=0, ms=300, cmd=`npm run build`, digest=aaaa11112222] | unit (unit_test): PASS [pass=14, fail=0, skip=0, exit=0, ms=500, cmd=`npm test`, digest=bbbb33334444]",
        conflictWithId: null,
        recordedBy: "system:factory-verifier",
        createdAt: "2026-12-18T08:01:00.000Z",
      },
    ],
    actions: [],
    publicationState: null,
    createdBy: "owner",
    createdAt: "2026-12-18T07:50:00.000Z",
    updatedAt: "2026-12-18T08:01:00.000Z",
    ...over,
  };
  return {
    ...base,
    deliveryReview: buildFactoryDeliveryReview({
      id: base.id,
      deliveryTarget: base.deliveryTarget,
      stage: base.stage,
      state: base.state,
      checkpoints: base.checkpoints,
      verificationReceipts: base.verificationReceipts ?? [],
      evidence: base.evidence ?? [],
      actions: base.actions,
    }),
  };
}

function makeVerifier(order: FactoryOrderView | null) {
  const config = { sourceEnv: {}, accessToken: "test-secret" } as unknown as AppConfig;
  const repo = {
    orderForAssignment: async () =>
      order === null
        ? null
        : {
            id: order.id,
            missionId: order.missionId,
            employeeId: order.employeeId,
            departmentId: order.departmentId,
            stage: order.stage,
            state: order.state,
            deliveryTarget: order.deliveryTarget,
            projectBindingId: order.projectBindingId,
            transferDigest: order.transferDigest,
          },
    getOrder: async () => order,
  } as unknown as FactoryRepository;
  return new FactoryVerifierService(config, repo, {} as OfficeGovernance, {} as Outbox, null, null);
}

describe("FactoryVerifierService.prepareHandoff", () => {
  test("flags missing PR on PR_VERIFIED order with verified repo candidate while still enriching summary", async () => {
    const verifier = makeVerifier(sampleOrder());
    const result = await verifier.prepareHandoff("acct-1", "asg-1", {
      summary: "All tests pass.",
      missingNames: [],
      diagnosticOnly: false,
    });
    assert.ok(result !== null);
    assert.match(result.prProblem ?? "", /no pull request has been opened or proposed yet/i);
    assert.ok(result.summary.includes(FACTORY_HANDOFF_EVIDENCE_HEADING));
    assert.ok(result.summary.includes("`npm test`"));
  });

  test("allows PR_VERIFIED handoff once PR is opened and stamps clickable PR URL and test evidence", async () => {
    const base = sampleOrder();
    const opened = sampleOrder({
      stage: "PR_AND_CI",
      checkpoints: [
        {
          ...base.checkpoints[0]!,
          id: "cp-pr",
          stage: "PR_AND_CI",
          completedStep: "Pull request opened: https://github.com/acme/app/pull/88 (feat/phase0 -> main) on acme/app",
          externalOpRef: "https://github.com/acme/app/pull/88",
        },
        ...base.checkpoints,
      ],
      evidence: [
        {
          id: "ev-pr",
          orderId: "ord-1",
          criterionKey: null,
          classification: "OBSERVED",
          sourceKind: "factory.pull_request",
          environment: "remote",
          revision: "3".repeat(40),
          observedAt: "2026-12-18T08:02:00.000Z",
          freshnessSeconds: 86_400,
          redactedRef: "https://github.com/acme/app/pull/88",
          summary: "Opened PR: https://github.com/acme/app/pull/88 (feat/phase0 -> main) on acme/app — Add phase 0",
          conflictWithId: null,
          recordedBy: "system:factory-pr-gate",
          createdAt: "2026-12-18T08:02:00.000Z",
        },
        ...(base.evidence ?? []),
      ],
    });
    const verifier = makeVerifier(opened);
    const result = await verifier.prepareHandoff("acct-1", "asg-1", {
      summary: "Delivered phase 0.",
      missingNames: [],
      diagnosticOnly: false,
    });
    assert.ok(result !== null);
    assert.equal(result.prProblem, null);
    assert.ok(result.summary.includes("[PR #88](https://github.com/acme/app/pull/88)"));
    assert.ok(result.summary.includes("Add phase 0"));
    assert.ok(result.summary.includes("15 passed / 0 failed / 0 skipped"));
    assert.match(result.decisionReason, /PR #88 ready for review: https:\/\/github\.com\/acme\/app\/pull\/88/);
  });

  test("allows PR_VERIFIED handoff when PR is awaiting owner approval and allows LOCAL_VERIFIED without PR", async () => {
    const base = sampleOrder();
    const pendingApproval = sampleOrder({
      stage: "PR_AND_CI",
      state: "BLOCKED",
      checkpoints: [
        {
          ...base.checkpoints[0]!,
          id: "cp-apr",
          stage: "PR_AND_CI",
          completedStep: "PR approval requested (feat/phase0 -> main, approval apr-77)",
          waitingReason: "Awaiting owner approval (apr-77)",
          pendingDecisionKey: "apr-77",
        },
        ...base.checkpoints,
      ],
    });
    const pendingRes = await makeVerifier(pendingApproval).prepareHandoff("acct-1", "asg-1", {
      summary: "PR proposed.",
      missingNames: [],
      diagnosticOnly: false,
    });
    assert.equal(pendingRes?.prProblem, null);
    assert.ok(pendingRes?.summary.includes("apr-77"));

    const localRes = await makeVerifier(sampleOrder({ deliveryTarget: "LOCAL_VERIFIED" })).prepareHandoff("acct-1", "asg-1", {
      summary: "Verified locally.",
      missingNames: [],
      diagnosticOnly: false,
    });
    assert.equal(localRes?.prProblem, null);
    assert.ok(localRes?.summary.includes("LOCAL_VERIFIED"));
    assert.ok(localRes?.summary.includes("`npm run build`"));
  });

  test("persists HMAC receipt signing key under data.control so signed receipts survive restarts and upgrades", () => {
    const dir = mkdtempSync(join(tmpdir(), "orbit-verifier-key-"));
    try {
      const config = {
        sourceEnv: {},
        accessToken: null,
        data: { control: dir },
      } as unknown as AppConfig;
      const v1 = new FactoryVerifierService(config, {} as FactoryRepository, {} as OfficeGovernance, {} as Outbox, null, null);
      const baseReceipt = sampleOrder().verificationReceipts![0]!;
      const sig = v1.signReceiptPayload({
        id: baseReceipt.id,
        orderId: baseReceipt.orderId,
        criterionKey: baseReceipt.criterionKey,
        requirementDigest: baseReceipt.requirementDigest,
        transferDigest: baseReceipt.transferDigest,
        sourceCommit: baseReceipt.sourceCommit,
        candidateTree: baseReceipt.candidateTree,
        suiteKey: baseReceipt.suiteKey,
        suiteVersion: baseReceipt.suiteVersion,
        fixtureRevision: baseReceipt.fixtureRevision,
        environment: baseReceipt.environment,
        runtime: baseReceipt.runtime,
        runnerKey: baseReceipt.runnerKey,
        expectedTests: baseReceipt.expectedTests,
        executedTests: baseReceipt.executedTests,
        passedCount: baseReceipt.passedCount,
        failedCount: baseReceipt.failedCount,
        skippedCount: baseReceipt.skippedCount,
        verdict: baseReceipt.verdict,
        artifactHash: baseReceipt.artifactHash,
        verifiedAt: baseReceipt.verifiedAt,
      });
      const signed = { ...baseReceipt, verifierSignature: sig };
      assert.equal(v1.verifyReceiptSignature(signed), true);
      assert.equal(statSync(join(dir, "factory-verifier.key")).mode & 0o777, 0o600);

      // Simulate container restart/upgrade: brand-new FactoryVerifierService instance reads the persisted key.
      const v2 = new FactoryVerifierService(config, {} as FactoryRepository, {} as OfficeGovernance, {} as Outbox, null, null);
      assert.equal(v2.verifyReceiptSignature(signed), true, "receipt signed before restart must verify after restart");
      assert.equal(v2.verifyReceiptSignature({ ...signed, candidateTree: "0".repeat(40) }), false, "tampered receipt must still fail");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
