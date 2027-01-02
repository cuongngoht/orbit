import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AutonomyLimits, OwnWorkCeiling, ResponsibilityLimits } from "@orbit-web/contracts";
import { employeeHeld, leftForAnother, minutesLeft, NO_MINUTES, responsibilityHeld, togetherHeld, type EmployeeUse, type Held, type OwnMinutes, type OwnWorkUsed } from "./limits.js";

const HOUR = 3_600_000;
const NOW = Date.parse("2027-01-04T04:00:00Z");
const DAY_ENDS = Date.parse("2027-01-04T17:00:00Z");
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const LIMITS: AutonomyLimits = { concurrentRuns: 1, hourlyRuns: 2, dailyRuns: 5, dailyMinutes: 60, retryAttempts: 3, revisionCycles: 2 };
const IDLE: EmployeeUse = { begunLastHour: [], startedToday: 0, atWork: 0, minutes: NO_MINUTES };
const minutes = (worked: number, running = 0, waiting = 0): OwnMinutes => ({ worked, running, waiting });
const short = (h: Held | null): [string, number | null] | null => (h === null ? null : [h.reason.code, h.until]);

const held = (u: Partial<EmployeeUse>, l: Partial<AutonomyLimits> = {}): [string, number | null] | null => short(employeeHeld({ ...LIMITS, ...l }, { ...IDLE, ...u }, DAY_ENDS, NOW));

describe("whether an employee may begin one more", () => {
  test("nobody is held who is under every limit", () => {
    assert.equal(held({}), null);
    assert.equal(held({ begunLastHour: [ago(30)], startedToday: 4, minutes: minutes(55) }), null);
  });

  test("as many a day as it may, and as long: until its own day is over", () => {
    assert.deepEqual(held({ startedToday: 5 }), ["limit_day", DAY_ENDS]);
    assert.deepEqual(held({ minutes: minutes(60) }), ["limit_minutes", DAY_ENDS]);
    assert.deepEqual(held({ minutes: minutes(56) }), ["limit_minutes", DAY_ENDS], "four minutes start nothing");
  });

  test("a day's minutes are spoken for before they are worked", () => {
    assert.deepEqual(held({ minutes: minutes(10, 50) }, { concurrentRuns: 3 }), ["limit_minutes", DAY_ENDS], "what goes on may take them all");
    assert.deepEqual(held({ minutes: minutes(10, 20, 30) }, { concurrentRuns: 3 }), ["limit_minutes", DAY_ENDS], "and so may what waits for a place");
    assert.equal(held({ minutes: minutes(10, 20, 20) }, { concurrentRuns: 3 }), null);
    assert.match(employeeHeld(LIMITS, { ...IDLE, minutes: minutes(10, 50) }, DAY_ENDS, NOW)?.reason.words ?? "", /^It worked 10 minutes by itself today, and may 60: what goes on may take the rest\.$/);
    assert.match(employeeHeld(LIMITS, { ...IDLE, minutes: minutes(61) }, DAY_ENDS, NOW)?.reason.words ?? "", /^It worked 61 minutes by itself today, and may 60\.$/);
    assert.equal(minutesLeft(60, minutes(70)), 0, "never fewer than none");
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

describe("whether everybody together may", () => {
  const NONE: OwnWorkCeiling = { concurrentRuns: null, dailyRuns: null, dailyMinutes: null };
  const of = (l: Partial<OwnWorkCeiling>, u: Partial<OwnWorkUsed>): Held | null => togetherHeld("limit_company", "Your employees", { ...NONE, ...l }, { startedToday: 0, atWork: 0, minutes: NO_MINUTES, ...u }, DAY_ENDS);

  test("nothing is a limit that nobody set", () => {
    assert.equal(of({}, { startedToday: 1000, atWork: 1000, minutes: minutes(100_000) }), null);
  });

  test("as many a day, as long, and as many at once", () => {
    assert.deepEqual(short(of({ dailyRuns: 3 }, { startedToday: 3 })), ["limit_company", DAY_ENDS]);
    assert.equal(of({ dailyRuns: 3 }, { startedToday: 2, atWork: 9, minutes: minutes(900) }), null, "only what is set holds");
    assert.deepEqual(short(of({ dailyMinutes: 100 }, { minutes: minutes(40, 30, 30) })), ["limit_company", DAY_ENDS]);
    assert.equal(of({ dailyMinutes: 100 }, { minutes: minutes(40, 30, 25) }), null);
    assert.deepEqual(short(of({ concurrentRuns: 2 }, { atWork: 2 })), ["limit_company", null], "until something of theirs is over");
  });

  test("it says who, and how much", () => {
    assert.equal(of({ concurrentRuns: 1 }, { atWork: 1 })?.reason.words, "Your employees are at work on 1 thing they began by themselves, all they may be together.");
    const d = togetherHeld("limit_department", "The employees of Engineering", { ...NONE, dailyRuns: 2 }, { startedToday: 2, atWork: 0, minutes: NO_MINUTES }, DAY_ENDS);
    assert.deepEqual([d?.reason.code, d?.reason.words], ["limit_department", "The employees of Engineering began 2 pieces of work by themselves today, all they may together."]);
  });
});

describe("whether a responsibility may", () => {
  const limits: ResponsibilityLimits = { startsPerDay: 2, minutesPerAttempt: 60, openResults: 3 };
  const of = (startedToday: number, resultsWaiting: number, m: OwnMinutes = NO_MINUTES, most = 240): [string, number | null] | null => short(responsibilityHeld(limits, { startedToday, resultsWaiting }, { most, minutes: m }, DAY_ENDS));

  test("its results do not pile up, and a day's number is a day's", () => {
    assert.equal(of(1, 2), null);
    assert.deepEqual(of(2, 0), ["limit_responsibility", DAY_ENDS]);
    assert.deepEqual(of(2, 3), ["results_waiting", null], "whoever has to settle them is who it waits for");
  });

  test("it begins nothing its employee has too little of its day left for", () => {
    assert.equal(of(0, 0, minutes(225)), null, "a quarter of what it is given is worth starting with");
    assert.deepEqual(of(0, 0, minutes(226)), ["limit_minutes", DAY_ENDS]);
    assert.equal(of(0, 0, NO_MINUTES, 10), null, "a whole day always is");
    assert.deepEqual(of(0, 0, minutes(1), 10), ["limit_minutes", DAY_ENDS]);
  });
});

describe("whether there are minutes left for another attempt at what was begun", () => {
  const of = (who: string, most: number, worked: number, running = 0) => ({ who, most, minutes: { ...NO_MINUTES, worked, running } });
  test("the least of what its employee, its department and its company have is what it has", () => {
    assert.deepEqual(leftForAnother([of("It has", 240, 100), of("Your employees have", 600, 500, 40)], 60), { left: 60, words: null });
  });
  test("fewer than an attempt is worth starting with are too few, and it says whose they are", () => {
    assert.deepEqual(leftForAnother([of("It has", 240, 100), of("Your employees have", 600, 590)], 60), { left: 10, words: "Your employees have 10 left of the 600 minutes of today for work nobody gave, and this is given 60 at a time." });
    assert.deepEqual(leftForAnother([of("It has", 240, 226)], 60).words, "It has 14 left of the 240 minutes of today for work nobody gave, and this is given 60 at a time.");
    assert.equal(leftForAnother([of("It has", 240, 225)], 60).words, null);
  });
  test("a whole day is never too few", () => {
    assert.deepEqual(leftForAnother([of("It has", 10, 0)], 480), { left: 10, words: null });
  });
});
