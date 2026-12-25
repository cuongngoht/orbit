import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FactoryCheckpointView, FactoryEvidenceRecordView, FactoryVerificationReceiptView } from "@orbit-web/contracts";
import {
  buildFactoryDeliveryReview,
  enrichFactoryHandoffSummary,
  extractPrNumber,
  FACTORY_HANDOFF_EVIDENCE_HEADING,
  formatFactoryDecisionReason,
  isValidPullRequestUrl,
  parseSandboxVerificationChecks,
} from "./delivery-review.js";

function checkpoint(over: Partial<FactoryCheckpointView> = {}): FactoryCheckpointView {
  return {
    id: "cp-1",
    orderId: "ord-1",
    assignmentId: "asg-1",
    fence: 1,
    orderDigest: "a".repeat(64),
    requirementDigest: "b".repeat(64),
    stage: "CANDIDATE",
    completedStep: "Verified candidate pinned",
    nextPrecondition: null,
    candidateRef: "feat/m01-foundation",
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
    ...over,
  };
}

function receipt(over: Partial<FactoryVerificationReceiptView> = {}): FactoryVerificationReceiptView {
  return {
    id: "vr-1",
    orderId: "ord-1",
    criterionKey: "AC-1",
    requirementDigest: "b".repeat(64),
    transferDigest: "a".repeat(64),
    sourceCommit: "1".repeat(40),
    candidateTree: "3".repeat(40),
    suiteKey: "control-plane-sandbox-verifier",
    suiteVersion: "1.0.0",
    fixtureRevision: "111111111111",
    environment: "sandbox-clean-archive",
    runtime: "claude",
    runnerKey: "sandbox-verifier-v22",
    expectedTests: ["api-build", "api-test"],
    executedTests: ["api-build", "api-test"],
    passedCount: 42,
    failedCount: 0,
    skippedCount: 0,
    verdict: "PASS",
    invalidationReason: null,
    artifactHash: "4".repeat(64),
    verifierSignature: "5".repeat(64),
    verifiedAt: "2026-12-18T08:01:00.000Z",
    ...over,
  };
}

function evidence(over: Partial<FactoryEvidenceRecordView> = {}): FactoryEvidenceRecordView {
  return {
    id: "ev-1",
    orderId: "ord-1",
    criterionKey: null,
    classification: "VERIFIED",
    sourceKind: "control_plane.sandbox_verification",
    environment: "sandbox-clean-archive",
    revision: "2".repeat(40),
    observedAt: "2026-12-18T08:01:00.000Z",
    freshnessSeconds: 86_400,
    redactedRef: "verify-artifact://4444444444444444",
    summary:
      "PASS on feat/m01-foundation (tree 333333333333): api-build (build): PASS [pass=1, fail=0, skip=0, exit=0, ms=850, cwd=apps/api, cmd=`npm run build`, digest=aaaabbbbcccc] | api-test (unit_test): PASS [pass=41, fail=0, skip=0, exit=0, ms=1240, cmd=`npm test`, digest=ddddeeeeffff]",
    conflictWithId: null,
    recordedBy: "system:factory-verifier",
    createdAt: "2026-12-18T08:01:00.000Z",
    ...over,
  };
}

