// THE FACTORY'S TWO GATES: what an engineer may hand in as a delivery, and what its owner may accept as one.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FactoryOrderView, ProjectRequiredWorkflow } from "@orbit-web/contracts";
import type { AuditService } from "../../../modules/governance/audit.service.js";
import type { Actor } from "../../shared/application/commands.js";
import type { FactoryLook } from "../../work/application/factory-verification-gate.port.js";
import type { CheckRun } from "../domain/checks.js";
import { buildFactoryDeliveryReview, FACTORY_HANDOFF_EVIDENCE_HEADING, type AcceptedDelivery, type DeliveryReviewInput } from "../domain/delivery-review.js";
import type { ProposedPullRequest } from "../domain/pull-request-standing.js";
import type { FactoryRepository } from "../infrastructure/factory.repository.js";
import type { DeliveryChecks } from "./delivery-checks.service.js";
import { DeliveryGate } from "./delivery-gate.js";
import type { FactoryVerifierService } from "./factory-verifier.service.js";

const proposed = (o: Partial<ProposedPullRequest> & { state?: ProposedPullRequest["proposal"]["state"]; why?: string } = {}): ProposedPullRequest => ({
  proposal: { id: "p1", providerTarget: "acme/app", state: o.state ?? "approval_requested", approvalKey: "apr-77", automatic: false, endedReason: o.why ?? null, cancelledAt: null },
  title: "Add phase 0",
  headBranch: "feat/phase0",
  headCommit: "6".repeat(40),
  baseBranch: "main",
  baseCommit: "1".repeat(40),
  tree: o.tree ?? "3".repeat(40),
  draft: false,
  intent: o.intent ?? null,
  pull: o.pull ?? null,
});

function sampleOrder(over: Partial<FactoryOrderView> = {}, pullRequests: ProposedPullRequest[] = [], out: Partial<DeliveryReviewInput> = {}): FactoryOrderView {
  const base: Omit<FactoryOrderView, "deliveryReview"> = {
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
      active: true,
      proposed: pullRequests,
      followed: [],
      required: [],
      releases: [],
      handedIn: false,
      accepted: null,
      publication: null,
      ...out,
    }),
  };
}

interface Kept {
  orderId: string;
  delivery: AcceptedDelivery;
}

function gateOf(order: FactoryOrderView | null, o: { problems?: string[]; look?: FactoryLook | null } = {}) {
  const kept: Kept[] = [];
  const recorded: { type: string; data?: unknown }[] = [];
  const asked: string[] = [];
  const factory = {
    orderForAssignment: async () => (order === null ? null : { ...order, projectBindingId: order.projectBindingId }),
    getOrder: async () => order,
    getBinding: async () => ({ revision: 3 }),
    acceptOrder: async (_orbitId: string, orderId: string, delivery: AcceptedDelivery) => void kept.push({ orderId, delivery }),
  } as unknown as FactoryRepository;
  const verifier = { checkOrderGate: async () => ({ ok: (o.problems ?? []).length === 0, problems: o.problems ?? [] }) } as unknown as FactoryVerifierService;
  const checks = { lookAt: async (_orbitId: string, proposalId: string) => (asked.push(proposalId), o.look ?? null) } as unknown as DeliveryChecks;
  const audit = { record: async (_ctx: unknown, input: { type: string }) => void recorded.push(input) } as unknown as AuditService;
  return { gate: new DeliveryGate(factory, verifier, checks, audit), kept, recorded, asked };
}

const HEAD = "6".repeat(40);
const OPENED = proposed({ state: "completed", intent: { id: "i1", state: "completed", branchAt: null, dueAt: null, errorDetail: null }, pull: { number: 88, url: "https://github.com/acme/app/pull/88", state: "open", draft: false } });
const CI: ProjectRequiredWorkflow = { provider: "github_actions", repositoryId: "r1", workflowId: "7", name: "ci", path: ".github/workflows/ci.yml", revision: null };
const run = (over: Partial<CheckRun> = {}): CheckRun => ({ workflowId: "7", runKey: "901", runNumber: 12, attempt: 1, startedBy: "push", said: "success", outcome: "succeeded", headCommit: HEAD, tested: "head", testedCommit: HEAD, baseCommit: null, why: null, revision: null, url: "https://github.com/acme/app/actions/runs/901", startedAt: "2026-12-18T08:05:00.000Z", changedAt: "2026-12-18T08:09:00.000Z", failure: null, ...over });
const READ_AT = "2026-12-18T08:10:00.000Z";
// Its pull request is open, and this is what was read of it.
const out = (runs: CheckRun[], over: Partial<DeliveryReviewInput> = {}): Partial<DeliveryReviewInput> => ({
  required: [CI],
  handedIn: true,
  followed: [{ proposalId: "p1", repositoryId: "r1", state: "open", head: HEAD, openedAt: "2026-12-18T08:04:00.000Z", baseBranch: "main", seenHead: HEAD, goesOnto: "main", mergedAs: null, checkedAt: READ_AT, askedFor: ["7"], dueAt: null, problem: null, runs, sinceTheirWord: true }],
  ...over,
});

