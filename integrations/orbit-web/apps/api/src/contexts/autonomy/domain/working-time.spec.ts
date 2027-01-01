import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { dayBegan, localDay, spansOn, workingDaysLater, workingDaysSince, worksFrom, worksUntil, type WorkingTime } from "./working-time.js";

const HANOI: WorkingTime = { timezone: "Asia/Ho_Chi_Minh", workingDays: [1, 2, 3, 4, 5], workingHours: { from: "08:00", until: "18:00" }, quietHours: null, daysOff: [] };
const at = (s: string): number => Date.parse(s);
const said = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

describe("when an employee works", () => {
  test("in its hours, on its days, by its own clock", () => {
    // Friday the 1st of January 2027, 09:00 in Hanoi.
    assert.equal(said(worksFrom(HANOI, at("2027-01-01T02:00:00Z"))), "2027-01-01T02:00:00.000Z");
    assert.equal(said(worksUntil(HANOI, at("2027-01-01T02:00:00Z"))), "2027-01-01T11:00:00.000Z");
    // Seven in the morning: at eight. Six in the evening: on Monday at eight -- the last minute of a span is not in it.
    assert.equal(said(worksFrom(HANOI, at("2027-01-01T00:00:00Z"))), "2027-01-01T01:00:00.000Z");
    assert.equal(said(worksFrom(HANOI, at("2027-01-01T11:00:00Z"))), "2027-01-04T01:00:00.000Z");
    assert.equal(worksUntil(HANOI, at("2027-01-01T11:00:00Z")), null);
  });

  test("never on a day off, and never at all when there is no day left", () => {
    assert.equal(said(worksFrom({ ...HANOI, daysOff: ["2027-01-01", "2027-01-04"] }, at("2027-01-01T02:00:00Z"))), "2027-01-05T01:00:00.000Z");
    assert.equal(worksFrom({ ...HANOI, workingHours: { from: "08:00", until: "09:00" }, quietHours: { from: "07:00", until: "10:00" } }, at("2027-01-01T02:00:00Z")), null);
  });

  test("a night shift goes on after midnight, and belongs to the day it began on", () => {
    const night: WorkingTime = { ...HANOI, workingDays: [5], workingHours: { from: "22:00", until: "06:00" } };
    // Saturday 01:00 in Hanoi: Friday's shift.
    assert.equal(said(worksFrom(night, at("2027-01-01T18:00:00Z"))), "2027-01-01T18:00:00.000Z");
    assert.equal(said(worksUntil(night, at("2027-01-01T18:00:00Z"))), "2027-01-01T23:00:00.000Z");
    // Saturday 23:00: next Friday.
    assert.equal(said(worksFrom(night, at("2027-01-02T16:00:00Z"))), "2027-01-08T15:00:00.000Z");
  });

  test("quiet hours are taken out, over midnight too", () => {
    const t: WorkingTime = { ...HANOI, workingHours: null, quietHours: { from: "22:00", until: "06:00" } };
    assert.deepEqual(spansOn(t, { y: 2027, m: 1, d: 1 }).map(([a, b]) => [said(a), said(b)]), [["2026-12-31T23:00:00.000Z", "2027-01-01T15:00:00.000Z"]]);
    assert.equal(said(worksFrom(t, at("2027-01-01T16:00:00Z"))), "2027-01-03T23:00:00.000Z", "quiet on Friday night, and the weekend after it is no working day");
    const noon: WorkingTime = { ...HANOI, quietHours: { from: "12:00", until: "13:00" } };
    assert.equal(spansOn(noon, { y: 2027, m: 1, d: 1 }).length, 2);
    assert.equal(said(worksFrom(noon, at("2027-01-01T05:30:00Z"))), "2027-01-01T06:00:00.000Z");
  });

  test("over a change of the clocks: an hour that is not there is not waited for, one that is there twice is one span", () => {
    const paris: WorkingTime = { ...HANOI, timezone: "Europe/Paris", workingDays: [7], workingHours: { from: "02:30", until: "04:00" } };
    // 2027-03-28: 02:00 becomes 03:00.
    assert.deepEqual(spansOn(paris, { y: 2027, m: 3, d: 28 }).map(([a, b]) => [said(a), said(b)]), [["2027-03-28T01:00:00.000Z", "2027-03-28T02:00:00.000Z"]]);
    // 2027-10-31: 03:00 becomes 02:00.
    assert.deepEqual(spansOn(paris, { y: 2027, m: 10, d: 31 }).map(([a, b]) => [said(a), said(b)]), [["2027-10-31T00:30:00.000Z", "2027-10-31T03:00:00.000Z"]]);
  });

  test("working days later: weekends and days off do not count", () => {
    // Friday 15:00 in Hanoi.
    assert.equal(said(workingDaysLater(HANOI, at("2027-01-01T08:00:00Z"), 2)), "2027-01-05T08:00:00.000Z");
    assert.equal(said(workingDaysLater({ ...HANOI, daysOff: ["2027-01-04"] }, at("2027-01-01T08:00:00Z"), 1)), "2027-01-05T08:00:00.000Z");
    // Given on a Sunday: Monday is its first day.
    assert.equal(said(workingDaysLater(HANOI, at("2027-01-03T08:00:00Z"), 1)), "2027-01-04T08:00:00.000Z");
  });

  test("working days that went by: each at the time of day it began to be counted from, and never more than are asked for", () => {
    const since = (from: string, now: string, most = 4): number => workingDaysSince(HANOI, at(from), at(now), most);
    // Friday 15:00: on Monday at 14:59 none, at 15:00 the first; three weeks later as many as are asked for.
    assert.deepEqual([since("2027-01-01T08:00:00Z", "2027-01-04T07:59:00Z"), since("2027-01-01T08:00:00Z", "2027-01-04T08:00:00Z"), since("2027-01-01T08:00:00Z", "2027-01-06T08:00:00Z"), since("2027-01-01T08:00:00Z", "2027-01-22T08:00:00Z")], [0, 1, 3, 4]);
    assert.equal(workingDaysSince({ ...HANOI, daysOff: ["2027-01-04"] }, at("2027-01-01T08:00:00Z"), at("2027-01-04T08:00:00Z"), 4), 0);
    assert.equal(since("2027-01-04T08:00:00Z", "2027-01-04T07:00:00Z"), 0, "what begins later has not begun to wait");
    // The night the clocks go forward in Paris, a day is 23 hours long.
    const paris: WorkingTime = { ...HANOI, timezone: "Europe/Paris", workingDays: [1, 2, 3, 4, 5, 6, 7] };
    assert.equal(workingDaysSince(paris, at("2027-03-27T12:00:00Z"), at("2027-03-28T11:00:00Z"), 4), 1);
  });

  test("a local day is the day there", () => {
    assert.equal(localDay("Asia/Ho_Chi_Minh", at("2027-01-01T18:00:00Z")), "2027-01-02");
    assert.equal(said(dayBegan("Asia/Ho_Chi_Minh", at("2027-01-01T18:00:00Z"))), "2027-01-01T17:00:00.000Z");
  });
});
