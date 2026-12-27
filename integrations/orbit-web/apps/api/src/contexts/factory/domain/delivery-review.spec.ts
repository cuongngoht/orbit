import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FactoryCheckpointView, FactoryEvidenceRecordView, FactoryVerificationReceiptView } from "@orbit-web/contracts";
import {
  buildFactoryDeliveryReview,
  enrichFactoryHandoffSummary,
  FACTORY_HANDOFF_EVIDENCE_HEADING,
  formatFactoryDecisionReason,
  parseSandboxVerificationChecks,
  type DeliveryReviewInput,
} from "./delivery-review.js";
import type { ProposedPullRequest } from "./pull-request-standing.js";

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

const TREE = "3".repeat(40);

const proposed = (o: { proposal?: Partial<ProposedPullRequest["proposal"]>; intent?: Partial<NonNullable<ProposedPullRequest["intent"]>>; pull?: ProposedPullRequest["pull"]; tree?: string } = {}): ProposedPullRequest => ({
  proposal: { id: "p1", providerTarget: "acme/app", state: "approval_requested", approvalKey: "apr-9", automatic: false, endedReason: null, cancelledAt: null, ...o.proposal },
  title: "Phase 0 M01 Foundation",
  headBranch: "feat/m01-foundation",
  headCommit: "6".repeat(40),
  baseBranch: "main",
  baseCommit: "1".repeat(40),
  tree: o.tree ?? TREE,
  draft: false,
  intent: o.intent === undefined ? null : { id: "i1", state: "pending", branchAt: null, dueAt: null, errorDetail: null, ...o.intent },
  pull: o.pull ?? null,
});

const reviewed = (o: Partial<DeliveryReviewInput> = {}) =>
  buildFactoryDeliveryReview({ id: "ord-1", deliveryTarget: "PR_VERIFIED", stage: "PR_AND_CI", state: "EXECUTING", checkpoints: [checkpoint()], verificationReceipts: [receipt()], evidence: [], active: true, proposed: [], ...o });

const said = (o: Partial<DeliveryReviewInput>): string => enrichFactoryHandoffSummary("Done.", reviewed(o));

