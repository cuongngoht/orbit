import assert from "node:assert/strict";
import { test } from "node:test";
import type { TodayPreferences } from "@orbit-web/contracts";
import { speaksFrom, type SpeakingDays } from "./quiet.js";

const HCM: SpeakingDays = { timezone: "Asia/Ho_Chi_Minh", workDays: [1, 2, 3, 4, 5], daysOff: ["2027-01-07"], briefingAt: "08:00", quietHours: { from: "19:00", until: "07:30" } };
const from = (at: string, p: SpeakingDays = HCM): string | null => ((x) => (x === null ? null : new Date(x).toISOString()))(speaksFrom(p, Date.parse(at)));
const quiet = (q: TodayPreferences["quietHours"], timezone = "UTC"): SpeakingDays => ({ ...HCM, timezone, daysOff: [], quietHours: q });

test("in the open hours of a working day it is now", () => {
  assert.equal(from("2027-01-06T02:00:00Z"), "2027-01-06T02:00:00.000Z");
  assert.equal(from("2027-01-06T00:30:00Z"), "2027-01-06T00:30:00.000Z", "07:30, as quiet ends");
});

test("in the quiet hours over midnight it waits for their end, the same morning or the next", () => {
  assert.equal(from("2027-01-05T12:00:00Z"), "2027-01-06T00:30:00.000Z", "19:00: quiet has begun");
  assert.equal(from("2027-01-05T20:00:00Z"), "2027-01-06T00:30:00.000Z", "03:00 of the 6th");
});

test("a day off and a weekend are waited out", () => {
  assert.equal(from("2027-01-07T02:00:00Z"), "2027-01-08T00:30:00.000Z", "Thursday is off");
  assert.equal(from("2027-01-08T13:00:00Z"), "2027-01-11T00:30:00.000Z", "Friday evening: Monday morning");
});

test("quiet within the day, and none at all", () => {
  const noon = quiet({ from: "12:00", until: "13:00" });
  assert.equal(from("2027-01-06T00:00:00Z", noon), "2027-01-06T00:00:00.000Z");
  assert.equal(from("2027-01-06T12:00:00Z", noon), "2027-01-06T13:00:00.000Z");
  assert.equal(from("2027-01-06T23:59:00Z", quiet(null)), "2027-01-06T23:59:00.000Z");
  assert.equal(from("2027-01-09T10:00:00Z", quiet(null)), "2027-01-11T00:00:00.000Z", "with no quiet hours a working day is open from its first minute");
});

test("the hour is local through a change of the clock", () => {
  // New York: 07:30 is 12:30 UTC in winter and 11:30 UTC from 14 March 2027 on.
  const ny = quiet({ from: "19:00", until: "07:30" }, "America/New_York");
  assert.equal(from("2027-03-12T05:00:00Z", ny), "2027-03-12T12:30:00.000Z");
  assert.equal(from("2027-03-13T05:00:00Z", ny), "2027-03-15T11:30:00.000Z");
});

test("with every day off there is no such moment", () => {
  assert.equal(from("2027-01-06T02:00:00Z", { ...HCM, workDays: [] }), null);
});
