// F8a & F8b + Scenarios S & I — Durable 6-Step External-Effect Protocol, Crash Matrix, Governed Git/PR & Trusted CI/Merge:
// Proves:
//   Scenario S (External Effect Crash Matrix):
//     1. Crash BEFORE approval consumption (`before_consume`) -> approval stays `granted` (unspent), zero intents, zero external calls.
//     2. Crash AFTER approval consumption BEFORE dispatch (`after_consume_before_dispatch`) -> approval `consumed` (no replay),
//        durable `pending` intent survives, resuming dispatches ONCE.
//     3. Crash AFTER attempt row BEFORE send (`after_attempt_before_send`) -> attempt marked `unknown`, never blindly re-dispatched,
//        readback `not_found` escalates to `needs_human_reconciliation` & opens a `workforce.decisions` (`reconciliation`) Needs me item!
//     4. Crash AFTER provider accepted write BEFORE persistence (`after_provider_before_persist`) -> provider wrote ONCE,
//        attempt marked `unknown`, readback `confirmed` completes intent with ZERO duplicate external writes!
//     5. Crash AFTER result persisted BEFORE wake (`after_result_before_wake`) -> result durably `completed`, duplicate dispatch
//        refused (`intent_not_pending`), stale lease token refused (`stale_lease_token`).
//     6. Late cancellation (`cancelProposal`) halts `pending` intent (`cancelled`), while preserving read-only `reconcileUnknown`
//        on `unknown` / `in_flight` attempts so actual remote side effects are never hidden.
//   Scenario I (Git, PR, Base Drift, Partial Failure, Trusted CI & Protected Merge):
//     7. `LOCAL_VERIFIED` strictly refuses `pull_request` (`delivery_target_forbids_operation`, Scenario U).
//     8. `PR_VERIFIED` rejects unverified candidates, binary/symlink/workflow patches, protected/base/force branches.
//     9. Upstream base commit drift between proposal and grant rejects approval consumption as `ACTION_NOT_CURRENT` WITHOUT spending approval.
//    10. Remote tree mismatch fails attempt and stops work.
//    11. Partial PR failure (`partial_branch_pushed`) reconciles via `branch_only` readback and completes ONLY PR creation (zero re-push).
//    12. Trusted CI rejects stale SHA, untrusted provider, and failed rerun; valid trusted CI unlocks `repository.merge` (queued merge
//        stays `in_flight` until confirmed by readback); `PR_VERIFIED` strictly refuses `git_merge` (Scenario U).
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type {
  FactoryOrderView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  InboxItem,
  RuntimeConnection,
} from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import {
  EXTERNAL_EFFECT_DRIVER,
  EXTERNAL_EFFECT_FAULT,
  ExternalEffectsService,
  type DriverExecuteOutcome,
  type DriverReadbackOutcome,
  type ExternalCrashPoint,
  type ExternalEffectDriver,
  type ExternalProposalRecord,
} from "../../src/contexts/factory/application/external-effects.service.js";
import { FactoryOrchestratorService } from "../../src/contexts/factory/application/factory-orchestrator.service.js";
import { FactoryVerifierService } from "../../src/contexts/factory/application/factory-verifier.service.js";
import { FactoryRepository } from "../../src/contexts/factory/infrastructure/factory.repository.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let seq = 0;
const key = () => ({ "idempotency-key": `f8-${Date.now()}-${(seq += 1)}` });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const CLEAN_PATCH = [
  "diff --git a/src/quotes.ts b/src/quotes.ts",
  "--- a/src/quotes.ts",
  "+++ b/src/quotes.ts",
  "@@ -1,2 +1,2 @@",
  "-export const valid = (t: number, end: number) => t <= end;",
  "+export const valid = (t: number, end: number) => t < end;",
  "",
].join("\n");

class ProgrammableExternalDriver implements ExternalEffectDriver {
  executeCalls = 0;
  prCompletionCalls = 0;
  preconditionResult: { ok: boolean; reason?: string } = { ok: true };
  nextExecute: (proposal: ExternalProposalRecord) => DriverExecuteOutcome = (p) => ({
    status: "confirmed",
    remoteRef: `pr:org/app#42`,
    remoteSha: sha(`remote-commit:${p.id}`),
    remoteTree: String(p.payload.candidateTree ?? ""),
    baseCommit: String(p.payload.baseCommit ?? ""),
    providerPayload: { prNumber: 42 },
  });
  nextReadback: () => DriverReadbackOutcome = () => ({ outcome: "not_found" });
  nextCompletePr: () => DriverExecuteOutcome = () => ({
    status: "confirmed",
    remoteRef: "pr:org/app#99",
    remoteSha: sha("remote-branch-commit"),
    remoteTree: sha("tree-v1"),
    baseCommit: sha("base-v1"),
    providerPayload: { prNumber: 99 },
  });

