// HOW MUCH AN EMPLOYEE BEGAN BY ITSELF, AND WHAT OF IT GOES ON (0.9.1, ADR 0069), on PostgreSQL: every number is read from
// the work itself -- a day is the employee's own, an attempt counts for as long as it ran on that day, whoever of the mission
// made it, and what another account or a person began is nobody's here.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { AssignmentState } from "@orbit-web/contracts";
import type { Found } from "../../src/contexts/autonomy/domain/occurrence.js";
import { dayBegan } from "../../src/contexts/autonomy/domain/working-time.js";
import { pageOf } from "../../src/contexts/shared/application/paging.js";
import { AutonomyReader, type EmployeeFacts } from "../../src/contexts/autonomy/infrastructure/autonomy.reader.js";
import { at, AutonomyRows, finding, NOW } from "../../src/testing/autonomy-rows.js";

const HANOI = "Asia/Ho_Chi_Minh";
const of = (zone: string, minutes: number): string => new Date(dayBegan(zone, Date.parse(at(minutes)))).toISOString();

describe("an employee's own work, counted", () => {
  const rows = new AutonomyRows();
  const { account, employee, mission, assignment, run, toolless, responsibility, yes, found, began } = rows;
  let reader: AutonomyReader;
  const facts = async (a: string, id: string, minutes = 0, zone = HANOI): Promise<EmployeeFacts> => {
    const f = (await reader.of(a, [{ id, dayBegan: of(zone, minutes) }], at(minutes))).get(id);
    assert.ok(f !== undefined);
    return f;
  };

  before(async () => {
    await rows.open();
    reader = new AutonomyReader(rows.db);
  });
  after(() => rows.shut());

  test("nobody asked for is nothing asked, and who began nothing has nothing", async () => {
    const a = await account();
    const david = await employee(a);
    assert.equal((await reader.of(a, [], NOW)).size, 0);
    assert.deepEqual(await facts(a, david), {
      use: { startedLastHour: 0, startedToday: 0, minutesToday: 0, atWork: 0, resultsWaiting: 0 },
      responsibilities: { draft: 0, disabled: 0, enabled: 0, paused: 0, retired: 0 }, approvalsWaiting: 0, occurrencesWaiting: 0, blocked: 0, nextLookAt: null,
    });
  });

  test("what it began in the last hour, on its own day, what of it goes on and what waits to be accepted", async () => {
    const a = await account();
    const [david, mai] = [await employee(a), await employee(a, "Mai")];
    const r = await responsibility(a, david, { state: "enabled", nextLookAt: at(5) });
    const grant = await yes(a, r);
    // Yesterday in Hanoi, though today in Greenwich; an hour ago to the minute; half an hour ago.
    const begun = [[1, -9 * 60 - 1, "COMPLETED"], [2, -60, "AWAITING_ACCEPTANCE"], [3, -30, "QUEUED"], [4, -20, "RUNNING"], [5, -10, "CANCELLED"]] as const;
    for (const [n, minutes, state] of begun) {
      const m = await mission(a);
      await assignment(a, m, david, state, { letGo: state === "AWAITING_ACCEPTANCE" });
      await began(a, r, grant, finding(n), minutes, m);
    }
    // What somebody gave them, and what was only joined, is not what they began.
    const given = await mission(a);
    await assignment(a, given, mai, "RUNNING");
    assert.deepEqual((await facts(a, david)).use, { startedLastHour: 3, startedToday: 4, minutesToday: 0, atWork: 2, resultsWaiting: 1 });
    assert.deepEqual((await facts(a, david, 0, "UTC")).use, { startedLastHour: 3, startedToday: 4, minutesToday: 0, atWork: 2, resultsWaiting: 1 });
    assert.deepEqual((await facts(a, david, 31)).use, { startedLastHour: 2, startedToday: 4, minutesToday: 0, atWork: 2, resultsWaiting: 1 }, "the hour moves on");
    assert.deepEqual((await facts(a, david, 15 * 60)).use, { startedLastHour: 0, startedToday: 0, minutesToday: 0, atWork: 2, resultsWaiting: 1 }, "and so does the day, at midnight in Hanoi");
    assert.deepEqual((await facts(a, mai)).use.startedToday, 0);
    const { responsibilities, nextLookAt } = await facts(a, david);
    assert.deepEqual([responsibilities.enabled, responsibilities.draft, nextLookAt], [1, 0, at(5)]);
  });

  test("how long that ran today: every attempt of the mission, whoever made it, and none of it twice", async () => {
    const a = await account();
    const [david, mai, tam] = [await employee(a), await employee(a, "Mai"), await employee(a, "Tam")];
    const r = await responsibility(a, david);
    const grant = await yes(a, r);
    const m = await mission(a);
    const root = await assignment(a, m, david, "WAITING_FOR_SUBORDINATES");
    const part = await assignment(a, m, mai, "RUNNING", { parentId: root });
    await began(a, r, grant, finding(1), -120, m);
    await run(a, root, david, 1, -120, -100);
    await run(a, root, david, 2, -40, -30);
    // A part of it somebody else does: it is this employee's own work all the same.
    await run(a, part, mai, 1, -25, null);
    // Work a person gave, beside it.
    const other = await mission(a);
    const by = await assignment(a, other, tam, "RUNNING");
    await run(a, by, tam, 1, -200, null);
    assert.equal((await facts(a, david)).use.minutesToday, 20 + 10 + 25);
    assert.equal((await facts(a, david, 10)).use.minutesToday, 20 + 10 + 35, "what runs goes on counting");
    assert.equal((await facts(a, mai)).use.minutesToday, 0, "who helps began none of it");

    // One that ran over midnight counts from midnight, and one of yesterday does not.
    const night = await mission(a, { state: "completed", at: at(-9 * 60 + 30) });
    const late = await assignment(a, night, david, "COMPLETED");
    await began(a, r, grant, finding(2), -9 * 60 - 50, night);
    await run(a, late, david, 1, -9 * 60 - 50, -9 * 60 + 30);
    const before = await mission(a, { state: "completed", at: at(-12 * 60) });
    const done = await assignment(a, before, david, "COMPLETED");
    await began(a, r, grant, finding(3), -13 * 60, before);
    await run(a, done, david, 1, -13 * 60, -12 * 60);
    assert.equal((await facts(a, david)).use.minutesToday, 55 + 30);
  });

  test("and how long its AI was asked what things are: what it is asked for otherwise is none of it", async () => {
    const a = await account();
    const [david, mai] = [await employee(a), await employee(a, "Mai")];
    await toolless(a, david, "triage", -30, -28);
    await toolless(a, david, "triage", -9 * 60 - 1, -9 * 60 + 1);
    await toolless(a, david, "triage", -20 * 60, -20 * 60 + 3);
    await toolless(a, david, "triage", -5, null);
    await toolless(a, david, "triage", null, null);
    await toolless(a, david, "answer", -60, -40);
    await toolless(a, david, "day_plan", -90, -80);
    assert.deepEqual([(await facts(a, david)).use.minutesToday, (await facts(a, mai)).use.minutesToday], [2 + 1 + 5, 0]);
    // Beside what it began by itself.
    const r = await responsibility(a, david);
    const m = await mission(a);
    await began(a, r, await yes(a, r), finding(1), -20, m);
    await run(a, await assignment(a, m, david, "RUNNING"), david, 1, -20, -10);
    assert.equal((await facts(a, david)).use.minutesToday, 8 + 10);
  });

  test("what waits: for a yes, for its turn, and for somebody to put something right", async () => {
    const a = await account();
    const [b, david] = [await account(), await employee(a)];
    const r = await responsibility(a, david, { state: "enabled", nextLookAt: at(30) });
    const other = await responsibility(a, david, { state: "paused", pause: { since: NOW, until: null, reason: "" }, nextLookAt: at(10) });
    for (const n of [1, 2, 3]) await found(a, r, finding(n));
    const o = await rows.occurrences.take(a, (await found(a, other, finding(4))).id, "EVALUATING", a, at(0), at(1));
    assert.ok(o !== null);
    await rows.occurrences.step(a, o, "BLOCKED", "sweep", { failure: "AUTHORIZATION", reason: { code: "access_lost", words: "It may read this no more." }, dueAt: at(60) }, at(0));
    const gone = await rows.occurrences.take(a, (await found(a, r, finding(5))).id, "EVALUATING", a, at(0), at(1));
    assert.ok(gone !== null);
    await rows.occurrences.step(a, gone, "NO_ACTION", "sweep", { decision: "NO_ACTION", reason: { code: "not_matching", words: "It is none of these." } }, at(0));
    const f = await facts(a, david);
    assert.deepEqual([f.occurrencesWaiting, f.blocked, f.approvalsWaiting, f.nextLookAt], [3, 1, 0, at(10)]);
    assert.deepEqual([f.responsibilities.enabled, f.responsibilities.paused], [1, 1]);
    assert.equal((await reader.of(b, [{ id: david, dayBegan: of(HANOI, 0) }], NOW)).get(david)?.occurrencesWaiting, 0, "another account asks about nobody");
  });

  test("each responsibility for itself: what it began ever, today, what of it goes on and waits, and what it last came to", async () => {
    const a = await account();
    const [b, david] = [await account(), await employee(a)];
    const [r, quiet] = [await responsibility(a, david), await responsibility(a, david)];
    const grant = await yes(a, r);
    const states: [number, number, AssignmentState][] = [[1, -2_000, "COMPLETED"], [2, -30, "RUNNING"], [3, -20, "AWAITING_ACCEPTANCE"], [4, -10, "CANCELLED"]];
    for (const [n, minutes, state] of states) {
      const m = await mission(a);
      await assignment(a, m, david, state, { apart: true });
      await began(a, r, grant, finding(n), minutes, m);
    }
    await found(a, r, finding(5), -1);
    const all = await reader.ofResponsibilities(a, [r, quiet].map(({ id }) => ({ id, dayBegan: of(HANOI, 0) })));
    assert.deepEqual(all.get(r.id)?.use, { started: 4, startedToday: 3, atWork: 1, resultsWaiting: 1 });
    assert.deepEqual([all.get(r.id)?.last?.at, all.get(r.id)?.last?.code], [at(-10), "started"], "what was only found has come to nothing yet");
    assert.deepEqual(all.get(quiet.id), { use: { started: 0, startedToday: 0, atWork: 0, resultsWaiting: 0 }, last: null });
    assert.deepEqual((await reader.ofResponsibilities(b, [{ id: r.id, dayBegan: of(HANOI, 0) }])).get(r.id)?.use.started, 0);
    assert.equal((await reader.ofResponsibilities(a, [])).size, 0);
  });

  test("a run a person asked for is under way until it is done, and what it found by itself is none of theirs", async () => {
    const a = await account();
    const david = await employee(a);
    const r = await responsibility(a, david);
    const grant = await yes(a, r, { once: true });
    const byHand = (n: number): Found => finding(n, { subject: `run:${n}`, what: "manual", source: "person", workType: null });
    await found(a, r, finding(1));
    assert.equal(await reader.byHand(a, r.id), null);
    const m = await mission(a);
    const work = await assignment(a, m, david, "RUNNING", { apart: true });
    const o = await began(a, r, grant, byHand(2), -5, m);
    assert.deepEqual(await reader.byHand(a, r.id), { id: o.id, missionId: m });
    await rows.db.query("UPDATE workforce.assignments SET state = 'AWAITING_ACCEPTANCE' WHERE id = $1", [work]);
    assert.equal(await reader.byHand(a, r.id), null, "what waits for its owner holds nobody up");
    const waits = await found(a, r, byHand(3));
    assert.deepEqual(await reader.byHand(a, r.id), { id: waits.id, missionId: null });
    assert.equal(await reader.byHand(await account(), r.id), null);
    assert.deepEqual([(await reader.occurrence(a, o.id))?.missionId, await reader.occurrence(await account(), o.id)], [m, null]);
  });

  test("what was found, newest first, a page at a time, each once -- narrowed to a state, to what is open, to one of them", async () => {
    const a = await account();
    const [david, mai] = [await employee(a), await employee(a, "Mai")];
    const [r, other] = [await responsibility(a, david), await responsibility(a, david)];
    const theirs = await responsibility(a, mai);
    // Several in one minute: the page's edge falls among them.
    for (let n = 1; n <= 7; n += 1) await found(a, r, finding(n), Math.ceil(n / 3));
    await found(a, other, finding(1), 1);
    await found(a, theirs, finding(1), 9);
    const all: string[] = [];
    for (let cursor: string | null = null, pages = 1; pages < 10; pages += 1) {
      const got: Awaited<ReturnType<AutonomyReader["occurrences"]>> = await reader.occurrences(a, { employeeId: david }, pageOf({ cursor, limit: 3 }));
      all.push(...got.items.map((i) => `${i.foundAt} ${i.responsibilityId === r.id ? "r" : "o"} ${i.title}`));
      cursor = got.nextCursor;
      if (cursor === null) break;
      assert.equal(got.items.length, 3);
    }
    assert.equal(all.length, 8);
    assert.equal(new Set(all).size, 8);
    assert.deepEqual(all.map((x) => x.split(" ")[0]), [...all.map((x) => x.split(" ")[0] as string)].sort().reverse());
    const first = (await reader.occurrences(a, { employeeId: mai }, { cursor: null, limit: 10 })).items;
    assert.deepEqual(first.map((i) => [i.employeeName, i.responsibilityName, i.state, i.began, i.reason, i.notBefore, i.foundAt]), [["Mai", "Look into new bugs", "DISCOVERED", false, null, null, at(9)]]);
    const o = await rows.occurrences.take(a, first[0]?.id as string, "EVALUATING", a, at(9), at(10));
    assert.ok(o !== null);
    await rows.occurrences.step(a, o, "NO_ACTION", "sweep", { decision: "NO_ACTION", reason: { code: "not_matching", words: "It is none of these." } }, at(9));
    const of1 = async (f: Parameters<AutonomyReader["occurrences"]>[1]): Promise<number> => (await reader.occurrences(a, f, { cursor: null, limit: 100 })).items.length;
    assert.deepEqual([await of1({}), await of1({ state: "open" }), await of1({ state: "NO_ACTION" }), await of1({ state: "DISCOVERED" }), await of1({ employeeId: mai, state: "open" }), await of1({ responsibilityId: other.id })], [9, 8, 1, 8, 0, 1]);
    assert.equal((await reader.occurrences(await account(), {}, { cursor: null, limit: 100 })).items.length, 0);
  });
});
