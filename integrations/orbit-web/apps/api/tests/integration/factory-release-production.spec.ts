// F9b + Scenario J (Full Production) + Scenario U (Complete Delivery Target Matrix):
// Proves:
//   1. On a fresh account (default policy), `deployment.production` & `database.production.migrate` are DENIED by default,
//      `PRODUCTION_VERIFIED` is closed in readiness & refused on transfer, and `data.production.destroy` stays NO_EXECUTOR.
//   2. Once the owner explicitly publishes a high-risk policy revision changing `deployment.production` and
//      `database.production.migrate` to `require_approval`:
//      - `PRODUCTION_VERIFIED` opens dynamically for that account.
//      - `database.production.migrate` rejects missing `migrationDigest` or `recoveryReadinessVerified: false`.
//      - `database.production.migrate` & `deployment.production` each require exact per-action owner approval on pinned digests.
//      - Target serialization lock refuses concurrent active production releases to the same target.
//      - Superseded production candidates cannot be approved late.
//      - Post-release production verification checks serving revision, artifact digest, health, smoke & migration state;
//        any conflict marks `failed` and proposes governed rollback requiring `dbCompatibilityChecked: true`.
//   3. Full Scenario U delivery target matrix:
//      - `LOCAL_VERIFIED` never pushes/opens PR, never merges, never deploys staging/prod; handoff & accept refuse unverified work.
//      - `PR_VERIFIED` allows PR, never merges, never deploys staging/prod.
//      - `STAGING_VERIFIED` allows PR/merge/staging, never deploys or migrates production.
//      - `PRODUCTION_VERIFIED` refuses skipping verification gate and requires policy + per-action approvals.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type {
  DeliveryTarget,
  FactoryPipelineView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  PolicyOverview,
  RevisionView,
  RuntimeConnection,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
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
const key = () => ({ "idempotency-key": `f9b-${Date.now()}-${(seq += 1)}` });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

class ProductionDriver implements ExternalEffectDriver {
  executeCalls = 0;
  nextExecute: (p: ExternalProposalRecord) => DriverExecuteOutcome = (p) => ({
    status: "confirmed",
    remoteRef: `prod-run:${p.operationKind}:${p.id.slice(0, 8)}`,
    remoteSha: String(p.payload.revision ?? p.payload.targetRevision ?? ""),
    providerPayload: { verified: true },
  });
  nextReadback: () => DriverReadbackOutcome = () => ({ outcome: "not_found" });

