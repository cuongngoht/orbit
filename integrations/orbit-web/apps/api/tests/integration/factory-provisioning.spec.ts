// SCENARIOS A & O (F1): Built-in Software Factory department, single permanent engineer, lifecycle & business-only capacity.
// Verifies:
//   A1. Concurrent activation & concurrent provisioning -> 1 SOFTWARE_FACTORY dept, 1 position, 0 fake employees, SETUP_REQUIRED.
//   A2. Archive protection, display rename preserving systemKind, name collision without identity takeover.
//   A3. Explicit single engineer setup requires consent; creates 1 permanent engineer + manager appointment + Personal Sandbox;
//       forbids duplicate setup, generic hire into Factory, employee move into/out of Factory, delegation grants, and
//       widening maxAssistants / canDelegate / canHirePermanent / orbitPlugin.
//   A4. Owner suspend, reconfigure, and explicit resume lifecycle.
//   A6. Work that was called off or failed is over for its order as well: it says so, and the Factory can be turned off.
//   O1. A company with CEO + only Software Factory manager has 0 eligible business departments; Factory-only repository
//       access never contributes to an ordinary CEO repository offer or makes an ordinary CEO mission admissible;
//       renaming Factory or naming an ordinary department "Software Factory" preserves enforcement.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type AiConnectionsView, type Department, type EmployeeDetail, type FactoryOperationalMetricsView, type FactoryReadinessView, type MissionTargetPreview, type Office, type RepositoryCatalogEntry, type Roster } from "@orbit-web/contracts";
import { FactoryOffice, OnGitHub, type Engineer } from "../../src/testing/factory-office.js";
import { eventually, REPOSITORY, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { ok } from "../../src/testing/today-kit.js";

const codeOf = (r: { body: unknown }): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;

describe("Scenarios A & O: built-in Software Factory department, single engineer, and business-only isolation", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;

  before(async () => {
    h = await startHarness({ account: { connect: false } });
    b = h.owner as Browser;
    accountId = (h.user as { accountId: string }).accountId;
  });

  after(async () => {
    await h?.close();
  });

  test("A1: company starts without Software Factory (UNPROVISIONED); concurrent explicit provisioning creates exactly one SOFTWARE_FACTORY department, zero fake employees, and SETUP_REQUIRED", async () => {
    await h.connect(b);
    const [one, two] = await Promise.all([
      b.send("POST", "/api/office/setup", { name: "Factory Co" }),
      b.send("POST", "/api/office/setup", { name: "Factory Co" }),
    ]);
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.equal(two.status, 200, JSON.stringify(two.body));
    assert.equal((one.body as Office).id, (two.body as Office).id);

    // Optional by default: activation creates zero departments and zero employees.
    const emptyRoster = (await b.get("/api/office/roster")).body as Roster;
    assert.equal(emptyRoster.departments.length, 0, "optional Software Factory is not created on activation");
    assert.equal(emptyRoster.employees.length, 0, "no fake employee created on activation");

    const beforeProv = await b.get("/api/factory/readiness");
    assert.equal(beforeProv.status, 200, JSON.stringify(beforeProv.body));
    assert.equal((beforeProv.body as FactoryReadinessView).status, "UNPROVISIONED");

    // Concurrent explicit provisioning is idempotent and creates exactly one SOFTWARE_FACTORY department.
    const [p1, p2] = await Promise.all([b.send("POST", "/api/factory/provision", {}), b.send("POST", "/api/factory/provision", {})]);
    assert.equal(p1.status, 200, JSON.stringify(p1.body));
    assert.equal(p2.status, 200, JSON.stringify(p2.body));

    const roster = (await b.get("/api/office/roster")).body as Roster;
    const factories = roster.departments.filter((d) => d.systemKind === "SOFTWARE_FACTORY");
    assert.equal(factories.length, 1, "exactly one optional SOFTWARE_FACTORY department after provision");
    assert.equal(roster.employees.length, 0, "no fake employee created on provision");

    const readiness = await b.get("/api/factory/readiness");
    assert.equal(readiness.status, 200, JSON.stringify(readiness.body));
    const body = readiness.body as FactoryReadinessView;
    assert.equal(body.status, "SETUP_REQUIRED");
    assert.equal(body.departmentId, factories[0]?.id);
    assert.equal(body.positions, 1);
    assert.equal(body.headcount, 0);
    assert.equal(body.employeeId, null);

    const count = await h.sql("SELECT count(*)::int AS n FROM workforce.departments WHERE account_id = $1 AND system_kind = 'SOFTWARE_FACTORY'", [accountId]);
    assert.equal(count[0]?.n, 1);
    const runs = await h.sql("SELECT count(*)::int AS n FROM workforce.runs WHERE account_id = $1", [accountId]);
    assert.equal(runs[0]?.n, 0, "no compute reservation before engineer setup");
  });

  test("A2: optional Software Factory supports disable/archive and reversible re-enable without losing identity across name collisions", async () => {
    const roster = (await b.get("/api/office/roster")).body as Roster;
    const sf = roster.departments.find((d) => d.systemKind === "SOFTWARE_FACTORY");
    assert.ok(sf !== undefined);

    // Empty Software Factory can be archived cleanly, turning Factory back to UNPROVISIONED.
    const archived = await b.send("POST", `/api/office/departments/${sf.id}/archive`, {}, { "if-match": `"${sf.version}"` });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    const offState = (await b.get("/api/factory/readiness")).body as FactoryReadinessView;
    assert.equal(offState.status, "UNPROVISIONED");

    // An ordinary department taking the old name never becomes SOFTWARE_FACTORY.
    const ordinary = await b.send("POST", "/api/office/departments", { name: "Software Factory" });
    assert.equal(ordinary.status, 201, JSON.stringify(ordinary.body));
    assert.equal((ordinary.body as Department).systemKind, null);

    // Re-enabling Software Factory restores the same system_kind row cleanly with a non-colliding display name.
    const reprovisioned = await b.send("POST", "/api/factory/provision", {});
    assert.equal(reprovisioned.status, 200, JSON.stringify(reprovisioned.body));
    const restoredRoster = (await b.get("/api/office/roster")).body as Roster;
    const restoredSf = restoredRoster.departments.find((d) => d.systemKind === "SOFTWARE_FACTORY");
    assert.ok(restoredSf !== undefined);
    assert.equal(restoredSf.id, sf.id, "restores the same SOFTWARE_FACTORY department row");

    // Renaming display name preserves systemKind identity.
    const renamed = await b.send("PATCH", `/api/office/departments/${restoredSf.id}`, { name: "Platform Factory" }, { "if-match": `"${restoredSf.version}"` });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal((renamed.body as Department).systemKind, "SOFTWARE_FACTORY");

    // Archive the ordinary decoy department again so Scenario O starts with zero ordinary departments.
    const decoy = ordinary.body as Department;
    const delDecoy = await b.send("POST", `/api/office/departments/${decoy.id}/archive`, {}, { "if-match": `"${decoy.version}"` });
    assert.equal(delDecoy.status, 200, JSON.stringify(delDecoy.body));
  });

  test("A3: single engineer setup requires consent, enforces single-engineer invariants, and forbids generic hiring/moves/delegation", async () => {
    const conn = ((await b.get("/api/connections")).body as AiConnectionsView).connections[0];
    assert.ok(conn !== undefined);
    const model = conn.catalog.models[0];
    assert.ok(model !== undefined);

    // Without consent: refused.
    const noConsent = await b.send("POST", "/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: conn.id,
      runtime: "claude",
      model: model.id,
      effort: model.efforts[0] ?? null,
      consentGranted: false,
    });
    assert.equal(noConsent.status, 422, JSON.stringify(noConsent.body));
    assert.equal(codeOf(noConsent), "consent_required");

    // With consent: creates 1 permanent engineer, manager appointment, and sandbox.
    const created = await b.send("POST", "/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: conn.id,
      runtime: "claude",
      model: model.id,
      effort: model.efforts[0] ?? null,
      consentGranted: true,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const state = await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (v) => v.status === "READY",
    );
    assert.equal(state.headcount, 1);
    assert.ok(state.employeeId !== null);
    assert.ok(state.appointmentId !== null);
    assert.equal(state.appointmentState, "active");
    assert.equal(state.sandboxState, "READY");

    // Duplicate engineer setup is refused.
    const again = await b.send("POST", "/api/factory/engineer", {
      name: "Second Engineer",
      connectionId: conn.id,
      runtime: "claude",
      model: model.id,
      effort: model.efforts[0] ?? null,
      consentGranted: true,
    });
    assert.equal(again.status, 409, JSON.stringify(again.body));
    assert.equal(codeOf(again), "factory_already_staffed");

    // Generic hire into SOFTWARE_FACTORY is refused.
    const genericHire = await b.send("POST", "/api/employees", {
      name: "Rogue Dev",
      departmentId: state.departmentId,
      profile: { title: "Dev", duties: "Code", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: conn.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "test",
    });
    assert.equal(genericHire.status, 409, JSON.stringify(genericHire.body));
    assert.equal(codeOf(genericHire), "factory_managed_department");

    // Moving the Factory engineer out via generic move is refused.
    const movedOut = await b.send("POST", `/api/employees/${state.employeeId}/department`, { departmentId: null }, { "if-match": `"${state.employeeVersion}"` });
    assert.equal(movedOut.status, 409, JSON.stringify(movedOut.body));
    assert.equal(codeOf(movedOut), "factory_managed_department");

    // Trying to widen maxAssistants > 0 or canDelegate = true on Factory engineer profile is refused.
    const empDetail = (await b.get(`/api/employees/${state.employeeId}`)).body as EmployeeDetail;
    assert.equal(empDetail.profile.maxAssistants, 0);
    assert.equal(empDetail.profile.canDelegate, false);
    const widened = await b.send(
      "PATCH",
      `/api/employees/${state.employeeId}`,
      { profile: { ...empDetail.profile, maxAssistants: 2, canDelegate: true } },
      { "if-match": `"${empDetail.version}"` },
    );
    assert.equal(widened.status, 422, JSON.stringify(widened.body));
    assert.equal(codeOf(widened), "factory_profile_restricted");

    // Direct mission by employeeId to Factory Engineer is refused (factory_transfer_required).
    const directEmp = await b.send(
      "POST",
      "/api/missions",
      {
        title: "Bypass by employee id",
        goal: "Do software work",
        target: { kind: "employee", employeeId: state.employeeId },
        deliverables: [{ name: "report.md", required: true }],
        acceptanceCriteria: ["Done"],
      },
      { "idempotency-key": "scenario-a-bypass-emp" },
    );
    assert.equal(directEmp.status, 403, JSON.stringify(directEmp.body));
    assert.equal(codeOf(directEmp), "factory_transfer_required");

    // Target preview for Factory Engineer or Factory department reports factory_transfer_required.
    const prev = (await b.get(`/api/missions/target?kind=employee&employeeId=${state.employeeId}`)).body as MissionTargetPreview;
    assert.equal(prev.responsible, null);
    assert.equal(prev.code, "factory_transfer_required");
  });

  test("A4: owner can suspend, reconfigure, and explicitly resume Software Factory", async () => {
    const before = (await b.get("/api/factory/readiness")).body as FactoryReadinessView;
    assert.equal(before.status, "READY");

    const suspended = await b.send("POST", "/api/factory/suspend", { reason: "Maintenance window" });
    assert.equal(suspended.status, 200, JSON.stringify(suspended.body));
    assert.equal((suspended.body as FactoryReadinessView).status, "SUSPENDED");
    assert.equal((suspended.body as FactoryReadinessView).suspended, true);

    const resumed = await b.send("POST", "/api/factory/resume", { reason: "Window closed" });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal((resumed.body as FactoryReadinessView).status, "READY");
    assert.equal((resumed.body as FactoryReadinessView).suspended, false);

    const updated = await b.send(
      "PATCH",
      "/api/factory/engineer",
      { name: "Principal Factory Engineer", resourceStrategy: "FIXED" },
      { "if-match": `"${(resumed.body as FactoryReadinessView).employeeVersion}"` },
    );
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal((updated.body as FactoryReadinessView).employeeName, "Principal Factory Engineer");
    assert.equal((updated.body as FactoryReadinessView).resourceStrategy, "FIXED");

    // Whether it may search the web is said with the rest of what it runs on, so the form that changes one thing of it
    // does not send another of its own.
    assert.equal(before.webSearch, false);
    const change = async (view: FactoryReadinessView, body: Record<string, unknown>) => {
      const r = await b.send("PATCH", "/api/factory/engineer", body, { "if-match": `"${view.employeeVersion}"` });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body as FactoryReadinessView;
    };
    const searching = await change(updated.body as FactoryReadinessView, { webSearch: true });
    assert.equal(searching.webSearch, true);
    assert.equal((await change(searching, { name: "Factory Engineer" })).webSearch, true, "what is not named is not changed");
  });

  test("O1: company with CEO and only Software Factory manager has zero business departments; Factory-only repo never leaks into CEO offers", async () => {
    const conn = ((await b.get("/api/connections")).body as AiConnectionsView).connections[0];
    assert.ok(conn !== undefined);
    const model = conn.catalog.models[0];
    assert.ok(model !== undefined);
    const ready = (await b.get("/api/factory/readiness")).body as FactoryReadinessView;

    // Hire and appoint CEO (ordinary employee with no department).
    const ceoRes = await b.send("POST", "/api/employees", {
      name: "Alice CEO",
      appointRole: "ceo",
      appointReason: "Leads the company",
      profile: { title: "CEO", duties: "Leads the company.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: conn.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: true, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "test",
    });
    assert.equal(ceoRes.status, 201, JSON.stringify(ceoRes.body));
    const ceo = await eventually(async () => (await b.get(`/api/employees/${(ceoRes.body as EmployeeDetail).id}`)).body as EmployeeDetail, (e) => e.sandbox.state === "READY");

    // Delegation grant from CEO to Factory Engineer or Factory department is refused.
    const grantDept = await b.send("POST", `/api/employees/${ceo.id}/delegation-grants`, {
      target: { kind: "department", departmentId: ready.departmentId },
      note: "Attempted bypass",
    });
    assert.equal(grantDept.status, 409, JSON.stringify(grantDept.body));
    assert.equal(codeOf(grantDept), "factory_delegation_forbidden");

    // Register a repository, narrow company default to NO_ACCESS, and grant READ_ONLY ONLY to SOFTWARE_FACTORY.
    const repoRes = await b.send("POST", "/api/company/repositories", { source: "github", id: REPOSITORY });
    assert.equal(repoRes.status, 201, JSON.stringify(repoRes.body));
    const repo = repoRes.body as RepositoryCatalogEntry;
    const closeCompany = await b.send("PUT", "/api/company/access", {
      rules: [{ kind: "repository", resourceId: repo.id, mode: "NO_ACCESS" }],
    });
    assert.equal(closeCompany.status, 200, JSON.stringify(closeCompany.body));
    const setAccess = await b.send("PUT", `/api/departments/${ready.departmentId}/access`, {
      rules: [{ kind: "repository", resourceId: repo.id, mode: "READ_ONLY" }],
    });
    assert.equal(setAccess.status, 200, JSON.stringify(setAccess.body));

    // CEO target preview must report ceo_needs_departments (0 managed business departments) and NEVER offer Factory's repo!
    const ceoPreview = (await b.get("/api/missions/target?kind=ceo")).body as MissionTargetPreview;
    assert.equal(ceoPreview.code, "ceo_needs_departments", JSON.stringify(ceoPreview));
    assert.deepEqual(ceoPreview.repositories, []);

    // Even giving a mission directly to the CEO is refused with ceo_needs_departments.
    const ceoMission = await b.send(
      "POST",
      "/api/missions",
      {
        title: "Research market",
        goal: "Analyze market",
        target: { kind: "ceo" },
        deliverables: [{ name: "report.md", required: true }],
        acceptanceCriteria: ["Done"],
      },
      { "idempotency-key": "scenario-o-ceo-no-depts" },
    );
    assert.equal(ceoMission.status, 409, JSON.stringify(ceoMission.body));
    assert.equal(codeOf(ceoMission), "ceo_needs_departments");

    // Now create one ordinary business department (with manager, NO repo access) -> CEO preview offers ZERO repositories
    // because Factory-only repo access must never leak into CEO's "via === all" repository offers!
    const bizDept = (await b.send("POST", "/api/office/departments", { name: "Strategy" })).body as Department;
    const mgrRes = await b.send("POST", "/api/employees", {
      name: "Bob Strategy",
      departmentId: bizDept.id,
      profile: { title: "Strategy Lead", duties: "Business analysis", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: conn.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "test",
    });
    assert.equal(mgrRes.status, 201, JSON.stringify(mgrRes.body));
    const mgr = mgrRes.body as EmployeeDetail;
    const appt = await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: bizDept.id, employeeId: mgr.id, reason: "Leads Strategy" });
    assert.equal(appt.status, 201, JSON.stringify(appt.body));

    const ceoWithBiz = (await b.get("/api/missions/target?kind=ceo")).body as MissionTargetPreview;
    assert.equal(ceoWithBiz.code, null, JSON.stringify(ceoWithBiz));
    assert.deepEqual(ceoWithBiz.repositories, [], "Factory-only repository grant must never appear in CEO offers");

    // Trying to give the CEO a mission naming the Factory-only repository must fail with repository_not_granted!
    const ceoRepoRefused = await b.send(
      "POST",
      "/api/missions",
      {
        title: "Read factory repo via CEO",
        goal: "Attempt indirect access",
        target: { kind: "ceo" },
        repositories: [{ source: "github", id: REPOSITORY }],
        deliverables: [{ name: "report.md", required: true }],
        acceptanceCriteria: ["Done"],
      },
      { "idempotency-key": "scenario-o-ceo-factory-repo" },
    );
    assert.equal(ceoRepoRefused.status, 403, JSON.stringify(ceoRepoRefused.body));
    assert.equal(codeOf(ceoRepoRefused), "repository_not_granted");
  });

  test("A5: constrained 20 GiB storage auto-fits default engineer setup without 422, while explicit oversized resources are still refused", async () => {
    const h2 = await startHarness({ account: { connect: false } });
    try {
      const b2 = h2.owner as Browser;
      const acct2 = (h2.user as { accountId: string }).accountId;
      await h2.connect(b2);
      const setup = await b2.send("POST", "/api/office/setup", { name: "Compact Co" });
      assert.equal(setup.status, 200, JSON.stringify(setup.body));

      // Simulate Azure 20 GiB XFS pool usable budget (18,374 MiB; perEmployee 9187 / 9187 / 4593).
      await h2.sql(
        `UPDATE workforce.budgets
            SET storage_mib = 18374,
                per_employee = jsonb_set(
                  jsonb_set(
                    jsonb_set(per_employee, '{deskStorageMiB}', '9187'::jsonb),
                    '{scratchStorageMiB}', '9187'::jsonb
                  ),
                  '{cacheStorageMiB}', '4593'::jsonb
                )
          WHERE account_id = $1`,
        [acct2],
      );

      const conn = ((await b2.get("/api/connections")).body as AiConnectionsView).connections[0]!;
      const model = conn.catalog.models[0]!;
      const dev = DEFAULT_PRESETS.find((p) => p.id === "developer")!.profile;

      // Explicit oversized Developer profile MUST still be refused (never silently clamped).
      const oversized = await b2.send("POST", "/api/factory/engineer", {
        name: "Oversized Attempt",
        runtime: conn.runtime,
        connectionId: conn.id,
        model: model.id,
        effort: model.efforts[0] ?? null,
        webSearch: false,
        resources: dev,
        resourceStrategy: "MAX_AUTHORIZED",
        consentGranted: true,
        skipProbation: true,
        skipReason: "test",
      });
      assert.equal(oversized.status, 422, JSON.stringify(oversized.body));
      assert.equal(codeOf(oversized), "resource_limit_exceeded");

      // Default setup (omitting resources) MUST auto-fit storage cleanly within 9187/9187/4593!
      const autoFitted = await b2.send("POST", "/api/factory/engineer", {
        name: "Compact Factory Engineer",
        runtime: conn.runtime,
        connectionId: conn.id,
        model: model.id,
        effort: model.efforts[0] ?? null,
        webSearch: false,
        resourceStrategy: "MAX_AUTHORIZED",
        consentGranted: true,
        skipProbation: true,
        skipReason: "test",
      });
      assert.equal(autoFitted.status, 201, JSON.stringify(autoFitted.body));
      const ready2 = autoFitted.body as FactoryReadinessView;
      assert.ok(ready2.resources !== null && ready2.resources !== undefined, "readiness includes current resources");
      assert.equal(ready2.resources.deskStorageMiB, 4096);
      assert.equal(ready2.resources.scratchStorageMiB, 6144);
      assert.equal(ready2.resources.cacheStorageMiB, 2048);

      // Reconfiguring explicitly to Lightweight succeeds and updates readiness.resources cleanly.
      const light = DEFAULT_PRESETS.find((p) => p.id === "lightweight")!.profile;
      const toLight = await b2.send(
        "PATCH",
        "/api/factory/engineer",
        { resources: light, resourceStrategy: "FIXED", note: "Switch to Lightweight" },
        { "if-match": `"${ready2.employeeVersion}"` },
      );
      assert.equal(toLight.status, 200, JSON.stringify(toLight.body));
      const updated2 = toLight.body as FactoryReadinessView;
      assert.equal(updated2.resourceStrategy, "FIXED");
      assert.equal(updated2.resources?.deskStorageMiB, 400);
      assert.equal(updated2.resources?.scratchStorageMiB, 500);
      assert.equal(updated2.resources?.cacheStorageMiB, 100);

      // Disabling a staffed Software Factory revokes appointment, archives engineer, and hides department cleanly.
      const disabled = await b2.send("POST", "/api/factory/disable", { reason: "Not needed" });
      assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
      assert.equal((disabled.body as FactoryReadinessView).status, "UNPROVISIONED");
      const rosterAfter = (await b2.get("/api/office/roster")).body as Roster;
      assert.equal(rosterAfter.departments.filter((d) => !d.archived).length, 0);
    } finally {
      await h2.close();
    }
  });
});

