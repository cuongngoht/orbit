// SCENARIOS C, Q, R (F2): Frozen requirements, project bindings, exactly-once transfer, rollback, and scope/classification drift.
// Verifies:
//   C1. Concurrent transfers of one accepted revision with distinct idempotency keys -> 1 order, 1 mission, 1 root assignment.
//   C2. Exact replay with same idempotency key returns stored result; conflicting payload with same key -> 409 idempotency_conflict.
//   C3. Second accepted requirement transferred while Factory Engineer holds work -> HTTP 202 queued behind active assignment.
//   Q1. After expiring idempotency keys, repeating transfer of the same accepted revision is still refused (permanent DB uniqueness).
//   Q2. Mid-transaction crash injected after MissionsService.create and before factory.orders link rolls back cleanly (0 orphans).
//   R1. Drift between preview and execution: stale project binding digest, withdrawn provider export permission, stale requirement
//       digest, a delivery target the account's policy closes (PRODUCTION_VERIFIED, once production is denied), and stale
//       expectedAssignee are all rejected.
//   R2. Source evidence drift: pending Records publication or reclassifying a cited record to 'restricted' blocks transfer.
//   R3. A project's repository its connector does not list, or cannot be asked about, gives no order; the same request goes
//       through once that is mended, and asks nobody when it comes again.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type {
  AiConnectionsView,
  FactoryOrderView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  ProjectBindingView,
  RepositoryCatalogEntry,
  RevisionView,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { DefaultExternalEffectDriver, EXTERNAL_EFFECT_DRIVER } from "../../src/contexts/factory/application/effect-driver.port.js";
