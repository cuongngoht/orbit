// F9a + Scenario J (Staging Rehearsal) — Registered Pipelines, Pinned Artifacts, Ambiguity Handling, Verification & Rollback:
// Proves:
//   1. Mutable workflow revisions & workflows that do not verify pinned inputs are rejected.
//   2. Pinned staging deployment (`deployment.staging`) requires exact owner approval (altered fingerprint refused!).
//   3. Ambiguous timeout stays UNKNOWN (no blind re-dispatch) and reconciles via trusted provider readback.
//   4. Wrong serving revision + failed smoke test mark release `failed` and recommend rollback without updating known-good baseline.
//   5. Controlled rollback (`deployment.rollback`) refuses unverified targets, requires explicit DB compatibility check when a
//      migration was present, and restores the known-good verified artifact cleanly.
//   6. Conflicting active releases to the same target are serialized; late approvals for superseded candidates are rejected.
//   7. A release that gave way to a later one is not sent, however far it had come; one that is refused takes nobody's place.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type {
  FactoryPipelineView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  ProjectBindingView,
  RuntimeConnection,
} from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import {
  EXTERNAL_EFFECT_DRIVER,
  ExternalEffectsService,
  type DriverExecuteOutcome,
  type DriverReadbackOutcome,
  type ExternalEffectDriver,
  type ExternalProposalRecord,
} from "../../src/contexts/factory/application/external-effects.service.js";
import {
  ReleasePipelineService,
  type ReleaseRecordView,
} from "../../src/contexts/factory/application/release-pipeline.service.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { makeProject, ofProject } from "../../src/testing/factory-office.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let seq = 0;
const key = () => ({ "idempotency-key": `f9a-${Date.now()}-${(seq += 1)}` });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

class StagingPipelineDriver implements ExternalEffectDriver {
  executeCalls = 0;
  nextExecute: (p: ExternalProposalRecord) => DriverExecuteOutcome = (p) => ({
    status: "confirmed",
    remoteRef: `gha-run:${p.id.slice(0, 8)}`,
    remoteSha: String(p.payload.revision ?? p.payload.targetRevision ?? ""),
    providerPayload: { runId: 9001 },
  });
  nextReadback: () => DriverReadbackOutcome = () => ({ outcome: "not_found" });
  // What happens there while it is asked whether a release still fits.
  meanwhile: () => Promise<void> = async () => undefined;

  async checkPreconditions(): Promise<{ ok: boolean; reason?: string }> {
    await this.meanwhile();
    return { ok: true };
  }
  async executeEffect(input: { proposal: ExternalProposalRecord }): Promise<DriverExecuteOutcome> {
    this.executeCalls += 1;
    return this.nextExecute(input.proposal);
  }
  async readback(): Promise<DriverReadbackOutcome> {
    return this.nextReadback();
  }
}

