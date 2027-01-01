import assert from "node:assert/strict";
import { test } from "node:test";
import type { ResponsibilityTrigger } from "@orbit-web/contracts";
import { missedOf, timeFound, timesMissed } from "./time-findings.js";

type Timed = Extract<ResponsibilityTrigger, { kind: "time" }>;
const timed = (over: Partial<Timed> = {}): Timed => ({ kind: "time", rule: { kind: "daily", at: "09:00" }, timezone: null, missed: "run_once", catchUp: 1, ...over });
const HANOI = "Asia/Ho_Chi_Minh";
const AT = Date.parse("2027-01-04T02:00:00Z");

test("a time that came is found once by its name, and called by the clock on the wall", () => {
  const f = timeFound("r", timed(), HANOI, { at: AT, key: "2027-01-04T09:00" });
  assert.deepEqual([f.subject, f.round, f.what, f.source, f.title, f.reference, f.workType, f.facts, f.causalDepth], ["time", "2027-01-04T09:00", "time", "time", "2027-01-04 09:00", "2027-01-04 09:00", null, {}, 0]);
  assert.equal(missedOf(f), null);
  // In the zone its rule names -- but for its employee's own day, which is in the employee's.
  assert.equal(timeFound("r", timed({ timezone: "America/New_York" }), HANOI, { at: AT, key: "k" }).title, "2027-01-03 21:00");
  assert.equal(timeFound("r", timed({ timezone: "America/New_York", rule: { kind: "day_begins", after: 60 } }), HANOI, { at: AT, key: "k" }).title, "2027-01-04 09:00");
});

test("times that passed are one finding together, however many", () => {
  const one = timesMissed("r", timed(), HANOI, { times: 1, first: AT, last: AT });
  assert.deepEqual([one.title, missedOf(one)], ["2027-01-04 09:00 passed", 1]);
  const many = timesMissed("r", timed(), HANOI, { times: 40, first: AT, last: AT + 86_400_000 });
  assert.deepEqual([many.title, many.reference, missedOf(many)], ["40 times passed: 2027-01-04 09:00 to 2027-01-05 09:00", "2027-01-05 09:00", 40]);
  assert.notEqual(one.round, many.round);
  assert.ok(many.round.length <= 120 && many.correlationId.length <= 200);
});
