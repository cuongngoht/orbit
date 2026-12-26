// A person's day in time: a zone with no daylight saving, one that skips an hour and repeats one, days off, and what is
// owed after a while away.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, instantAt, isWorkDay, latestPeriod, localOf, nextPeriod, type WorkDays } from "./day.js";
import { nextBriefing, owedBriefing, suggestedPreferences } from "./preferences.js";

const at = (iso: string): number => Date.parse(iso);
const iso = (n: number): string => new Date(n).toISOString();
const HANOI: WorkDays = { timezone: "Asia/Ho_Chi_Minh", workDays: [1, 2, 3, 4, 5], daysOff: [], briefingAt: "08:00" };
const NEW_YORK: WorkDays = { ...HANOI, timezone: "America/New_York" };

describe("a person's day", () => {
  test("Asia/Ho_Chi_Minh: 08:00 on weekdays is 01:00 UTC all year, and Friday's briefing is followed by Monday's", () => {
    assert.deepEqual(nextPeriod(HANOI, at("2027-01-07T00:59:00Z")), { period: "2027-01-07", at: at("2027-01-07T01:00:00Z") });
    assert.deepEqual(nextPeriod(HANOI, at("2027-01-08T01:00:00Z")), { period: "2027-01-11", at: at("2027-01-11T01:00:00Z") }, "strictly after: Friday's own instant leads to Monday");
    assert.deepEqual(nextPeriod(HANOI, at("2027-07-07T00:59:00Z")), { period: "2027-07-07", at: at("2027-07-07T01:00:00Z") });
  });

  test("a zone with daylight saving: the same local hour, another instant, on both sides of each change", () => {
    // 2027-03-14 (a Sunday): 02:00 becomes 03:00. 2027-11-07 (a Sunday): 02:00 becomes 01:00.
    assert.equal(iso(nextPeriod(NEW_YORK, at("2027-03-12T12:00:00Z"))?.at ?? 0), "2027-03-12T13:00:00.000Z");
    assert.equal(iso(nextPeriod(NEW_YORK, at("2027-03-12T13:00:00Z"))?.at ?? 0), "2027-03-15T12:00:00.000Z");
    assert.equal(iso(nextPeriod(NEW_YORK, at("2027-11-05T12:00:00Z"))?.at ?? 0), "2027-11-08T13:00:00.000Z");
  });

  test("a time the change skips is the first instant after it, one it repeats is its first, and each day has one", () => {
    const sundays: WorkDays = { ...NEW_YORK, workDays: [7], briefingAt: "02:30" };
    assert.deepEqual(nextPeriod(sundays, at("2027-03-13T00:00:00Z")), { period: "2027-03-14", at: at("2027-03-14T07:00:00Z") });
    const repeated: WorkDays = { ...NEW_YORK, workDays: [7], briefingAt: "01:30" };
    const first = nextPeriod(repeated, at("2027-11-06T12:00:00Z"));
    assert.deepEqual(first, { period: "2027-11-07", at: at("2027-11-07T05:30:00Z") });
    assert.equal(nextPeriod(repeated, first?.at ?? 0)?.period, "2027-11-14", "the second 01:30 of that day is no other briefing");
  });

  test("a day off is no working day, and a calendar with none left says so instead of looking for ever", () => {
    const off: WorkDays = { ...HANOI, daysOff: ["2027-02-08", "2027-02-09"] };
    assert.equal(isWorkDay(off, "2027-02-08"), false);
    assert.equal(isWorkDay(off, "2027-02-10"), true);
    assert.equal(isWorkDay(HANOI, "2027-02-07"), false, "a Sunday");
    assert.equal(nextPeriod(off, at("2027-02-05T02:00:00Z"))?.period, "2027-02-10");
    assert.equal(nextPeriod({ ...HANOI, workDays: [] }, at("2027-02-05T02:00:00Z")), null);
  });

  test("after a while away only the newest briefing is owed; none is before the schedule began", () => {
    const from = at("2027-01-04T01:00:00Z");
    assert.equal(latestPeriod(HANOI, from, at("2027-01-07T05:00:00Z"))?.period, "2027-01-07");
    assert.equal(latestPeriod(HANOI, from, at("2027-01-10T05:00:00Z"))?.period, "2027-01-08", "on a Sunday, Friday's");
    assert.equal(latestPeriod(HANOI, from, at("2027-01-05T00:59:59Z")), null, "Monday's was made; Tuesday's is not due");
    assert.equal(latestPeriod(HANOI, at("2027-01-07T01:30:00Z"), at("2027-01-07T09:00:00Z")), null, "the schedule began after today's hour");
  });

  test("a local date and time, and back", () => {
    assert.deepEqual(localOf("Asia/Ho_Chi_Minh", at("2027-01-06T17:30:00Z")), { day: "2027-01-07", time: "00:30" });
    assert.equal(instantAt("Asia/Ho_Chi_Minh", "2027-01-07", "00:30"), at("2027-01-06T17:30:00Z"));
    assert.equal(addDays("2027-02-28", 1), "2027-03-01");
    assert.equal(addDays("2028-03-01", -1), "2028-02-29");
  });
});

describe("the suggestion and the next briefing", () => {
  test("08:00 on weekdays in the zone given; turned off, nothing is due", () => {
    const p = suggestedPreferences("Asia/Ho_Chi_Minh");
    assert.deepEqual([p.briefingAt, p.syncMinutes, p.workDays], ["08:00", 30, [1, 2, 3, 4, 5]]);
    assert.equal(nextBriefing(p, at("2027-01-07T00:00:00Z"))?.period, "2027-01-07");
    assert.equal(nextBriefing({ ...p, briefingOn: false }, at("2027-01-07T00:00:00Z")), null);
  });

  test("what is owed and what is next: a briefing made is never made again, whatever the hour or the zone becomes", () => {
    const p = suggestedPreferences("Asia/Ho_Chi_Minh");
    const from = at("2027-01-06T02:00:00Z");
    assert.deepEqual(owedBriefing(p, from, at("2027-01-07T01:00:30Z")), { owed: { period: "2027-01-07", at: at("2027-01-07T01:00:00Z") }, next: { period: "2027-01-08", at: at("2027-01-08T01:00:00Z") } });
    // At 01:30 UTC the 7th's briefing is made. Moved to New York, whose own 7th is still ahead: the next is the 8th's.
    const now = at("2027-01-07T01:30:00Z");
    const moved = { ...p, timezone: "America/New_York" };
    assert.deepEqual(owedBriefing(moved, now, now, "2027-01-07"), { owed: null, next: { period: "2027-01-08", at: at("2027-01-08T13:00:00Z") } });
    // Moved to 14:00 the same day: tomorrow's.
    assert.equal(nextBriefing({ ...p, briefingAt: "14:00" }, now, "2027-01-07")?.period, "2027-01-08");
    // Moved before today's was made: today's, at its new hour.
    assert.deepEqual(nextBriefing({ ...p, briefingAt: "14:00" }, at("2027-01-07T00:30:00Z"), "2027-01-06"), { period: "2027-01-07", at: at("2027-01-07T07:00:00Z") });
    // The schedule still counts from before it: what was made is not owed.
    assert.deepEqual(owedBriefing(p, from, at("2027-01-07T05:00:00Z"), "2027-01-07"), { owed: null, next: { period: "2027-01-08", at: at("2027-01-08T01:00:00Z") } });
    assert.deepEqual(owedBriefing({ ...p, briefingOn: false }, from, now), { owed: null, next: null });
  });
});