  async checkPreconditions(): Promise<{ ok: boolean; reason?: string }> {
    return this.preconditionResult;
  }

  async executeEffect(input: { proposal: ExternalProposalRecord }): Promise<DriverExecuteOutcome> {
    this.executeCalls += 1;
    return this.nextExecute(input.proposal);
  }

  async readback(): Promise<DriverReadbackOutcome> {
    return this.nextReadback();
  }

  async completePrFromExistingBranch(): Promise<DriverExecuteOutcome> {
    this.prCompletionCalls += 1;
    return this.nextCompletePr();
  }
}

describe("F8a & F8b + Scenarios S & I: durable external-effect protocol, crash matrix, governed Git/PR & trusted CI/merge", () => {
  let h: Harness;
  let owner: Browser;
  let orbitId: string;
  let driver: ProgrammableExternalDriver;
  let activeCrashPoint: ExternalCrashPoint | null = null;
  let effects: ExternalEffectsService;
  let orchestrator: FactoryOrchestratorService;
  let verifier: FactoryVerifierService;
  let factoryRepo: FactoryRepository;
  let localOrderId: string;
  let prOrderId: string;
  let stagingOrderId: string;
  const BASE_COMMIT = sha("base-v1");
  const CANDIDATE_TREE = sha("tree-v1");

  const post = (path: string, body: unknown, headers?: Record<string, string>) => owner.send("POST", path, body, headers);
  const textOf = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body));

  async function createVerifiedOrder(target: "LOCAL_VERIFIED" | "PR_VERIFIED" | "STAGING_VERIFIED", title: string): Promise<string> {
    const ready = (await owner.get("/api/factory/readiness")).body as FactoryReadinessView;
    const draft = (
      await post("/api/factory/requirements", {
        sourceKind: "direct",
        objective: title,
        functionalRequirements: ["Fix boundary bug"],
        nonFunctionalRequirements: ["Verified"],
        acceptanceCriteria: [{ id: "AC-1", description: "Unit verified" }],
        constraints: [],
        exclusions: [],
        risks: [],
        deliverables: [{ name: "summary.md", required: true }],
      })
    ).body as FactoryRequirementView;

    const acceptedReq = (
      await post(
        `/api/factory/requirements/${draft.id}/accept`,
        { revisionId: draft.revisionId, digest: draft.digest, note: "Accepted" },
        ifMatch(draft.version),
      )
    ).body as FactoryRequirementView;

    // For STAGING_VERIFIED (enabled in F9a), create a PR_VERIFIED order and promote its DB target column in-test
    // strictly to test F8b merge + CI gates cleanly.
    const apiTarget = target === "STAGING_VERIFIED" ? "PR_VERIFIED" : target;
    const transferRes = await post(
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acceptedReq.revisionId,
        requirementDigest: acceptedReq.digest,
        projectBindingId: null,
        bindingRevision: null,
        bindingDigest: null,
        deliveryTarget: apiTarget,
        expectedAssignee: {
          departmentId: ready.departmentId,
          employeeId: ready.employeeId,
          appointmentId: ready.appointmentId,
          appointmentRevision: ready.slotRevision,
        },
        priority: 1,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: `Transfer ${target}`,
      },
      { ...ifMatch(acceptedReq.version), ...key() },
    );
    assert.ok(transferRes.status === 201 || transferRes.status === 202, `transfer failed: ${transferRes.status} ${textOf(transferRes.body)}`);
    const orderId = (transferRes.body as FactoryTransferResult).order.id;

    if (target === "STAGING_VERIFIED") {
      await h.sql("UPDATE factory.orders SET delivery_target = 'STAGING_VERIFIED' WHERE account_id = $1 AND id = $2", [orbitId, orderId]);
    }

    const order = (await factoryRepo.getOrder(orbitId, orderId)) as FactoryOrderView;
    const sys = systemActor(orbitId, "factory-test", `corr-${orderId}`);
    await orchestrator.recordCheckpoint(sys, orderId, {
      stage: "DISCOVERY",
      completedStep: "discovery_done",
      baseCommit: BASE_COMMIT,
      candidateTree: CANDIDATE_TREE,
    });
    await orchestrator.recordCheckpoint(sys, orderId, {
      stage: "DESIGN",
      completedStep: "design_done",
      baseCommit: BASE_COMMIT,
      candidateTree: CANDIDATE_TREE,
    });
    await orchestrator.recordCheckpoint(sys, orderId, {
      stage: "IMPLEMENTATION",
      completedStep: "impl_done",
      baseCommit: BASE_COMMIT,
      candidateTree: CANDIDATE_TREE,
    });
    await orchestrator.recordCheckpoint(sys, orderId, {
      stage: "VERIFICATION",
      completedStep: "verified",
      baseCommit: BASE_COMMIT,
      candidateTree: CANDIDATE_TREE,
    });

    const verifiedAt = new Date().toISOString();
    const receiptId = randomUUID();
    const sig = verifier.signReceiptPayload({
      id: receiptId,
      orderId,
      criterionKey: "AC-1",
      requirementDigest: order.requirementDigest,
      transferDigest: order.transferDigest,
      sourceCommit: BASE_COMMIT,
      candidateTree: CANDIDATE_TREE,
      suiteKey: "freight-quotes",
      suiteVersion: "1.0.0",
      fixtureRevision: "rev-1",
      environment: "isolated",
      runtime: "claude",
      runnerKey: "independent-verifier-v1",
      expectedTests: ["t1"],
      executedTests: ["t1"],
      passedCount: 1,
      failedCount: 0,
      skippedCount: 0,
      verdict: "PASS",
      artifactHash: sha("artifact-1"),
      verifiedAt,
    });
    await factoryRepo.insertVerificationReceipt({
      id: receiptId,
      orbitId,
      orderId,
      criterionKey: "AC-1",
      requirementDigest: order.requirementDigest,
      transferDigest: order.transferDigest,
      sourceCommit: BASE_COMMIT,
      candidateTree: CANDIDATE_TREE,
      suiteKey: "freight-quotes",
      suiteVersion: "1.0.0",
      fixtureRevision: "rev-1",
      environment: "isolated",
      runtime: "claude",
      runnerKey: "independent-verifier-v1",
      expectedTests: ["t1"],
      executedTests: ["t1"],
      passedCount: 1,
      failedCount: 0,
      skippedCount: 0,
      verdict: "PASS",
      invalidationReason: null,
      artifactHash: sha("artifact-1"),
      verifierSignature: sig,
      verifiedAt,
    });
    return orderId;
  }

  before(async () => {
    driver = new ProgrammableExternalDriver();
    const sandbox = new FakeSandboxProvider();
    h = await startHarness({
      env: { ORBIT_WEB_WORKER_TICK_MS: "100" },
      overrides: [
        [SANDBOX_PROVIDER, sandbox],
        [EXTERNAL_EFFECT_DRIVER, driver],
        [
          EXTERNAL_EFFECT_FAULT,
          (point: ExternalCrashPoint) => {
            if (activeCrashPoint === point) {
              activeCrashPoint = null;
              throw new Error(`SIMULATED_CRASH:${point}`);
            }
          },
        ],
      ],
    });
    owner = h.owner!;
    orbitId = h.accountId!;
    effects = h.app.get(ExternalEffectsService);
    orchestrator = h.app.get(FactoryOrchestratorService);
    verifier = h.app.get(FactoryVerifierService);
    factoryRepo = h.app.get(FactoryRepository);

    const conns = ((await owner.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections;
    const claude = conns.find((c) => c.runtime === "claude")!;
    const model = claude.catalog.models[0]!;
    const effort = model.efforts[0] ?? null;

    const actRes = await post("/api/office/setup", { name: "Acme Corp" });
    assert.ok(actRes.status === 200 || actRes.status === 201, textOf(actRes.body));

    const setupRes = await post("/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: claude.id,
      runtime: "claude",
      model: model.id,
      effort,
      webSearch: false,
      resourceStrategy: "MAX_AUTHORIZED",
      consentGranted: true,
      skipProbation: true,
    });
    assert.equal(setupRes.status, 201, textOf(setupRes.body));

    await eventually(
      async () => (await owner.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      10_000,
    );

    localOrderId = await createVerifiedOrder("LOCAL_VERIFIED", "Local-only fix");
    prOrderId = await createVerifiedOrder("PR_VERIFIED", "PR fix");
    stagingOrderId = await createVerifiedOrder("STAGING_VERIFIED", "Staging merge fix");
  });

  after(async () => {
    await h.close();
  });

  test("Scenario U & I: delivery target forbids PR on LOCAL_VERIFIED & merge on PR_VERIFIED; bad patches/branches rejected", async () => {
    // 1. LOCAL_VERIFIED order refuses pull_request
    const localRes = await post(`/api/factory/orders/${localOrderId}/proposals`, {
      operationKind: "pull_request",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/fix-1", baseBranch: "main", patch: CLEAN_PATCH },
    });
    assert.equal(localRes.status, 403);
    assert.match(textOf(localRes.body), /delivery_target_forbids_operation/);

    // 2. Binary patch rejected on PR_VERIFIED
    const binRes = await post(`/api/factory/orders/${prOrderId}/proposals`, {
      operationKind: "pull_request",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: {
        baseCommit: BASE_COMMIT,
        candidateTree: CANDIDATE_TREE,
        headBranch: "feat/bin",
        baseBranch: "main",
        patch: "diff --git a/a.bin b/a.bin\nGIT binary patch\nliteral 0\n",
      },
    });
    assert.equal(binRes.status, 400);
    assert.match(textOf(binRes.body), /binary/i);

    // 3. Direct push to protected branch / force-push rejected
    const forceRes = await post(`/api/factory/orders/${prOrderId}/proposals`, {
      operationKind: "pull_request",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "main", baseBranch: "main", patch: CLEAN_PATCH, force: true },
    });
    assert.equal(forceRes.status, 403);

    // 4. PR_VERIFIED strictly forbids git_merge
    const mergeOnPrRes = await post(`/api/factory/orders/${prOrderId}/proposals`, {
      operationKind: "git_merge",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: { prNumber: 42, expectedHeadSha: sha("head-1"), baseBranch: "main", mergeMethod: "squash" },
    });
    assert.equal(mergeOnPrRes.status, 403);
    assert.match(textOf(mergeOnPrRes.body), /delivery_target_forbids_operation/);
  });

  test("Scenario S (crash 1 & 2) & I (base drift): before_consume preserves unspent approval; base drift refuses without spending; after_consume_before_dispatch resumes once", async () => {
    driver.executeCalls = 0;
    driver.preconditionResult = { ok: true };

    const propRes = await post(`/api/factory/orders/${prOrderId}/proposals`, {
      operationKind: "pull_request",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/crash-1-2", baseBranch: "main", patch: CLEAN_PATCH },
    });
    assert.equal(propRes.status, 201, textOf(propRes.body));
    const { proposal, approvalId, fingerprint } = propRes.body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    assert.equal(proposal.state, "approval_requested");

    // Verify immutability trigger on factory.external_proposals
    await assert.rejects(
      h.sql("UPDATE factory.external_proposals SET provider_target = 'github:evil/repo' WHERE id = $1", [proposal.id]),
      /immutable/,
    );

    // 1. Upstream base drift rejects grant consumption WITHOUT spending the approval!
    driver.preconditionResult = { ok: false, reason: "Upstream main moved from base-v1 to base-v2" };
    const driftGrant = await post(`/api/governance/approvals/${approvalId}/grant`, { fingerprint });
    assert.equal(driftGrant.status, 409, `Expected 409 ACTION_NOT_CURRENT on base drift, got ${driftGrant.status}: ${textOf(driftGrant.body)}`);
    assert.match(textOf(driftGrant.body), /action_not_current|Upstream main moved/);
    const aprAfterDrift = (await owner.get(`/api/governance/approvals/${approvalId}`)).body as { state: string };
    assert.equal(aprAfterDrift.state, "granted");
    assert.equal(await effects.getIntentByProposal(orbitId, proposal.id), null);
    assert.equal(driver.executeCalls, 0);

    // 2. Crash point 1: before_consume -> approval STILL unspent (`granted`), zero intents!
    driver.preconditionResult = { ok: true };
    activeCrashPoint = "before_consume";
    const beforeConsumeRes = await post(`/api/governance/approvals/${approvalId}/execute`, {});
    assert.equal(beforeConsumeRes.status, 409);
    const aprAfterBeforeConsume = (await owner.get(`/api/governance/approvals/${approvalId}`)).body as { state: string };
    assert.equal(aprAfterBeforeConsume.state, "granted");
    assert.equal(await effects.getIntentByProposal(orbitId, proposal.id), null);

    // 3. Execute approval cleanly -> consumes approval atomically & creates durable `pending` dispatch intent (ZERO external calls during grant!)
    const execRes = await post(`/api/governance/approvals/${approvalId}/execute`, {});
    assert.equal(execRes.status, 200, textOf(execRes.body));
    const aprConsumed = execRes.body as { state: string; outcome: string };
    assert.equal(aprConsumed.state, "consumed");
    assert.match(aprConsumed.outcome, /^pending:dispatch_intent:/);
    assert.equal(driver.executeCalls, 0, "Approval consumption MUST NOT perform external network call inside DB tx");

    // Replaying the spent approval MUST fail!
    const replayRes = await post(`/api/governance/approvals/${approvalId}/execute`, {});
    assert.equal(replayRes.status, 409);

    const intent = await effects.getIntentByProposal(orbitId, proposal.id);
    assert.ok(intent !== null && intent.state === "pending");

    // 4. Crash point 2: after_consume_before_dispatch -> intent remains pending; retry dispatches ONCE!
    activeCrashPoint = "after_consume_before_dispatch";
    const crash2 = await post(`/api/factory/intents/${intent.id}/dispatch`, {});
    assert.equal(crash2.status, 500);
    assert.equal(driver.executeCalls, 0);
    assert.equal((await effects.getIntent(orbitId, intent.id))?.state, "pending");

    // Dispatch succeeds cleanly ONCE!
    const okDispatch = await post(`/api/factory/intents/${intent.id}/dispatch`, {});
    assert.equal(okDispatch.status, 200, textOf(okDispatch.body));
    assert.equal(driver.executeCalls, 1);
    const doneIntent = await effects.getIntent(orbitId, intent.id);
    assert.equal(doneIntent?.state, "completed");

    // Second dispatch attempt MUST be rejected (zero duplicate write)!
    const dupDispatch = await post(`/api/factory/intents/${intent.id}/dispatch`, {});
    assert.equal(dupDispatch.status, 409);
    assert.equal(driver.executeCalls, 1);
  });

  test("Scenario S (crash 3, 4, 5 & stale lease): unknown readback confirms without duplicate write; unproved unknown escalates to Needs me; stale lease refused", async () => {
    driver.executeCalls = 0;
    driver.preconditionResult = { ok: true };

    // ---- Crash 3: after_attempt_before_send + readback not_found -> needs_human_reconciliation + Needs me! ----
    const prop3 = (
      await post(`/api/factory/orders/${prOrderId}/proposals`, {
        operationKind: "pull_request",
        environment: "development",
        providerTarget: "github:acme/app",
        payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/crash-3", baseBranch: "main", patch: CLEAN_PATCH },
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${prop3.approvalId}/grant`, { fingerprint: prop3.fingerprint });
    const intent3 = (await effects.getIntentByProposal(orbitId, prop3.proposal.id))!;
    activeCrashPoint = "after_attempt_before_send";
    const c3 = await post(`/api/factory/intents/${intent3.id}/dispatch`, {});
    assert.equal(c3.status, 500);
    assert.equal(driver.executeCalls, 0);
    assert.equal((await effects.getIntent(orbitId, intent3.id))?.state, "unknown");

    // Readback finds nothing -> MUST NEVER blindly retry; MUST escalate to Needs me!
    driver.nextReadback = () => ({ outcome: "not_found" });
    const rec3 = await post(`/api/factory/intents/${intent3.id}/reconcile`, {});
    assert.equal(rec3.status, 200, textOf(rec3.body));
    assert.equal((rec3.body as { action: string }).action, "needs_human_reconciliation");
    assert.equal(driver.executeCalls, 0);

    const inbox = (await owner.get("/api/inbox?open=true")).body as { items: InboxItem[] };
    assert.ok(inbox.items.some((i) => i.kind === "reconciliation" && i.waiting === `intent:${intent3.id}`));

    // ---- Crash 4: after_provider_before_persist -> provider wrote ONCE; readback confirms with ZERO duplicate write! ----
    const prop4 = (
      await post(`/api/factory/orders/${prOrderId}/proposals`, {
        operationKind: "pull_request",
        environment: "development",
        providerTarget: "github:acme/app",
        payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/crash-4", baseBranch: "main", patch: CLEAN_PATCH },
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${prop4.approvalId}/grant`, { fingerprint: prop4.fingerprint });
    const intent4 = (await effects.getIntentByProposal(orbitId, prop4.proposal.id))!;

    activeCrashPoint = "after_provider_before_persist";
    const c4 = await post(`/api/factory/intents/${intent4.id}/dispatch`, {});
    assert.equal(c4.status, 500);
    assert.equal(driver.executeCalls, 1, "Provider already executed once before crash");
    assert.equal((await effects.getIntent(orbitId, intent4.id))?.state, "unknown");

    // Trusted readback proves PR exists matching pinned tree & base -> completes WITHOUT re-calling executeEffect!
    driver.nextReadback = () => ({
      outcome: "confirmed",
      remoteRef: "pr:acme/app#44",
      remoteSha: sha("remote-44"),
      remoteTree: CANDIDATE_TREE,
      baseCommit: BASE_COMMIT,
    });
    const rec4 = await post(`/api/factory/intents/${intent4.id}/reconcile`, {});
    assert.equal(rec4.status, 200, textOf(rec4.body));
    assert.equal((rec4.body as { action: string }).action, "confirmed");
    assert.equal(driver.executeCalls, 1, "Zero duplicate write on crash-4 reconciliation");
    assert.equal((await effects.getIntent(orbitId, intent4.id))?.state, "completed");

    // ---- Crash 5: after_result_before_wake + stale lease token refusal ----
    const prop5 = (
      await post(`/api/factory/orders/${prOrderId}/proposals`, {
        operationKind: "pull_request",
        environment: "development",
        providerTarget: "github:acme/app",
        payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/crash-5", baseBranch: "main", patch: CLEAN_PATCH },
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${prop5.approvalId}/grant`, { fingerprint: prop5.fingerprint });
    const intent5 = (await effects.getIntentByProposal(orbitId, prop5.proposal.id))!;

    activeCrashPoint = "after_result_before_wake";
    const c5 = await post(`/api/factory/intents/${intent5.id}/dispatch`, {});
    assert.equal(c5.status, 500);
    assert.equal((await effects.getIntent(orbitId, intent5.id))?.state, "completed");

    const attempt5 = (await effects.latestAttempt(orbitId, intent5.id))!;
    await assert.rejects(
      effects.commitAttemptOutcome(systemActor(orbitId, "late-worker", "corr-stale"), prop5.proposal, intent5.id, attempt5.id, "lease-stale-wrong", {
        status: "failed",
        reason: "late stale worker",
      }),
      /stale/i,
    );
  });

  test("Scenario I & S Step 6: remote tree mismatch stops work; partial branch-only PR recovers without re-push; cancellation halts pending & keeps readback", async () => {
    driver.executeCalls = 0;
    driver.prCompletionCalls = 0;

    // 1. Remote reconstructed tree mismatch fails immediately!
    const propMismatch = (
      await post(`/api/factory/orders/${prOrderId}/proposals`, {
        operationKind: "pull_request",
        environment: "development",
        providerTarget: "github:acme/app",
        payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/tree-mismatch", baseBranch: "main", patch: CLEAN_PATCH },
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${propMismatch.approvalId}/grant`, { fingerprint: propMismatch.fingerprint });
    const intentMismatch = (await effects.getIntentByProposal(orbitId, propMismatch.proposal.id))!;
    driver.nextExecute = () => ({
      status: "confirmed",
      remoteRef: "pr:acme/app#77",
      remoteSha: sha("bad-commit"),
      remoteTree: sha("tampered-tree"),
      baseCommit: BASE_COMMIT,
    });
    const misRes = await post(`/api/factory/intents/${intentMismatch.id}/dispatch`, {});
    assert.equal(misRes.status, 200);
    assert.equal((await effects.getIntent(orbitId, intentMismatch.id))?.state, "failed");
    assert.match((await effects.getIntent(orbitId, intentMismatch.id))?.errorDetail ?? "", /does not match pinned candidateTree/);

    // 2. Partial write: branch pushed cleanly, PR creation failed -> readback `branch_only` completes ONLY PR creation!
    const propPartial = (
      await post(`/api/factory/orders/${prOrderId}/proposals`, {
        operationKind: "pull_request",
        environment: "development",
        providerTarget: "github:acme/app",
        payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/partial-pr", baseBranch: "main", patch: CLEAN_PATCH },
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${propPartial.approvalId}/grant`, { fingerprint: propPartial.fingerprint });
    const intentPartial = (await effects.getIntentByProposal(orbitId, propPartial.proposal.id))!;

    const pushedSha = sha("pushed-branch-sha");
    driver.nextExecute = () => ({
      status: "partial_branch_pushed",
      remoteRef: "refs/heads/feat/partial-pr",
      remoteSha: pushedSha,
      remoteTree: CANDIDATE_TREE,
      baseCommit: BASE_COMMIT,
      error: "GitHub 502 while creating PR",
    });
    await post(`/api/factory/intents/${intentPartial.id}/dispatch`, {});
    assert.equal((await effects.getIntent(orbitId, intentPartial.id))?.state, "unknown");
    const callsBeforeReconcile = driver.executeCalls;

    driver.nextReadback = () => ({
      outcome: "branch_only",
      remoteRef: "refs/heads/feat/partial-pr",
      remoteSha: pushedSha,
      remoteTree: CANDIDATE_TREE,
      baseCommit: BASE_COMMIT,
    });
    driver.nextCompletePr = () => ({
      status: "confirmed",
      remoteRef: "pr:acme/app#88",
      remoteSha: pushedSha,
      remoteTree: CANDIDATE_TREE,
      baseCommit: BASE_COMMIT,
    });
    const recPartial = await post(`/api/factory/intents/${intentPartial.id}/reconcile`, {});
    assert.equal(recPartial.status, 200, textOf(recPartial.body));
    assert.equal((recPartial.body as { action: string }).action, "completed_pr");
    assert.equal(driver.executeCalls, callsBeforeReconcile, "Branch was NOT re-pushed!");
    assert.equal(driver.prCompletionCalls, 1, "Completed ONLY PR creation!");
    assert.equal((await effects.getIntent(orbitId, intentPartial.id))?.state, "completed");

    // 3. Cancellation halts pending intent BEFORE execution; cancellation of UNKNOWN keeps read-only readback!
    const propCancel = (
      await post(`/api/factory/orders/${prOrderId}/proposals`, {
        operationKind: "pull_request",
        environment: "development",
        providerTarget: "github:acme/app",
        payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/cancel-pending", baseBranch: "main", patch: CLEAN_PATCH },
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${propCancel.approvalId}/grant`, { fingerprint: propCancel.fingerprint });
    const intentCancel = (await effects.getIntentByProposal(orbitId, propCancel.proposal.id))!;
    const cancelRes = await post(`/api/factory/proposals/${propCancel.proposal.id}/cancel`, { reason: "Owner aborted" });
    assert.equal(cancelRes.status, 200);
    assert.equal((await effects.getIntent(orbitId, intentCancel.id))?.state, "cancelled");
    const tryCancelledDispatch = await post(`/api/factory/intents/${intentCancel.id}/dispatch`, {});
    assert.equal(tryCancelledDispatch.status, 409);

    // Late cancellation during UNKNOWN still permits read-only reconciliation so remote effects are never hidden!
    const propCancelUnknown = (
      await post(`/api/factory/orders/${prOrderId}/proposals`, {
        operationKind: "pull_request",
        environment: "development",
        providerTarget: "github:acme/app",
        payload: { baseCommit: BASE_COMMIT, candidateTree: CANDIDATE_TREE, headBranch: "feat/cancel-unknown", baseBranch: "main", patch: CLEAN_PATCH },
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${propCancelUnknown.approvalId}/grant`, { fingerprint: propCancelUnknown.fingerprint });
    const intentCancelUnknown = (await effects.getIntentByProposal(orbitId, propCancelUnknown.proposal.id))!;
    driver.nextExecute = () => ({ status: "unknown", reason: "Gateway timeout" });
    await post(`/api/factory/intents/${intentCancelUnknown.id}/dispatch`, {});
    await post(`/api/factory/proposals/${propCancelUnknown.proposal.id}/cancel`, { reason: "Owner cancelled while unknown" });
    driver.nextReadback = () => ({
      outcome: "confirmed",
      remoteRef: "pr:acme/app#101",
      remoteSha: sha("remote-101"),
      remoteTree: CANDIDATE_TREE,
      baseCommit: BASE_COMMIT,
    });
    const recAfterCancel = await post(`/api/factory/intents/${intentCancelUnknown.id}/reconcile`, {});
    assert.equal(recAfterCancel.status, 200, textOf(recAfterCancel.body));
    assert.equal((recAfterCancel.body as { action: string }).action, "confirmed");
  });

  test("Scenario I (F8b): trusted CI rejects stale SHA / untrusted provider / failed rerun; valid CI unlocks governed merge & queued merge stays in_flight", async () => {
    const OLD_SHA = sha("old-commit");
    const HEAD_SHA = sha("exact-head-commit");
    const reqWorkflows = [{ workflowKey: "ci/build-and-test", expectedProvider: "github-actions", expectedWorkflowRevision: "wf-v2" }];

    // 1. Stale green CI on OLD_SHA -> merge refused!
    await post(`/api/factory/orders/${stagingOrderId}/ci-receipts`, {
      repositoryRef: "github:acme/app",
      headSha: OLD_SHA,
      trustedProvider: "github-actions",
      workflowKey: "ci/build-and-test",
      workflowRevision: "wf-v2",
      runKey: "run-old",
      attemptNo: 1,
      conclusion: "success",
      trusted: true,
    });
    const staleMerge = await post(`/api/factory/orders/${stagingOrderId}/proposals`, {
      operationKind: "git_merge",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: { prNumber: 88, expectedHeadSha: HEAD_SHA, baseBranch: "main", mergeMethod: "squash" },
      requiredWorkflows: reqWorkflows,
    });
    assert.equal(staleMerge.status, 409);
    assert.match(textOf(staleMerge.body), /stale green check/);

    // 2. Untrusted CI on HEAD_SHA -> merge refused!
    await post(`/api/factory/orders/${stagingOrderId}/ci-receipts`, {
      repositoryRef: "github:acme/app",
      headSha: HEAD_SHA,
      trustedProvider: "untrusted-bot",
      workflowKey: "ci/build-and-test",
      workflowRevision: "wf-v2",
      runKey: "run-spoof",
      attemptNo: 1,
      conclusion: "success",
      trusted: false,
    });
    const spoofMerge = await post(`/api/factory/orders/${stagingOrderId}/proposals`, {
      operationKind: "git_merge",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: { prNumber: 88, expectedHeadSha: HEAD_SHA, baseBranch: "main", mergeMethod: "squash" },
      requiredWorkflows: reqWorkflows,
    });
    assert.equal(spoofMerge.status, 409);
    assert.match(textOf(spoofMerge.body), /untrusted provider/);

    // 3. Green attempt #1 followed by FAILED rerun #2 -> merge refused!
    await post(`/api/factory/orders/${stagingOrderId}/ci-receipts`, {
      repositoryRef: "github:acme/app",
      headSha: HEAD_SHA,
      trustedProvider: "github-actions",
      workflowKey: "ci/build-and-test",
      workflowRevision: "wf-v2",
      runKey: "run-real",
      attemptNo: 1,
      conclusion: "success",
      trusted: true,
    });
    await post(`/api/factory/orders/${stagingOrderId}/ci-receipts`, {
      repositoryRef: "github:acme/app",
      headSha: HEAD_SHA,
      trustedProvider: "github-actions",
      workflowKey: "ci/build-and-test",
      workflowRevision: "wf-v2",
      runKey: "run-real",
      attemptNo: 2,
      conclusion: "failure",
      trusted: true,
    });
    const failedRerunMerge = await post(`/api/factory/orders/${stagingOrderId}/proposals`, {
      operationKind: "git_merge",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: { prNumber: 88, expectedHeadSha: HEAD_SHA, baseBranch: "main", mergeMethod: "squash" },
      requiredWorkflows: reqWorkflows,
    });
    assert.equal(failedRerunMerge.status, 409);
    assert.match(textOf(failedRerunMerge.body), /attempt \(#2\).*failure/);

    // 4. Trusted green attempt #3 on exact HEAD_SHA & workflow revision -> merge proposal accepted!
    await post(`/api/factory/orders/${stagingOrderId}/ci-receipts`, {
      repositoryRef: "github:acme/app",
      headSha: HEAD_SHA,
      trustedProvider: "github-actions",
      workflowKey: "ci/build-and-test",
      workflowRevision: "wf-v2",
      runKey: "run-real",
      attemptNo: 3,
      conclusion: "success",
      trusted: true,
    });
    const mergePropRes = await post(`/api/factory/orders/${stagingOrderId}/proposals`, {
      operationKind: "git_merge",
      environment: "development",
      providerTarget: "github:acme/app",
      payload: { prNumber: 88, expectedHeadSha: HEAD_SHA, baseBranch: "main", mergeMethod: "squash" },
      requiredWorkflows: reqWorkflows,
    });
    assert.equal(mergePropRes.status, 201, textOf(mergePropRes.body));
    const mergeProp = mergePropRes.body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${mergeProp.approvalId}/grant`, { fingerprint: mergeProp.fingerprint });
    const mergeIntent = (await effects.getIntentByProposal(orbitId, mergeProp.proposal.id))!;

    // Queued merge MUST remain `in_flight`, never prematurely marked completed!
    driver.nextExecute = () => ({
      status: "confirmed",
      remoteRef: "merge-queue:acme/app#88",
      remoteSha: HEAD_SHA,
      queued: true,
    });
    await post(`/api/factory/intents/${mergeIntent.id}/dispatch`, {});
    assert.equal((await effects.getIntent(orbitId, mergeIntent.id))?.state, "in_flight", "Queued merge stays pending/in_flight");

    // Readback confirms merge commit landed -> now completed!
    const MERGE_COMMIT = sha("merged-commit");
    driver.nextReadback = () => ({
      outcome: "confirmed",
      remoteRef: "merged:acme/app#88",
      remoteSha: MERGE_COMMIT,
    });
    const recMerge = await post(`/api/factory/intents/${mergeIntent.id}/reconcile`, {});
    assert.equal(recMerge.status, 200, textOf(recMerge.body));
    assert.equal((recMerge.body as { action: string }).action, "confirmed");
    const finalMerge = (await effects.getIntent(orbitId, mergeIntent.id))!;
    assert.equal(finalMerge.state, "completed");
    assert.equal(finalMerge.resultSummary?.remoteSha, MERGE_COMMIT);

    // Order projection exposes actions cleanly!
    const orderView = (await owner.get(`/api/factory/orders/${stagingOrderId}`)).body as FactoryOrderView;
    assert.ok(orderView.actions.length >= 1);
  });
});
