import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_TODAY_PLAN, type ChangeTodayPlan } from "@orbit-web/contracts";
import { DomainError } from "../../shared/domain.js";
import { ofItem, type Entry, type FoundItem } from "./entry.js";
import { agendaOf, changedPlan, isPutOff, planAt, planned, putOffUntil, type KeptPlan } from "./plan.js";

const HCM = "Asia/Ho_Chi_Minh";
// Friday 1 January 2027, 09:00 in Ho Chi Minh City.
const NOW = Date.parse("2027-01-01T02:00:00Z");
const WEEK = { timezone: HCM, workDays: [1, 2, 3, 4, 5], daysOff: ["2027-01-04"], briefingAt: "08:00" };
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const iso = (at: number): string => new Date(at).toISOString();
const MINUTE = 60_000;

const NONE: KeptPlan = { round: 1, position: null, slot: null, snoozedUntil: null, waitingOn: null, version: 0 };
const kept = (o: Partial<KeptPlan>): KeptPlan => ({ ...NONE, version: 1, ...o });
const change = (c: ChangeTodayPlan, before?: KeptPlan, last = 0, p = WEEK, now = NOW): KeptPlan => changedPlan(before, 1, c, p, now, last);
const refusal = (c: ChangeTodayPlan, p = WEEK, now = NOW): string => {
  try {
    change(c, undefined, 0, p, now);
  } catch (err) {
    if (err instanceof DomainError) return err.code;
    throw err;
  }
  return "";
};
const found = (n: number, round = 1): FoundItem => ({
  id: id(n), provider: "github", kind: "issue", label: `#${n}`, title: `Item ${n}`, url: "https://github.com/acme/app/issues/1", place: "acme/app", itemType: null, providerState: "open", draft: false, author: null, assignee: null, dueAt: null, dueFrom: null,
  unsure: false, checkedAt: iso(NOW), firstSeenAt: iso(NOW), watchedSince: iso(NOW), talk: null, sources: [], mission: null, prepared: null, round: { number: round, reason: "assigned", startedAt: iso(NOW), basis: "provider", ended: null },
});
const entry = (n: number, k?: KeptPlan, now = NOW): Entry => planned([ofItem(found(n), HCM)], new Map(k === undefined ? [] : [[`item:${id(n)}`, k]]), now)[0] as Entry;

test("only what is named changes, and each change counts", () => {
  const pinned = change({ pinned: true }, undefined, 4);
  assert.deepEqual(pinned, { ...NONE, position: 5, version: 1 }, "after the last pinned");
  const waits = change({ waitingOn: "Cara" }, pinned, 9);
  assert.deepEqual(waits, { ...NONE, position: 5, waitingOn: { who: "Cara", since: iso(NOW) }, version: 2 });
  assert.equal(change({ pinned: true }, waits, 9).position, 5, "pinned already: it keeps its place");
  assert.deepEqual(change({ waitingOn: "Cara" }, waits, 0, WEEK, NOW + MINUTE).waitingOn, waits.waitingOn, "for the same one it goes on");
  assert.deepEqual(change({ waitingOn: "Binh" }, waits, 0, WEEK, NOW + MINUTE).waitingOn, { who: "Binh", since: iso(NOW + MINUTE) });
  assert.deepEqual(change({ pinned: false, waitingOn: null }, waits), { ...NONE, version: 3 });
});

test("what was planned for another round is not planned any more, and its count goes on", () => {
  const before = kept({ round: 1, position: 2, snoozedUntil: iso(NOW + MINUTE), version: 6 });
  assert.deepEqual(changedPlan(before, 2, { waitingOn: "Cara" }, WEEK, NOW, 2), { round: 2, position: null, slot: null, snoozedUntil: null, waitingOn: { who: "Cara", since: iso(NOW) }, version: 7 });
  const [again] = planned([ofItem(found(1, 2), HCM)], new Map([[`item:${id(1)}`, before]]), NOW);
  assert.deepEqual([again?.view.plan, again?.planned], [{ ...NO_TODAY_PLAN, version: 6 }, null]);
});

test("put off: for some minutes, until a time of a day, or until the next working day begins", () => {
  assert.equal(change({ snooze: { minutes: 90 } }).snoozedUntil, "2027-01-01T03:30:00.000Z");
  assert.equal(change({ snooze: { day: "2027-01-01", time: "13:30" } }).snoozedUntil, "2027-01-01T06:30:00.000Z");
  // Friday: the weekend is not one, and Monday the 4th is off.
  assert.equal(change({ snooze: { next: "work_day" } }).snoozedUntil, "2027-01-05T01:00:00.000Z");
  // Before today's hour, the next working day is still not today.
  assert.equal(change({ snooze: { next: "work_day" } }, undefined, 0, WEEK, Date.parse("2027-01-04T22:00:00Z")).snoozedUntil, "2027-01-06T01:00:00.000Z");
  assert.equal(change({ snooze: null }, kept({ snoozedUntil: iso(NOW + MINUTE) })).snoozedUntil, null);
});

