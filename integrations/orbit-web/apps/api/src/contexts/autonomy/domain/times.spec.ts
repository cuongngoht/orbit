import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TimeRule } from "@orbit-web/contracts";
import { asksBeyond, nextDues } from "./times.js";
import type { WorkingTime } from "./working-time.js";

const HANOI: WorkingTime = { timezone: "Asia/Ho_Chi_Minh", workingDays: [1, 2, 3, 4, 5], workingHours: { from: "08:00", until: "18:00" }, quietHours: null, daysOff: [] };
const PARIS: WorkingTime = { timezone: "Europe/Paris", workingDays: [1, 2, 3, 4, 5, 6, 7], workingHours: null, quietHours: null, daysOff: [] };
const NIGHT: WorkingTime = { ...HANOI, workingHours: { from: "22:00", until: "06:00" } };
// Friday the 1st of January 2027, 09:00 in Hanoi.
const NOW = Date.parse("2027-01-01T02:00:00Z");

const comes = (rule: TimeRule, t = HANOI, o: { after?: string; zone?: string | null; count?: number } = {}): string[] =>
  nextDues(rule, o.zone ?? null, t, o.after === undefined ? NOW : Date.parse(o.after), o.count ?? 3).map((d) => new Date(d.at).toISOString().replace(":00.000Z", "Z"));
const names = (rule: TimeRule, t = HANOI, after = NOW, count = 2): string[] => nextDues(rule, null, t, after, count).map((d) => d.key);

