// WHAT EMPLOYEES LOOK AFTER BY THEMSELVES, AS A PERSON MANAGES IT (0.9.1, ADR 0069), through HTTP as a page does it, on the
// whole application and PostgreSQL: each responsibility for itself, switched on only by a yes to exactly what it says, never
// changed backwards, never given away with its yes -- and run once by a person, whoever is switched on or off. What looks for
// work by itself is autonomy-engine.spec.ts'.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  noResources, RESPONSIBILITY_KINDS,
  type ApprovalView, type AutonomyHistory, type AutonomyOccurrencePage, type AutonomyOccurrenceView, type EmployeeAutonomyView, type EmployeeDetail, type OfficeChangedData, type ResponsibilityAccess, type ResponsibilityDependencies,
  type ResponsibilityDocument, type ResponsibilityHistory, type ResponsibilityList, type ResponsibilityPreview, type ResponsibilityView,
} from "@orbit-web/contracts";
import { ResponsibilitiesService } from "../../src/contexts/autonomy/application/responsibilities.service.js";
import { RunOnce } from "../../src/contexts/autonomy/application/run-once.service.js";
import { autonomyActor, externalActor, systemActor, type Actor } from "../../src/contexts/shared/application/commands.js";
import { DomainError } from "../../src/contexts/shared/domain.js";
import { EventBus } from "../../src/core/events/event-bus.js";
import { AcceptanceOffice } from "../../src/testing/acceptance-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import { eventually, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const fresh = (): Record<string, string> => ({ "idempotency-key": `r-${randomUUID()}` });
const detailsOf = (r: Reply): Record<string, unknown> => (r.body as { error: { details: Record<string, unknown> } }).error.details;
const problemsOf = (r: Reply): string[] => (detailsOf(r).problems as { code: string }[]).map((p) => p.code);

// Of an employee of any trade: a report a person's working day ends with.
const daily = (over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
  document({ name: "Prepare a daily report", objective: "Everybody knows where things stand.", kind: "report", trigger: { kind: "time", rule: { kind: "day_ends", before: 60 }, timezone: null, missed: "run_once", catchUp: 1 }, sources: [], workTypes: [], work: { instructions: "Say what was done and what is open.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Every open question is named"] }, ...over });

