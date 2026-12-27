// The Factory's one-step effects outside Orbit Web (ADR 0065 §§15, 16.1; ADR 0067 F8), with a driver of the test's own: the
// durable protocol around each -- its proposal, its approval, its intent, its attempts -- wherever it is stopped, and a merge
// only on trusted CI. (A pull request is two writes, made by a worker of its own: factory-pull-requests.spec.ts.)
//   Where it is stopped:
//     1. before the approval is spent: it stays `granted`, there is no intent, nobody out there was asked
//     2. after it was spent, before anything was sent: the approval is spent for good, and the intent goes on once
//     3. after an attempt was written down, before it was sent: not known; reading back finds nothing, and a person is asked
//     4. after the provider took it, before that was kept: not known; reading back finds it, and nothing is sent again
//     5. after it was kept, before the work was told: done; it is not sent again, and a late worker's lease counts for nothing
//     6. called off: what was not begun is not begun, and what may be out there goes on being read
//   What it is held to: the order's delivery target, the shape of what is asked for, what is out there when it is approved,
//   and for a merge the CI of its very commit.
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
import type { Preconditions } from "../../src/contexts/factory/application/effect-driver.port.js";
import { FactoryOrchestratorService } from "../../src/contexts/factory/application/factory-orchestrator.service.js";
import { FactoryVerifierService } from "../../src/contexts/factory/application/factory-verifier.service.js";
import { reconcileKey } from "../../src/contexts/factory/application/pull-request-record.js";
import { FactoryRepository } from "../../src/contexts/factory/infrastructure/factory.repository.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let seq = 0;
const key = () => ({ "idempotency-key": `f8-${Date.now()}-${(seq += 1)}` });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const landed = (p: ExternalProposalRecord): DriverExecuteOutcome => ({ status: "confirmed", remoteRef: `run:${p.id}`, remoteSha: sha(`remote:${p.id}`) });

class ProgrammableExternalDriver implements ExternalEffectDriver {
  executeCalls = 0;
  preconditionResult: Preconditions = { ok: true };
  nextExecute: (proposal: ExternalProposalRecord) => DriverExecuteOutcome | Promise<DriverExecuteOutcome> = landed;
  nextReadback: () => DriverReadbackOutcome = () => ({ outcome: "not_found" });

  async checkPreconditions(): Promise<Preconditions> {
    return this.preconditionResult;
  }

  async executeEffect(input: { proposal: ExternalProposalRecord }): Promise<DriverExecuteOutcome> {
    this.executeCalls += 1;
    return this.nextExecute(input.proposal);
  }

  async readback(): Promise<DriverReadbackOutcome> {
    return this.nextReadback();
  }

  again(): void {
    this.executeCalls = 0;
    this.preconditionResult = { ok: true };
    this.nextExecute = landed;
    this.nextReadback = () => ({ outcome: "not_found" });
  }
}

interface Proposed {
  proposal: ExternalProposalRecord;
  approvalId: string;
  fingerprint: string;
}

