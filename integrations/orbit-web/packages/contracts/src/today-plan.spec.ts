import assert from "node:assert/strict";
import { test } from "node:test";
import { checkChangeTodayPlan, checkTodayPins, isTodayKey, TODAY_PLAN_LIMITS } from "./today-plan.js";
import { checkReadTodayReminders } from "./today-reminders.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const errorsOf = (c: { ok: boolean; errors?: string[] }): string[] => (c.ok ? [] : (c.errors as string[]));
const planErrors = (body: unknown): string[] => errorsOf(checkChangeTodayPlan(body));

test("a key names one thing on the list: an item, or something of Orbit's own", () => {
  for (const key of [`item:${A}`, `orbit:decision:${A}`, `orbit:approval:${A}`]) assert.ok(isTodayKey(key), key);
  for (const key of ["", "item:", "item:1", `orbit:${A}`, `orbit:decision:${A}/..`, `today:${A}`, 12, null]) assert.ok(!isTodayKey(key), String(key));
});

test("only what is named changes, and null takes it back", () => {
  for (const change of [
    { pinned: true },
    { pinned: false, slot: null, snooze: null, waitingOn: null },
    { slot: { day: "2027-01-06", from: "13:30", until: "14:00" } },
    { snooze: { minutes: 30 } },
    { snooze: { day: "2027-01-06", time: "13:30" } },
    { snooze: { next: "work_day" } },
  ]) assert.deepEqual(checkChangeTodayPlan(change), { ok: true, value: change });
  assert.deepEqual(checkChangeTodayPlan({ waitingOn: "  Cara  " }), { ok: true, value: { waitingOn: "Cara" } });
});

test("a request that names nothing, or something nobody knows, is refused", () => {
  assert.equal(planErrors({}).length, 1);
  assert.equal(planErrors([]).length, 1);
  assert.deepEqual(planErrors({ pinned: true, dueAt: "2027-01-06" }), ["dueAt is not a field of this request"], "nobody moves a due date here");
  assert.equal(planErrors({ pinned: "yes", waitingOn: " " }).length, 2);
  assert.equal(planErrors({ waitingOn: "x".repeat(TODAY_PLAN_LIMITS.who + 1) }).length, 1);
});

test("a time set aside is on one day, not shorter or longer than one is", () => {
  const slot = (from: string, until: string, day = "2027-01-06"): string[] => planErrors({ slot: { day, from, until } });
  assert.deepEqual([slot("13:30", "13:35"), slot("08:00", "20:00")], [[], []]);
  for (const bad of [slot("13:30", "13:34"), slot("08:00", "20:01"), slot("23:00", "01:00"), slot("13:30", "13:30"), slot("25:00", "26:00"), slot("13:30", "14:00", "2027-02-30"), planErrors({ slot: { from: "13:30", until: "14:00" } })]) assert.equal(bad.length, 1);
});

test("what is put off comes back in minutes, at a time of a day, or with the next working day: one of them", () => {
  for (const snooze of [{ minutes: 0 }, { minutes: 1.5 }, { minutes: 366 * 1440 + 1 }, { day: "2027-01-06" }, { day: "2027-01-06", time: "13:30", minutes: 5 }, { next: "week" }, { until: "2027-01-06T06:30:00Z" }, "tomorrow", 30]) assert.equal(planErrors({ snooze }).length, 1, JSON.stringify(snooze));
});

test("the pinned are named whole, each once", () => {
  const keys = [`item:${B}`, `orbit:decision:${A}`];
  assert.deepEqual(checkTodayPins({ keys }), { ok: true, value: { keys } });
  assert.equal(checkTodayPins({ keys: [] }).ok, true);
  for (const body of [{}, { keys: "all" }, { keys: [keys[0], keys[0]] }, { keys: ["x"] }, { keys, order: 1 }, { keys: Array.from({ length: TODAY_PLAN_LIMITS.pins + 1 }, (_, i) => `item:${A.slice(0, 32)}${String(i).padStart(4, "0")}`) }]) assert.equal(checkTodayPins(body).ok, false);
});

test("reminders are read by their ids", () => {
  assert.deepEqual(checkReadTodayReminders({ ids: [A, B] }), { ok: true, value: { ids: [A, B] } });
  for (const body of [undefined, {}, { ids: [] }, { ids: ["1"] }, { ids: A }, { ids: [A], all: true }, { ids: Array.from({ length: 201 }, () => A) }]) assert.equal(checkReadTodayReminders(body).ok, false, JSON.stringify(body)?.slice(0, 60));
});