describe("F9a + Scenario J (Staging): registered pipeline, pinned artifact, ambiguity, verification & rollback", () => {
  let h: Harness;
  let owner: Browser;
  let orbitId: string;
  let driver: StagingPipelineDriver;
  let effects: ExternalEffectsService;
  let pipelines: ReleasePipelineService;
  let orderId: string;
  let project: ProjectBindingView;
  let goodPipeline: FactoryPipelineView;
  let unsafePipeline: FactoryPipelineView;
  const KNOWN_GOOD_REV = "1111aaaa2222bbbb";
  const KNOWN_GOOD_ART = sha("image-v1.0.0");

  const post = (path: string, body: unknown, headers?: Record<string, string>) => owner.send("POST", path, body, headers);
  const textOf = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body));

  before(async () => {
    driver = new StagingPipelineDriver();
    const sandbox = new FakeSandboxProvider();
    h = await startHarness({
      env: { ORBIT_WEB_WORKER_TICK_MS: "100" },
      overrides: [
        [SANDBOX_PROVIDER, sandbox],
        [EXTERNAL_EFFECT_DRIVER, driver],
      ],
    });
    owner = h.owner!;
    orbitId = h.accountId!;
    effects = h.app.get(ExternalEffectsService);
    pipelines = h.app.get(ReleasePipelineService);

    const conns = ((await owner.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections;
    const claude = conns.find((c) => c.runtime === "claude")!;
    const model = claude.catalog.models[0]!;
    await post("/api/office/setup", { name: "Staging Co" });
    await post("/api/factory/engineer", {
      name: "Factory Engineer",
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
      async () => (await owner.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      10_000,
    );
    assert.ok(ready.supportedTargets.includes("STAGING_VERIFIED"));

    // Create a STAGING_VERIFIED Software Work Order
    const draft = (
      await post("/api/factory/requirements", {
        sourceKind: "direct",
        objective: "Deploy freight quote service to staging",
        acceptanceCriteria: [{ id: "AC-STG", description: "Staging health & smoke pass" }],
        deliverables: [{ name: "staging-release.md", required: true }],
      })
    ).body as FactoryRequirementView;
    const acc = (
      await post(`/api/factory/requirements/${draft.id}/accept`, { revisionId: draft.revisionId, digest: draft.digest, note: "ok" }, ifMatch(draft.version))
    ).body as FactoryRequirementView;
    const tr = await post(
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        ...ofProject((project = await makeProject(owner, "Freight"))),
        deliveryTarget: "STAGING_VERIFIED",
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
        note: "Staging transfer",
      },
      { ...ifMatch(acc.version), ...key() },
    );
    assert.equal(tr.status, 201, textOf(tr.body));
    orderId = (tr.body as FactoryTransferResult).order.id;

    // Register a safe pinned GitHub Actions staging pipeline & an unsafe mutable pipeline
    goodPipeline = (
      await post("/api/factory/pipelines", {
        name: "GHA Staging Deploy",
        provider: "github_actions",
        repositoryRef: "github:acme/freight",
        workflowKey: ".github/workflows/deploy-staging.yml",
        workflowRevision: "7a8b9c0d1e2f",
        environment: "staging",
        targetKey: "staging:freight-api",
        verifiesPinnedInput: true,
        lastVerifiedRevision: KNOWN_GOOD_REV,
        lastVerifiedArtifactDigest: KNOWN_GOOD_ART,
      })
    ).body as FactoryPipelineView;

    unsafePipeline = (
      await post("/api/factory/pipelines", {
        name: "Unsafe Mutable Staging",
        provider: "github_actions",
        repositoryRef: "github:acme/freight",
        workflowKey: ".github/workflows/unsafe.yml",
        workflowRevision: "main",
        environment: "staging",
        targetKey: "staging:unsafe",
        verifiesPinnedInput: false,
      })
    ).body as FactoryPipelineView;
  });

  after(async () => {
    await h.close();
  });

  test("rejects mutable/unpinned workflow definitions and superseded late approvals", async () => {
    const unsafeRes = await post(`/api/factory/orders/${orderId}/releases/staging`, {
      pipelineId: unsafePipeline.id,
      revision: "deadbeef1234",
      artifactDigest: sha("img-bad"),
      rollbackPlan: { notes: "Revert to previous image." },
    });
    assert.equal(unsafeRes.status, 400);
    assert.match(textOf(unsafeRes.body), /mutable|verify pinned input/);

    // Propose candidate A, then supersede with candidate B -> late approval of candidate A MUST fail!
    const propA = (
      await post(`/api/factory/orders/${orderId}/releases/staging`, {
        pipelineId: goodPipeline.id,
        revision: "aaaa1111bbbb",
        artifactDigest: sha("img-v2.0.0-rc1"),
        rollbackPlan: { targetRevision: KNOWN_GOOD_REV, targetArtifactDigest: KNOWN_GOOD_ART, notes: "Revert to v1.0.0" },
      })
    ).body as { release: ReleaseRecordView; proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };

    const propB = await post(`/api/factory/orders/${orderId}/releases/staging`, {
      pipelineId: goodPipeline.id,
      revision: "bbbb2222cccc",
      artifactDigest: sha("img-v2.0.0-rc2"),
      rollbackPlan: { targetRevision: KNOWN_GOOD_REV, targetArtifactDigest: KNOWN_GOOD_ART, notes: "Revert to v1.0.0" },
    });
    assert.equal(propB.status, 201, textOf(propB.body));

    // Nobody is asked for the superseded candidate A any more, and it cannot be granted: nothing of it is let go!
    const approvalOfA = async () => (await h.sql("SELECT state FROM governance.approvals WHERE account_id = $1 AND id = $2", [orbitId, propA.approvalId]))[0]?.state;
    await eventually(approvalOfA, (state) => state === "expired");
    const lateGrant = await post(`/api/governance/approvals/${propA.approvalId}/grant`, { fingerprint: propA.fingerprint });
    assert.equal(lateGrant.status, 409);
    assert.match(textOf(lateGrant.body), /"approval_expired".*Nobody is asked for this any more: A later release to staging:freight-api was proposed in its place\./);
    assert.equal(await effects.getIntentByProposal(orbitId, propA.proposal.id), null);
  });

  test("a release that gave way to a later one is not sent, however far it had come; and one that is refused takes nobody's place", async () => {
    type Proposed = { release: ReleaseRecordView; proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    const propose = (revision: string) => post(`/api/factory/orders/${orderId}/releases/staging`, { pipelineId: goodPipeline.id, revision, artifactDigest: sha(revision), rollbackPlan: { notes: "Revert" } });
    const proposed = async (revision: string): Promise<Proposed> => {
      const r = await propose(revision);
      assert.equal(r.status, 201, textOf(r.body));
      return r.body as Proposed;
    };
    const stands = async (p: Proposed): Promise<unknown[]> => {
      const [approval] = await h.sql("SELECT state FROM governance.approvals WHERE account_id = $1 AND id = $2", [orbitId, p.approvalId]);
      const release = ((await owner.get(`/api/factory/orders/${orderId}/releases`)).body as ReleaseRecordView[]).find((r) => r.id === p.release.id);
      return [release?.state, (await effects.getProposal(orbitId, p.proposal.id))?.state, (await effects.getIntentByProposal(orbitId, p.proposal.id))?.state ?? null, approval?.state];
    };

    // It was approved, and is about to be sent, when a later one is proposed.
    const first = await proposed("aaaa0001aaaa");
    assert.equal((await post(`/api/governance/approvals/${first.approvalId}/grant`, { fingerprint: first.fingerprint })).status, 200);
    const intent = (await effects.getIntentByProposal(orbitId, first.proposal.id))!;
    let second!: Proposed;
    driver.executeCalls = 0;
    driver.meanwhile = async () => {
      driver.meanwhile = async () => undefined;
      second = await proposed("aaaa0002aaaa");
    };
    const late = await post(`/api/factory/intents/${intent.id}/dispatch`, {});
    assert.deepEqual([late.status, driver.executeCalls], [409, 0], textOf(late.body));
    assert.match(textOf(late.body), /proposal_cancelled.*superseded before dispatch/);
    assert.deepEqual(await stands(first), ["superseded", "superseded", "cancelled", "consumed"]);

    // A project that may not change staging any more refuses the next: what was proposed before it goes on as it was.
    const says = async (environments: string[]): Promise<void> => {
      const now = ((await owner.get("/api/factory/bindings")).body as ProjectBindingView[]).find((x) => x.id === project.id)!;
      const r = await owner.send("PATCH", `/api/factory/bindings/${project.id}`, { config: { ...now.config, environments } }, ifMatch(now.version));
      assert.equal(r.status, 200, textOf(r.body));
    };
    await says(["production"]);
    const refusedOne = await propose("aaaa0003aaaa");
    assert.equal(refusedOne.status, 403);
    assert.match(textOf(refusedOne.body), /outside_project_binding/);
    assert.deepEqual(await stands(second), ["proposed", "approval_requested", null, "pending"]);
    await says([]);

    // One nobody approved yet is not asked for any more, once another took its place.
    const third = await proposed("aaaa0003aaaa");
    await eventually(() => stands(second), (s) => s[3] !== "pending");
    assert.deepEqual(await stands(second), ["superseded", "superseded", null, "expired"]);
    assert.deepEqual(await stands(third), ["proposed", "approval_requested", null, "pending"]);
  });

  test("rehearses pinned staging deploy, timeout ambiguity readback, wrong revision/smoke failure, target lock & governed rollback", async () => {
    const NEW_REV = "cccc3333dddd";
    const NEW_ART = sha("image-v2.0.0");
    const MIG_DIGEST = sha("migration-001");

    const propRes = await post(`/api/factory/orders/${orderId}/releases/staging`, {
      pipelineId: goodPipeline.id,
      revision: NEW_REV,
      artifactDigest: NEW_ART,
      dependencyPins: { "package-lock.json": sha("lock-v2") },
      migrationDigest: MIG_DIGEST,
      rollbackPlan: { targetRevision: KNOWN_GOOD_REV, targetArtifactDigest: KNOWN_GOOD_ART, dbCompatible: true, notes: "Restore image v1.0.0 after DB check" },
    });
    assert.equal(propRes.status, 201, textOf(propRes.body));
    const { release, proposal, approvalId, fingerprint } = propRes.body as {
      release: ReleaseRecordView;
      proposal: ExternalProposalRecord;
      approvalId: string;
      fingerprint: string;
    };

    // Wrong/altered fingerprint MUST be rejected!
    const tampered = await post(`/api/governance/approvals/${approvalId}/grant`, { fingerprint: sha("tampered") });
    assert.equal(tampered.status, 409);

    // Grant with exact fingerprint -> creates pending dispatch intent
    const grantRes = await post(`/api/governance/approvals/${approvalId}/grant`, { fingerprint });
    assert.equal(grantRes.status, 200, textOf(grantRes.body));
    const intent = (await effects.getIntentByProposal(orbitId, proposal.id))!;
    assert.equal(intent.state, "pending");

    // Mark release in_progress -> target serialization lock blocks a competing release to same target!
    const sys = systemActor(orbitId, "release-test", "corr-lock");
    await pipelines.markReleaseInProgress(sys, release.id);
    const competing = await post(`/api/factory/orders/${orderId}/releases/staging`, {
      pipelineId: goodPipeline.id,
      revision: "dddd4444eeee",
      artifactDigest: sha("image-v2.1.0"),
      rollbackPlan: { notes: "Revert" },
    });
    assert.equal(competing.status, 409);
    assert.match(textOf(competing.body), /release_target_busy/);

    // Timeout during staging pipeline dispatch -> UNKNOWN (never blindly re-dispatched) -> readback confirms run!
    driver.executeCalls = 0;
    driver.nextExecute = () => ({ status: "unknown", reason: "GitHub Actions dispatch timed out" });
    await post(`/api/factory/intents/${intent.id}/dispatch`, {});
    assert.equal((await effects.getIntent(orbitId, intent.id))?.state, "unknown");
    assert.equal(driver.executeCalls, 1);

    driver.nextReadback = () => ({
      outcome: "confirmed",
      remoteRef: "gha-run:99123",
      remoteSha: NEW_REV,
      providerPayload: { runId: 99123, artifactDigest: NEW_ART },
    });
    const recRes = await post(`/api/factory/intents/${intent.id}/reconcile`, {});
    assert.equal(recRes.status, 200);
    assert.equal((recRes.body as { action: string }).action, "confirmed");
    assert.equal(driver.executeCalls, 1, "Zero blind re-dispatch on timeout");

    // Post-release verification observes WRONG serving revision & FAILED smoke test -> FAILED + recommends rollback!
    const badVerify = await post(`/api/factory/releases/${release.id}/verify`, {
      servingRevision: "9999wrongrev",
      servingArtifactDigest: NEW_ART,
      healthOk: true,
      smokeOk: false,
      migrationState: "applied",
    });
    assert.equal(badVerify.status, 200, textOf(badVerify.body));
    const badBody = badVerify.body as {
      release: ReleaseRecordView;
      verdict: { state: string; rollbackRecommended: boolean; requiresDbCompatibilityCheck: boolean; rollbackTarget: { revision: string; artifactDigest: string } };
    };
    assert.equal(badBody.release.state, "failed");
    assert.equal(badBody.verdict.rollbackRecommended, true);
    assert.equal(badBody.verdict.requiresDbCompatibilityCheck, true);
    assert.deepEqual(badBody.verdict.rollbackTarget, { revision: KNOWN_GOOD_REV, artifactDigest: KNOWN_GOOD_ART });

    // Controlled rollback:
    // 1) Refuses unverified rollback target
    const badTargetRb = await post(`/api/factory/orders/${orderId}/releases/rollback`, {
      pipelineId: goodPipeline.id,
      fromReleaseId: release.id,
      targetRevision: "unverified-rev",
      targetArtifactDigest: sha("unverified"),
      dbCompatibilityChecked: true,
    });
    assert.equal(badTargetRb.status, 403);
    assert.match(textOf(badTargetRb.body), /unverified_rollback_target/);

    // 2) Refuses rollback without DB compatibility verification when failed release had migration!
    const noDbCheckRb = await post(`/api/factory/orders/${orderId}/releases/rollback`, {
      pipelineId: goodPipeline.id,
      fromReleaseId: release.id,
      targetRevision: KNOWN_GOOD_REV,
      targetArtifactDigest: KNOWN_GOOD_ART,
      dbCompatibilityChecked: false,
    });
    assert.equal(noDbCheckRb.status, 403);
    assert.match(textOf(noDbCheckRb.body), /db_rollback_compatibility_required/);

    // 3) Valid governed rollback succeeds & verifies cleanly!
    const okRbRes = await post(`/api/factory/orders/${orderId}/releases/rollback`, {
      pipelineId: goodPipeline.id,
      fromReleaseId: release.id,
      targetRevision: KNOWN_GOOD_REV,
      targetArtifactDigest: KNOWN_GOOD_ART,
      dbCompatibilityChecked: true,
      dbCompatibilityNote: "Additive column migration is backward-compatible with v1.0.0",
    });
    assert.equal(okRbRes.status, 201, textOf(okRbRes.body));
    const okRb = okRbRes.body as { release: ReleaseRecordView; proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${okRb.approvalId}/grant`, { fingerprint: okRb.fingerprint });
    const rbIntent = (await effects.getIntentByProposal(orbitId, okRb.proposal.id))!;
    driver.nextExecute = () => ({ status: "confirmed", remoteRef: "gha-rollback:1", remoteSha: KNOWN_GOOD_REV });
    await post(`/api/factory/intents/${rbIntent.id}/dispatch`, {});
    assert.equal((await effects.getIntent(orbitId, rbIntent.id))?.state, "completed");

    const rbVerify = await post(`/api/factory/releases/${okRb.release.id}/verify`, {
      servingRevision: KNOWN_GOOD_REV,
      servingArtifactDigest: KNOWN_GOOD_ART,
      healthOk: true,
      smokeOk: true,
      migrationState: "not_applicable",
    });
    assert.equal(rbVerify.status, 200);
    assert.equal((rbVerify.body as { release: ReleaseRecordView }).release.state, "verified");
  });
});