test("a time set aside is of one day, in the person's own hours", () => {
  assert.deepEqual(change({ slot: { day: "2027-01-01", from: "14:00", until: "15:30" } }).slot, { start: "2027-01-01T07:00:00.000Z", end: "2027-01-01T08:30:00.000Z" });
  assert.equal(change({ slot: { day: "2027-01-01", from: "08:30", until: "09:30" } }).slot?.start, "2027-01-01T01:30:00.000Z", "one that has begun is not over");
});

test("a time that is over, too far, or that the clock skips is refused", () => {
  assert.equal(refusal({ snooze: { day: "2027-01-01", time: "09:00" } }), "time_is_over");
  assert.equal(refusal({ slot: { day: "2027-01-01", from: "07:00", until: "09:00" } }), "time_is_over");
  assert.equal(refusal({ snooze: { day: "2028-06-01", time: "09:00" } }), "time_too_far");
  // New York moves its clock from 02:00 to 03:00 on 14 March 2027.
  const newYork = { ...WEEK, timezone: "America/New_York" };
  assert.equal(refusal({ slot: { day: "2027-03-14", from: "02:00", until: "02:30" } }, newYork), "no_such_time");
  assert.equal(refusal({ snooze: { next: "work_day" } }, { ...WEEK, workDays: [1], daysOff: Array.from({ length: 53 }, (_, i) => iso(Date.parse("2027-01-04T00:00:00Z") + i * 7 * 86_400_000).slice(0, 10)) }), "no_work_day");
});

test("a plan holds until its time is over; what waits for somebody waits on, unless its own time came", () => {
  const until = kept({ snoozedUntil: iso(NOW + MINUTE), slot: { start: iso(NOW - MINUTE), end: iso(NOW + MINUTE) } });
  assert.deepEqual([planAt(until, NOW).snoozedUntil, planAt(until, NOW).slot], [until.snoozedUntil, until.slot]);
  assert.deepEqual([planAt(until, NOW + MINUTE).snoozedUntil, planAt(until, NOW + MINUTE).slot], [null, null]);
  const waits = { who: "Cara", since: iso(NOW) };
  assert.equal(isPutOff(entry(1)), false);
  assert.equal(isPutOff(entry(1, kept({ position: 1, slot: until.slot }))), false, "pinned or planned is not put off");
  assert.equal(isPutOff(entry(1, kept({ waitingOn: waits }))), true);
  assert.equal(isPutOff(entry(1, kept({ waitingOn: waits, snoozedUntil: iso(NOW + MINUTE) }))), true);
  assert.equal(isPutOff(entry(1, kept({ waitingOn: waits, snoozedUntil: iso(NOW) }))), false, "the time to ask again has come");

  // The same for whoever has the plan alone.
  for (const k of [kept({ position: 1, slot: until.slot }), kept({ waitingOn: waits }), kept({ waitingOn: waits, snoozedUntil: iso(NOW + MINUTE) }), kept({ waitingOn: waits, snoozedUntil: iso(NOW) }), until, kept({ snoozedUntil: iso(NOW) })]) assert.equal(putOffUntil(k, k.round, NOW) !== null, isPutOff(entry(1, k)), JSON.stringify(k));
  assert.deepEqual([putOffUntil(until, until.round, NOW), putOffUntil(kept({ waitingOn: waits }), until.round, NOW)], [{ until: until.snoozedUntil, waits: false }, { until: null, waits: true }]);
  assert.deepEqual([putOffUntil(until, until.round + 1, NOW), putOffUntil(undefined, 1, NOW)], [null, null], "what it was before it ended and came back is over");
});

test("the times set aside, the next first, each with those it runs into", () => {
  const at = (n: number, from: number, until: number): Entry => entry(n, kept({ slot: { start: iso(NOW + from * MINUTE), end: iso(NOW + until * MINUTE) } }));
  const agenda = agendaOf([at(1, 60, 120), at(2, 0, 60), at(3, 90, 100), at(4, 120, 130), at(5, -60, 0), entry(6)]);
  assert.deepEqual(agenda.map((a) => [a.label, a.overlaps.map((k) => k.slice(-1))]), [["#2", []], ["#1", ["3"]], ["#3", ["1"]], ["#4", []]], "one that ends as the next begins runs into nothing; what is over is not there");
});