describe("when a time comes", () => {
  test("a time of day, on the days its employee works", () => {
    assert.deepEqual(comes({ kind: "daily", at: "09:30" }), ["2027-01-01T02:30Z", "2027-01-04T02:30Z", "2027-01-05T02:30Z"]);
    assert.deepEqual(comes({ kind: "daily", at: "09:00" }, HANOI, { count: 1 }), ["2027-01-04T02:00Z"], "a time that is now has been");
    assert.deepEqual(comes({ kind: "working_days", at: "09:30" }, { ...HANOI, daysOff: ["2027-01-04"] }), ["2027-01-01T02:30Z", "2027-01-05T02:30Z", "2027-01-06T02:30Z"]);
    assert.deepEqual(comes({ kind: "weekdays", days: [1, 5], at: "16:00" }), ["2027-01-01T09:00Z", "2027-01-04T09:00Z", "2027-01-08T09:00Z"]);
  });

  test("before its hours it comes when they begin; after them it does not come", () => {
    assert.deepEqual(comes({ kind: "daily", at: "06:00" }, HANOI, { count: 2 }), ["2027-01-04T01:00Z", "2027-01-05T01:00Z"]);
    assert.deepEqual(comes({ kind: "daily", at: "18:00" }), []);
    assert.deepEqual(comes({ kind: "weekdays", days: [6, 7], at: "09:00" }), [], "a day it never works on");
    assert.deepEqual(comes({ kind: "daily", at: "12:30" }, { ...HANOI, quietHours: { from: "12:00", until: "13:00" } }, { count: 1 }), ["2027-01-01T06:00Z"], "after its quiet hour");
  });

  test("one day, of a month or of a quarter, is kept even where its employee does not work then", () => {
    // Saturday the 2nd; Sunday the 28th of February; the 1st of April is a Thursday.
    assert.deepEqual(comes({ kind: "once", on: "2027-01-02", at: "10:00" }), ["2027-01-04T01:00Z"]);
    assert.deepEqual(comes({ kind: "once", on: "2027-01-04", at: "10:00" }), ["2027-01-04T03:00Z"]);
    assert.deepEqual(comes({ kind: "once", on: "2026-12-30", at: "10:00" }), [], "a day that is over");
    assert.deepEqual(comes({ kind: "once", on: "2031-06-02", at: "10:00" }), ["2031-06-02T03:00Z"], "years ahead");
    assert.deepEqual(comes({ kind: "monthly", day: 28, at: "20:00" }), ["2027-01-29T01:00Z", "2027-03-01T01:00Z", "2027-03-29T01:00Z"]);
    assert.deepEqual(comes({ kind: "quarterly", day: 1, at: "09:30" }), ["2027-01-01T02:30Z", "2027-04-01T02:30Z", "2027-07-01T02:30Z"]);
    const closed = Array.from({ length: 31 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`);
    assert.deepEqual(comes({ kind: "monthly", day: 5, at: "09:00" }, { ...HANOI, daysOff: closed }, { after: "2027-01-31T00:00:00Z", count: 2 }), ["2027-02-01T01:00Z", "2027-02-05T02:00Z"], "what was put off is not lost");
  });

  test("every few minutes and every hour, within its hours, from each midnight", () => {
    assert.deepEqual(comes({ kind: "every", minutes: 90 }, HANOI, { after: "2027-01-01T09:00:00Z" }), ["2027-01-01T09:30Z", "2027-01-04T02:00Z", "2027-01-04T03:30Z"]);
    assert.deepEqual(comes({ kind: "hourly", minute: 45 }, HANOI, { after: "2027-01-01T09:46:00Z" }), ["2027-01-01T10:45Z", "2027-01-04T01:45Z", "2027-01-04T02:45Z"]);
    assert.deepEqual(comes({ kind: "every", minutes: 1440 }), [], "only at midnight, which is not in its hours");
    assert.equal(comes({ kind: "every", minutes: 5 }, PARIS, { count: 288 }).at(-1), "2027-01-02T02:00Z");
  });

  test("within days and hours of its own as well, counted from where they begin", () => {
    const day = { from: "08:00", until: "17:00" };
    // Friday 16:20 in Hanoi, and then Monday.
    assert.deepEqual(comes({ kind: "every", minutes: 30, hours: day }, HANOI, { after: "2027-01-01T09:20:00Z" }), ["2027-01-01T09:30Z", "2027-01-04T01:00Z", "2027-01-04T01:30Z"]);
    assert.deepEqual(comes({ kind: "every", minutes: 45, hours: { from: "10:00", until: "12:00" } }, HANOI, { count: 4 }), ["2027-01-01T03:00Z", "2027-01-01T03:45Z", "2027-01-01T04:30Z", "2027-01-04T03:00Z"]);
    assert.deepEqual(comes({ kind: "every", minutes: 60, hours: { from: "06:30", until: "20:00" } }, HANOI, { after: "2027-01-03T00:00:00Z", count: 2 }), ["2027-01-04T01:30Z", "2027-01-04T02:30Z"], "never outside its employee's");
    assert.deepEqual(comes({ kind: "hourly", minute: 15, hours: { from: "08:00", until: "10:00" }, days: [2] }), ["2027-01-05T01:15Z", "2027-01-05T02:15Z", "2027-01-12T01:15Z"]);
    assert.deepEqual(comes({ kind: "every", minutes: 240, days: [3] }, HANOI), ["2027-01-06T01:00Z", "2027-01-06T05:00Z", "2027-01-06T09:00Z"]);
    assert.deepEqual(comes({ kind: "every", minutes: 30, days: [6, 7] }), [], "on days it never works");
    // 09:00 in Paris is 15:00 in Hanoi.
    assert.deepEqual(comes({ kind: "every", minutes: 60, hours: { from: "09:00", until: "11:00" } }, HANOI, { zone: "Europe/Paris" }), ["2027-01-01T08:00Z", "2027-01-01T09:00Z", "2027-01-04T08:00Z"]);
    // A window over midnight is of the day it begins on.
    assert.deepEqual(comes({ kind: "every", minutes: 240, hours: { from: "23:00", until: "05:00" }, days: [1] }, NIGHT), ["2027-01-04T16:00Z", "2027-01-04T20:00Z", "2027-01-11T16:00Z"]);
  });

  test("whether it asks for times its employee does not work at", () => {
    const beyond = (rule: TimeRule, t = HANOI, zone: string | null = null): boolean => asksBeyond(rule, zone, t, NOW);
    const hours = { from: "08:00", until: "17:00" };
    assert.deepEqual([{ kind: "every", minutes: 30 }, { kind: "every", minutes: 30, hours }, { kind: "every", minutes: 30, hours, days: [1, 5] }, { kind: "hourly", minute: 5, days: [2] }, { kind: "daily", at: "09:00" }, { kind: "weekdays", days: [1, 2], at: "17:59" }, { kind: "working_days", at: "08:00" }].filter((r) => beyond(r as TimeRule)), []);
    assert.deepEqual([{ kind: "once", on: "2027-01-02", at: "06:00" }, { kind: "monthly", day: 2, at: "06:00" }, { kind: "day_begins", after: 700 }].filter((r) => beyond(r as TimeRule)), [], "a day that is kept even so, and its employee's own day");
    assert.deepEqual([{ kind: "every", minutes: 30, days: [5, 6] }, { kind: "every", minutes: 30, hours: { from: "07:00", until: "17:00" } }, { kind: "hourly", minute: 5, hours: { from: "17:00", until: "19:00" } }, { kind: "daily", at: "07:00" }, { kind: "daily", at: "18:00" }, { kind: "weekdays", days: [5, 6], at: "09:00" }].filter((r) => !beyond(r as TimeRule)), []);
    assert.equal(beyond({ kind: "every", minutes: 30, hours }, { ...HANOI, quietHours: { from: "12:00", until: "13:00" } }), true, "its quiet hour is in between");
    assert.equal(beyond({ kind: "every", minutes: 30, hours }, { ...HANOI, daysOff: ["2027-01-04"] }), false, "a day off is no plan of anybody's");
    assert.equal(beyond({ kind: "every", minutes: 30, hours }, HANOI, "America/New_York"), true, "those hours are its night");
    assert.equal(beyond({ kind: "every", minutes: 30, hours: { from: "23:00", until: "05:00" } }, NIGHT), false);
  });

  test("its employee's own day: when it begins and when it ends", () => {
    assert.deepEqual(comes({ kind: "day_begins", after: 15 }), ["2027-01-04T01:15Z", "2027-01-05T01:15Z", "2027-01-06T01:15Z"]);
    assert.deepEqual(comes({ kind: "day_ends", before: 30 }, HANOI, { count: 2 }), ["2027-01-01T10:30Z", "2027-01-04T10:30Z"]);
    assert.deepEqual(comes({ kind: "day_ends", before: 0 }, HANOI, { count: 1 }), ["2027-01-01T10:59Z"], "within its hours still");
    assert.deepEqual(comes({ kind: "day_ends", before: 720 }, HANOI, { count: 1 }), ["2027-01-04T01:00Z"], "a day shorter than that: when it begins");
    assert.deepEqual(comes({ kind: "day_begins", after: 700 }), [], "never, when the day is over by then");
    assert.deepEqual(comes({ kind: "day_begins", after: 0 }, HANOI, { zone: "America/New_York", count: 1 }), ["2027-01-04T01:00Z"], "whatever zone the rule names");
  });

  test("a shift over midnight: a time in it comes in it", () => {
    // Saturday 02:00 is in Friday's shift; Monday 02:00 is in nobody's, and Monday's shift begins that evening.
    assert.deepEqual(comes({ kind: "daily", at: "02:00" }, NIGHT), ["2027-01-01T19:00Z", "2027-01-04T15:00Z", "2027-01-04T19:00Z"]);
    assert.deepEqual(comes({ kind: "day_ends", before: 60 }, NIGHT, { count: 2 }), ["2027-01-01T22:00Z", "2027-01-04T22:00Z"]);
  });

  test("in a zone of its own, while its employee works", () => {
    // 09:00 in New York is 21:00 in Hanoi: over. 20:00 there is 08:00 the next day here.
    assert.deepEqual(comes({ kind: "daily", at: "09:00" }, HANOI, { zone: "America/New_York" }), []);
    assert.deepEqual(comes({ kind: "daily", at: "20:00" }, HANOI, { zone: "America/New_York", count: 2 }), ["2027-01-04T01:00Z", "2027-01-05T01:00Z"]);
  });

  test("over a change of the clocks: a skipped time comes right after, a repeated one comes once", () => {
    // 2027-03-28 in Paris: 02:00 becomes 03:00. 2027-10-31: 03:00 becomes 02:00.
    assert.deepEqual(comes({ kind: "daily", at: "02:30" }, PARIS, { after: "2027-03-27T12:00:00Z", count: 2 }), ["2027-03-28T01:00Z", "2027-03-29T00:30Z"]);
    assert.deepEqual(comes({ kind: "daily", at: "02:30" }, PARIS, { after: "2027-10-30T12:00:00Z", count: 2 }), ["2027-10-31T00:30Z", "2027-11-01T01:30Z"]);
    assert.deepEqual(comes({ kind: "hourly", minute: 30 }, PARIS, { after: "2027-10-31T00:00:00Z" }), ["2027-10-31T00:30Z", "2027-10-31T01:30Z", "2027-10-31T02:30Z"], "every hour that passes");
    assert.deepEqual(comes({ kind: "every", minutes: 360 }, PARIS, { after: "2027-03-27T22:00:00Z", count: 5 }), ["2027-03-27T23:00Z", "2027-03-28T05:00Z", "2027-03-28T11:00Z", "2027-03-28T17:00Z", "2027-03-28T22:00Z"], "a day of 23 hours ends at its midnight");
  });

  test("a time has one name, however late it is asked for, and another where the rule says another", () => {
    assert.deepEqual(names({ kind: "daily", at: "06:00" }), ["2027-01-04T06:00", "2027-01-05T06:00"], "the time that was asked for, not when it came");
    assert.deepEqual(names({ kind: "daily", at: "09:30" }, HANOI, NOW, 1), names({ kind: "daily", at: "09:30" }, HANOI, NOW + 60_000, 1));
    assert.deepEqual(names({ kind: "every", minutes: 30 }), ["2027-01-01T02:30Z", "2027-01-01T03:00Z"]);
    assert.deepEqual(names({ kind: "day_begins", after: 15 }, HANOI, NOW, 1), ["2027-01-04/begins+15"]);
    assert.notDeepEqual(names({ kind: "day_ends", before: 30 }, HANOI, NOW, 1), names({ kind: "day_ends", before: 60 }, HANOI, NOW, 1));
  });
});