describe("what an employee looks after", () => {
  const office = new AcceptanceOffice();
  let h: Harness;
  let tools = "";

  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);
  const of = (name: string): string => `/api/employees/${office.who[name]}/responsibilities`;
  const one = (id: string): string => `/api/responsibilities/${id}`;
  const view = async (id: string): Promise<ResponsibilityView> => ok(await office.b.get(one(id)));
  const list = async (name: string): Promise<ResponsibilityList> => ok(await office.b.get(of(name)));
  const create = async (name: string, d: ResponsibilityDocument, b: Browser = office.b): Promise<ResponsibilityView> => ok(await b.send("POST", of(name), { document: d, template: null }, fresh()), 201);
  const act = async (id: string, verb: string, body?: unknown, version?: number): Promise<Reply> => office.b.send("POST", `${one(id)}/${verb}`, body, ifMatch(version ?? (await view(id)).version));
  const now = async (id: string, verb: string, body?: unknown): Promise<ResponsibilityView> => ok(await act(id, verb, body));
  const enable = async (id: string, expiresInDays: number | null = null): Promise<ResponsibilityView> => now(id, "enable", { digest: (await view(id)).digest, expiresInDays });
  const change = async (id: string, over: Partial<ResponsibilityDocument>, authorize: string | null = null): Promise<Reply> => {
    const v = await view(id);
    return office.b.send("PUT", one(id), { document: { ...v.document, ...over }, authorize }, ifMatch(v.version));
  };
  const run = async (id: string, headers = fresh()): Promise<Reply> => office.b.send("POST", `${one(id)}/run`, { digest: (await view(id)).digest }, headers);
  const ran = async (id: string): Promise<AutonomyOccurrenceView> => ok(await run(id), 201);
  const history = async (id: string): Promise<ResponsibilityHistory> => ok(await office.b.get(`${one(id)}/history`));
  const activity = async (id: string): Promise<AutonomyOccurrenceView[]> => ok<AutonomyOccurrencePage>(await office.b.get(`${one(id)}/activity`)).items;
  const autonomy = async (name: string): Promise<EmployeeAutonomyView> => ok(await office.b.get(`/api/employees/${office.who[name]}/autonomy`));
  const may = async (name: string, mode: "READ_ONLY" | "NO_ACCESS"): Promise<unknown> => ok(await office.b.send("PUT", `/api/employees/${office.who[name]}/access`, { rules: [{ kind: "repository", resourceId: tools, mode }] }));
  const employ = async (name: string, command: string, more: Record<string, unknown> = {}): Promise<void> =>
    void ok(await office.b.send("POST", `/api/employees/${office.who[name]}/employment`, { command, reason: "As agreed", ...more }, ifMatch(ok<EmployeeDetail>(await office.b.get(`/api/employees/${office.who[name]}`)).version)));
  const approval = async (id: string): Promise<ApprovalView> => ok(await office.b.get(`/api/governance/approvals/${id}`));
  const decides = async (id: string, what: "grant" | "reject"): Promise<Reply> => office.b.send("POST", `/api/governance/approvals/${id}/${what}`, { fingerprint: (await approval(id)).fingerprint });
  const accept = async (missionId: string): Promise<void> => {
    const m = await office.rootWhen(missionId, "AWAITING_ACCEPTANCE");
    const root = office.root(m);
    ok(await office.b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: m.handoffs.find((x) => x.assignmentId === root.id && x.status === "submitted")?.digest }, ifMatch(root.version)));
  };
  // Everything of one that is its own to say (its views of the moment apart).
  const said = ({ use: _u, last: _l, ...v }: ResponsibilityView): Partial<ResponsibilityView> => v;

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.appointed("Chi");
    await office.factoryOfAn();
    tools = (await office.registered("acme/tools")).id;
  });
  after(() => office.shut());

  test("one employee looks after several things: each is a draft of its own, and nobody begins anything for it", async () => {
    const names = ["Investigate newly assigned bugs", "Monitor failed builds", "Review technical debt every Friday", "Prepare a daily engineering report"];
    await create("Tam", document({ name: names[0], sources: [{ kind: "today", repositories: [tools] }], actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [tools] } }));
    await create("Tam", document({ name: names[1], kind: "monitor", trigger: { kind: "event", events: ["orbit.work_blocked"] }, sources: [{ kind: "orbit", reach: "own" }], workTypes: [] }));
    await create("Tam", daily({ name: names[2], kind: "maintenance", trigger: { kind: "time", rule: { kind: "weekdays", days: [5], at: "15:00" }, timezone: null, missed: "skip", catchUp: 1 } }));
    await create("Tam", daily({ name: names[3] }));
    const { items, retired } = await list("Tam");
    assert.deepEqual(items.map((i) => i.document.name), names);
    assert.ok(items.every((i) => i.state === "draft" && i.standing.code === "draft" && i.revision === 1 && i.version === 1 && i.grant === null && i.nextLookAt === null && i.pause === null && i.last === null));
    assert.deepEqual([retired, new Set(items.map((i) => i.digest)).size], [0, 4]);
    const tam = await autonomy("Tam");
    assert.deepEqual([tam.configured, tam.enabled, tam.responsibilities.draft], [false, false, 4], "having some switches nobody on");
    assert.deepEqual(await list("Vy"), { employeeId: office.who.Vy, items: [], retired: 0 });
    // Whatever somebody's trade: every kind there is, for anybody.
    for (const kind of RESPONSIBILITY_KINDS) assert.equal((await create("Binh", daily({ name: `One to ${kind}`, kind }))).document.kind, kind);
    assert.equal((await sql("SELECT 1 FROM workforce.missions")).length, 0);
  });

  test("a new one is asked for once, and only as what it is", async () => {
    const key = fresh();
    const body = { document: daily({ name: "Once" }), template: null };
    const [first, second] = [await office.b.send("POST", of("Vy"), body, key), await office.b.send("POST", of("Vy"), body, key)];
    assert.deepEqual([first.status, second.status, second.body], [201, 201, first.body]);
    assert.equal((await list("Vy")).items.length, 1);
    const other = await office.b.send("POST", of("Vy"), { ...body, document: daily({ name: "Another" }) }, key);
    assert.deepEqual([other.status, codeOf(other)], [409, "idempotency_conflict"]);
    assert.deepEqual([(await office.b.send("POST", of("Vy"), body)).status, codeOf(await office.b.send("POST", of("Vy"), body))], [400, "idempotency_key_required"]);
    for (const wrong of [{ document: { ...daily(), owner: office.who.Tam }, template: null }, { document: daily({ actions: ["repository.push"] as never }), template: null }, { document: daily(), template: null, enabled: true }, {}]) assert.equal((await office.b.send("POST", of("Vy"), wrong, fresh())).status, 400, JSON.stringify(wrong).slice(-60));
    assert.equal((await office.b.send("POST", `/api/employees/${randomUUID()}/responsibilities`, body, fresh())).status, 404);
    await now((await list("Vy")).items[0]?.id as string, "retire");
  });

  test("it is switched on by a yes to exactly what it says, and not while anything it needs is missing", async () => {
    const [bugs, , debt] = (await list("Tam")).items as [ResponsibilityView, ResponsibilityView, ResponsibilityView, ResponsibilityView];
    // What is missing is said before anybody tries, and is what refuses them.
    const shown = ok<ResponsibilityPreview>(await office.b.send("POST", `${one(bugs.id)}/preview`, { document: null }));
    assert.deepEqual(shown.problems.map((p) => p.code), ["today_not_read"]);
    assert.ok(shown.warnings.some((w) => w.code === "employee_off"), "its employee is off: that is no reason not to");
    assert.deepEqual([shown.digest, shown.grant.actions, shown.grant.resources.repositories, shown.change, shown.next], [bugs.digest, ["workspace.execute", "repository.read"], [tools], null, []]);
    const refused = await act(bugs.id, "enable", { digest: bugs.digest, expiresInDays: null });
    assert.deepEqual([refused.status, codeOf(refused), problemsOf(refused)], [422, "responsibility_not_ready", ["today_not_read"]]);
    // A yes to something else than it says now is none.
    for (const digest of ["0".repeat(64), bugs.digest]) {
      const not = await act(debt.id, "enable", { digest, expiresInDays: null });
      assert.deepEqual([not.status, codeOf(not)], [409, "digest_changed"]);
    }
    assert.equal((await sql("SELECT 1 FROM autonomy.authorizations")).length, 0);
    const on = ok<ResponsibilityView>(await act(debt.id, "enable", { digest: debt.digest, expiresInDays: 30 }));
    assert.deepEqual([on.state, on.version, on.revision, on.grant?.revision, on.grant?.once, on.grant?.grantedBy], ["enabled", 2, 1, 1, false, `owner:${office.an.b.accountId}`]);
    assert.equal(Date.parse(on.grant?.expiresAt ?? "") - Date.parse(on.grant?.grantedAt ?? ""), 30 * 86_400_000);
    assert.deepEqual([on.standing.code, on.nextLookAt], ["employee_off", null], "its employee works by itself only when that is switched on too");
    assert.equal((await autonomy("Tam")).enabled, false, "and a responsibility switches no employee on");
  });

  test("what is done to one leaves the others as they are", async () => {
    const [bugs, builds, debt, report] = (await list("Tam")).items as [ResponsibilityView, ResponsibilityView, ResponsibilityView, ResponsibilityView];
    await enable(builds.id);
    await enable(report.id);
    const others = async (): Promise<unknown[]> => (await list("Tam")).items.filter((i) => i.id !== report.id).map(said);
    const were = await others();
    assert.deepEqual([(await now(report.id, "pause", { until: null, reason: "The week is short" })).standing.code, (await view(report.id)).pause?.reason], ["paused", "The week is short"]);
    assert.ok((await view(report.id)).grant !== null, "a pause is no end of a yes");
    assert.deepEqual((await now(report.id, "resume")).state, "enabled");
    const off = await now(report.id, "disable");
    assert.deepEqual([off.state, off.standing.code, off.grant], ["disabled", "disabled", null]);
    assert.deepEqual(await others(), were);
    assert.deepEqual((await list("Tam")).items.map((i) => i.state), ["draft", "enabled", "enabled", "disabled"]);
    assert.deepEqual(were.length, [bugs, builds, debt].length);
    // What its state does not let be done is refused, and says so.
    for (const verb of ["disable", "pause", "resume"] as const) assert.deepEqual([(await act(report.id, verb, verb === "pause" ? { until: null, reason: "" } : undefined)).status], [409], verb);
    await enable(report.id);
  });

  test("a change is a new revision, and what it said before stays as it was", async () => {
    const report = (await list("Tam")).items[3] as ResponsibilityView;
    // What no yes covers ends none.
    const renamed = ok<ResponsibilityView>(await change(report.id, { name: "The day, in short", priority: 7, notify: { findings: false, problems: true } }));
    assert.deepEqual([renamed.revision, renamed.state, renamed.digest, renamed.grant?.id], [2, "enabled", report.digest, report.grant?.id]);
    assert.equal(ok<ResponsibilityView>(await change(report.id, {})).version, renamed.version, "the same again is nothing new");
    const told = ok<ResponsibilityView>(await change(report.id, { priority: 6 }, report.digest));
    assert.deepEqual([told.revision, told.grant?.id], [3, report.grant?.id], "a yes to what it says already is the one it has");
    // What one covers ends it, and nobody works on it before somebody says yes again.
    const wider = ok<ResponsibilityView>(await change(report.id, { actions: ["workspace.execute", "tool.web"] }));
    assert.deepEqual([wider.revision, wider.state, wider.grant], [4, "disabled", null]);
    assert.notEqual(wider.digest, report.digest);
    // Or the same request says yes to it, and it goes on as it was.
    await enable(report.id, 10);
    const until = (await view(report.id)).grant?.expiresAt;
    const limits = { ...report.document.limits, startsPerDay: 2 };
    const planned = ok<ResponsibilityPreview>(await office.b.send("POST", `${one(report.id)}/preview`, { document: { ...(await view(report.id)).document, limits } }));
    assert.deepEqual(planned.change, { material: true, fields: ["limits"] });
    const unread = await change(report.id, { limits }, wider.digest);
    assert.deepEqual([unread.status, codeOf(unread)], [409, "digest_changed"]);
    const agreed = ok<ResponsibilityView>(await change(report.id, { limits }, planned.digest));
    assert.deepEqual([agreed.revision, agreed.state, agreed.digest, agreed.grant?.revision, agreed.grant?.expiresAt], [5, "enabled", planned.digest, 5, until]);
    // Everything it ever said, whose it was and who said so; and every yes, with why it ended.
    const { revisions, grants } = await history(report.id);
    assert.deepEqual(revisions.map((r) => [r.revision, r.material, r.document.name, r.employeeName]), [[5, true, "The day, in short", "Tam"], [4, true, "The day, in short", "Tam"], [3, false, "The day, in short", "Tam"], [2, false, "The day, in short", "Tam"], [1, true, "Prepare a daily engineering report", "Tam"]]);
    assert.deepEqual([revisions[4]?.document, revisions[4]?.digest], [report.document, report.digest], "nothing changes what it said before");
    assert.deepEqual(grants.map((g) => [g.revision, g.endedAt === null, g.endReason]), [[5, true, null], [4, false, "Somebody said yes to what it says now."], [1, false, "What it may reach or do changed."], [1, false, "It was switched off."]]);
    // Against the version that was read, and only there.
    const late = await office.b.send("PUT", one(report.id), { document: report.document, authorize: null }, ifMatch(1));
    assert.deepEqual([late.status, codeOf(late), detailsOf(late).version], [412, "stale_version", agreed.version]);
    assert.equal((await office.b.send("PUT", one(report.id), { document: report.document, authorize: null })).status, 428);
    // A yes is given where there is one to take the place of: what is off is saved, and then switched on.
    const bugs = (await list("Tam")).items[0] as ResponsibilityView;
    const draft = await change(bugs.id, { critical: true }, bugs.digest);
    assert.deepEqual([draft.status, codeOf(draft)], [409, "invalid_transition"]);
    assert.deepEqual([ok<ResponsibilityView>(await change(bugs.id, { critical: true })).state], ["draft"]);
  });

  test("a copy is switched off, and has neither the yes nor the past of what it was copied from", async () => {
    const builds = (await list("Tam")).items[1] as ResponsibilityView;
    await ran(builds.id);
    const copy = ok<ResponsibilityView>(await office.b.send("POST", `${one(builds.id)}/duplicate`, { employeeId: null, name: null }, fresh()), 201);
    assert.deepEqual([copy.state, copy.grant, copy.revision, copy.copiedFrom, copy.employeeId, copy.document.name, copy.nextLookAt], ["disabled", null, 1, builds.id, office.who.Tam, "Monitor failed builds (copy)", null]);
    assert.deepEqual({ ...copy.document, name: "" }, { ...builds.document, name: "" });
    assert.deepEqual([await activity(copy.id), (await history(copy.id)).grants, (await history(copy.id)).revisions.length, copy.use], [[], [], 1, { startedToday: 0, atWork: 0, resultsWaiting: 0, started: 0 }]);
    assert.equal((await activity(builds.id)).length, 1, "what it was copied from has its own");
    assert.deepEqual(said(await view(builds.id)), said(builds));
    // For somebody else: what they cannot reach is theirs to be given first, and nothing of it is quietly left out.
    const bugs = (await list("Tam")).items[0] as ResponsibilityView;
    await may("Vy", "NO_ACCESS");
    const theirs = ok<ResponsibilityView>(await office.b.send("POST", `${one(bugs.id)}/duplicate`, { employeeId: office.who.Vy, name: null }, fresh()), 201);
    assert.deepEqual([theirs.employeeId, theirs.state, theirs.document], [office.who.Vy, "disabled", bugs.document]);
    assert.notEqual(theirs.digest, bugs.digest, "a yes to one is none to the other");
    const refused = await act(theirs.id, "enable", { digest: theirs.digest, expiresInDays: null });
    assert.deepEqual([codeOf(refused), problemsOf(refused)], ["responsibility_not_ready", ["repository_not_readable", "today_not_read", "repository_not_readable"]]);
    for (const id of [copy.id, theirs.id]) await now(id, "retire");
    await may("Vy", "READ_ONLY");
  });

  test("handed over, it is off until somebody says yes for whoever has it now", async () => {
    const [, builds] = (await list("Tam")).items as [ResponsibilityView, ResponsibilityView];
    await enable(builds.id);
    const was = await view(builds.id);
    for (const [body, status, code] of [[{ employeeId: office.who.Tam, reason: "" }, 409, "same_employee"], [{ employeeId: randomUUID(), reason: "" }, 404, "not_found"], [{}, 400, "invalid_request"]] as const) {
      const r = await act(builds.id, "owner", body);
      assert.deepEqual([r.status, codeOf(r)], [status, code]);
    }
    const moved = await now(builds.id, "owner", { employeeId: office.who.Vy, reason: "Tam is on leave" });
    assert.deepEqual([moved.employeeName, moved.state, moved.grant, moved.revision, moved.document], ["Vy", "disabled", null, was.revision + 1, was.document]);
    const stale = await act(builds.id, "enable", { digest: was.digest, expiresInDays: null });
    assert.deepEqual([stale.status, codeOf(stale)], [409, "digest_changed"], "the yes that was given is for Tam");
    const { revisions, grants } = await history(builds.id);
    assert.deepEqual(revisions.slice(0, 2).map((r) => [r.employeeName, r.reason]), [["Vy", "Tam is on leave"], ["Tam", ""]]);
    assert.equal(grants[0]?.endReason, "It was handed over to Vy.");
    assert.equal((await activity(builds.id)).length, 1, "what it did for Tam stays with it");
    assert.equal((await enable(builds.id)).state, "enabled");
    await now(builds.id, "owner", { employeeId: office.who.Tam, reason: "" });
    await enable(builds.id);
  });

  test("retired, it has ended for good, and everything of it is still there", async () => {
    const r = await create("Tam", daily({ name: "For a while" }));
    await enable(r.id);
    const { missionId } = await ran(r.id);
    await accept(missionId as string);
    const before = [await history(r.id), await activity(r.id)] as const;
    const others = (await list("Tam")).items.filter((i) => i.id !== r.id).map(said);
    const over = await now(r.id, "retire");
    assert.deepEqual([over.state, over.standing.code, over.grant, over.use.started], ["retired", "retired", null, 1]);
    for (const [verb, body] of [["enable", { digest: over.digest, expiresInDays: null }], ["disable", undefined], ["pause", { until: null, reason: "" }], ["resume", undefined], ["retire", undefined], ["owner", { employeeId: office.who.Vy, reason: "" }]] as const) {
      const again = await act(r.id, verb, body);
      assert.deepEqual([again.status, codeOf(again)], [409, "invalid_transition"], verb);
    }
    assert.deepEqual([(await change(r.id, { name: "Back" })).status, (await run(r.id)).status], [409, 409]);
    const [{ revisions, grants }, found] = [await history(r.id), await activity(r.id)];
    assert.deepEqual([revisions, found], [before[0].revisions, before[1]]);
    assert.deepEqual([grants.length, grants[0]?.endReason], [1, "It was retired."]);
    assert.equal((await office.mission(missionId as string)).state, "completed");
    const { items, retired } = await list("Tam");
    assert.deepEqual([items.map(said), retired], [others, ok<ResponsibilityList>(await office.b.get(`${of("Tam")}?state=retired`)).items.length]);
    assert.equal((await office.b.get(`${of("Tam")}?state=draft`)).status, 400);
    // What it was copied into another one goes on without it.
    const copy = ok<ResponsibilityView>(await office.b.send("POST", `${one(r.id)}/duplicate`, { employeeId: null, name: "Again" }, fresh()), 201);
    assert.deepEqual([copy.state, copy.copiedFrom], ["disabled", r.id]);
    await now(copy.id, "retire");
  });

  test("nobody but the account's owner manages one: no employee, manager or CEO, no key, no other account", async () => {
    const orbitId = office.an.b.accountId as string;
    const { items } = await list("Tam");
    const r = items[3] as ResponsibilityView;
    const before = await sql("SELECT id, version, state, employee_id FROM autonomy.responsibilities ORDER BY id");
    const service = h.app.get(ResponsibilitiesService);
    const once = h.app.get(RunOnce);
    const departmentId = office.dept.Engineering as string;
    const agents: [string, Actor][] = [
      ["an employee, or whoever works for it", autonomyActor(orbitId, { id: office.who.Tam as string, departmentId }, "t")],
      ["its manager", autonomyActor(orbitId, { id: office.who.Mai as string, departmentId }, "t")],
      ["the CEO", autonomyActor(orbitId, { id: office.who.Chi as string, departmentId: null }, "t")],
      ["an automation", systemActor(orbitId, "automation:x", "t")],
      ["an external system", externalActor({ accountId: orbitId, serviceAccountId: randomUUID(), credentialId: randomUUID(), name: "ERP", departmentId }, "t")],
    ];
    const isPersonOnly = (err: unknown): boolean => err instanceof DomainError && err.code === "person_only";
    for (const [who, actor] of agents) {
      const tries: [string, () => Promise<unknown>][] = [
        ["create", () => service.create(actor, office.who.Tam as string, { document: daily(), template: null }, `k-${randomUUID()}`)],
        ["change", () => service.change(actor, r.id, { document: r.document, authorize: null }, r.version)],
        ["enable", () => service.enable(actor, r.id, { digest: r.digest, expiresInDays: null }, r.version)],
        ["disable", () => service.disable(actor, r.id, undefined, r.version)],
        ["pause", () => service.pause(actor, r.id, { until: null, reason: "" }, r.version)],
        ["retire", () => service.retire(actor, r.id, undefined, r.version)],
        ["hand over", () => service.handOver(actor, r.id, { employeeId: office.who.Vy, reason: "" }, r.version)],
        ["duplicate", () => service.duplicate(actor, r.id, { employeeId: null, name: null }, `k-${randomUUID()}`)],
        ["run", () => once.run(actor, r.id, { digest: r.digest }, `k-${randomUUID()}`)],
      ];
      for (const [what, attempt] of tries) await assert.rejects(attempt(), isPersonOnly, `${who}: ${what}`);
    }
    const token = await fetch(`${h.url}${one(r.id)}/disable`, { method: "POST", headers: { "content-type": "application/json", "x-orbit-run-token": "x".repeat(43), "x-orbit-web": "1", "if-match": `"${r.version}"` }, body: "{}" });
    assert.equal(token.status, 401, "a run's token opens no page's door");
    // To another account it is not there.
    const bao = office.bao.b;
    for (const answer of [await bao.get(one(r.id)), await bao.get(of("Tam")), await bao.send("POST", `${one(r.id)}/retire`, undefined, ifMatch(r.version)), await bao.send("POST", `${one(r.id)}/run`, { digest: r.digest }, fresh()), await bao.send("POST", of("Tam"), { document: daily(), template: null }, fresh())]) assert.equal(answer.status, 404);
    // And what the account's policy does not allow, its owner does not do either.
    const back = await office.policy(office.b, "autonomy.configure", "deny");
    for (const refused of [await act(r.id, "disable"), await office.b.send("POST", of("Tam"), { document: daily(), template: null }, fresh()), await run(r.id)]) assert.deepEqual([refused.status, codeOf(refused)], [403, "policy_denied"]);
    await back();
    assert.deepEqual(await sql("SELECT id, version, state, employee_id FROM autonomy.responsibilities ORDER BY id"), before);
  });

  test("run once: one piece of its work, now, by a person's word -- and nobody is switched on by it", async () => {
    let go = (): void => undefined;
    const held = new Promise<void>((resolve) => (go = resolve));
    office.does.set("Count the open orders", async (t) => {
      await held;
      await office.handsIn(t);
    });
    const r = await create("Binh", daily({ name: "Open orders", objective: "No order waits a week.", priority: 3, limits: { startsPerDay: 1, minutesPerAttempt: 20, openResults: 1 }, work: { instructions: "Count the open orders.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Every order is counted"] } }));
    const key = fresh();
    const first = ok<AutonomyOccurrenceView>(await office.b.send("POST", `${one(r.id)}/run`, { digest: r.digest }, key), 201);
    assert.deepEqual([first.state, first.decision, first.reason?.code, first.what, first.revision, first.began, first.title], ["LINKED", "CREATE_NEW_WORK", "started", "manual", 1, true, "Open orders"]);
    assert.deepEqual(ok(await office.b.send("POST", `${one(r.id)}/run`, { digest: r.digest }, key), 201), first, "the same request again is the same run");
    const m = await office.mission(first.missionId as string);
    assert.deepEqual([m.title, m.goal, m.acceptanceCriteria, m.origin.kind, m.origin.ref], ["Open orders", "No order waits a week.\n\nCount the open orders.", ["Every order is counted"], "responsibility", r.id]);
    assert.deepEqual([office.root(m).employeeId, m.assignments.length], [office.who.Binh, 1]);
    const [apart] = await sql("SELECT a.apart, m.priority, m.run_ceiling FROM workforce.assignments a JOIN workforce.missions m ON m.id = a.mission_id WHERE a.mission_id = $1", [m.id]);
    assert.deepEqual([apart?.apart, apart?.priority, (apart?.run_ceiling as { timeoutMinutes: number }).timeoutMinutes], [true, 3, 20], "beside what it is given");
    // Nothing else happened: it is the draft it was, its employee is off, and the yes was to this one piece.
    const then = await view(r.id);
    assert.deepEqual([then.state, then.version, then.grant, then.use.started, then.use.atWork, then.last?.missionId], ["draft", 1, null, 1, 1, m.id]);
    assert.deepEqual([(await autonomy("Binh")).configured, (await autonomy("Binh")).use.startedToday], [false, 1]);
    const { grants } = await history(r.id);
    assert.deepEqual([grants.length, grants[0]?.once, grants[0]?.endedAt, grants[0]?.grantedBy], [1, true, null, `owner:${office.an.b.accountId}`]);
    // One at a time: the one before has to be done first. No limit of how often holds a person back.
    const second = await run(r.id);
    assert.deepEqual([second.status, codeOf(second), detailsOf(second).missionId], [409, "already_running", m.id]);
    go();
    await office.rootWhen(m.id, "AWAITING_ACCEPTANCE");
    const again = await ran(r.id);
    assert.notEqual(again.missionId, first.missionId);
    await office.rootWhen(again.missionId as string, "AWAITING_ACCEPTANCE");
    assert.equal((await view(r.id)).use.resultsWaiting, 2);
    for (const id of [first.missionId, again.missionId]) await accept(id as string);
    // Of exactly what was read, and of what can be done.
    const stale = await office.b.send("POST", `${one(r.id)}/run`, { digest: "0".repeat(64) }, fresh());
    assert.deepEqual([stale.status, codeOf(stale)], [409, "digest_changed"]);
    assert.deepEqual([(await office.b.send("POST", `${one(r.id)}/run`, { digest: r.digest })).status, (await office.b.send("POST", `${one(r.id)}/run`, {}, fresh())).status], [400, 400]);
    await may("Binh", "NO_ACCESS");
    ok(await change(r.id, { actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [tools] } }));
    const cannot = await run(r.id);
    assert.deepEqual([cannot.status, codeOf(cannot), problemsOf(cannot)], [422, "responsibility_not_ready", ["repository_not_readable"]]);
    await may("Binh", "READ_ONLY");
    const brought = await ran(r.id);
    assert.deepEqual((await sql("SELECT repository_id FROM workforce.mission_repositories WHERE mission_id = $1", [brought.missionId])).map((x) => x.repository_id), [tools]);
    await accept(brought.missionId as string);
    assert.equal((await activity(r.id)).length, 3, "what was refused is not among what it did");
  });

  test("a yes in force covers a run of what it says; what it watches does not matter to one", async () => {
    const [bugs] = (await list("Tam")).items as [ResponsibilityView];
    const builds = (await list("Tam")).items[1] as ResponsibilityView;
    const o = await ran(builds.id);
    const [kept] = await sql("SELECT authorization_id FROM autonomy.occurrences WHERE id = $1", [o.id]);
    assert.equal(kept?.authorization_id, (await view(builds.id)).grant?.id);
    // (It may not read Orbit Today: nothing comes of that by itself, and a person has it look all the same.)
    const looked = await ran(bugs.id);
    assert.equal(looked.state, "LINKED");
    for (const id of [o.missionId, looked.missionId]) await accept(id as string);
  });

  test("where the account's policy asks for an approval, a run waits for it -- and begins only by it", async () => {
    const r = await create("Vy", daily({ name: "Look at the queue" }));
    const back = await office.policy(office.b, "autonomy.execute", "require_approval");
    const missions = async (): Promise<number> => Number((await sql("SELECT count(*) AS n FROM workforce.missions"))[0]?.n);
    const made = await missions();
    const asked = await ran(r.id);
    assert.deepEqual([asked.state, asked.reason?.code, asked.missionId, asked.began, asked.notBefore], ["WAITING_APPROVAL", "policy_asks", null, false, null]);
    const request = await approval(asked.approvalId as string);
    assert.deepEqual([request.action, request.state, request.requestedBy, request.params.responsibility, request.params.employee, request.params.revision], ["autonomy.execute", "pending", `system:autonomy:${office.who.Vy}`, r.id, office.who.Vy, 1]);
    assert.ok(request.summary.includes("Vy") && request.summary.includes("Look at the queue"));
    const twice = await run(r.id);
    assert.deepEqual([twice.status, codeOf(twice)], [409, "already_running"]);
    assert.equal(await missions(), made, "nothing begins before the yes");
    ok(await decides(asked.approvalId as string, "grant"));
    const begun = (await activity(r.id))[0] as AutonomyOccurrenceView;
    assert.deepEqual([begun.id, begun.state, begun.began, (await approval(asked.approvalId as string)).state], [asked.id, "LINKED", true, "consumed"]);
    await accept(begun.missionId as string);
    const replay = await office.b.send("POST", `/api/governance/approvals/${asked.approvalId}/execute`);
    assert.equal(replay.status, 409, "an approval is used once");
    assert.equal(await missions(), made + 1);

    // Not approved: it is over, and the yes that was to it alone with it.
    const no = await ran(r.id);
    ok(await decides(no.approvalId as string, "reject"));
    const declined = await eventually(async () => (await activity(r.id)).find((o) => o.id === no.id) as AutonomyOccurrenceView, (o) => o.state !== "WAITING_APPROVAL", 10_000);
    assert.deepEqual([declined.state, declined.reason?.code, declined.missionId], ["NO_ACTION", "declined", null]);
    assert.deepEqual((await history(r.id)).grants.map((g) => [g.once, g.endedAt === null]), [[true, false], [true, true]]);

    // What it says changes while it waits: nobody can approve it any more, and nobody is asked to.
    const waits = await ran(r.id);
    const before = await approval(waits.approvalId as string);
    ok(await change(r.id, { limits: { startsPerDay: 9, minutesPerAttempt: 60, openResults: 3 } }));
    assert.deepEqual([(await activity(r.id))[0]?.state, (await activity(r.id))[0]?.reason?.code], ["SUPERSEDED", "changed"]);
    await eventually(() => approval(waits.approvalId as string), (a) => a.state === "expired", 10_000);
    const late = await office.b.send("POST", `/api/governance/approvals/${waits.approvalId}/grant`, { fingerprint: before.fingerprint });
    assert.equal(late.status, 409);
    assert.equal(await missions(), made + 1);

    // A name is no change of what was approved.
    const named = await ran(r.id);
    ok(await change(r.id, { name: "The queue" }));
    ok(await decides(named.approvalId as string, "grant"));
    const [went] = await activity(r.id);
    assert.deepEqual([went?.state, (await office.mission(went?.missionId as string)).title], ["LINKED", "Look at the queue"], "it begins as what was approved");
    await accept(went?.missionId as string);

    // Denied meanwhile: the approval is not spent, and nothing begins.
    const denied = await ran(r.id);
    await back();
    const deny = await office.policy(office.b, "autonomy.execute", "deny");
    const grant = await decides(denied.approvalId as string, "grant");
    assert.deepEqual([grant.status, codeOf(grant)], [409, "action_not_current"]);
    assert.equal((await approval(denied.approvalId as string)).state, "granted");
    const refused = await run((await create("Vy", daily({ name: "Another" }))).id);
    assert.deepEqual([refused.status, codeOf(refused), problemsOf(refused)], [422, "responsibility_not_ready", ["policy_denies_start"]]);
    await deny();
    ok(await office.b.send("POST", `/api/governance/approvals/${denied.approvalId}/execute`));
    await accept((await activity(r.id))[0]?.missionId as string);
  });

  test("what it rests on and what its work could reach, each as it is now", async () => {
    const lan = await create("Lan", daily({ name: "The week ahead", trigger: { kind: "manual" }, actions: ["workspace.execute", "repository.read", "connector.write"], resources: { ...noResources(), repositories: [tools] }, verification: { by: "employee", reviewerId: office.who.Binh as string, evidence: ["deliverables"] }, escalation: { to: "manager", afterHours: 4 } }));
    const { uses } = ok<ResponsibilityDependencies>(await office.b.get(`${one(lan.id)}/dependencies`));
    const by = Object.fromEntries(uses.map((u) => [u.kind, [u.name, u.state]]));
    assert.deepEqual(by, { employee: ["Lan", "wanting"], manager: ["Chi", "ready"], repository: ["acme/tools", "ready"], policy: ["The account's policy", "ready"], reviewer: ["Binh", "ready"] });
    // (Everybody may write to what the company registers, until somebody says otherwise: what is said here is as it is said there.)
    const reached = async (): Promise<ResponsibilityAccess> => ok(await office.b.get(`${one(lan.id)}/effective-access`));
    assert.deepEqual((await reached()).actions.map((a) => [a.action, a.holds, a.policy]), [["workspace.execute", null, "allow"], ["repository.read", true, "allow"], ["connector.write", true, "allow"]]);
    await may("Lan", "READ_ONLY");
    const reach = await reached();
    assert.deepEqual([reach.mode, reach.granted, reach.begins.policy, reach.gone], [null, false, "allow", []]);
    assert.deepEqual(reach.actions.map((a) => [a.action, a.holds, a.policy]), [["workspace.execute", null, "allow"], ["repository.read", true, "allow"], ["connector.write", false, "deny"]]);
    assert.deepEqual(reach.resources.map((x) => [x.kind, x.name]), [["repository", "acme/tools"]]);
    const shown = ok<ResponsibilityPreview>(await office.b.send("POST", `${of("Lan")}/preview`, { document: daily({ actions: ["workspace.execute"], verification: { by: "employee", reviewerId: office.who.Lan as string, evidence: [] } }) }));
    assert.deepEqual([shown.problems.map((p) => p.code), shown.change, shown.next.length], [["reviews_itself"], null, 5]);
    assert.equal((await office.b.send("POST", `${of("Lan")}/preview`, { document: null })).status, 400);
    assert.equal((await list("Lan")).items.length, 1, "looking keeps nothing");
  });

  test("who does not work begins nothing, and who leaves looks after nothing any more -- until somebody else does", async () => {
    await office.hire("Dung", "Engineering");
    const r = await create("Dung", daily({ name: "The logs" }));
    await enable(r.id);
    const back = await office.policy(office.b, "autonomy.execute", "require_approval");
    const waits = await ran(r.id);
    await back();
    await employ("Dung", "suspend");
    const away = await run((await create("Dung", daily({ name: "More logs" }))).id);
    assert.deepEqual([away.status, codeOf(away)], [409, "employee_away"]);
    const grant = await decides(waits.approvalId as string, "grant");
    assert.deepEqual([grant.status, codeOf(grant)], [409, "action_not_current"]);
    assert.deepEqual([(await view(r.id)).state, (await view(r.id)).grant === null], ["enabled", false], "a suspended employee's stays as it is");
    await employ("Dung", "archive");
    const left = await eventually(() => view(r.id), (v) => v.state === "disabled", 10_000);
    assert.deepEqual([left.grant, left.updatedBy, left.employeeName], [null, "system:autonomy", "Dung"]);
    const [over] = await activity(r.id);
    assert.deepEqual([over?.state, over?.reason?.code], ["SUPERSEDED", "employee_left"]);
    await eventually(() => approval(waits.approvalId as string), (a) => a.state === "expired", 10_000);
    for (const refused of [await act(r.id, "enable", { digest: left.digest, expiresInDays: null }), await run(r.id), await office.b.send("POST", of("Dung"), { document: daily(), template: null }, fresh())]) assert.deepEqual([refused.status, codeOf(refused)], [422, "autonomy_not_possible"]);
    const moved = await now(r.id, "owner", { employeeId: office.who.Vy, reason: "Dung left" });
    assert.deepEqual([moved.employeeName, moved.state], ["Vy", "disabled"]);
    assert.equal((await enable(r.id)).state, "enabled");
    await now(r.id, "retire");
  });

  test("whoever can have no autonomy is given nothing to look after, and nobody more than fifty things", async () => {
    office.who.Engineer = String((await sql("SELECT e.id FROM workforce.employees e JOIN workforce.departments d ON d.id = e.department_id WHERE e.account_id = $1 AND d.system_kind IS NOT NULL", [office.an.b.accountId]))[0]?.id);
    const r = (await list("Tam")).items[3] as ResponsibilityView;
    for (const refused of [await office.b.send("POST", of("Engineer"), { document: daily(), template: null }, fresh()), await act(r.id, "owner", { employeeId: office.who.Engineer, reason: "" }), await office.b.send("POST", `${one(r.id)}/duplicate`, { employeeId: office.who.Engineer, name: null }, fresh())]) assert.deepEqual([refused.status, codeOf(refused)], [422, "autonomy_not_possible"]);
    const has = (await list("Binh")).items.length;
    await Promise.all(Array.from({ length: 49 - has }, (_, i) => create("Binh", daily({ name: `Thing ${i}` }))));
    const both = await Promise.all([0, 1].map((i) => office.b.send("POST", of("Binh"), { document: daily({ name: `Last ${i}` }), template: null }, fresh())));
    assert.deepEqual(both.map((x) => x.status).sort(), [201, 409]);
    assert.equal(codeOf(both.find((x) => x.status === 409) as Reply), "too_many_responsibilities");
    assert.equal((await list("Binh")).items.length, 50);
    const [first] = (await list("Binh")).items as [ResponsibilityView];
    await now(first.id, "retire");
    await create("Binh", daily({ name: "In its place" }));
  });

  test("two who change one at once: one did, and the other is told what it is now", async () => {
    const r = (await list("Tam")).items[3] as ResponsibilityView;
    const both = await Promise.all([act(r.id, "disable", undefined, r.version), act(r.id, "pause", { until: null, reason: "" }, r.version)]);
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 412]);
    assert.equal((await view(r.id)).version, r.version + 1);
    if ((await view(r.id)).state === "paused") await now(r.id, "disable");
    // And one that is run twice at once is run once.
    const runs = await Promise.all([run(r.id), run(r.id), run(r.id)]);
    assert.deepEqual(runs.map((x) => x.status).sort(), [201, 409, 409]);
    await accept((runs.find((x) => x.status === 201)?.body as AutonomyOccurrenceView).missionId as string);
  });

  test("everybody who looks is told, and every change is on the record -- without a word of what anybody wrote", async () => {
    const told: OfficeChangedData[] = [];
    const stop = h.app.get(EventBus).subscribe({ stream: "app" }, (e, audience) => {
      if (e.type === "office.changed" && audience?.kind === "account" && audience.accountId === office.an.b.accountId) told.push(e.data as OfficeChangedData);
    });
    const r = await create("Mai", daily({ name: "Secret plans", objective: "Nobody hears of the merger." }));
    await enable(r.id);
    await now(r.id, "pause", { until: null, reason: "The merger is off" });
    await eventually(() => told, (t) => t.filter((d) => d.areas.includes("autonomy")).length >= 3, 5_000).finally(stop);
    await now(r.id, "retire");
    const commands = (await office.record(office.an, "office.command")).filter((c) => c.aggregateId === r.id);
    assert.deepEqual(commands.map((c) => c.command), ["responsibility.create", "responsibility.enable", "responsibility.pause", "responsibility.retire"]);
    assert.ok(!/merger|Secret/.test(JSON.stringify(commands)));
    assert.ok(!JSON.stringify(await office.record(office.an, "office.command")).includes("on leave"), "why it was handed over is in its history");
    const items = ok<AutonomyHistory>(await office.b.get(`/api/employees/${office.who.Mai}/autonomy/history`)).items;
    assert.deepEqual(items, [], "an employee's own switch has its own history");
  });

  test("everything is as it was after Orbit Web starts again", async () => {
    const before = (await list("Tam")).items;
    h = await office.again();
    assert.deepEqual((await list("Tam")).items, before);
    assert.ok(before.length > 0);
  });
});
