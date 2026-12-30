import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestedPreferences } from "../../today/domain/preferences.js";
import { dayEnds, dayFailureWords, dayOutcomeOf, nextPlan, planDue, suggestedDay, type DayFailure, type PlanRule } from "./day.js";
import { laidOut, slotOf } from "./day-layout.js";

const HCM = "Asia/Ho_Chi_Minh";
const p = suggestedPreferences(HCM);
const at = (iso: string): number => Date.parse(iso);
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
// Every weekday, with the briefing, since long ago.
const rule: PlanRule = { plansDay: true, planDays: [1, 2, 3, 4, 5], planAt: null, plansSince: "2026-12-01T00:00:00.000Z" };
// Monday 28 December 2026, made at 08:00 there.
const monday = { period: "2026-12-28", madeAt: "2026-12-28T01:00:00.000Z" };

test("nothing is given and nothing is planned until the owner says so; a conversation is never suggested", () => {
  const s = suggestedDay(["microsoft_teams", "github"], { ...p, workDays: [1, 2, 6] });
  assert.deepEqual([s.readsToday, s.plansDay, s.receiver, s.planAt], [false, false, null, null]);
  assert.deepEqual([s.providers, s.planDays, s.runsADay], [["github"], [1, 2, 6], 2]);
  assert.deepEqual(suggestedDay([], p).providers, []);
});

test("why none came is said in Orbit's words, with the run's own where it has some", () => {
  assert.equal(dayFailureWords("unusable", "it had no summary."), "What your CEO wrote could not be used as a plan: it had no summary.");
  assert.equal(dayFailureWords("cli_error", null), "The CEO's AI CLI failed.");
  assert.equal(dayFailureWords("stopped", null), "It was stopped before it was ready.");
  assert.equal(dayFailureWords("stopped", "Your day was over before it could be prepared."), "Your day was over before it could be prepared.");
});

test("a run that was cut off by no fault of its own is asked for again by itself, and no other", () => {
  const codes: DayFailure[] = ["ceo_changed", "ceo_unavailable", "runtime_unsupported", "governance", "unschedulable", "tool_refused", "cli_error", "stopped", "server_restart", "connection_disconnected", "time_limit", "lost", "withdrawn", "unusable"];
  const counted = (outcome: string) => codes.filter((c) => dayOutcomeOf(c) === outcome);
  assert.deepEqual(counted("interrupted"), ["ceo_changed", "server_restart", "connection_disconnected", "lost"]);
  assert.deepEqual(counted("cancelled"), ["stopped"]);
});

test("a day ends as the quiet hours begin, else at six, else with the date", () => {
  assert.equal(iso(dayEnds(p, "2026-12-28")), "2026-12-28T12:00:00.000Z", "19:00 there");
  assert.equal(iso(dayEnds({ ...p, quietHours: null }, "2026-12-28")), "2026-12-28T11:00:00.000Z");
  // Quiet from after midnight says nothing about the evening before; quiet that ends before the day begins, neither.
  assert.equal(iso(dayEnds({ ...p, quietHours: { from: "00:30", until: "07:00" } }, "2026-12-28")), "2026-12-28T11:00:00.000Z");
  assert.equal(iso(dayEnds({ ...p, briefingAt: "20:00", quietHours: null }, "2026-12-28")), "2026-12-28T16:55:00.000Z");
  // The day the clocks go forward in New York is an hour shorter, and still ends at 19:00 there.
  assert.equal(iso(dayEnds(suggestedPreferences("America/New_York"), "2027-03-14")), "2027-03-14T23:00:00.000Z");
});