describe("the Factory's one-step effects: a durable protocol wherever it is stopped, and a merge only on trusted CI", () => {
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
  const codeOf = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;

  // A deployment to staging: one step, told from another by its tag.
  const deploy = (tag: string) => ({ operationKind: "staging_deploy", environment: "staging", providerTarget: "pipeline:app-staging", payload: { revision: sha(tag), artifactDigest: sha(`artifact:${tag}`), inputDigest: sha(`input:${tag}`) } });

  async function proposed(body: unknown, orderId = stagingOrderId): Promise<Proposed> {
    const r = await post(`/api/factory/orders/${orderId}/proposals`, body);
    assert.equal(r.status, 201, textOf(r.body));
    return r.body as Proposed;
  }

  const intentOf = async (p: Proposed) => {
    const intent = await effects.getIntentByProposal(orbitId, p.proposal.id);
    assert.ok(intent !== null);
    return intent;
  };
  const stateOf = async (intentId: string) => (await effects.getIntent(orbitId, intentId))?.state;
  const approvalOf = async (id: string) => (await owner.get(`/api/governance/approvals/${id}`)).body as { state: string; outcome: string | null };
  const dispatch = (intentId: string) => post(`/api/factory/intents/${intentId}/dispatch`, {});
  const reconcile = (intentId: string) => post(`/api/factory/intents/${intentId}/reconcile`, {});

  // One that a person approved: its intent waits to be carried out.
  async function letGo(tag: string): Promise<Proposed & { intentId: string }> {
    const p = await proposed(deploy(tag));
    const granted = await post(`/api/governance/approvals/${p.approvalId}/grant`, { fingerprint: p.fingerprint });
    assert.equal(granted.status, 200, textOf(granted.body));
    return { ...p, intentId: (await intentOf(p)).id };
  }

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

  test("the delivery target says what may be done at all, and what is asked for is held to its shape", async () => {
    const at = (orderId: string) => (body: unknown) => post(`/api/factory/orders/${orderId}/proposals`, body);
    for (const [r, code] of [
      [await at(localOrderId)(deploy("local")), /delivery_target_forbids_operation/],
      [await at(prOrderId)(deploy("pr")), /delivery_target_forbids_operation/],
      [await at(prOrderId)({ operationKind: "git_merge", environment: "development", providerTarget: "github:acme/app", payload: { prNumber: 42, expectedHeadSha: sha("head-1"), baseBranch: "main" } }), /delivery_target_forbids_operation/],
      [await at(stagingOrderId)({ ...deploy("prod"), environment: "production" }), /delivery_target_forbids_production/],
    ] as const) {
      assert.equal(r.status, 403, textOf(r.body));
      assert.match(textOf(r.body), code);
    }
    for (const [body, why] of [
      [{ operationKind: "pull_request", environment: "development", providerTarget: "github:acme/app", payload: {} }, /own engineer/],
      [{ ...deploy("x"), operationKind: "format_disk" }, /operationKind is one of/],
      [{ ...deploy("x"), force: true }, /force is not a field/],
      [{ ...deploy("x"), payload: "all of it" }, /payload must be an object/],
    ] as const) {
      const r = await at(stagingOrderId)(body);
      assert.equal(r.status, 400, textOf(r.body));
      assert.match(textOf(r.body), why);
    }
    assert.equal((await at(randomUUID())(deploy("x"))).status, 404);
    assert.equal(driver.executeCalls, 0);
  });

  test("a project says where its work may change something that runs, as it says it now: nothing else is proposed, and what waits or was approved is not done", async () => {
    const binding = (name: string, environments: string[]) => post("/api/factory/bindings", { name, config: { environments } });
    const says = async (id: string, version: number, environments: string[]) => {
      const r = await owner.send("PATCH", `/api/factory/bindings/${id}`, { config: { environments } }, ifMatch(version));
      assert.equal(r.status, 200, textOf(r.body));
      return (r.body as { version: number }).version;
    };
    const made = await binding("Quotes", ["Staging"]);
    assert.equal(made.status, 201, textOf(made.body));
    const project = made.body as { id: string; revision: number; version: number };
    const orderId = await createVerifiedOrder("STAGING_VERIFIED", "Deploy the quotes service where its project lets it");
    await h.sql("UPDATE factory.orders SET project_binding_id = $3, binding_revision = $4 WHERE account_id = $1 AND id = $2", [orbitId, orderId, project.id, project.revision]);

    const elsewhere = await post(`/api/factory/orders/${orderId}/proposals`, { ...deploy("project-elsewhere"), environment: "development" });
    assert.deepEqual([elsewhere.status, codeOf(elsewhere)], [403, "outside_project_binding"], textOf(elsewhere.body));
    assert.match(textOf(elsewhere.body), /the project Quotes does not name development among the environments its work may change/);

    // One that waits, and one that was approved: the project's owner takes staging back before either is done.
    const waits = await proposed(deploy("project-waits"), orderId);
    const approved = await proposed(deploy("project-approved"), orderId);
    const granted = await post(`/api/governance/approvals/${approved.approvalId}/grant`, { fingerprint: approved.fingerprint });
    assert.equal(granted.status, 200, textOf(granted.body));
    const version = await says(project.id, project.version, ["development"]);
    const sent = driver.executeCalls;
    const late = await post(`/api/governance/approvals/${waits.approvalId}/grant`, { fingerprint: waits.fingerprint });
    assert.deepEqual([late.status, codeOf(late)], [409, "action_not_current"], textOf(late.body));
    assert.match(textOf(late.body), /the project Quotes does not name staging among the environments its work may change/);
    const { id: intentId } = await intentOf(approved);
    const held = await dispatch(intentId);
    assert.deepEqual([held.status, codeOf(held), driver.executeCalls - sent], [409, "not_current", 0], textOf(held.body));

    // Named again, or none named at all, it goes on.
    await says(project.id, version, []);
    const done = await dispatch(intentId);
    assert.deepEqual([done.status, driver.executeCalls - sent, await stateOf(intentId)], [200, 1, "completed"], textOf(done.body));
  });

  test("stopped before the approval is spent, or refused by what is out there, the approval stands unspent; stopped after it, the intent goes on once", async () => {
    driver.again();
    const { proposal, approvalId, fingerprint } = await proposed(deploy("crash-1-2"));
    assert.equal(proposal.state, "approval_requested");
    await assert.rejects(h.sql("UPDATE factory.external_proposals SET provider_target = 'pipeline:other' WHERE id = $1", [proposal.id]), /immutable/);

    driver.preconditionResult = { ok: false, reason: "the pipeline was changed since" };
    const drift = await post(`/api/governance/approvals/${approvalId}/grant`, { fingerprint });
    assert.equal(drift.status, 409, textOf(drift.body));
    assert.match(textOf(drift.body), /the pipeline was changed since/);
    assert.equal((await approvalOf(approvalId)).state, "granted");
    assert.equal(await effects.getIntentByProposal(orbitId, proposal.id), null);

    driver.preconditionResult = { ok: true };
    activeCrashPoint = "before_consume";
    assert.equal((await post(`/api/governance/approvals/${approvalId}/execute`, {})).status, 409);
    assert.equal((await approvalOf(approvalId)).state, "granted");
    assert.equal(await effects.getIntentByProposal(orbitId, proposal.id), null);

    const spent = await post(`/api/governance/approvals/${approvalId}/execute`, {});
    assert.equal(spent.status, 200, textOf(spent.body));
    const consumed = spent.body as { state: string; outcome: string };
    assert.equal(consumed.state, "consumed");
    assert.match(consumed.outcome, /^pending:dispatch_intent:/);
    assert.equal(driver.executeCalls, 0, "nobody out there is asked while the approval is spent");
    assert.equal((await post(`/api/governance/approvals/${approvalId}/execute`, {})).status, 409, "an approval is spent once");

    const { id } = await intentOf({ proposal, approvalId, fingerprint });
    activeCrashPoint = "after_consume_before_dispatch";
    assert.equal((await dispatch(id)).status, 500);
    assert.deepEqual([driver.executeCalls, await stateOf(id)], [0, "pending"]);
    const done = await dispatch(id);
    assert.equal(done.status, 200, textOf(done.body));
    assert.deepEqual([driver.executeCalls, await stateOf(id)], [1, "completed"]);
    assert.equal((await dispatch(id)).status, 409);
    assert.equal(driver.executeCalls, 1, "it was sent once");
  });

  test("what is not known is read back and never sent again; what reading cannot settle is a person's; a late worker's lease counts for nothing", async () => {
    driver.again();
    const never = await letGo("crash-3");
    activeCrashPoint = "after_attempt_before_send";
    assert.equal((await dispatch(never.intentId)).status, 500);
    assert.deepEqual([driver.executeCalls, await stateOf(never.intentId)], [0, "unknown"]);
    const looked = await reconcile(never.intentId);
    assert.equal(looked.status, 200, textOf(looked.body));
    assert.equal((looked.body as { action: string }).action, "needs_human_reconciliation");
    assert.equal(driver.executeCalls, 0);
    const waits = async (intentId: string): Promise<boolean> => {
      const rows = await h.sql("SELECT id FROM workforce.decisions WHERE account_id = $1 AND dedup_key = $2 AND state = 'open'", [orbitId, reconcileKey(intentId)]);
      const { items } = (await owner.get("/api/inbox?open=true")).body as { items: InboxItem[] };
      const [item] = items.filter((i) => rows.some((r) => r.id === i.id));
      if (item !== undefined) assert.deepEqual([item.kind, item.waiting], ["reconciliation", null], "nobody is named as waiting for it: what is told is what is not known");
      return item !== undefined;
    };
    assert.equal(await waits(never.intentId), true);

    const taken = await letGo("crash-4");
    activeCrashPoint = "after_provider_before_persist";
    assert.equal((await dispatch(taken.intentId)).status, 500);
    assert.deepEqual([driver.executeCalls, await stateOf(taken.intentId)], [1, "unknown"]);
    driver.nextReadback = () => ({ outcome: "confirmed", remoteRef: "run:44", remoteSha: sha("remote-44") });
    const found = await reconcile(taken.intentId);
    assert.equal((found.body as { action: string }).action, "confirmed", textOf(found.body));
    assert.deepEqual([driver.executeCalls, await stateOf(taken.intentId)], [1, "completed"], "nothing was sent again");
    // The one a person was asked about is found later, and nobody is asked any more.
    assert.equal(((await reconcile(never.intentId)).body as { action: string }).action, "confirmed");
    assert.equal(await waits(never.intentId), false);

    const kept = await letGo("crash-5");
    activeCrashPoint = "after_result_before_wake";
    assert.equal((await dispatch(kept.intentId)).status, 500);
    assert.equal(await stateOf(kept.intentId), "completed");
    const attempt = (await effects.latestAttempt(orbitId, kept.intentId))!;
    await assert.rejects(effects.commitAttemptOutcome(systemActor(orbitId, "late-worker", "corr-stale"), kept.proposal, kept.intentId, attempt.id, "lease-stale-wrong", { status: "failed", reason: "late stale worker" }), /stale/i);
  });

  test("one being carried out is not read over its shoulder, and one that came to something else is a person's", async () => {
    driver.again();
    const slow = await letGo("slow");
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    driver.nextExecute = async (p) => {
      await held;
      return landed(p);
    };
    const under = dispatch(slow.intentId);
    try {
      await eventually(async () => driver.executeCalls, (n) => n === 1);
      const early = await reconcile(slow.intentId);
      assert.equal(early.status, 409, textOf(early.body));
      assert.match(textOf(early.body), /intent_in_flight/);
      const twice = await dispatch(slow.intentId);
      assert.equal(twice.status, 409, "of two who carry one out, one does");
    } finally {
      release();
    }
    assert.equal((await under).status, 200);
    assert.deepEqual([driver.executeCalls, await stateOf(slow.intentId)], [1, "completed"]);

    const other = await letGo("mixed");
    driver.nextExecute = () => ({ status: "mixed", reason: "another revision runs there" });
    assert.equal((await dispatch(other.intentId)).status, 200);
    const intent = await effects.getIntent(orbitId, other.intentId);
    assert.deepEqual([intent?.state, intent?.errorDetail], ["needs_human_reconciliation", "another revision runs there"]);

    const refusedThere = await letGo("refused");
    driver.nextExecute = () => ({ status: "failed", reason: "the pipeline takes nothing now" });
    assert.equal((await dispatch(refusedThere.intentId)).status, 200);
    assert.equal(await stateOf(refusedThere.intentId), "failed");
    // What came to nothing may be proposed again, as it was; what still stands may not be proposed twice.
    const again = await proposed(deploy("refused"));
    const twice = await post(`/api/factory/orders/${stagingOrderId}/proposals`, deploy("refused"));
    assert.equal(twice.status, 409);
    assert.match(textOf(twice.body), /duplicate_external_proposal/);
    assert.notEqual(again.proposal.id, refusedThere.proposal.id);
  });

  test("called off, what was not begun is not begun and its approval asks nobody; what may be out there goes on being read", async () => {
    driver.again();
    const waiting = await proposed(deploy("cancel-waiting"));
    assert.equal((await post(`/api/factory/proposals/${waiting.proposal.id}/cancel`, { reason: "Not now" })).status, 200);
    assert.equal((await eventually(() => approvalOf(waiting.approvalId), (a) => a.state !== "pending")).state, "expired");
    assert.equal((await approvalOf(waiting.approvalId)).outcome, "Not now");

    const pending = await letGo("cancel-pending");
    assert.equal((await post(`/api/factory/proposals/${pending.proposal.id}/cancel`, {})).status, 200);
    assert.equal(await stateOf(pending.intentId), "cancelled");
    assert.equal((await dispatch(pending.intentId)).status, 409);
    assert.equal(driver.executeCalls, 0);

    const unknown = await letGo("cancel-unknown");
    driver.nextExecute = () => ({ status: "unknown", reason: "Gateway timeout" });
    assert.equal((await dispatch(unknown.intentId)).status, 200);
    assert.equal((await post(`/api/factory/proposals/${unknown.proposal.id}/cancel`, { reason: "Called off while nobody knew" })).status, 200);
    driver.nextReadback = () => ({ outcome: "confirmed", remoteRef: "run:101", remoteSha: sha("remote-101") });
    assert.equal(((await reconcile(unknown.intentId)).body as { action: string }).action, "confirmed", "what happened out there is never hidden");
  });

  test("a rejected approval ends its proposal, and the same may be proposed again", async () => {
    driver.again();
    const first = await proposed(deploy("rejected"));
    assert.equal((await post(`/api/governance/approvals/${first.approvalId}/reject`, { fingerprint: first.fingerprint })).status, 200);
    const ended = await eventually(() => effects.getProposal(orbitId, first.proposal.id), (p) => p?.state !== "approval_requested");
    assert.deepEqual([ended?.state, ended?.endedReason], ["cancelled", "A person of the account did not approve it."]);
    const second = await proposed(deploy("rejected"));
    assert.notEqual(second.proposal.id, first.proposal.id);
  });

  test("a merge waits for trusted CI of its very commit: an old commit's, an untrusted provider's and a failed rerun do not count; a queued merge is not done until it is read back", async () => {
    driver.again();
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