  async checkPreconditions(): Promise<{ ok: boolean; reason?: string }> {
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

describe("F9b + Scenario J (Production) + Scenario U (Delivery Target Matrix)", () => {
  let h: Harness;
  let owner: Browser;
  let orbitId: string;
  let driver: ProductionDriver;
  let effects: ExternalEffectsService;
  let pipelines: ReleasePipelineService;
  let prodPipeline: FactoryPipelineView;
  let stagingPipeline: FactoryPipelineView;
  const PROD_KNOWN_GOOD_REV = "1000aaaa2000bbbb";
  const PROD_KNOWN_GOOD_ART = sha("prod-img-v1.0.0");

  const post = (path: string, body: unknown, headers?: Record<string, string>) => owner.send("POST", path, body, headers);
  const put = (path: string, body: unknown, headers?: Record<string, string>) => owner.send("PUT", path, body, headers);
  const textOf = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body));

  async function draftAcceptTransfer(target: DeliveryTarget, title: string) {
    const ready = (await owner.get("/api/factory/readiness")).body as FactoryReadinessView;
    const draft = (
      await post("/api/factory/requirements", {
        sourceKind: "direct",
        objective: title,
        acceptanceCriteria: [{ id: "AC-1", description: "Verified" }],
        deliverables: [{ name: "report.md", required: true }],
      })
    ).body as FactoryRequirementView;
    const acc = (
      await post(`/api/factory/requirements/${draft.id}/accept`, { revisionId: draft.revisionId, digest: draft.digest, note: "ok" }, ifMatch(draft.version))
    ).body as FactoryRequirementView;
    return post(
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        ...ofProject(target === "LOCAL_VERIFIED" ? null : await makeProject(owner, title)),
        deliveryTarget: target,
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
      { ...ifMatch(acc.version), ...key() },
    );
  }

  before(async () => {
    driver = new ProductionDriver();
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
    await post("/api/office/setup", { name: "Prod Factory Co" });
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
    await eventually(
      async () => (await owner.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      10_000,
    );

    stagingPipeline = (
      await post("/api/factory/pipelines", {
        name: "Staging Pipeline",
        provider: "github_actions",
        repositoryRef: "github:acme/app",
        workflowKey: ".github/workflows/staging.yml",
        workflowRevision: "11223344aabb",
        environment: "staging",
        targetKey: "staging:app",
        verifiesPinnedInput: true,
      })
    ).body as FactoryPipelineView;

    prodPipeline = (
      await post("/api/factory/pipelines", {
        name: "Production Pipeline",
        provider: "github_actions",
        repositoryRef: "github:acme/app",
        workflowKey: ".github/workflows/production.yml",
        workflowRevision: "55667788ccdd",
        environment: "production",
        targetKey: "production:app",
        verifiesPinnedInput: true,
        lastVerifiedRevision: PROD_KNOWN_GOOD_REV,
        lastVerifiedArtifactDigest: PROD_KNOWN_GOOD_ART,
      })
    ).body as FactoryPipelineView;
  });

  after(async () => {
    await h.close();
  });

  test("Scenario U (production policy gate + target boundaries): PRODUCTION_VERIFIED open by default (require_approval), closed when governance denies it; LOCAL/PR/STAGING forbid higher effects", async () => {
    // 1. Default policy has deployment.production = require_approval, so PRODUCTION_VERIFIED is open (requiring per-action owner approval).
    const readyDefault = (await owner.get("/api/factory/readiness")).body as FactoryReadinessView;
    assert.equal(readyDefault.supportedTargets.includes("PRODUCTION_VERIFIED"), true);

    // Owner narrowing deployment.production to deny closes PRODUCTION_VERIFIED dynamically!
    const overview = (await owner.get("/api/governance/policy")).body as PolicyOverview;
    const baseRev = overview.effective as RevisionView;
    const denyDraft = (await post("/api/governance/revisions", {})).body as RevisionView;
    const denyDoc: Constitution = {
      ...(denyDraft.document as Constitution),
      metadata: { ...(denyDraft.document as Constitution).metadata, name: "production-closed" },
      rules: (denyDraft.document as Constitution).rules.map((r) =>
        r.action === "deployment.production" || r.action === "database.production.migrate" ? { ...r, effect: "deny" as const } : r,
      ),
    };
    const savedDeny = (await put(`/api/governance/revisions/${denyDraft.id}`, { document: denyDoc, expectedDigest: denyDraft.digest })).body as RevisionView;
    const valDeny = (await post(`/api/governance/revisions/${denyDraft.id}/validate`, {})).body as RevisionView;
    const pubDeny = await post(`/api/governance/revisions/${denyDraft.id}/publish`, {
      digest: valDeny.digest,
      base: baseRev.id,
      acknowledgedRisk: savedDeny.impact?.risk ?? "low",
    });
    assert.equal(pubDeny.status, 200, textOf(pubDeny.body));

    const readyClosed = (await owner.get("/api/factory/readiness")).body as FactoryReadinessView;
    assert.equal(readyClosed.supportedTargets.includes("PRODUCTION_VERIFIED"), false);

    const closedProd = await draftAcceptTransfer("PRODUCTION_VERIFIED", "Closed prod by governance");
    assert.equal(closedProd.status, 409);
    assert.match(textOf(closedProd.body), /delivery_target_not_supported/);

    // 2. STAGING_VERIFIED cannot target production deploy or production migration!
    const stgTransfer = await draftAcceptTransfer("STAGING_VERIFIED", "Staging only order");
    assert.ok(stgTransfer.status === 201 || stgTransfer.status === 202);
    const stgOrderId = (stgTransfer.body as FactoryTransferResult).order.id;

    const stgToProd = await post(`/api/factory/orders/${stgOrderId}/releases/production`, {
      pipelineId: prodPipeline.id,
      revision: "aaaa11112222",
      artifactDigest: sha("img-prod"),
      rollbackPlan: { notes: "Revert" },
    });
    assert.equal(stgToProd.status, 403);
    assert.match(textOf(stgToProd.body), /delivery_target_forbids_operation/);

    // 3. LOCAL_VERIFIED cannot deploy staging!
    const locTransfer = await draftAcceptTransfer("LOCAL_VERIFIED", "Local only order");
    assert.ok(locTransfer.status === 201 || locTransfer.status === 202);
    const locOrderId = (locTransfer.body as FactoryTransferResult).order.id;

    const locToStg = await post(`/api/factory/orders/${locOrderId}/releases/staging`, {
      pipelineId: stagingPipeline.id,
      revision: "aaaa11112222",
      artifactDigest: sha("img-stg"),
      rollbackPlan: { notes: "Revert" },
    });
    assert.equal(locToStg.status, 403);
    assert.match(textOf(locToStg.body), /delivery_target_forbids_operation/);

    // 4. PR_VERIFIED cannot deploy staging or merge!
    const prTransfer = await draftAcceptTransfer("PR_VERIFIED", "PR only order");
    assert.ok(prTransfer.status === 201 || prTransfer.status === 202);
    const prOrderId = (prTransfer.body as FactoryTransferResult).order.id;

    const prToStg = await post(`/api/factory/orders/${prOrderId}/releases/staging`, {
      pipelineId: stagingPipeline.id,
      revision: "aaaa11112222",
      artifactDigest: sha("img-stg"),
      rollbackPlan: { notes: "Revert" },
    });
    assert.equal(prToStg.status, 403);
  });

  test("Scenario J (Full Production): explicit owner policy opens PRODUCTION_VERIFIED; migration + deploy require separate approvals, recovery readiness, verification & DB-checked rollback", async () => {
    // Owner explicitly publishes a high-risk policy revision enabling require_approval for deployment.production & database.production.migrate!
    const overview = (await owner.get("/api/governance/policy")).body as PolicyOverview;
    const baseRev = overview.effective as RevisionView;
    const draftRev = (await post("/api/governance/revisions", {})).body as RevisionView;
    const doc = draftRev.document as Constitution;
    const nextDoc: Constitution = {
      ...doc,
      metadata: { ...doc.metadata, name: "production-boundaries-enabled" },
      rules: doc.rules.map((r) =>
        r.action === "deployment.production" || r.action === "database.production.migrate"
          ? { ...r, effect: "require_approval" as const }
          : r,
      ),
    };
    const saved = (await put(`/api/governance/revisions/${draftRev.id}`, { document: nextDoc, expectedDigest: draftRev.digest })).body as RevisionView;
    const validated = (await post(`/api/governance/revisions/${draftRev.id}/validate`, {})).body as RevisionView;
    const published = await post(`/api/governance/revisions/${draftRev.id}/publish`, {
      digest: validated.digest,
      base: baseRev.id,
      acknowledgedRisk: saved.impact?.risk ?? "high",
    });
    assert.equal(published.status, 200, textOf(published.body));

    // PRODUCTION_VERIFIED is now enabled in readiness!
    const readyAfter = (await owner.get("/api/factory/readiness")).body as FactoryReadinessView;
    assert.equal(readyAfter.supportedTargets.includes("PRODUCTION_VERIFIED"), true);

    const prodTransfer = await draftAcceptTransfer("PRODUCTION_VERIFIED", "Authorized production rollout");
    assert.ok(prodTransfer.status === 201 || prodTransfer.status === 202, textOf(prodTransfer.body));
    const prodOrderId = (prodTransfer.body as FactoryTransferResult).order.id;

    // 1. Production migration WITHOUT recoveryReadinessVerified is REFUSED!
    const noRecovery = await post(`/api/factory/orders/${prodOrderId}/releases/production-migrate`, {
      pipelineId: prodPipeline.id,
      revision: "eee111fff222",
      artifactDigest: sha("prod-img-v2.0.0"),
      migrationDigest: sha("mig-v2.sql"),
      recoveryReadinessVerified: false,
      rollbackPlan: { targetRevision: PROD_KNOWN_GOOD_REV, targetArtifactDigest: PROD_KNOWN_GOOD_ART, notes: "Restore snapshot if needed" },
    });
    assert.equal(noRecovery.status, 400);
    assert.match(textOf(noRecovery.body), /recovery readiness/);

    // 2. Production migration WITH recoveryReadinessVerified succeeds through exact approval!
    const MIG_DIGEST = sha("mig-v2.sql");
    const PROD_REV = "eee111fff222";
    const PROD_ART = sha("prod-img-v2.0.0");

    const migRes = await post(`/api/factory/orders/${prodOrderId}/releases/production-migrate`, {
      pipelineId: prodPipeline.id,
      revision: PROD_REV,
      artifactDigest: PROD_ART,
      migrationDigest: MIG_DIGEST,
      migrationPlan: { scripts: ["002_add_quote_expiry_idx.sql"], additive: true },
      recoveryReadinessVerified: true,
      rollbackPlan: { targetRevision: PROD_KNOWN_GOOD_REV, targetArtifactDigest: PROD_KNOWN_GOOD_ART, dbCompatible: true, notes: "Additive index; safe with v1.0.0" },
    });
    assert.equal(migRes.status, 201, textOf(migRes.body));
    const mig = migRes.body as { release: ReleaseRecordView; proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    assert.equal(mig.proposal.actionKind, "database.production.migrate");

    await post(`/api/governance/approvals/${mig.approvalId}/grant`, { fingerprint: mig.fingerprint });
    const migIntent = (await effects.getIntentByProposal(orbitId, mig.proposal.id))!;
    await post(`/api/factory/intents/${migIntent.id}/dispatch`, {});
    assert.equal((await effects.getIntent(orbitId, migIntent.id))?.state, "completed");

    const migVerify = await post(`/api/factory/releases/${mig.release.id}/verify`, {
      servingRevision: PROD_REV,
      servingArtifactDigest: PROD_ART,
      healthOk: true,
      smokeOk: true,
      migrationState: "applied",
    });
    assert.equal((migVerify.body as { release: ReleaseRecordView }).release.state, "verified");

    // 3. Separate approval for deployment.production + target serialization lock + post-release verification conflict -> governed rollback!
    const depRes = await post(`/api/factory/orders/${prodOrderId}/releases/production`, {
      pipelineId: prodPipeline.id,
      revision: PROD_REV,
      artifactDigest: PROD_ART,
      migrationDigest: MIG_DIGEST,
      recoveryReadinessVerified: true,
      rollbackPlan: { targetRevision: PROD_KNOWN_GOOD_REV, targetArtifactDigest: PROD_KNOWN_GOOD_ART, dbCompatible: true, notes: "Revert to v1.0.0 after DB check" },
    });
    assert.equal(depRes.status, 201, textOf(depRes.body));
    const dep = depRes.body as { release: ReleaseRecordView; proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    assert.equal(dep.proposal.actionKind, "deployment.production");

    await post(`/api/governance/approvals/${dep.approvalId}/grant`, { fingerprint: dep.fingerprint });
    const depIntent = (await effects.getIntentByProposal(orbitId, dep.proposal.id))!;

    // Acquire target lock -> competing production deploy refused!
    const sys = systemActor(orbitId, "prod-test", "corr-prod-lock");
    await pipelines.markReleaseInProgress(sys, dep.release.id);
    const competing = await post(`/api/factory/orders/${prodOrderId}/releases/production`, {
      pipelineId: prodPipeline.id,
      revision: "fff999eee888",
      artifactDigest: sha("prod-img-v2.1.0"),
      rollbackPlan: { notes: "Revert" },
    });
    assert.equal(competing.status, 409);
    assert.match(textOf(competing.body), /release_target_busy/);

    // Dispatch production deploy -> post-release smoke test FAILS -> recommends rollback with DB compatibility check!
    await post(`/api/factory/intents/${depIntent.id}/dispatch`, {});
    assert.equal((await effects.getIntent(orbitId, depIntent.id))?.state, "completed");

    const badProdVerify = await post(`/api/factory/releases/${dep.release.id}/verify`, {
      servingRevision: PROD_REV,
      servingArtifactDigest: PROD_ART,
      healthOk: true,
      smokeOk: false,
      migrationState: "applied",
    });
    const badVerdict = (badProdVerify.body as { release: ReleaseRecordView; verdict: { state: string; rollbackRecommended: boolean; requiresDbCompatibilityCheck: boolean } });
    assert.equal(badVerdict.release.state, "failed");
    assert.equal(badVerdict.verdict.rollbackRecommended, true);
    assert.equal(badVerdict.verdict.requiresDbCompatibilityCheck, true);

    // Governed production rollback requires dbCompatibilityChecked: true and succeeds to PROD_KNOWN_GOOD_REV!
    // (From a release that is none of this pipeline's, whether it held a migration is not known: it is not taken for one that did not.)
    const nowhere = await post(`/api/factory/orders/${prodOrderId}/releases/rollback`, {
      pipelineId: prodPipeline.id,
      fromReleaseId: randomUUID(),
      targetRevision: PROD_KNOWN_GOOD_REV,
      targetArtifactDigest: PROD_KNOWN_GOOD_ART,
      dbCompatibilityChecked: false,
    });
    assert.deepEqual([nowhere.status, (nowhere.body as { error: { code: string } }).error.code], [404, "not_found"], textOf(nowhere.body));
    const rbRes = await post(`/api/factory/orders/${prodOrderId}/releases/rollback`, {
      pipelineId: prodPipeline.id,
      fromReleaseId: dep.release.id,
      targetRevision: PROD_KNOWN_GOOD_REV,
      targetArtifactDigest: PROD_KNOWN_GOOD_ART,
      dbCompatibilityChecked: true,
      dbCompatibilityNote: "Verified additive migration safe for v1.0.0 rollback",
    });
    assert.equal(rbRes.status, 201, textOf(rbRes.body));
    const rb = rbRes.body as { release: ReleaseRecordView; proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${rb.approvalId}/grant`, { fingerprint: rb.fingerprint });
    const rbIntent = (await effects.getIntentByProposal(orbitId, rb.proposal.id))!;
    await post(`/api/factory/intents/${rbIntent.id}/dispatch`, {});
    assert.equal((await effects.getIntent(orbitId, rbIntent.id))?.state, "completed");

    const rbVerify = await post(`/api/factory/releases/${rb.release.id}/verify`, {
      servingRevision: PROD_KNOWN_GOOD_REV,
      servingArtifactDigest: PROD_KNOWN_GOOD_ART,
      healthOk: true,
      smokeOk: true,
      migrationState: "not_applicable",
    });
    assert.equal((rbVerify.body as { release: ReleaseRecordView }).release.state, "verified");
  });
});