test("a plan follows its day's briefing: on a chosen day, not before its time, never once the day is over", () => {
  assert.equal(iso(planDue(rule, monday, p)), monday.madeAt);
  assert.equal(iso(planDue({ ...rule, planAt: "08:30" }, monday, p)), "2026-12-28T01:30:00.000Z");
  assert.equal(iso(planDue({ ...rule, planAt: "07:00" }, monday, p)), monday.madeAt, "there is nothing to plan from before the briefing");
  assert.equal(planDue({ ...rule, planDays: [2] }, monday, p), null);
  assert.equal(planDue({ ...rule, plansDay: false, plansSince: null }, monday, p), null);
  assert.equal(planDue({ ...rule, planAt: "19:30" }, monday, p), null, "the day is over by then");
  // Turned on after the briefing was made: the first plan is the next day's.
  assert.equal(planDue({ ...rule, plansSince: "2026-12-28T01:00:01.000Z" }, monday, p), null);
  // A briefing made late, after a day the server was away, is followed only while its day lasts.
  assert.equal(planDue(rule, { period: "2026-12-28", madeAt: "2026-12-28T12:00:00.000Z" }, p), null);
});

test("the next plan is today's while it is to come, then the next briefing's on a chosen day", () => {
  const now = at("2026-12-28T01:05:00Z");
  assert.deepEqual(nextPlan({ ...rule, planAt: "09:00" }, p, now, monday, false), { period: "2026-12-28", at: at("2026-12-28T02:00:00Z") });
  assert.deepEqual(nextPlan(rule, p, now, monday, true), { period: "2026-12-29", at: at("2026-12-29T01:00:00Z") });
  assert.deepEqual(nextPlan({ ...rule, planDays: [5] }, p, now, monday, false), { period: "2027-01-01", at: at("2027-01-01T01:00:00Z") });
  assert.deepEqual(nextPlan({ ...rule, planDays: [5], planAt: "08:45" }, { ...p, daysOff: ["2027-01-01"] }, now, monday, false), { period: "2027-01-08", at: at("2027-01-08T01:45:00Z") });
  // Nothing is promised that will not come: no briefing, no chosen day that is a working day, a time after the day's end.
  assert.equal(nextPlan(rule, { ...p, briefingOn: false }, now, null, false), null);
  assert.equal(nextPlan({ ...rule, planDays: [7] }, p, now, monday, false), null);
  assert.equal(nextPlan({ ...rule, planAt: "22:00" }, p, now, monday, false), null);
  assert.equal(nextPlan({ ...rule, plansDay: false, plansSince: null }, p, now, monday, false), null);
});

const local = (minutes: number[], busy: [string, string][], from: string, until: string): (string | null)[] =>
  laidOut(minutes, busy.map(([a, b]) => ({ start: at(`2026-12-28T${a}:00Z`), end: at(`2026-12-28T${b}:00Z`) })), { start: at(`2026-12-28T${from}Z`), end: at(`2026-12-28T${until}:00Z`) }).map((s) => {
    if (s === null) return null;
    const slot = slotOf("UTC", s);
    return `${slot.from}-${slot.until}`;
  });

test("things are laid out one after another in what is free, on multiples of five minutes", () => {
  assert.deepEqual(local([30, 45], [], "08:02:10", "18:00"), ["08:05-08:35", "08:35-09:20"]);
  // What is set aside already is walked around, whatever order it comes in and however it overlaps.
  assert.deepEqual(local([30, 60, 15], [["10:00", "10:20"], ["08:30", "09:00"], ["08:45", "09:32"]], "08:10:00", "18:00"), ["10:20-10:50", "10:50-11:50", "11:50-12:05"]);
  assert.deepEqual(local([15, 60], [["08:30", "09:00"]], "08:10:00", "18:00"), ["08:10-08:25", "09:00-10:00"]);
});

test("what does not fit has no room, and what comes after it may still have some", () => {
  assert.deepEqual(local([60, 20, 30], [], "17:00:00", "17:55"), [null, "17:00-17:20", "17:20-17:50"]);
  assert.deepEqual(local([30], [["17:00", "18:30"]], "16:40:00", "18:00"), [null]);
  assert.deepEqual(local([5], [], "18:00:00", "18:00"), [null]);
});

test("a time is the owner's own, whatever zone it is worked out in", () => {
  assert.deepEqual(slotOf(HCM, { start: at("2026-12-28T06:30:00Z"), end: at("2026-12-28T07:00:00Z") }), { day: "2026-12-28", from: "13:30", until: "14:00" });
});