// 0.8.2 told an order's end only by its own record, which hears of an acceptance and of nothing else: it was shown under way for
// ever once its work was called off, and the Factory could never be turned off again.
describe("A6: an order's work is over when it was called off or failed, too", () => {
  const office = new FactoryOffice();
  let fae: Engineer;
  const disabled = (): Promise<Reply> => office.b.send("POST", "/api/factory/disable", { reason: "Not this quarter." });
  const counted = async (): Promise<number[]> => {
    const m = ok<FactoryOperationalMetricsView>(await office.b.get("/api/factory/metrics"));
    return [m.ordersTotal, m.ordersActive, m.ordersDelivered];
  };
  before(async () => {
    await office.open((kit) => new OnGitHub(kit));
    fae = await office.engineer({ target: "LOCAL_VERIFIED" });
  });
  after(() => office.shut());

  test("while it goes on it is counted, and holds the Factory", async () => {
    assert.deepEqual(await counted(), [1, 1, 0]);
    const held = await disabled();
    assert.deepEqual([held.status, codeOf(held)], [409, "factory_has_active_orders"]);
  });

  test("called off, the order says so, is counted no more, and nothing more is recorded of it", async () => {
    await office.callsOff(fae.orderId);
    assert.equal((await office.order(fae.orderId)).state, "CANCELLED");
    assert.deepEqual(await counted(), [1, 0, 0]);
    const note = { classification: "OBSERVED", sourceKind: "load.test", environment: "remote", revision: "load-1", observedAt: office.now().toISOString(), redactedRef: "note://load", summary: "It holds." };
    const late = await office.b.send("POST", `/api/factory/orders/${fae.orderId}/evidence`, note);
    assert.deepEqual([late.status, codeOf(late)], [409, "order_over"]);
  });

  test("failed, it says that", async () => {
    await eventually(() => office.order(fae.orderId), (o) => o.assignmentState === "CANCELLED", 30_000);
    await office.h.sql("UPDATE workforce.assignments SET state = 'FAILED_FINAL' WHERE id = $1", [fae.assignmentId]);
    await office.h.sql("UPDATE workforce.missions SET state = 'failed' WHERE id = $1", [(await office.order(fae.orderId)).missionId]);
    assert.equal((await office.order(fae.orderId)).state, "FAILED");
    assert.deepEqual(await counted(), [1, 0, 0]);
  });

  test("the Factory can be turned off, and what it did is there to be read", async () => {
    const off = await disabled();
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal((off.body as FactoryReadinessView).status, "UNPROVISIONED");
    assert.equal((await office.order(fae.orderId)).id, fae.orderId);
  });
});