describe("Software Factory delivery review projection & handoff enrichment", () => {
  test("validates real GitHub/Azure PR URLs and rejects bogus .git repository URLs", () => {
    assert.equal(isValidPullRequestUrl("https://github.com/acme/app/pull/42"), true);
    assert.equal(isValidPullRequestUrl("https://dev.azure.com/org/proj/_git/repo/pullrequest/9"), true);
    assert.equal(isValidPullRequestUrl("https://github.com/acme/app.git"), false);
    assert.equal(isValidPullRequestUrl("https://github.com/acme/app"), false);
    assert.equal(extractPrNumber("https://github.com/acme/app/pull/42"), 42);
    assert.equal(extractPrNumber("https://dev.azure.com/org/proj/_git/repo/pullrequest/9"), 9);
  });

  test("parses both rich check summaries (with command, exit, ms, cwd) and legacy summaries", () => {
    const rich = parseSandboxVerificationChecks(evidence().summary);
    assert.deepEqual(rich, [
      {
        name: "api-build",
        kind: "build",
        command: "npm run build",
        cwd: "apps/api",
        verdict: "PASS",
        exitCode: 0,
        durationMs: 850,
        passed: 1,
        failed: 0,
        skipped: 0,
        outputDigest: "aaaabbbbcccc",
      },
      {
        name: "api-test",
        kind: "unit_test",
        command: "npm test",
        cwd: null,
        verdict: "PASS",
        exitCode: 0,
        durationMs: 1240,
        passed: 41,
        failed: 0,
        skipped: 0,
        outputDigest: "ddddeeeeffff",
      },
    ]);

    const legacy = parseSandboxVerificationChecks(
      "PASS on feat/old (tree 333333333333): legacy-test (unit_test): PASS [pass=10, fail=0, skip=0, digest=112233445566]",
    );
    assert.deepEqual(legacy, [
      {
        name: "legacy-test",
        kind: "unit_test",
        command: null,
        cwd: null,
        verdict: "PASS",
        exitCode: null,
        durationMs: null,
        passed: 10,
        failed: 0,
        skipped: 0,
        outputDigest: "112233445566",
      },
    ]);
  });

  test("builds complete test evidence + opened PR review and enriches handoff summary idempotently", () => {
    const review = buildFactoryDeliveryReview({
      id: "ord-1",
      deliveryTarget: "PR_VERIFIED",
      stage: "PR_AND_CI",
      state: "EXECUTING",
      checkpoints: [
        checkpoint({
          id: "cp-2",
          stage: "PR_AND_CI",
          completedStep: "Pull request opened: https://github.com/acme/app/pull/42 (feat/m01-foundation -> main) on acme/app",
          externalOpRef: "https://github.com/acme/app/pull/42",
        }),
        checkpoint({ id: "cp-1", stage: "CANDIDATE" }),
      ],
      verificationReceipts: [receipt({ criterionKey: "AC-1" }), receipt({ id: "vr-2", criterionKey: "AC-2" })],
      evidence: [
        evidence({
          id: "ev-pr",
          classification: "OBSERVED",
          sourceKind: "factory.pull_request",
          redactedRef: "https://github.com/acme/app/pull/42",
          summary: "Opened PR: https://github.com/acme/app/pull/42 (feat/m01-foundation -> main) on acme/app — Phase 0 M01 Foundation",
        }),
        evidence(),
      ],
      actions: [],
    });

    assert.equal(review.testEvidence.verdict, "PASS");
    assert.equal(review.testEvidence.passedCount, 42);
    assert.deepEqual(review.testEvidence.criteriaCovered, ["AC-1", "AC-2"]);
    assert.equal(review.testEvidence.checks.length, 2);
    assert.equal(review.pullRequest.status, "opened");
    assert.equal(review.pullRequest.url, "https://github.com/acme/app/pull/42");
    assert.equal(review.pullRequest.number, 42);
    assert.equal(review.pullRequest.headBranch, "feat/m01-foundation");
    assert.equal(review.pullRequest.baseBranch, "main");
    assert.equal(review.pullRequest.target, "acme/app");
    assert.equal(review.pullRequest.title, "Phase 0 M01 Foundation");

    const enriched = enrichFactoryHandoffSummary("Implemented Phase 0 M01 foundation.", review);
    assert.ok(enriched.includes(FACTORY_HANDOFF_EVIDENCE_HEADING));
    assert.ok(enriched.includes("[PR #42](https://github.com/acme/app/pull/42)"));
    assert.ok(enriched.includes("`feat/m01-foundation` → `main`"));
    assert.ok(enriched.includes("PASS — 42 passed / 0 failed / 0 skipped"));
    assert.ok(enriched.includes("AC-1, AC-2"));
    assert.ok(enriched.includes("`npm run build`"));
    assert.ok(enriched.includes("`npm test`"));
    // Calling enrich a second time is strictly idempotent.
    assert.equal(enrichFactoryHandoffSummary(enriched, review), enriched);

    const reason = formatFactoryDecisionReason(review, []);
    assert.match(reason, /Verified PASS \(42 pass \/ 0 fail \/ 0 skip\)/);
    assert.match(reason, /PR #42 ready for review: https:\/\/github\.com\/acme\/app\/pull\/42/);
  });

  test("distinguishes pending_approval, failed, not_applicable (LOCAL_VERIFIED), and not_opened PR states", () => {
    const pending = buildFactoryDeliveryReview({
      id: "ord-2",
      deliveryTarget: "PR_VERIFIED",
      stage: "PR_AND_CI",
      state: "BLOCKED",
      checkpoints: [
        checkpoint({
          stage: "PR_AND_CI",
          completedStep: "PR approval requested (feat/x -> main, approval apr-9)",
          waitingReason: "Awaiting owner approval (apr-9) to push feat/x and open pull request on acme/app",
          pendingDecisionKey: "apr-9",
        }),
      ],
      verificationReceipts: [receipt()],
      evidence: [],
      actions: [],
    });
    assert.equal(pending.pullRequest.status, "pending_approval");
    assert.equal(pending.pullRequest.approvalId, "apr-9");
    assert.equal(pending.pullRequest.headBranch, "feat/x");
    assert.equal(pending.pullRequest.baseBranch, "main");
    assert.equal(pending.testEvidence.checks.length, 2, "falls back to executedTests from verification receipt");

    const failed = buildFactoryDeliveryReview({
      id: "ord-3",
      deliveryTarget: "PR_VERIFIED",
      stage: "PR_AND_CI",
      state: "BLOCKED",
      checkpoints: [
        checkpoint({
          stage: "PR_AND_CI",
          completedStep: "Pull request execution failed: missing workflow scope",
          waitingReason: "PR execution failed: missing workflow scope",
          externalOpRef: "https://github.com/acme/app.git",
        }),
      ],
      verificationReceipts: [receipt()],
      evidence: [],
      actions: [],
    });
    assert.equal(failed.pullRequest.status, "failed");
    assert.equal(failed.pullRequest.url, null, "bogus .git URL is never treated as a PR link");
    assert.match(failed.pullRequest.error ?? "", /missing workflow scope/);

    const local = buildFactoryDeliveryReview({
      id: "ord-4",
      deliveryTarget: "LOCAL_VERIFIED",
      stage: "CANDIDATE",
      state: "EXECUTING",
      checkpoints: [checkpoint()],
      verificationReceipts: [receipt()],
      evidence: [],
      actions: [],
    });
    assert.equal(local.pullRequest.status, "not_applicable");
    assert.match(formatFactoryDecisionReason(local, []), /LOCAL_VERIFIED/);

    const missingPr = buildFactoryDeliveryReview({
      id: "ord-5",
      deliveryTarget: "PR_VERIFIED",
      stage: "CANDIDATE",
      state: "EXECUTING",
      checkpoints: [checkpoint()],
      verificationReceipts: [receipt()],
      evidence: [],
      actions: [],
    });
    assert.equal(missingPr.pullRequest.status, "not_opened");
  });

  test("preserves commands with shell pipes and surfaces newer revision PR failures over stale older PR links", () => {
    const piped = parseSandboxVerificationChecks(
      "PASS on feat/pipe (tree 333333333333): pipe-test (unit_test): PASS [pass=3, fail=0, skip=0, exit=0, ms=200, cmd=`npm test | head -n 50`, digest=123456789abc] | build (build): PASS [pass=1, fail=0, skip=0, exit=0, ms=100, cmd=`npm run build`, digest=fedcba987654]",
    );
    assert.equal(piped.length, 2);
    assert.equal(piped[0]?.command, "npm test | head -n 50");
    assert.equal(piped[1]?.command, "npm run build");

    const retried = buildFactoryDeliveryReview({
      id: "ord-6",
      deliveryTarget: "PR_VERIFIED",
      stage: "PR_AND_CI",
      state: "BLOCKED",
      checkpoints: [
        checkpoint({
          id: "cp-new-fail",
          stage: "PR_AND_CI",
          completedStep: "Pull request execution failed: branch conflict",
          waitingReason: "PR execution failed: branch conflict",
          externalOpRef: null,
          createdAt: "2026-12-18T09:00:00.000Z",
        }),
      ],
      verificationReceipts: [receipt()],
      evidence: [
        evidence({
          id: "ev-old-pr",
          classification: "OBSERVED",
          sourceKind: "factory.pull_request",
          observedAt: "2026-12-18T08:00:00.000Z",
          redactedRef: "https://github.com/acme/app/pull/10",
          summary: "Opened PR: https://github.com/acme/app/pull/10 (feat/old -> main) on acme/app",
        }),
      ],
      actions: [],
    });
    assert.equal(retried.pullRequest.status, "failed");
    assert.equal(retried.pullRequest.url, null);
    assert.match(retried.pullRequest.error ?? "", /branch conflict/);

    // An older failed PR_AND_CI checkpoint (different candidate tree, earlier timestamp) is superseded once a newer
    // verified CANDIDATE checkpoint exists — never misleadingly re-surfaced as the current PR failure.
    const superseded = buildFactoryDeliveryReview({
      id: "ord-7",
      deliveryTarget: "PR_VERIFIED",
      stage: "CANDIDATE",
      state: "EXECUTING",
      checkpoints: [
        checkpoint({
          id: "cp-new-cand",
          stage: "CANDIDATE",
          candidateTree: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
          createdAt: "2026-12-18T13:08:36.000Z",
        }),
        checkpoint({
          id: "cp-old-pr-fail",
          stage: "PR_AND_CI",
          candidateTree: "56c3e343eee457ee5f7270abae7dde2d2624a06e",
          completedStep: "Pull request execution failed: without `workflow` scope",
          waitingReason: "PR execution failed: without `workflow` scope",
          externalOpRef: null,
          createdAt: "2026-12-18T05:59:04.000Z",
        }),
      ],
      verificationReceipts: [receipt({ candidateTree: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" })],
      evidence: [],
      actions: [],
    });
    assert.equal(superseded.pullRequest.status, "not_opened");
    assert.equal(superseded.pullRequest.error, null);
  });
});