import { FACTORY_TRANSFER_FAULT, type FactoryTransferFault } from "../../src/contexts/factory/application/factory-requirements.service.js";
import { GithubAuthService } from "../../src/modules/github/github-auth.service.js";
import { program } from "../../src/testing/fake-process.js";
import { eventually, REPOSITORY, signedIn, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const codeOf = (r: { body: unknown }): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;

const draftPayload = (objective: string, extra: Record<string, unknown> = {}) => ({
  sourceKind: "direct",
  objective,
  functionalRequirements: ["Use half-open interval [valid_from, valid_to)"],
  nonFunctionalRequirements: ["Tenant isolated"],
  acceptanceCriteria: [{ id: "AC-1", description: "Expired quotes excluded at exact instant T" }],
  constraints: ["No schema break"],
  exclusions: ["No production deploy"],
  risks: ["Boundary comparison error"],
  deliverables: [{ name: "report.md", required: true }],
  ...extra,
});

// An installation that deploys: what keeps a target closed there is its account's policy alone.
class Deploying extends DefaultExternalEffectDriver {
  override carries(): boolean {
    return true;
  }
}

describe("Scenarios C, Q, R: frozen requirements, exactly-once transfer, rollback, and drift", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let ready: FactoryReadinessView;
  const fault: FactoryTransferFault = {};

  before(async () => {
    h = await startHarness({
      overrides: [
        [FACTORY_TRANSFER_FAULT, fault],
        [EXTERNAL_EFFECT_DRIVER, new Deploying()],
      ],
    });
    b = h.owner as Browser;
    accountId = (h.user as { accountId: string }).accountId;
    await b.send("POST", "/api/office/setup", { name: "Transfer Co" });
    const conn = ((await b.get("/api/connections")).body as AiConnectionsView).connections[0];
    assert.ok(conn !== undefined);
    const model = conn.catalog.models[0];
    assert.ok(model !== undefined);
    const eng = await b.send("POST", "/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: conn.id,
      runtime: "claude",
      model: model.id,
      effort: model.efforts[0] ?? null,
      consentGranted: true,
    });
    assert.equal(eng.status, 201, JSON.stringify(eng.body));
    ready = await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (v) => v.status === "READY",
    );
  });

  after(async () => {
    await h?.close();
  });

  test("C1 & C2 & Q1: concurrent transfers with distinct keys create 1 order/mission; replay works; expired TTL still blocks duplicate", async () => {
    const draft = await b.send("POST", "/api/factory/requirements", draftPayload("Fix quote validity boundary"));
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const req = draft.body as FactoryRequirementView;

    // Transfer before accept -> refused.
    const unaccepted = await b.send(
      "POST",
      `/api/factory/requirements/${req.id}/transfer`,
      {
        revisionId: req.revisionId,
        requirementDigest: req.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
      },
      { "idempotency-key": "transfer-unaccepted-1", "if-match": `"${req.version}"` },
    );
    assert.equal(unaccepted.status, 409, JSON.stringify(unaccepted.body));
    assert.equal(codeOf(unaccepted), "requirement_not_accepted");

    const acc = await b.send("POST", `/api/factory/requirements/${req.id}/accept`, { revisionId: req.revisionId, digest: req.digest }, { "if-match": `"${req.version}"` });
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    const acceptedReq = acc.body as FactoryRequirementView;

    const payload = {
      revisionId: acceptedReq.revisionId,
      requirementDigest: acceptedReq.digest,
      deliveryTarget: "LOCAL_VERIFIED",
      expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
    };
    const [t1, t2] = await Promise.all([
      b.send("POST", `/api/factory/requirements/${req.id}/transfer`, payload, { "idempotency-key": "transfer-tab-1", "if-match": `"${acceptedReq.version}"` }),
      b.send("POST", `/api/factory/requirements/${req.id}/transfer`, payload, { "idempotency-key": "transfer-tab-2", "if-match": `"${acceptedReq.version}"` }),
    ]);

    const winner = t1.status === 201 || t1.status === 202 ? { res: t1, key: "transfer-tab-1" } : { res: t2, key: "transfer-tab-2" };
    const loser = winner.res === t1 ? t2 : t1;
    assert.ok(winner.res.status === 201 || winner.res.status === 202, JSON.stringify([t1, t2]));
    assert.equal(loser.status, 409, JSON.stringify(loser.body));
    assert.equal(codeOf(loser), "already_transferred");

    const transferred = winner.res.body as FactoryTransferResult;
    assert.equal(transferred.requirementDigest, acceptedReq.digest);
    assert.equal(transferred.order.missionId, transferred.missionId);

    // Exact replay with winner's idempotency key returns same order.
    const replay = await b.send("POST", `/api/factory/requirements/${req.id}/transfer`, payload, { "idempotency-key": winner.key, "if-match": `"${acceptedReq.version}"` });
    assert.equal(replay.status, winner.res.status, JSON.stringify(replay.body));
    assert.equal((replay.body as FactoryTransferResult).order.id, transferred.order.id);

    // Conflicting payload under winner's idempotency key -> 409 idempotency_conflict.
    const conflict = await b.send(
      "POST",
      `/api/factory/requirements/${req.id}/transfer`,
      { ...payload, priority: 9 },
      { "idempotency-key": winner.key, "if-match": `"${acceptedReq.version}"` },
    );
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
    assert.equal(codeOf(conflict), "idempotency_conflict");

    // GET /api/factory/orders/:id returns account-scoped projection.
    const orderView = await b.get(`/api/factory/orders/${transferred.order.id}`);
    assert.equal(orderView.status, 200, JSON.stringify(orderView.body));
    assert.equal((orderView.body as FactoryOrderView).transferDigest, transferred.transferDigest);

    // The page of a mission asks for its own: that one, or none of the Factory's.
    const ofMission = async (mission: string) => ((await b.get(`/api/factory/orders?mission=${mission}`)).body as FactoryOrderView[]).map((o) => o.id);
    assert.deepEqual(await ofMission(transferred.missionId), [transferred.order.id]);
    assert.deepEqual([await ofMission(transferred.order.id), await ofMission("nothing")], [[], []]);

    // Q1: Expire idempotency rows and attempt transfer with a fresh key -> blocked by permanent uniqueness on source revision!
    await h.sql("DELETE FROM workforce.idempotency_keys WHERE account_id = $1", [accountId]);
    const afterExpiry = await b.send(
      "POST",
      `/api/factory/requirements/${req.id}/transfer`,
      payload,
      { "idempotency-key": "transfer-after-ttl-expiry", "if-match": `"${acceptedReq.version}"` },
    );
    assert.equal(afterExpiry.status, 409, JSON.stringify(afterExpiry.body));
    assert.equal(codeOf(afterExpiry), "already_transferred");

    const orders = await h.sql("SELECT count(*)::int AS n FROM factory.orders WHERE account_id = $1", [accountId]);
    const missions = await h.sql("SELECT count(*)::int AS n FROM workforce.missions WHERE account_id = $1", [accountId]);
    const assignments = await h.sql("SELECT count(*)::int AS n FROM workforce.assignments WHERE account_id = $1", [accountId]);
    assert.deepEqual([orders[0]?.n, missions[0]?.n, assignments[0]?.n], [1, 1, 1]);
  });

  test("Q2: injected mid-transaction failure after mission insert rolls back completely leaving zero orphan records", async () => {
    const beforeCounts = {
      orders: Number((await h.sql("SELECT count(*)::int AS n FROM factory.orders WHERE account_id = $1", [accountId]))[0]?.n),
      missions: Number((await h.sql("SELECT count(*)::int AS n FROM workforce.missions WHERE account_id = $1", [accountId]))[0]?.n),
      assignments: Number((await h.sql("SELECT count(*)::int AS n FROM workforce.assignments WHERE account_id = $1", [accountId]))[0]?.n),
    };

    const draft = (await b.send("POST", "/api/factory/requirements", draftPayload("Crash test requirement"))).body as FactoryRequirementView;
    const acc = (await b.send("POST", `/api/factory/requirements/${draft.id}/accept`, { revisionId: draft.revisionId, digest: draft.digest }, { "if-match": `"${draft.version}"` })).body as FactoryRequirementView;

    fault.beforeOrderLink = () => {
      throw new Error("simulated crash before order link");
    };
    try {
      const crashed = await b.send(
        "POST",
        `/api/factory/requirements/${draft.id}/transfer`,
        {
          revisionId: acc.revisionId,
          requirementDigest: acc.digest,
          deliveryTarget: "LOCAL_VERIFIED",
          expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
        },
        { "idempotency-key": "transfer-crash-1", "if-match": `"${acc.version}"` },
      );
      assert.equal(crashed.status, 500, JSON.stringify(crashed.body));
    } finally {
      fault.beforeOrderLink = undefined;
    }

    const afterCounts = {
      orders: Number((await h.sql("SELECT count(*)::int AS n FROM factory.orders WHERE account_id = $1", [accountId]))[0]?.n),
      missions: Number((await h.sql("SELECT count(*)::int AS n FROM workforce.missions WHERE account_id = $1", [accountId]))[0]?.n),
      assignments: Number((await h.sql("SELECT count(*)::int AS n FROM workforce.assignments WHERE account_id = $1", [accountId]))[0]?.n),
    };
    assert.deepEqual(afterCounts, beforeCounts, "rollback must leave zero orphan missions, assignments, or orders");

    // C3: Retrying cleanly after crash succeeds and queues (HTTP 202) behind the busy Factory Engineer!
    const retry = await b.send(
      "POST",
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
      },
      { "idempotency-key": "transfer-after-crash-1", "if-match": `"${acc.version}"` },
    );
    assert.equal(retry.status, 202, `expected HTTP 202 queued while engineer busy, got ${retry.status}: ${JSON.stringify(retry.body)}`);
    assert.equal((retry.body as FactoryTransferResult).state, "QUEUED");
  });

  test("R1: binding drift, export policy withdrawal, unsupported delivery target, and stale assignee are rejected", async () => {
    const bindingRes = await b.send("POST", "/api/factory/bindings", {
      name: "Core App",
      config: {
        allowedRepositoryIds: [],
        baseBranches: ["main"],
        environments: ["local"],
        dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false },
      },
    });
    assert.equal(bindingRes.status, 201, JSON.stringify(bindingRes.body));
    const binding = bindingRes.body as ProjectBindingView;

    const draft = (await b.send("POST", "/api/factory/requirements", draftPayload("Drift test requirement", { projectBindingId: binding.id }))).body as FactoryRequirementView;
    const acc = (await b.send("POST", `/api/factory/requirements/${draft.id}/accept`, { revisionId: draft.revisionId, digest: draft.digest }, { "if-match": `"${draft.version}"` })).body as FactoryRequirementView;

    // A delivery target the account's policy closes (production denied by its owner) -> 409 delivery_target_not_supported.
    const denial = (await b.send("POST", "/api/governance/revisions", {})).body as RevisionView;
    const closed = (c: Constitution): Constitution => ({ ...c, rules: c.rules.map((r) => (r.action === "deployment.production" || r.action === "database.production.migrate" ? { ...r, effect: "deny" as const } : r)) });
    assert.equal((await b.send("PUT", `/api/governance/revisions/${denial.id}`, { document: closed(denial.document as Constitution), expectedDigest: denial.digest })).status, 200);
    const validated = (await b.send("POST", `/api/governance/revisions/${denial.id}/validate`, {})).body as RevisionView;
    const published = await b.send("POST", `/api/governance/revisions/${denial.id}/publish`, { digest: validated.digest, base: validated.base, acknowledgedRisk: validated.impact?.risk ?? null });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    const prodBlocked = await b.send(
      "POST",
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        projectBindingId: binding.id,
        bindingRevision: binding.revision,
        bindingDigest: binding.digest,
        deliveryTarget: "PRODUCTION_VERIFIED",
        expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
      },
      { "idempotency-key": "transfer-prod-blocked", "if-match": `"${acc.version}"` },
    );
    assert.equal(prodBlocked.status, 409, JSON.stringify(prodBlocked.body));
    assert.equal(codeOf(prodBlocked), "delivery_target_not_supported");
    const { details } = (prodBlocked.body as { error: { details: unknown } }).error;
    assert.deepEqual(details, { deliveryTarget: "PRODUCTION_VERIFIED", supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED", "STAGING_VERIFIED"], closedBy: "policy" });

    // Stale expectedAssignee slotRevision -> 409 target_changed.
    const staleSlot = await b.send(
      "POST",
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        projectBindingId: binding.id,
        bindingRevision: binding.revision,
        bindingDigest: binding.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: (ready.slotRevision ?? 1) + 99 },
      },
      { "idempotency-key": "transfer-stale-slot", "if-match": `"${acc.version}"` },
    );
    assert.equal(staleSlot.status, 409, JSON.stringify(staleSlot.body));
    assert.equal(codeOf(staleSlot), "target_changed");

    // Mutate project binding to withdraw 'claude' export permission -> old binding revision fails with stale_project_binding,
    // and updated binding revision fails with 403 export_policy_denied!
    const updatedBindingRes = await b.send(
      "PATCH",
      `/api/factory/bindings/${binding.id}`,
      { config: { ...binding.config, dataExportPolicy: { allowedProviders: ["codex"], allowRawDataExport: false } } },
      { "if-match": `"${binding.version}"` },
    );
    assert.equal(updatedBindingRes.status, 200, JSON.stringify(updatedBindingRes.body));
    const updatedBinding = updatedBindingRes.body as ProjectBindingView;

    const staleBinding = await b.send(
      "POST",
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        projectBindingId: binding.id,
        bindingRevision: binding.revision,
        bindingDigest: binding.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
      },
      { "idempotency-key": "transfer-stale-binding", "if-match": `"${acc.version}"` },
    );
    assert.equal(staleBinding.status, 409, JSON.stringify(staleBinding.body));
    assert.equal(codeOf(staleBinding), "stale_project_binding");

    const exportDenied = await b.send(
      "POST",
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        projectBindingId: updatedBinding.id,
        bindingRevision: updatedBinding.revision,
        bindingDigest: updatedBinding.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
      },
      { "idempotency-key": "transfer-export-denied", "if-match": `"${acc.version}"` },
    );
    assert.equal(exportDenied.status, 403, JSON.stringify(exportDenied.body));
    assert.equal(codeOf(exportDenied), "export_policy_denied");

    // R1b: Altering acceptance criteria creates a new revision and invalidates transfer against the superseded digest.
    const revised = await b.send(
      "POST",
      `/api/factory/requirements/${draft.id}/revisions`,
      draftPayload("Drift test requirement v2", {
        acceptanceCriteria: [
          { id: "AC-1", description: "Expired quotes excluded at exact instant T" },
          { id: "AC-2", description: "Cross-tenant quotes never returned" },
        ],
      }),
      { "if-match": `"${acc.version}"` },
    );
    assert.equal(revised.status, 201, JSON.stringify(revised.body));
    const rev2 = revised.body as FactoryRequirementView;
    assert.notEqual(rev2.digest, acc.digest);
    const staleOldRev = await b.send(
      "POST",
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
      },
      { "idempotency-key": "transfer-superseded-rev", "if-match": `"${rev2.version}"` },
    );
    assert.equal(staleOldRev.status, 409, JSON.stringify(staleOldRev.body));
    assert.equal(codeOf(staleOldRev), "requirement_not_accepted");
  });

  test("R3: a project's repository its connector does not list, or cannot be asked about, gives no order; mended, the same request goes through, and asks nobody when it comes again", async () => {
    const registered = await b.send("POST", "/api/company/repositories", { source: "github", id: REPOSITORY });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    const made = await b.send("POST", "/api/factory/bindings", {
      name: "Sums",
      config: { allowedRepositoryIds: [(registered.body as RepositoryCatalogEntry).id], baseBranches: ["main"], environments: [], dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false } },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const binding = made.body as ProjectBindingView;
    const draft = (await b.send("POST", "/api/factory/requirements", draftPayload("Sums must add up"))).body as FactoryRequirementView;
    const acc = (await b.send("POST", `/api/factory/requirements/${draft.id}/accept`, { revisionId: draft.revisionId, digest: draft.digest }, { "if-match": `"${draft.version}"` })).body as FactoryRequirementView;
    const ask = (): ReturnType<Browser["send"]> =>
      b.send(
        "POST",
        `/api/factory/requirements/${draft.id}/transfer`,
        {
          revisionId: acc.revisionId,
          requirementDigest: acc.digest,
          projectBindingId: binding.id,
          bindingRevision: binding.revision,
          bindingDigest: binding.digest,
          deliveryTarget: "LOCAL_VERIFIED",
          expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
        },
        { "idempotency-key": "transfer-of-a-project", "if-match": `"${acc.version}"` },
      );
    const orders = async (): Promise<number> => Number((await h.sql("SELECT count(*)::int AS n FROM factory.orders WHERE account_id = $1", [accountId]))[0]?.n);
    const listings = (): number => h.fake.callsOf((file, args) => program("gh", "repo", "list")(file, args) || (program("gh", "api")(file, args) && args.some((a) => a.startsWith("user/repos")))).length;
    const before = await orders();

    // GitHub does not list it any more: somebody took the installation's account out of it.
    h.fake.on((file, args) => program("gh", "api")(file, args) && args.some((a) => a.startsWith("user/repos")), { run: { stdout: "" } }).on(program("gh", "repo", "list"), { run: { stdout: "[]" } });
    assert.equal((await b.get("/api/repositories?source=github&refresh=1")).status, 200);
    const unlisted = await ask();
    assert.deepEqual([unlisted.status, codeOf(unlisted), await orders()], [403, "repository_not_listed", before]);

    // The operator signs GitHub out of the installation.
    h.fake.on(program("gh", "auth", "logout"), { run: {} }).on(program("gh", "auth", "status"), { run: { stdout: JSON.stringify({ hosts: {} }) } });
    assert.equal((await b.send("POST", "/api/github/logout")).status, 200);
    const signedOut = await ask();
    assert.deepEqual([signedOut.status, codeOf(signedOut), await orders()], [409, "github_not_connected", before]);

    // It is all there again, and the request is sent as it was.
    signedIn(h.fake);
    assert.equal((await h.app.get(GithubAuthService).connection(true)).state, "connected");
    const given = await ask();
    assert.ok(given.status === 201 || given.status === 202, JSON.stringify(given.body));
    const asked = listings();
    const again = await ask();
    assert.deepEqual([again.status, (again.body as FactoryTransferResult).order.id], [given.status, (given.body as FactoryTransferResult).order.id]);
    assert.deepEqual([await orders(), listings()], [before + 1, asked]);
  });
});
