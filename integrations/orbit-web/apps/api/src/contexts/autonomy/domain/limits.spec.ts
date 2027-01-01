import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AutonomyLimits, ResponsibilityLimits } from "@orbit-web/contracts";
import { employeeHeld, responsibilityHeld, type EmployeeUse } from "./limits.js";

const HOUR = 3_600_000;
const NOW = Date.parse("2027-01-04T04:00:00Z");
const DAY_ENDS = Date.parse("2027-01-04T17:00:00Z");
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const LIMITS: AutonomyLimits = { concurrentRuns: 1, hourlyRuns: 2, dailyRuns: 5, dailyMinutes: 60, retryAttempts: 3, revisionCycles: 2 };
const IDLE: EmployeeUse = { begunLastHour: [], startedToday: 0, minutesToday: 0, atWork: 0 };

const held = (u: Partial<EmployeeUse>, l: Partial<AutonomyLimits> = {}): [string, number | null] | null => {
  const h = employeeHeld({ ...LIMITS, ...l }, { ...IDLE, ...u }, DAY_ENDS, NOW);
  return h === null ? null : [h.reason.code, h.until];
};

describe("whether an employee may begin one more", () => {
  test("nobody is held who is under every limit", () => {
    assert.equal(held({}), null);
    assert.equal(held({ begunLastHour: [ago(30)], startedToday: 4, minutesToday: 59 }), null);
  });

  test("as many a day as it may, and as long: until its own day is over", () => {
    assert.deepEqual(held({ startedToday: 5 }), ["limit_day", DAY_ENDS]);
    assert.deepEqual(held({ minutesToday: 60 }), ["limit_minutes", DAY_ENDS]);
  });

  test("as many an hour: until the first of them is an hour old", () => {
    assert.deepEqual(held({ begunLastHour: [ago(50), ago(10)] }), ["limit_hour", NOW - 50 * 60_000 + HOUR]);
    assert.deepEqual(held({ begunLastHour: [ago(59), ago(50), ago(10)] }), ["limit_hour", NOW - 50 * 60_000 + HOUR], "room comes when there is one under its number");
    assert.equal(held({ begunLastHour: [ago(60), ago(10)] }), null, "an hour ago is not in the last hour");
  });

  test("as many at once: nobody can say until when", () => {
    assert.deepEqual(held({ atWork: 1 }), ["busy", null]);
    assert.equal(held({ atWork: 1 }, { concurrentRuns: 2 }), null);
  });

  test("what lasts longest is said", () => {
    assert.deepEqual(held({ startedToday: 9, atWork: 1, begunLastHour: [ago(1), ago(2)] })?.[0], "limit_day");
  });
});

describe("whether a responsibility may", () => {
  const limits: ResponsibilityLimits = { startsPerDay: 2, minutesPerAttempt: 60, openResults: 3 };
  const of = (startedToday: number, resultsWaiting: number): [string, number | null] | null => {
    const h = responsibilityHeld(limits, { startedToday, resultsWaiting }, DAY_ENDS);
    return h === null ? null : [h.reason.code, h.until];
  };
  test("its results do not pile up, and a day's number is a day's", () => {
    assert.equal(of(1, 2), null);
    assert.deepEqual(of(2, 0), ["limit_responsibility", DAY_ENDS]);
    assert.deepEqual(of(2, 3), ["results_waiting", null], "whoever has to settle them is who it waits for");
  });
});
