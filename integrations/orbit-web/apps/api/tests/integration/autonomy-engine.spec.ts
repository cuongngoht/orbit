// WHAT EMPLOYEES LOOK AFTER, LOOKED AFTER BY THE CLOCK (0.9.1, ADR 0069), on the whole application and PostgreSQL, with the
// sweep's own rounds and no page open: a time that comes begins one piece of work, whoever sweeps and however many at once;
// what happened begins one however often it is told; what has become so begins one until it is so anew -- and who is off,
// paused, asleep or at their limit begins nothing. Time is given (testing/today-kit.ts): the company's Monday morning in
// January 2038, in Ho Chi Minh City.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { AutonomyOccurrenceView, EventSourceWithSecret, ResponsibilityDocument, ResponsibilityView } from "@orbit-web/contracts";
import { OccurrencesRepository } from "../../src/contexts/autonomy/infrastructure/occurrences.repository.js";
import { AutonomyOffice, report, timed } from "../../src/testing/autonomy-office.js";
import { document, finding } from "../../src/testing/autonomy-rows.js";
import { eventually, type Harness } from "../../src/testing/harness.js";
import { ok } from "../../src/testing/today-kit.js";

// A moment of January 2038 in Ho Chi Minh City: the 4th is a Monday.
const at = (day: number, time: string, month = "01"): string => new Date(`2038-${month}-${String(day).padStart(2, "0")}T${time}:05+07:00`).toISOString();
const utc = (day: number, time: string, month = "01"): string => `2038-${month}-${String(day).padStart(2, "0")}T${time}:00.000Z`;