describe("Software Factory delivery review projection & handoff enrichment", () => {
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

  test("the evidence and the pull request that is out there reach the hand-in, once", () => {
    const review = reviewed({
      verificationReceipts: [receipt({ criterionKey: "AC-1" }), receipt({ id: "vr-2", criterionKey: "AC-2" })],
      evidence: [evidence()],
      proposed: [proposed({ proposal: { state: "completed" }, intent: { state: "completed" }, pull: { number: 42, url: "https://github.com/acme/app/pull/42", state: "open", draft: false } })],
    });
    assert.equal(review.testEvidence.verdict, "PASS");
    assert.equal(review.testEvidence.passedCount, 42);
    assert.deepEqual(review.testEvidence.criteriaCovered, ["AC-1", "AC-2"]);
    assert.equal(review.testEvidence.checks.length, 2);
    const { pullRequest: pr } = review;
    assert.deepEqual([pr.status, pr.url, pr.number, pr.headBranch, pr.baseBranch, pr.target, pr.title], ["opened", "https://github.com/acme/app/pull/42", 42, "feat/m01-foundation", "main", "acme/app", "Phase 0 M01 Foundation"]);

    const enriched = enrichFactoryHandoffSummary("Implemented Phase 0 M01 foundation.", review);
    for (const part of [FACTORY_HANDOFF_EVIDENCE_HEADING, "[PR #42](https://github.com/acme/app/pull/42)", "`feat/m01-foundation` → `main`", "PASS — 42 passed / 0 failed / 0 skipped", "AC-1, AC-2", "`npm run build`", "`npm test`"]) assert.ok(enriched.includes(part), part);
    assert.equal(enrichFactoryHandoffSummary(enriched, review), enriched, "said a second time, it is what it was");
    const reason = formatFactoryDecisionReason(review, []);
    assert.match(reason, /Verified PASS \(42 pass \/ 0 fail \/ 0 skip\)/);
    assert.match(reason, /PR #42 ready for review: https:\/\/github\.com\/acme\/app\/pull\/42/);
  });

  test("a pull request of Azure DevOps is said by the number it has there", () => {
    const url = "https://dev.azure.com/org/proj/_git/repo/pullrequest/9";
    assert.ok(said({ proposed: [proposed({ proposal: { state: "completed" }, intent: { state: "completed" }, pull: { number: 9, url, state: "open", draft: true } })] }).includes(`[PR !9](${url})`));
  });

  test("where a pull request stands is said as what it is, whatever its checkpoints were worded like", () => {
    const pending = reviewed({ state: "BLOCKED", checkpoints: [checkpoint({ stage: "PR_AND_CI", completedStep: "Pull request execution failed: https://github.com/acme/app/pull/1", waitingReason: "failed" })], proposed: [proposed()] });
    assert.deepEqual([pending.pullRequest.status, pending.pullRequest.approvalId, pending.pullRequest.url], ["pending_approval", "apr-9", null], "nothing is read out of a sentence");
    assert.equal(pending.testEvidence.checks.length, 2, "falls back to executedTests from verification receipt");
    assert.match(formatFactoryDecisionReason(pending, []), /awaiting owner approval \(apr-9\)/);

    const rows: [Parameters<typeof proposed>[0], RegExp, RegExp][] = [
      [{ proposal: { state: "dispatched" }, intent: { state: "in_flight" } }, /Orbit Web is opening it/, /Orbit Web is opening it/],
      [{ proposal: { state: "reconciling" }, intent: { state: "unknown", errorDetail: "no answer came" } }, /being read back.* — no answer came/, /not known yet/],
      [{ proposal: { state: "reconciling" }, intent: { state: "needs_human_reconciliation", errorDetail: "two of them" } }, /Waits for the owner's word/, /waits for your word: two of them/],
      [{ proposal: { state: "failed", endedReason: "the App has no workflows permission" }, intent: { state: "failed" } }, /Not opened.* — the App has no workflows permission/, /not opened: the App has no workflows permission/],
      [{ tree: "e".repeat(40) }, /Of an earlier candidate/, /of an earlier candidate/],
    ];
    for (const [p, inFull, inShort] of rows) {
      assert.match(said({ proposed: [proposed(p)] }), inFull);
      assert.match(formatFactoryDecisionReason(reviewed({ proposed: [proposed(p)] }), []), inShort);
    }
  });

  test("one that is asked for and was not proposed is told from one nobody asks for", () => {
    const local = reviewed({ deliveryTarget: "LOCAL_VERIFIED", stage: "CANDIDATE" });
    assert.equal(local.pullRequest.status, "not_applicable");
    assert.match(formatFactoryDecisionReason(local, []), /LOCAL_VERIFIED/);
    assert.equal(reviewed({ stage: "CANDIDATE" }).pullRequest.status, "not_opened");
  });

  test("the last one proposed is the one that is told of, and what it took the place of is kept", () => {
    const review = reviewed({
      checkpoints: [checkpoint({ candidateTree: "e".repeat(40) }), checkpoint()],
      verificationReceipts: [receipt({ candidateTree: "e".repeat(40) })],
      proposed: [proposed({ tree: "e".repeat(40) }), proposed({ proposal: { state: "completed" }, intent: { state: "completed" }, pull: { number: 10, url: "https://github.com/acme/app/pull/10", state: "open", draft: false } })],
    });
    assert.deepEqual([review.pullRequest.status, review.pullRequest.earlier.map((e) => e.number)], ["pending_approval", [10]]);
  });

  test("preserves commands with shell pipes", () => {
    const piped = parseSandboxVerificationChecks(
      "PASS on feat/pipe (tree 333333333333): pipe-test (unit_test): PASS [pass=3, fail=0, skip=0, exit=0, ms=200, cmd=`npm test | head -n 50`, digest=123456789abc] | build (build): PASS [pass=1, fail=0, skip=0, exit=0, ms=100, cmd=`npm run build`, digest=fedcba987654]",
    );
    assert.equal(piped.length, 2);
    assert.equal(piped[0]?.command, "npm test | head -n 50");
    assert.equal(piped[1]?.command, "npm run build");
  });
});
