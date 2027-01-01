// ONE EMPLOYEE'S AUTONOMY, AS A PERSON SETS IT (0.9.1, ADR 0069), through HTTP as a page does it, on the whole application and
// PostgreSQL: saving switches nobody on, switching one on switches nobody else on and none of its responsibilities, switching
// it off keeps what it was set to, a pause holds it until its time, and what people give it goes on through all of them.
// Nobody but a person of the account can do any of it, and everything is as it was after Orbit Web starts again.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { usualAutonomySettings, type AutonomyHistory, type AutonomyOccurrencePage, type AutonomySettings, type EffectiveAutonomyView, type EmployeeAutonomyView, type EmployeeDetail, type OfficeChangedData } from "@orbit-web/contracts";
import { EmployeeAutonomyService } from "../../src/contexts/autonomy/application/employee-autonomy.service.js";
import { autonomyActor, systemActor } from "../../src/contexts/shared/application/commands.js";
import { DomainError } from "../../src/contexts/shared/domain.js";
import { EventBus } from "../../src/core/events/event-bus.js";
import { AcceptanceOffice, HCM } from "../../src/testing/acceptance-office.js";
import { eventually, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const settings = (over: Partial<AutonomySettings> = {}): AutonomySettings => ({ ...usualAutonomySettings(HCM), ...over });
const errorsOf = (r: Reply): string[] => (r.body as { error: { details: { errors: string[] } } }).error.details.errors;

describe("an employee's autonomy", () => {
  const office = new AcceptanceOffice();
  let h: Harness;

  const at = (name: string): string => `/api/employees/${office.who[name]}/autonomy`;
  const view = async (name: string): Promise<EmployeeAutonomyView> => ok(await office.b.get(at(name)));
  const save = (name: string, s: unknown, version: number, b: Browser = office.b): Promise<Reply> => b.send("PUT", at(name), s, ifMatch(version));
  const act = (name: string, verb: "enable" | "disable" | "pause" | "resume", version: number, body?: unknown, b: Browser = office.b): Promise<Reply> => b.send("POST", `${at(name)}/${verb}`, body, ifMatch(version));
  // As it is now, whatever a test before this one left: changed from there.
  const now = async (name: string, verb: "enable" | "disable" | "pause" | "resume", body?: unknown): Promise<EmployeeAutonomyView> => ok(await act(name, verb, (await view(name)).version, body));
  const set = async (name: string, over: Partial<AutonomySettings>): Promise<EmployeeAutonomyView> => ok(await save(name, settings(over), (await view(name)).version));
  const kept = async (): Promise<Record<string, [number, boolean]>> => Object.fromEntries((await h.sql("SELECT e.name, p.version, p.enabled FROM autonomy.profiles p JOIN workforce.employees e ON e.id = p.employee_id ORDER BY e.name")).map((r) => [String(r.name), [Number(r.version), r.enabled === true]]));
  const everybody = ["Chi", "Lan", "Binh", "Mai", "Tam", "Vy"];

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.appointed("Chi");
    await office.factoryOfAn();
  });
  after(() => office.shut());

  test("nobody is set up: everybody is off, and is shown what they would begin with", async () => {
    for (const name of everybody) {
      const v = await view(name);
      assert.deepEqual([v.configured, v.enabled, v.cannot, v.version, v.standing.state, v.nextLookAt, v.updatedBy], [false, false, null, 0, "off", null, null], name);
      assert.deepEqual(v.settings, usualAutonomySettings("UTC"), "the hours are the account's");
      assert.deepEqual(v.use, { startedLastHour: 0, startedToday: 0, minutesToday: 0, atWork: 0, resultsWaiting: 0 });
      assert.deepEqual(Object.values(v.responsibilities), [0, 0, 0, 0, 0]);
    }
    assert.deepEqual([(await view("Chi")).role, (await view("Lan")).role, (await view("Binh")).role], ["ceo", "manager", null]);
    assert.deepEqual(await kept(), {}, "looking at them kept nothing");
  });

  test("what it is set to is saved, and saving switches nobody on", async () => {
    const wanted = settings({ mode: "internal", backgroundAllowed: true, limits: { ...settings().limits, dailyRuns: 7 }, quietHours: { from: "12:00", until: "13:00" }, daysOff: ["2038-01-06"] });
    const saved = ok<EmployeeAutonomyView>(await save("Binh", wanted, 0));
    assert.deepEqual([saved.configured, saved.enabled, saved.version, saved.standing.state], [true, false, 1, "off"]);
    assert.deepEqual(saved.settings, wanted);
    assert.equal(saved.updatedBy, office.an.b.accountId === null ? null : `owner:${office.an.b.accountId}`);
    assert.equal(ok<EmployeeAutonomyView>(await save("Binh", wanted, 1)).version, 1, "the same again is nothing new");
    assert.deepEqual(await kept(), { Binh: [1, false] }, "nobody else's was made");
  });

  test("one is switched on, and nobody else -- and none of what it looks after with it", async () => {
    const before = await view("Binh");
    const on = ok<EmployeeAutonomyView>(await act("Binh", "enable", before.version));
    assert.deepEqual([on.enabled, on.version], [true, before.version + 1]);
    assert.deepEqual(on.settings, before.settings, "switching it on changed nothing it is set to");
    for (const name of everybody.filter((n) => n !== "Binh")) assert.deepEqual([(await view(name)).enabled, (await view(name)).standing.state], [false, "off"], name);
    for (const t of ["responsibilities", "authorizations", "occurrences"]) assert.equal(Number((await h.sql(`SELECT count(*) AS n FROM autonomy.${t}`))[0]?.n), 0, t);
    assert.equal(ok<EmployeeAutonomyView>(await act("Binh", "enable", on.version)).version, on.version, "on is on");
    // A manager and the CEO: as anybody, one at a time. Nobody set the manager up, who begins with the usual.
    const lan = ok<EmployeeAutonomyView>(await act("Lan", "enable", 0));
    assert.deepEqual([lan.enabled, lan.settings], [true, usualAutonomySettings("UTC")]);
    assert.equal((await view("Chi")).enabled, false);
    assert.deepEqual(await kept(), { Binh: [2, true], Lan: [1, true] });
  });

  test("switched off, it keeps what it is set to, and comes back as it was", async () => {
    const was = await now("Binh", "pause", { until: null, reason: "" });
    const off = await now("Binh", "disable");
    assert.deepEqual([off.enabled, off.standing.state, off.pause], [false, "off", null]);
    assert.deepEqual(off.settings, was.settings);
    assert.equal(ok<EmployeeAutonomyView>(await act("Binh", "disable", off.version)).version, off.version, "off is off");
    assert.equal(ok<EmployeeAutonomyView>(await act("Vy", "disable", 0)).configured, false, "and nothing is kept of who was never on");
    const again = await now("Binh", "enable");
    assert.deepEqual([again.settings, again.pause], [was.settings, null], "what was paused before it was switched off is not paused now");
  });

  test("a pause holds it until its time, or until somebody resumes it", async () => {
    await set("Tam", { workingDays: [1, 2, 3, 4, 5, 6, 7], workingHours: null });
    assert.deepEqual(codeOf(await act("Tam", "pause", (await view("Tam")).version, { until: null, reason: "" })), "invalid_transition", "who is off has nothing to pause");
    assert.equal((await now("Tam", "enable")).standing.state, "on");
    assert.equal(codeOf(await act("Tam", "resume", (await view("Tam")).version)), "invalid_transition");

    const paused = await now("Tam", "pause", { until: null, reason: "The release is frozen" });
    assert.deepEqual([paused.standing.state, paused.standing.until, paused.enabled, paused.pause?.until, paused.pause?.reason], ["paused", null, true, null, "The release is frozen"]);
    const until = new Date(office.now().getTime() + 3_600_000).toISOString();
    const shorter = await now("Tam", "pause", { until, reason: "Until nine" });
    assert.deepEqual([shorter.standing.state, shorter.standing.until, shorter.pause?.since], ["paused", until, paused.pause?.since], "it is paused since it first was");
    office.later(59);
    assert.equal((await view("Tam")).standing.state, "paused");
    office.later(2);
    assert.equal((await view("Tam")).standing.state, "on", "its time is over: nobody has to do anything");
    const anew = await now("Tam", "pause", { until: null, reason: "" });
    assert.notEqual(anew.pause?.since, paused.pause?.since, "another pause is another one");
    const back = await now("Tam", "resume");
    assert.deepEqual([back.standing.state, back.pause], ["on", null]);
    assert.deepEqual(errorsOf(await act("Tam", "pause", back.version, { until: new Date(office.now().getTime() - 1000).toISOString(), reason: "" })).length, 1, "a pause that is over before it begins");
  });

  test("it works in its own hours: of the day, of the week, and not on its days off", async () => {
    // A Monday, by now past half past eight in Hanoi.
    office.goTo("2038-01-04T02:00:00Z");
    const standing = async (over: Partial<AutonomySettings>): Promise<[string, string | null]> => {
      const { standing: s } = await set("Mai", { workingHours: { from: "08:00", until: "18:00" }, ...over });
      return [s.state, s.until];
    };
    await set("Mai", {});
    await now("Mai", "enable");
    assert.deepEqual(await standing({}), ["on", null]);
    assert.deepEqual(await standing({ workingHours: { from: "13:00", until: "18:00" } }), ["resting", "2038-01-04T06:00:00.000Z"]);
    assert.deepEqual(await standing({ quietHours: { from: "08:30", until: "10:00" } }), ["resting", "2038-01-04T03:00:00.000Z"]);
    assert.deepEqual(await standing({ workingDays: [3] }), ["resting", "2038-01-06T01:00:00.000Z"]);
    assert.deepEqual(await standing({ daysOff: ["2038-01-04", "2038-01-05"] }), ["resting", "2038-01-06T01:00:00.000Z"]);
    assert.deepEqual(await standing({ timezone: "America/New_York" }), ["resting", "2038-01-04T13:00:00.000Z"], "nine in Hanoi is the evening before in New York");
    const nights = { from: "22:00", until: "10:00" };
    assert.deepEqual(await standing({ workingHours: nights, workingDays: [7, 1] }), ["on", null], "a shift over midnight is the evening's it began on: Sunday's ends at ten");
    assert.deepEqual(await standing({ workingHours: nights, workingDays: [1, 2] }), ["resting", "2038-01-04T15:00:00.000Z"], "and with Sunday off, Monday's begins at ten in the evening");
    assert.deepEqual(await standing({ effectiveFrom: "2038-02-01T00:00:00.000Z" }), ["not_yet", "2038-02-01T00:00:00.000Z"]);
    assert.deepEqual(await standing({ expiresAt: "2038-01-04T01:59:00.000Z" }), ["expired", null]);
  });

  test("what people give it goes on, whatever its autonomy is: on, paused and off", async () => {
    for (const state of ["enable", "pause", "disable"] as const) {
      const v = await view("Vy");
      if (state === "pause" || !v.enabled) await now("Vy", state === "pause" ? "pause" : "enable", state === "pause" ? { until: null, reason: "" } : undefined);
      if (state === "disable") await now("Vy", "disable");
      const mission = await office.gives("Vy", `By hand, ${state}`, "Write a line");
      const done = await office.rootWhen(mission, "AWAITING_ACCEPTANCE");
      assert.equal(done.origin.kind, "person");
      assert.equal((await office.accept(mission)).state, "completed", state);
    }
    assert.deepEqual((await view("Vy")).use, { startedLastHour: 0, startedToday: 0, minutesToday: 0, atWork: 0, resultsWaiting: 0 }, "what it was given is not what it began");
  });

  test("what says something wrongly is refused whole, each field by its name, and nothing is kept of it", async () => {
    const before = await kept();
    const { version } = await view("Lan");
    const wrong: [unknown, string][] = [
      [settings({ mode: "full_autonomy" as AutonomySettings["mode"] }), "mode"],
      [settings({ mode: "off" as AutonomySettings["mode"] }), "mode"],
      [settings({ mode: null as unknown as AutonomySettings["mode"] }), "mode"],
      [settings({ timezone: "Mars/Olympus" }), "timezone"],
      [settings({ workingDays: [] }), "workingDays"],
      [settings({ workingHours: { from: "08:00", until: "08:00" } }), "workingHours"],
      [settings({ limits: { ...settings().limits, hourlyRuns: 9999 } }), "limits.hourlyRuns"],
      [settings({ limits: { ...settings().limits, concurrentRuns: 1.5 } }), "limits.concurrentRuns"],
      [{ ...settings(), enabled: true }, "enabled"],
      [{}, "mode"],
      [null, ""],
    ];
    for (const [body, field] of wrong) {
      const r = await save("Lan", body, version);
      assert.deepEqual([r.status, codeOf(r)], [400, "invalid_request"], JSON.stringify(body));
      if (field !== "") assert.ok(errorsOf(r).some((e) => e.startsWith(field)), `${field}: ${errorsOf(r).join(" | ")}`);
    }
    for (const verb of ["enable", "disable", "resume"] as const) assert.equal((await act("Lan", verb, version, { everybody: true })).status, 400, `${verb} takes nothing`);
    for (const body of [{ until: "tomorrow", reason: "" }, { until: 5 }, { untill: null }, { until: null, reason: 7 }, { until: null, reason: "x".repeat(301) }]) assert.equal((await act("Lan", "pause", version, body)).status, 400, JSON.stringify(body));
    assert.deepEqual(await kept(), before);
  });

  test("it is a person's of the account alone: nobody else's, no automation's and no employee's -- and the policy's to allow", async () => {
    const before = await kept();
    const { version } = await view("Lan");
    // Another account's owner: there is no such employee.
    for (const r of [await office.bao.b.get(at("Lan")), await save("Lan", settings(), version, office.bao.b), await act("Lan", "disable", version, undefined, office.bao.b), await office.bao.b.get(`${at("Lan")}/activity`), await office.bao.b.get(`${at("Lan")}/history`), await office.bao.b.get(`${at("Lan")}/effective-access`)]) assert.deepEqual([r.status, codeOf(r)], [404, "not_found"]);
    // Nobody at all.
    for (const r of [await h.anonymous.get(at("Lan")), await act("Lan", "disable", version, undefined, h.anonymous)]) assert.equal(r.status, 401);
    // Orbit Web for the company, for the employee itself, and an employee whose AI found the door.
    const service = h.app.get(EmployeeAutonomyService);
    const accountId = office.an.b.accountId as string;
    const lan = { id: office.who.Lan as string, departmentId: office.dept.Operations as string };
    for (const actor of [systemActor(accountId, "autonomy", "c"), autonomyActor(accountId, lan, "c")]) {
      await assert.rejects(service.disable(actor, lan.id, undefined, version), (err: unknown) => err instanceof DomainError && err.code === "person_only");
      await assert.rejects(service.save(actor, lan.id, settings({ mode: "governed_external" }), version), (err: unknown) => err instanceof DomainError && err.code === "person_only");
    }
    const told = await fetch(`${h.url}${at("Lan")}/enable`, { method: "POST", headers: { "content-type": "application/json", "x-orbit-run-token": "x".repeat(43), "x-orbit-web": "1", "if-match": '"0"' }, body: "{}" });
    assert.equal(told.status, 401, "a run's token opens no page's door");
    // Against the version that was read, and only there.
    assert.deepEqual([(await office.b.send("PUT", at("Lan"), settings())).status, codeOf(await office.b.send("POST", `${at("Lan")}/disable`))], [428, "if_match_required"]);
    const late = await act("Lan", "disable", version + 1);
    assert.deepEqual([late.status, codeOf(late)], [412, "stale_version"]);
    assert.deepEqual((late.body as { error: { details: { version: number } } }).error.details.version, version);
    assert.deepEqual(await kept(), before);
    // What the account's policy does not allow, its owner does not do either -- and that is on the record.
    const back = await office.policy(office.b, "autonomy.configure", "deny");
    const refused = await act("Lan", "disable", version);
    assert.deepEqual([refused.status, codeOf(refused)], [403, "policy_denied"]);
    assert.deepEqual(await kept(), before);
    await back();
  });

  test("two who switch it at once: one did, and the other is told what it is now", async () => {
    const { version } = await view("Lan");
    const both = await Promise.all([act("Lan", "disable", version), save("Lan", settings({ mode: "recommend" }), version)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 412]);
    assert.equal((await view("Lan")).version, version + 1);
    await now("Lan", "enable");
  });

  test("everybody who looks is told, every change is on the record, and its history says who made it and what of it came", async () => {
    const accountId = office.an.b.accountId;
    const told: OfficeChangedData[] = [];
    const stop = h.app.get(EventBus).subscribe({ stream: "app" }, (e, audience) => {
      if (e.type === "office.changed" && audience?.kind === "account" && audience.accountId === accountId) told.push(e.data as OfficeChangedData);
    });
    await now("Binh", "pause", { until: null, reason: "An is away" });
    await now("Binh", "resume");
    await eventually(() => told, (t) => t.filter((d) => d.areas.includes("autonomy")).length >= 2, 5_000).finally(stop);

    const { items } = ok<AutonomyHistory>(await office.b.get(`${at("Binh")}/history`));
    assert.deepEqual(items.map((i) => i.act), ["resumed", "paused", "enabled", "disabled", "paused", "enabled", "saved"]);
    assert.deepEqual(items.map((i) => i.version), [7, 6, 5, 4, 3, 2, 1]);
    assert.equal(items[1]?.reason, "An is away");
    assert.ok(items.every((i) => i.by === `owner:${accountId}` && i.settings.mode === "internal"));
    const commands = (await office.record(office.an, "office.command")).filter((r) => String(r.command).startsWith("autonomy.") && r.aggregateId === office.who.Binh);
    assert.deepEqual(commands.map((r) => r.command), ["autonomy.save", "autonomy.enable", "autonomy.pause", "autonomy.disable", "autonomy.enable", "autonomy.pause", "autonomy.resume"]);
    assert.ok(!JSON.stringify(commands).includes("An is away"), "a reason is the person's words: the record has none of them");
  });

  test("what it could do by itself, and what says so: its mode, what it holds and the policy, each for itself", async () => {
    const access = async (name: string): Promise<EffectiveAutonomyView> => ok(await office.b.get(`${at(name)}/effective-access`));
    const of = (v: EffectiveAutonomyView, action: string) => {
      const a = v.actions.find((x) => x.action === action);
      assert.ok(a !== undefined, action);
      return [a.inMode, a.holds, a.policy];
    };
    const { id: repository } = await office.registered("acme/tools");
    const may = async (mode: "READ_ONLY" | "NO_ACCESS"): Promise<unknown> => ok(await office.b.send("PUT", `/api/employees/${office.who.Tam}/access`, { rules: [{ kind: "repository", resourceId: repository, mode }] }));
    await may("NO_ACCESS");
    await set("Tam", { mode: "internal" });
    const internal = await access("Tam");
    assert.deepEqual([internal.mode, internal.begins.policy], ["internal", "allow"]);
    assert.deepEqual(of(internal, "workspace.execute"), [true, null, "allow"]);
    assert.deepEqual(of(internal, "repository.read"), [true, false, "deny"], "a mode gives it nothing it was not given");
    assert.ok(internal.actions.find((a) => a.action === "repository.read")?.reasonCodes.includes("NO_GRANT"));
    assert.deepEqual(of(internal, "teams.send"), [false, false, "deny"]);
    assert.deepEqual(of(internal, "work.delegate").slice(0, 2), [true, false], "who leads nobody gives nobody work");
    // Given a repository to read: what it reads, and no more.
    await may("READ_ONLY");
    const reads = await access("Tam");
    assert.deepEqual(of(reads, "repository.read"), [true, true, "allow"]);
    assert.deepEqual(of(reads, "connector.write").slice(0, 2), [false, false]);
    assert.equal(reads.resources.filter((r) => r.kind === "repository").length, 1);
    // The mode is a ceiling: observing reaches nothing, whatever it holds.
    await set("Tam", { mode: "observe" });
    assert.ok((await access("Tam")).actions.every((a) => !a.inMode));
    await set("Tam", { mode: "governed_external" });
    assert.ok((await access("Tam")).actions.every((a) => a.inMode));
    await now("Tam", "disable");
    const off = await access("Tam");
    assert.deepEqual([off.mode, off.actions.some((a) => a.inMode)], [null, false]);
    // The account's policy, for everybody; and what is said of it is asked, not done: nothing of it is on the record.
    const asked = (await office.record(office.an, "policy.decision")).length;
    const back = await office.policy(office.b, "autonomy.execute", "require_approval");
    assert.equal((await access("Tam")).begins.policy, "require_approval");
    await back();
    assert.equal((await office.record(office.an, "policy.decision")).filter((r) => r.action === "autonomy.execute").length, 0);
    assert.ok(asked > 0);
  });

  test("who does not work now waits, and who leaves is off for good", async () => {
    await office.hire("Dung", "Engineering");
    const employ = async (command: string): Promise<void> => void ok(await office.b.send("POST", `/api/employees/${office.who.Dung}/employment`, { command, reason: "As agreed" }, ifMatch(ok<EmployeeDetail>(await office.b.get(`/api/employees/${office.who.Dung}`)).version)));
    await set("Dung", { workingDays: [1, 2, 3, 4, 5, 6, 7], workingHours: null });
    assert.equal((await now("Dung", "enable")).standing.state, "on");
    await employ("suspend");
    assert.deepEqual([(await view("Dung")).enabled, (await view("Dung")).standing.state], [true, "away"]);
    await employ("reinstate");
    assert.equal((await view("Dung")).standing.state, "on");
    await employ("archive");
    const left = await eventually(() => view("Dung"), (v) => !v.enabled, 10_000);
    assert.deepEqual([left.cannot, left.standing.state, left.configured], ["left", "off", true]);
    const { items } = ok<AutonomyHistory>(await office.b.get(`${at("Dung")}/history`));
    assert.deepEqual([items[0]?.act, items[0]?.by], ["left", "system:autonomy"]);
    const refused = await act("Dung", "enable", left.version);
    assert.deepEqual([refused.status, codeOf(refused)], [422, "autonomy_not_possible"]);
    assert.equal((await office.record(office.an, "office.command")).filter((r) => r.command === "autonomy.left").length, 1);
  });

  test("the Factory's engineer and a temporary assistant look after nothing by themselves", async () => {
    const engineer = String((await h.sql("SELECT e.id FROM workforce.employees e JOIN workforce.departments d ON d.id = e.department_id WHERE e.account_id = $1 AND d.system_kind IS NOT NULL", [office.an.b.accountId]))[0]?.id);
    office.who.Engineer = engineer;
    assert.equal((await view("Engineer")).cannot, "factory");
    // (An assistant is made by its lead at its work: here, as its row is.)
    const assistant = randomUUID();
    await h.sql(
      `INSERT INTO workforce.employees (id, account_id, name, kind, employment, department_id, profile_revision, resource_revision, created_by, created_at, updated_at, expires_at, engaged_by, mission_scope)
       SELECT $1, account_id, 'Temp', 'assistant', 'active', department_id, 1, 1, 'owner:x', now(), now(), now() + interval '1 day', id, (SELECT id FROM workforce.missions WHERE account_id = $2 LIMIT 1) FROM workforce.employees WHERE id = $3`,
      [assistant, office.an.b.accountId as string, office.who.Mai as string],
    );
    office.who.Temp = assistant;
    assert.equal((await view("Temp")).cannot, "assistant");
    for (const name of ["Engineer", "Temp"]) {
      for (const r of [await act(name, "enable", 0), await save(name, settings(), 0)]) assert.deepEqual([r.status, codeOf(r)], [422, "autonomy_not_possible"], name);
      assert.equal((await view(name)).configured, false);
    }
    await h.sql("DELETE FROM workforce.employees WHERE id = $1", [assistant]);
  });

  test("everything is as it was after Orbit Web starts again", async () => {
    await now("Binh", "pause", { until: null, reason: "Kept" });
    const before = Object.fromEntries(await Promise.all(everybody.map(async (n) => [n, await view(n)] as const)));
    h = await office.again();
    for (const name of everybody) {
      const { use: _use, ...is } = await view(name);
      const { use: _was, ...was } = before[name] as EmployeeAutonomyView;
      assert.deepEqual(is, was, name);
    }
    assert.deepEqual([(await view("Binh")).standing.state, (await view("Binh")).pause?.reason], ["paused", "Kept"]);
    assert.deepEqual(ok<AutonomyOccurrencePage>(await office.b.get(`${at("Binh")}/activity`)).items, []);
  });
});
