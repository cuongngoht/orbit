import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FactoryCheckpointView, FactoryEvidenceRecordView, FactoryVerificationReceiptView } from "@orbit-web/contracts";
import type { CheckRun } from "./checks.js";
import {
  acceptedAs,
  buildFactoryDeliveryReview,
  enrichFactoryHandoffSummary,
  FACTORY_HANDOFF_EVIDENCE_HEADING,
  formatFactoryDecisionReason,
  parseSandboxVerificationChecks,
  type DeliveryReviewInput,
  type FollowedDelivery,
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
  buildFactoryDeliveryReview({
    id: "ord-1",
    deliveryTarget: "PR_VERIFIED",
    stage: "PR_AND_CI",
    state: "EXECUTING",
    checkpoints: [checkpoint()],
    verificationReceipts: [receipt()],
    evidence: [],
    active: true,
    proposed: [],
    followed: [],
    required: [],
    releases: [],
    handedIn: false,
    accepted: null,
    publication: null,
    ...o,
  });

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

  test("what was run is told by what the independent verifier recorded of that very tree, and by nobody's note that calls itself so", () => {
    const ran = (o: Partial<Parameters<typeof reviewed>[0]>): (number | null)[] => reviewed({ verificationReceipts: [receipt()], ...o })?.testEvidence.checks.map((c) => c.durationMs);
    const note = evidence({ id: "ev-9", recordedBy: "system:factory-workflow-tools", summary: evidence().summary.replaceAll("ms=850", "ms=1").replaceAll("ms=1240", "ms=2") });
    assert.deepEqual(ran({ evidence: [note, evidence()] }), [850, 1240]);
    assert.deepEqual(ran({ evidence: [note] }), [null, null], "then only what its receipts name is told");
    const other = evidence({ summary: evidence().summary.replace("333333333333", "eeeeeeeeeeee") });
    assert.deepEqual(ran({ evidence: [other] }), [null, null], "what it ran on another tree is not what it ran on this one");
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
    assert.match(reason, /PR #42 is open: https:\/\/github\.com\/acme\/app\/pull\/42/);
  });

  test("a pull request of Azure DevOps is said by the number it has there", () => {
    const url = "https://dev.azure.com/org/proj/_git/repo/pullrequest/9";
    const draft = { proposed: [proposed({ proposal: { state: "completed" }, intent: { state: "completed" }, pull: { number: 9, url, state: "open", draft: true } })] };
    assert.ok(said(draft).includes(`[PR !9](${url})`));
    assert.ok(formatFactoryDecisionReason(reviewed(draft), []).includes(`PR !9 is open as a draft: ${url}`));
  });

  test("where a pull request stands is said as what it is, whatever its checkpoints were worded like", () => {
    const pending = reviewed({ state: "BLOCKED", checkpoints: [checkpoint({ stage: "PR_AND_CI", completedStep: "Pull request execution failed: https://github.com/acme/app/pull/1", waitingReason: "failed" })], proposed: [proposed()] });
    assert.deepEqual([pending.pullRequest.status, pending.pullRequest.approvalId, pending.pullRequest.url], ["pending_approval", "apr-9", null], "nothing is read out of a sentence");
    assert.equal(pending.testEvidence.checks.length, 2, "falls back to executedTests from verification receipt");
    assert.match(formatFactoryDecisionReason(pending, []), / · PR waits for your approval$/);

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

  test("why it waits for a person is told whole, and what is longer than its line says that it goes on", () => {
    const told = (errorDetail: string): string => formatFactoryDecisionReason(reviewed({ proposed: [proposed({ proposal: { state: "reconciling" }, intent: { state: "needs_human_reconciliation", errorDetail } })] }), []);
    const nothingThere = "Nothing of it is on Fabrikam/Fiber/Web: no branch orbit/title. It was sent, and nobody said what came of it. Orbit Web does not send it again by itself.";
    assert.ok(told(nothingThere).endsWith(`PR waits for your word: ${nothingThere}`), told(nothingThere));
    const long = told(`GitHub said: ${"word ".repeat(200)}`);
    assert.match(long, /waits for your word: GitHub said: .*word…$/, "cut between two words, and it says so");
    assert.ok(long.length <= 500, String(long.length));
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

  test("the checks of the pull request that stands for the work are told with it, and once it was accepted they stay what they were", () => {
    const HEAD = "6".repeat(40);
    const opened = proposed({ proposal: { state: "completed" }, intent: { state: "completed" }, pull: { number: 42, url: "https://github.com/acme/app/pull/42", state: "open", draft: false } });
    const ran = (over: Partial<CheckRun> = {}): CheckRun => ({ workflowId: "7", runKey: "r1", runNumber: 12, attempt: 1, startedBy: "push", said: "success", outcome: "succeeded", headCommit: HEAD, tested: "head", testedCommit: HEAD, baseCommit: null, why: null, revision: null, url: "https://github.com/acme/app/actions/runs/1", startedAt: "2026-12-18T08:02:00.000Z", changedAt: "2026-12-18T08:03:00.000Z", failure: null, ...over });
    const followed = (runs: CheckRun[], over: Partial<FollowedDelivery> = {}): FollowedDelivery => ({ proposalId: "p1", repositoryId: "r1", state: "open", head: HEAD, openedAt: "2026-12-18T08:01:00.000Z", baseBranch: "main", seenHead: HEAD, goesOnto: "main", mergedAs: null, checkedAt: "2026-12-18T08:04:00.000Z", askedFor: ["7"], dueAt: "2026-12-18T08:05:00.000Z", problem: null, runs, sinceTheirWord: true, ...over });
    const ci = { provider: "github_actions" as const, repositoryId: "r1", workflowId: "7", name: "ci", path: ".github/workflows/ci.yml", revision: null };
    const elsewhere = { ...ci, repositoryId: "r2", workflowId: "9", name: "another repository's" };
    const out = { proposed: [opened], required: [ci, elsewhere], handedIn: true };

    const waiting = reviewed({ ...out, followed: [followed([])] });
    assert.deepEqual([waiting.checks.status, waiting.checks.required.map((r) => r.name), waiting.next, waiting.short], ["waiting", ["ci"], { whose: "provider", move: "checks" }, ["waiting for ci (no run yet)"]]);
    assert.match(formatFactoryDecisionReason(waiting, []), /PR #42 is open: .* · Checks: waiting for ci \(no run yet\)$/);
    const red = reviewed({ ...out, followed: [followed([ran(), ran({ attempt: 2, outcome: "failed", said: "failure" })], { problem: { why: "GitHub does not answer", passes: true } })] });
    assert.match(formatFactoryDecisionReason(red, []), /Checks: ci \(run 12, try 2: failure\) did not pass \(not read again since: GitHub does not answer\)/);
    const green = reviewed({ ...out, followed: [followed([ran()])] });
    assert.deepEqual([green.checks.status, green.short, green.next], ["passed", [], { whose: "you", move: "accept" }]);
    // (What the hand-in lacked of them then is no news now; what else it lacked, it lacks.)
    assert.match(formatFactoryDecisionReason(green, ["pull_request", "required_checks"]), /^Verified PASS .* · PR #42 is open: .* · Checks: ci passed on 666666666666$/);
    assert.match(formatFactoryDecisionReason(green, ["required_checks", "independent_verification"]), /^Missing required independent_verification · /);
    assert.match(enrichFactoryHandoffSummary("Done.", green), /\*\*Required Checks on `666666666666`\*\* \(as they stood when it was handed in\): ci passed on 666666666666/);

    // Of an earlier candidate's pull request nothing is told: the one that is verified now has none.
    const later = reviewed({ ...out, checkpoints: [checkpoint({ candidateTree: "e".repeat(40) })], followed: [followed([ran()])] });
    assert.deepEqual([later.pullRequest.status, later.checks.status], ["outdated", "not_opened"]);

    const accepted = acceptedAs(green, { at: "2026-12-18T09:00:00.000Z", bindingRevision: 3 });
    assert.equal(accepted.release, "not_needed");
    const since = { ...out, state: "ACCEPTED", active: false, handedIn: false, accepted, required: [ci, { ...ci, workflowId: "8", name: "asked for since" }], followed: [followed([ran({ attempt: 2, outcome: "failed", said: "failure" })], { state: "closed", seenHead: "c".repeat(40) })] };
    const history = reviewed(since);
    assert.deepEqual([history.checks, history.pullRequest.state, history.next.move], [{ ...green.checks, nextAt: null }, "open", "over"]);
    // (The company's record of it is made a moment after the acceptance.)
    const recordOf = (over: Partial<DeliveryReviewInput>): string | undefined => reviewed({ ...since, ...over }).steps.find((s) => s.step === "record")?.state;
    assert.deepEqual([recordOf({}), recordOf({ publication: "published" }), recordOf({ state: "CANCELLED", accepted: null })], ["under_way", "done", "not_needed"]);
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