describe("what an engineer may hand in", () => {
  test("flags missing PR on PR_VERIFIED order with verified repo candidate while still enriching summary", async () => {
    const result = await gateOf(sampleOrder()).gate.prepareHandoff("acct-1", "asg-1", { summary: "All tests pass.", missingNames: [] });
    assert.ok(result !== null);
    assert.deepEqual([result.refusal?.code, result.lacks], ["factory_pr_required", "pull_request"]);
    assert.match(result.refusal?.message ?? "", /no pull request has been opened or proposed yet/i);
    assert.ok(result.summary.includes(FACTORY_HANDOFF_EVIDENCE_HEADING));
    assert.ok(result.summary.includes("`npm test`"));
  });

  const handIn = (order: FactoryOrderView, missingNames: string[] = []) => gateOf(order).gate.prepareHandoff("acct-1", "asg-1", { summary: "Delivered phase 0.", missingNames });

  test("allows PR_VERIFIED handoff once PR is opened and stamps clickable PR URL and test evidence", async () => {
    const result = await handIn(sampleOrder({ stage: "PR_AND_CI" }, [OPENED]));
    assert.ok(result !== null);
    assert.equal(result.refusal, null);
    for (const part of ["[PR #88](https://github.com/acme/app/pull/88)", "Add phase 0", "15 passed / 0 failed / 0 skipped"]) assert.ok(result.summary.includes(part), part);
    assert.match(result.decisionReason, /PR #88 is open: https:\/\/github\.com\/acme\/app\/pull\/88/);
  });

  test("the engineer's work is done once its pull request is the owner's to decide, or is being opened or read back", async () => {
    const intent = { id: "i1", branchAt: null, dueAt: null, errorDetail: null } as const;
    const waits = await handIn(sampleOrder({ stage: "PR_AND_CI", state: "BLOCKED" }, [proposed()]));
    assert.equal(waits?.refusal, null);
    assert.ok(waits?.summary.includes("apr-77"));
    for (const state of ["pending", "in_flight", "unknown", "needs_human_reconciliation"] as const) {
      assert.equal((await handIn(sampleOrder({}, [proposed({ state: "reconciling", intent: { ...intent, state } })])))?.refusal, null, state);
    }
    const local = await handIn(sampleOrder({ deliveryTarget: "LOCAL_VERIFIED" }));
    assert.equal(local?.refusal, null);
    assert.ok(local?.summary.includes("LOCAL_VERIFIED"));
    assert.ok(local?.summary.includes("`npm run build`"));
  });

  test("one that was not opened, or is of an earlier candidate, holds the hand-in back; a report says where it stands", async () => {
    const failed = sampleOrder({}, [proposed({ state: "failed", why: "octo/one does not let anybody push there" })]);
    assert.match((await handIn(failed))?.refusal?.message ?? "", /was not opened \(octo\/one does not let anybody push there\)/);
    assert.match((await handIn(sampleOrder({}, [proposed({ tree: "e".repeat(40) })])))?.refusal?.message ?? "", /does not stand for the work any more/);
    const reported = await handIn(failed, ["independent_verification"]);
    assert.match(reported?.decisionReason ?? "", /^Missing required independent_verification · .*not opened: octo\/one does not let anybody push there/);
  });

  test("a check that is still running is not the engineer's to wait for; one that failed is theirs to mend, and a report says which", async () => {
    const still = await handIn(sampleOrder({}, [OPENED], out([run({ outcome: "running", said: "in_progress" })])));
    assert.equal(still?.refusal, null);
    assert.match(still?.decisionReason ?? "", /Checks: waiting for ci \(run 12: in_progress\)/);
    const red = sampleOrder({}, [OPENED], out([run({ outcome: "failed", said: "failure" })]));
    const refused = await handIn(red);
    assert.deepEqual([refused?.refusal?.code, refused?.lacks], ["factory_checks_failed", "required_checks"]);
    assert.match(refused?.refusal?.message ?? "", /ci \(run 12: failure\) did not pass on 666666666666 \(https:\/\/github\.com\/acme\/app\/actions\/runs\/901\)\. Find out why/);
    assert.match(refused?.decisionReason ?? "", /^Verified PASS .* · Checks: ci \(run 12: failure\) did not pass$/);
  });

  test("what went wrong in it is said as far as it was read; and once it is not mended any further by itself, a report is the way on", async () => {
    const failed = run({ outcome: "failed", said: "failure", failure: { mark: "a", words: "test › npm test: ✖ rounds to cents" } });
    const first = await handIn(sampleOrder({}, [OPENED], out([failed])));
    assert.match(first?.refusal?.message ?? "", /\/901\)\. What went wrong: ci: test › npm test: ✖ rounds to cents\. Find out why in your clone/);
    assert.doesNotMatch(first?.summary ?? "", /Mended for Its Checks/);
    assert.match(first?.summary ?? "", /\*\*What Failed\*\*: ci: test › npm test: ✖ rounds to cents/);

    // The one before it failed in the same way.
    const [now] = out([failed]).followed ?? [];
    assert.ok(now !== undefined);
    const before = { ...now, proposalId: "p0", head: "9".repeat(40), runs: [{ ...failed, runKey: "900", headCommit: "9".repeat(40), testedCommit: "9".repeat(40) }] };
    const spent = await handIn(sampleOrder({}, [OPENED], { ...out([]), followed: [now, before] }));
    assert.deepEqual([spent?.refusal?.code, spent?.lacks], ["factory_repairs_spent", "required_checks"]);
    assert.match(spent?.refusal?.message ?? "", /What went wrong: .* No other pull request is proposed for this work by itself: what was to mend it failed in the same way as the one before .* diagnostic_only: true/);
    assert.match(spent?.summary ?? "", /\*\*Mended for Its Checks\*\*: 1 of at most 2 times since you last had a word on it; no further by itself, because what was to mend it failed/);
    assert.match(spent?.decisionReason ?? "", /did not pass · Not mended any further before you send it back: what was to mend it failed in the same way/);

    // Another change was verified since: it has no pull request, and may have none.
    const verified = await handIn(sampleOrder({}, [{ ...OPENED, tree: "e".repeat(40) }], { ...out([]), followed: [now, before] }));
    assert.deepEqual([verified?.refusal?.code, verified?.lacks], ["factory_repairs_spent", "pull_request"]);
    assert.match(verified?.refusal?.message ?? "", /The change that is verified now has no pull request\. No other pull request is proposed/);
    // (Its owner had a word since: it goes on.)
    const anew = await handIn(sampleOrder({}, [OPENED], { ...out([]), followed: [now, { ...before, sinceTheirWord: false }] }));
    assert.equal(anew?.refusal?.code, "factory_checks_failed");
  });

  test("its provider is asked first, of the pull request that stands for the work and of no other", async () => {
    const look: FactoryLook = { at: READ_AT, problem: null };
    const opened = gateOf(sampleOrder({}, [OPENED]), { look });
    assert.deepEqual([await opened.gate.lookedAt("acct-1", "asg-1", "hand_in"), opened.asked], [look, ["p1"]]);
    for (const order of [null, sampleOrder({ deliveryTarget: "LOCAL_VERIFIED" }), sampleOrder({}, [proposed()]), sampleOrder({}, [{ ...OPENED, tree: "e".repeat(40) }])]) {
      const nothing = gateOf(order, { look });
      assert.deepEqual([await nothing.gate.lookedAt("acct-1", "asg-1", "hand_in"), nothing.asked], [null, []]);
    }
    // (An acceptance of what nobody handed in is refused for that, and asks nobody.)
    const early = gateOf(sampleOrder({}, [OPENED]), { look });
    assert.deepEqual([await early.gate.lookedAt("acct-1", "asg-1", "acceptance"), early.asked], [null, []]);
  });
});