describe("what employees look after, by the clock", () => {
  const office = new AutonomyOffice();
  let h: Harness;
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);
  const missions = async (): Promise<number> => Number((await sql("SELECT count(*) AS n FROM workforce.missions"))[0]?.n);
  const last = async (id: string): Promise<AutonomyOccurrenceView> => (await office.activity(id))[0] as AutonomyOccurrenceView;
  const over = async (...ids: string[]): Promise<void> => {
    for (const id of ids) {
      for (const m of await office.begun(id)) if ((await office.mission(m)).state === "open") await office.accepts(m);
      await office.acts(id, "retire");
    }
  };
  // An employee's work stays at it until `go`.
  const heldBack = (words: string): (() => void) => {
    let go = (): void => undefined;
    const held = new Promise<void>((resolve) => (go = resolve));
    office.does.set(words, async (t) => {
      await held;
      await office.handsIn(t);
    });
    return () => go();
  };
  const watching = (source: EventSourceWithSecret, more: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    document({ name: "Look into late orders", objective: "No order is late for long.", trigger: { kind: "event", events: ["webhook.received"] }, sources: [{ kind: "event_source", sourceId: source.source.id, repositories: [] }], workTypes: ["webhook"], work: { instructions: "Find out why it is late.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, ...more });

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.appointed("Chi");
    for (const name of ["Tam", "Vy", "Binh"]) await office.autonomous(name);
  });
  after(() => office.shut());

  test("every working day at nine: one piece of work each day, at its time and not before, and none at the weekend", async () => {
    const r = await office.looksAfter("Tam", report());
    // (Ten to eight: Tam's day begins at eight, and the report is for nine.)
    await office.sweep();
    assert.deepEqual([(await office.view(r.id)).nextLookAt, await office.stands(r.id)], [utc(4, "01:00"), []]);
    await office.sweptAt(at(4, "08:00"));
    assert.equal((await office.view(r.id)).nextLookAt, utc(4, "02:00"));
    await office.sweptAt("2038-01-04T01:59:30Z");
    assert.deepEqual(await office.stands(r.id), []);
    await office.sweptAt(at(4, "09:00"));
    const o = await last(r.id);
    assert.deepEqual([o.state, o.decision, o.reason?.code, o.what, o.title, o.began, o.employeeName], ["LINKED", "CREATE_NEW_WORK", "started", "time", "2038-01-04 09:00", true, "Tam"]);
    const m = await office.mission(o.missionId as string);
    assert.deepEqual([m.title, m.goal, m.origin.kind, m.origin.ref, office.root(m).employeeId], ["Prepare a daily report: 2038-01-04 09:00", "Everybody knows where things stand.\n\nSay what was done and what is open.", "responsibility", r.id, office.who.Tam]);
    assert.deepEqual(await office.request(m.id), { responsibility: "Prepare a daily report", when: "2038-01-04 09:00", found: [] });
    // Looked at again and again, its time came once.
    for (const time of ["09:01", "12:00", "17:59"]) await office.sweptAt(at(4, time));
    assert.deepEqual([await office.stands(r.id), (await office.view(r.id)).nextLookAt], [["LINKED started"], utc(5, "02:00")]);
    await office.accepts(m.id);
    for (const day of [5, 6, 7, 8]) {
      await office.sweptAt(at(day, "09:00"));
      await office.accepts((await last(r.id)).missionId as string);
    }
    assert.equal((await office.view(r.id)).nextLookAt, utc(11, "02:00"), "Monday");
    for (const day of [9, 10]) await office.sweptAt(at(day, "09:00"));
    assert.equal((await office.activity(r.id)).length, 5);
    await office.sweptAt(at(11, "09:00"));
    assert.deepEqual((await office.activity(r.id)).map((x) => x.title), [11, 8, 7, 6, 5, 4].map((d) => `2038-01-${String(d).padStart(2, "0")} 09:00`));
    await over(r.id);
    assert.equal((await office.view(r.id)).nextLookAt, null);
    await office.sweptAt(at(12, "09:00"));
    assert.equal((await office.activity(r.id)).length, 6, "what has ended comes no more");
  });

  test("every half hour: within its hours, and never one on top of the other", async () => {
    office.goTo(at(12, "09:45"));
    const go = heldBack("Count what is open.");
    const r = await office.looksAfter("Binh", report({ name: "Count", trigger: timed({ kind: "every", minutes: 30 }), work: { instructions: "Count what is open.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, limits: { startsPerDay: 50, minutesPerAttempt: 30, openResults: 3 } }));
    await office.sweptAt(at(12, "10:00"));
    assert.deepEqual(await office.stands(r.id), ["LINKED started"]);
    await office.sweptAt(at(12, "10:30"));
    assert.deepEqual(await office.stands(r.id), ["LINKED started", "READY busy"], "its employee is at work on the one before");
    for (const time of ["11:00", "11:30", "12:00"]) await office.sweptAt(at(12, time));
    assert.equal((await office.activity(r.id)).length, 2, "one waits at a time, however long it takes");
    go();
    const [first] = await office.begun(r.id);
    await office.rootWhen(first as string, "AWAITING_ACCEPTANCE");
    await office.sweep();
    assert.deepEqual(await office.stands(r.id), ["LINKED started", "LINKED started"], "and begins as soon as there is room");
    await office.rootWhen((await office.begun(r.id))[1] as string, "AWAITING_ACCEPTANCE");
    await office.sweptAt(at(12, "12:30"));
    assert.equal((await office.activity(r.id)).length, 3);
    await office.sweptAt(at(12, "17:45"));
    assert.equal((await office.view(r.id)).nextLookAt, utc(13, "01:00"), "nobody looks at night");
    await over(r.id);
  });

  test("every Friday at three, on the 24th of a month, and once: each at its own next time", async () => {
    const friday = await office.looksAfter("Vy", report({ name: "Technical debt", trigger: timed({ kind: "weekdays", days: [5], at: "15:00" }) }));
    const monthly = await office.looksAfter("Vy", report({ name: "The month", trigger: timed({ kind: "monthly", day: 24, at: "10:00" }) }));
    const once = await office.looksAfter("Vy", report({ name: "Once", trigger: timed({ kind: "once", on: "2038-01-14", at: "10:00" }) }));
    await office.sweptAt(at(13, "08:10"));
    // (The 24th of January is a Sunday: on Monday, when Vy works again.)
    assert.deepEqual([(await office.view(friday.id)).nextLookAt, (await office.view(monthly.id)).nextLookAt, (await office.view(once.id)).nextLookAt], [utc(15, "08:00"), utc(25, "01:00"), utc(14, "03:00")]);
    await office.sweptAt(at(14, "10:00"));
    assert.deepEqual([await office.stands(friday.id), await office.stands(monthly.id), await office.stands(once.id)], [[], [], ["LINKED started"]]);
    assert.equal((await office.view(once.id)).nextLookAt, null);
    await office.accepts((await last(once.id)).missionId as string);
    await office.sweptAt(at(15, "15:00"));
    assert.deepEqual([await office.stands(friday.id), (await office.view(friday.id)).nextLookAt], [["LINKED started"], utc(22, "08:00")]);
    await over(friday.id, monthly.id, once.id);
  });

  test("its hours, its weekends and its quiet hours are its own: what comes then waits, and is not lost", async () => {
    await office.sets("Vy", { quietHours: { from: "12:00", until: "13:00" } });
    const shop = await office.hook("Shop");
    const noon = await office.looksAfter("Vy", report({ name: "At noon", trigger: timed({ kind: "daily", at: "12:15" }) }));
    const late = await office.looksAfter("Vy", watching(shop));
    await office.sweptAt(at(15, "18:30"));
    assert.equal((await office.view(late.id)).standing.code, "employee_resting");
    // Friday evening and Saturday: two things happen, and nobody looks.
    await office.sends(shop, "n-1", { order: "A-1" });
    await office.sweptAt(at(16, "11:00"));
    await office.sends(shop, "n-2", { order: "A-2" });
    for (let i = 0; i < 3; i += 1) await office.sweep();
    assert.deepEqual([await office.stands(late.id), (await office.view(late.id)).nextLookAt], [[], utc(18, "01:00")]);
    await office.sweptAt(at(18, "08:00"));
    await office.sweep();
    assert.deepEqual((await office.stands(late.id)).sort(), ["LINKED started", "READY busy"], "both are found on Monday, and one begins");
    await office.accepts((await office.begun(late.id))[0] as string);
    await office.sweptAt(at(18, "12:20"));
    assert.deepEqual([await office.stands(noon.id), (await office.view(noon.id)).nextLookAt], [[], utc(18, "06:00")], "after its quiet hour");
    await office.sweptAt(at(18, "12:40"));
    assert.equal((await office.activity(late.id)).filter((o) => o.state === "LINKED").length, 1, "nothing begins in it");
    await office.sweptAt(at(18, "13:00"));
    await office.quiet(...(await office.begun(late.id)), ...(await office.begun(noon.id)));
    await office.sweep();
    assert.deepEqual([await office.stands(noon.id), (await office.stands(late.id)).every((x) => x === "LINKED started")], [["LINKED started"], true]);
    await over(noon.id, late.id);
    await office.sets("Vy", { quietHours: null });
  });

  test("its time zone changes: so do its times, at once -- and a day's work is done once that day", async () => {
    office.goTo(at(19, "08:30"));
    const r = await office.looksAfter("Tam", report({ name: "Zones" }));
    await office.sweptAt(at(19, "09:00"));
    assert.deepEqual([await office.stands(r.id), (await office.view(r.id)).nextLookAt], [["LINKED started"], utc(20, "02:00")]);
    await office.accepts((await last(r.id)).missionId as string);
    await office.sets("Tam", { timezone: "Europe/Paris" });
    await office.sweep();
    // Nine in Paris that same day is yet to come -- and its report of that day is there already. (Its day begins at eight.)
    assert.equal((await office.view(r.id)).nextLookAt, utc(19, "07:00"));
    await office.sweptAt("2038-01-19T08:00:05Z");
    assert.deepEqual([await office.stands(r.id), (await office.view(r.id)).nextLookAt], [["LINKED started"], utc(20, "08:00")]);
    await office.sweptAt("2038-01-20T08:00:05Z");
    assert.deepEqual((await office.activity(r.id)).map((o) => o.title), ["2038-01-20 09:00", "2038-01-19 09:00"]);
    await over(r.id);
    await office.sets("Tam", { timezone: "Asia/Ho_Chi_Minh" });
  });

  test("somebody nobody was there for: skipped, made up for once, or a few of them -- as each says, and never more", async () => {
    office.goTo(at(20, "17:55"));
    const limits = { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 };
    const skips = await office.looksAfter("Tam", report({ name: "Skips", trigger: timed({ kind: "daily", at: "09:00" }, { missed: "skip" }), limits }));
    const makesUp = await office.looksAfter("Vy", report({ name: "Makes up", limits }));
    const few = await office.looksAfter("Binh", report({ name: "A few", trigger: timed({ kind: "daily", at: "09:00" }, { missed: "catch_up", catchUp: 3 }), limits }));
    const often = await office.looksAfter("Lan", report({ name: "Often", trigger: timed({ kind: "every", minutes: 5 }), limits }));
    await office.autonomous("Lan");
    await office.sweptAt(at(20, "18:30"));
    const made = await missions();
    // Nobody was there from Wednesday evening to the Thursday of the week after, at eleven.
    await office.sweptAt(at(28, "11:00"));
    for (let i = 0; i < 4; i += 1) {
      await office.quiet(...(await office.begun(few.id)));
      await office.sweep();
    }
    assert.deepEqual(await office.stands(skips.id), ["NO_ACTION missed"]);
    assert.match((await last(skips.id)).title, /^6 times passed: 2038-01-21 09:00 to 2038-01-28 09:00$/);
    assert.deepEqual((await office.stands(makesUp.id)).sort(), ["LINKED started", "NO_ACTION missed"]);
    assert.deepEqual((await office.activity(few.id)).filter((o) => o.state === "LINKED").map((o) => o.title).sort(), ["2038-01-26 09:00", "2038-01-27 09:00", "2038-01-28 09:00"]);
    assert.deepEqual((await office.stands(often.id)).sort(), ["LINKED started", "NO_ACTION missed"], "a week of every five minutes is one piece of work");
    assert.equal(await missions(), made + 5, "and that is all anybody begins after a week away");
    await over(skips.id, makesUp.id, few.id, often.id);
    await office.switches("Lan", "disable");
  });

  test("two servers that look at the same moment begin one of everything", async () => {
    const other = await office.beside();
    office.goTo(at(29, "13:30"));
    try {
      const names = ["Tam", "Vy", "Binh"];
      const given: ResponsibilityView[] = [];
      for (const name of names) for (const n of [1, 2]) given.push(await office.looksAfter(name, report({ name: `${name} ${n}`, trigger: timed({ kind: "daily", at: "14:00" }) })));
      office.goTo(at(29, "14:00"));
      await Promise.all([office.sweep(h, other), office.sweep(other, h), office.sweep(h)]);
      const found = (await Promise.all(given.map((r) => office.activity(r.id)))).flat();
      assert.deepEqual([found.length, new Set(found.map((o) => o.responsibilityId)).size], [6, 6], "each time is found once");
      assert.equal(found.filter((o) => o.state === "LINKED").length, 3, "and each of them is at one piece of work");
      for (let i = 0; i < 4; i += 1) {
        await office.quiet(...(await Promise.all(given.map((r) => office.begun(r.id)))).flat());
        await office.sweep(h, other);
      }
      const begun = (await Promise.all(given.map((r) => office.begun(r.id)))).flat();
      assert.deepEqual([begun.length, new Set(begun).size], [6, 6]);
      const made = await sql("SELECT external_ref, count(*) AS n FROM workforce.missions WHERE origin_kind = 'responsibility' GROUP BY external_ref HAVING count(*) > 1");
      assert.deepEqual(made, [], "no mission of anything twice");
      await over(...given.map((r) => r.id));
    } finally {
      await other.close(true);
    }
  });

  test("it goes on with nobody signed in and no page open, and what came of it is there afterwards", async () => {
    office.goTo(at(1, "09:30", "02"));
    const r = await office.looksAfter("Tam", report({ name: "Nobody looks", trigger: timed({ kind: "daily", at: "10:00" }) }));
    ok(await office.b.send("POST", "/api/auth/logout"));
    assert.equal((await office.b.get(`/api/responsibilities/${r.id}`)).status, 401);
    await office.sweptAt(at(1, "10:00", "02"));
    const [row] = await eventually(
      () => sql("SELECT a.state, o.mission_id FROM autonomy.occurrences o JOIN workforce.assignments a ON a.mission_id = o.mission_id WHERE o.responsibility_id = $1", [r.id]),
      (rows) => rows[0]?.state === "AWAITING_ACCEPTANCE", 30_000,
    );
    await office.signsIn(office.an);
    assert.equal((await last(r.id)).missionId, row?.mission_id);
    await over(r.id);
  });

  test("started again, it goes on where it was: what waits for its time, what happened meanwhile, and what somebody had in hand", async () => {
    office.goTo(at(2, "08:20", "02"));
    const shop = await office.hook("Before a stop");
    const daily = await office.looksAfter("Tam", report({ name: "After a stop" }));
    const late = await office.looksAfter("Vy", watching(shop));
    await office.sweptAt(at(2, "08:30", "02"));
    await office.sends(shop, "s-1", { order: "B-1" });
    await office.sweep();
    await office.accepts((await last(late.id)).missionId as string);
    await office.sends(shop, "s-2", { order: "B-2" });
    await office.delivered();
    // A server had this one in hand and never came back.
    const asleep = await office.looksAfter("Binh", report({ name: "In hand" }));
    await sql("UPDATE autonomy.responsibilities SET look_token = $2, look_until = $3, next_look_at = $3::timestamptz - interval '5 minutes' WHERE id = $1", [asleep.id, randomUUID(), at(2, "09:02", "02")]);
    h = await office.again();
    await office.sweptAt(at(2, "09:00", "02"));
    assert.deepEqual([await office.stands(daily.id), (await office.stands(late.id)).sort()], [["LINKED started"], ["LINKED started", "LINKED started"]]);
    assert.deepEqual(await office.stands(asleep.id), [], "its time is not up");
    await office.sweptAt(at(2, "09:02", "02"));
    assert.deepEqual(await office.stands(asleep.id), ["LINKED started"]);

    // The same of something found: nobody else touches it until whoever had it is too late, and it begins once.
    await office.accepts((await last(late.id)).missionId as string);
    await office.sweptAt(at(3, "08:30", "02"));
    const occurrences = h.app.get(OccurrencesRepository);
    const [orbitId, now] = [office.an.b.accountId as string, office.now().toISOString()];
    const found = await occurrences.found(orbitId, { responsibilityId: late.id, employeeId: office.who.Vy as string, revision: late.revision }, finding(3, { subject: "event:by-hand", what: "webhook.received", workType: "webhook", source: `event_source:${shop.source.id}` }), now);
    assert.ok(found !== null);
    assert.ok((await occurrences.take(orbitId, found.id, "EVALUATING", randomUUID(), now, at(3, "08:45", "02"))) !== null);
    await office.sweep();
    assert.equal((await last(late.id)).state, "EVALUATING");
    await office.sweptAt(at(3, "08:45", "02"));
    assert.equal((await last(late.id)).state, "LINKED");
    await over(daily.id, late.id, asleep.id);
  });

  test("over a change of the clocks each day has its time, and has it once", async () => {
    await office.sets("Vy", { timezone: "Europe/Paris", workingDays: [1, 2, 3, 4, 5, 6, 7], workingHours: null });
    office.goTo("2038-03-27T12:00:00Z");
    const r = await office.looksAfter("Vy", report({ name: "At night", trigger: timed({ kind: "daily", at: "02:30" }) }));
    const stands = async (): Promise<unknown[]> => [(await office.activity(r.id)).map((o) => `${o.title} ${o.state}`), (await office.view(r.id)).nextLookAt];
    // On the 28th of March two o'clock is three: there is no half past two, and its time comes as the clocks are put on.
    await office.sweptAt("2038-03-28T00:45:00Z");
    assert.deepEqual(await stands(), [[], "2038-03-28T01:00:00.000Z"]);
    await office.sweptAt("2038-03-28T01:00:05Z");
    assert.deepEqual(await stands(), [["2038-03-28 03:00 LINKED"], "2038-03-29T00:30:00.000Z"]);
    await office.accepts((await last(r.id)).missionId as string);
    await office.acts(r.id, "disable");
    // On the 31st of October there are two of them, an hour apart: the first is its time.
    office.goTo("2038-10-30T12:00:00Z");
    await office.enabled(r.id);
    await office.sweptAt("2038-10-31T00:30:05Z");
    assert.deepEqual(await stands(), [["2038-10-31 02:30 LINKED", "2038-03-28 03:00 LINKED"], "2038-11-01T01:30:00.000Z"]);
    await office.accepts((await last(r.id)).missionId as string);
    await office.sweptAt("2038-10-31T01:30:05Z");
    assert.equal((await office.activity(r.id)).length, 2);
    await over(r.id);
  });
});