describe("what its owner may accept", () => {
  const JUST_NOW: FactoryLook = { at: READ_AT, problem: null };
  const judged = (order: FactoryOrderView, look: FactoryLook | null = JUST_NOW, problems: string[] = []) => gateOf(order, { problems }).gate.judged("acct-1", "asg-1", look);
  const refusal = async (...of: Parameters<typeof judged>) => (await judged(...of))?.refusal;

  test("work of another department's is none of the Factory's business", async () => {
    assert.equal(await gateOf(null).gate.judged("acct-1", "asg-1", null), null);
    assert.deepEqual(await gateOf(null).gate.evaluateForAssignment("acct-1", "asg-1"), { isFactoryOrder: false, orderId: null, ok: true, problems: [] });
  });

  test("the verification comes first; then its pull request and every required check, as they were read for this acceptance", async () => {
    const green = sampleOrder({}, [OPENED], out([run()]));
    assert.equal((await refusal(green, JUST_NOW, ["AC-1 has no receipt."]))?.code, "factory_verification_incomplete");
    assert.equal(await refusal(green), null);

    // Read before it was asked for, or not at all: nothing is accepted, and that is nobody's fault.
    const later: FactoryLook = { at: "2026-12-18T08:10:01.000Z", problem: "GitHub does not answer" };
    const unread = await refusal(green, later);
    assert.deepEqual([unread?.kind, unread?.code, unread?.message], ["unavailable", "delivery_not_read", "Nothing was accepted: PR #88 and its checks could not be read just now: GitHub does not answer. It is accepted once they can be."]);
    assert.equal((await refusal(green, null))?.code, "delivery_not_read");

    const short: [FactoryOrderView, RegExp][] = [
      [sampleOrder({}, [OPENED], out([])), /^It cannot be accepted as PR_VERIFIED yet: waiting for ci \(no run yet\)\.$/],
      [sampleOrder({}, [OPENED], out([run(), run({ attempt: 2, outcome: "failed", said: "failure" })])), /ci \(run 12, try 2: failure\) did not pass/],
      [sampleOrder({}, [OPENED], out([run()], { required: [] })), /the project names no check that has to pass in this repository/],
      [sampleOrder({}, [OPENED], out([run({ tested: "unproven", testedCommit: null, why: "GitHub has not said yet which merge it is tried with" })])), /ci does not count: GitHub has not said yet/],
      [sampleOrder({}, [proposed()], { required: [CI] }), /its pull request is not open/],
      [sampleOrder({ deliveryTarget: "STAGING_VERIFIED" }, [OPENED], out([run()])), /no release of 666666666666 to staging was verified/],
    ];
    for (const [order, why] of short) {
      const r = await refusal(order);
      assert.deepEqual([r?.kind, r?.code], ["conflict", "factory_target_not_reached"]);
      assert.match(r?.message ?? "", why);
    }
  });

  test("work that stays here needs nothing out there", async () => {
    assert.equal(await refusal(sampleOrder({ deliveryTarget: "LOCAL_VERIFIED" }), null), null);
  });

  test("what was accepted is kept as it was judged, and recorded by its ids", async () => {
    const at = "2026-12-18T08:11:00.000Z";
    const { gate, kept, recorded } = gateOf(sampleOrder({}, [OPENED], out([run()])));
    const j = await gate.judged("acct-1", "asg-1", JUST_NOW);
    assert.ok(j !== null);
    await gate.wasAccepted({ command: { orbitId: "acct-1" }, governance: {} } as unknown as Actor, j, at);
    assert.deepEqual(kept.map((k) => [k.orderId, k.delivery.at, k.delivery.bindingRevision, k.delivery.pullRequest.number, k.delivery.checks.required[0]?.runNumber, k.delivery.release]), [["ord-1", at, 3, 88, 12, "not_needed"]]);
    assert.deepEqual(recorded, [
      {
        type: "factory.delivery.accepted",
        outcome: "accepted",
        data: { orderId: "ord-1", deliveryTarget: "PR_VERIFIED", commit: HEAD, tree: "3".repeat(40), pullRequest: "https://github.com/acme/app/pull/88", checks: "github_actions:7/12.1", bindingRevision: 3, release: "not_needed" },
      },
    ]);
  });
});
