import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkTodayPreferences, isLocalDay, isLocalTime, isTodayCliProvider, OFFICE_AREAS, PROVIDER_OF_SOURCE, STREAMS_OF, TODAY_LIMITS, TODAY_PROVIDER_TEXT, TODAY_PROVIDERS, TODAY_SOURCE_KINDS, TODAY_STREAMS, type TodayPreferences } from "./index.js";

const DAY: TodayPreferences = {
  timezone: "Asia/Ho_Chi_Minh",
  workDays: [1, 2, 3, 4, 5],
  daysOff: [],
  discoveryOn: true,
  syncMinutes: 30,
  briefingOn: true,
  briefingAt: "08:00",
  remindersOn: true,
  quietHours: { from: "19:00", until: "07:30" },
  reviewWaitHours: 4,
  staleDays: 5,
  dueSoonHours: 24,
};

const errorsOf = (body: unknown): string[] => {
  const r = checkTodayPreferences(body);
  return r.ok ? [] : r.errors;
};

describe("today contract", () => {
  test("Today is an area of the office, and every kind of source has its provider and what is read of it", () => {
    assert.ok((OFFICE_AREAS as readonly string[]).includes("today"));
    for (const kind of TODAY_SOURCE_KINDS) {
      assert.ok((TODAY_PROVIDERS as readonly string[]).includes(PROVIDER_OF_SOURCE[kind]), kind);
      assert.ok(STREAMS_OF[kind].length > 0 && STREAMS_OF[kind].every((s) => (TODAY_STREAMS as readonly string[]).includes(s)), kind);
    }
  });

  test("a person signs in through a provider's own program at GitHub and Azure DevOps, and at no other", () => {
    assert.deepEqual(TODAY_PROVIDERS.filter(isTodayCliProvider), ["github", "azure_devops"]);
    assert.deepEqual(Object.keys(TODAY_PROVIDER_TEXT), [...TODAY_PROVIDERS]);
    for (const v of ["microsoft_teams", "gitlab", "", null, 1]) assert.equal(isTodayCliProvider(v), false, String(v));
  });

  test("preferences are taken whole: days in order and once each, quiet hours over midnight, or none", () => {
    assert.deepEqual(checkTodayPreferences(DAY), { ok: true, value: DAY });
    const r = checkTodayPreferences({ ...DAY, workDays: [5, 1, 1, 3], daysOff: ["2027-02-08", "2027-01-01", "2027-02-08"], quietHours: null });
    assert.deepEqual(r, { ok: true, value: { ...DAY, workDays: [1, 3, 5], daysOff: ["2027-01-01", "2027-02-08"], quietHours: null } });
  });

  test("a field left out, one nobody knows and one out of its range are each refused by name", () => {
    for (const k of Object.keys(DAY)) {
      const body: Record<string, unknown> = { ...DAY };
      delete body[k];
      assert.ok(errorsOf(body).some((e) => e.startsWith(k)), k);
    }
    assert.deepEqual(errorsOf({ ...DAY, accountId: "x" }), ["accountId is not a field of this request"]);
    assert.equal(errorsOf({ ...DAY, timezone: "+07:00" }).length, 1, "an offset is no time zone");
    assert.equal(errorsOf({ ...DAY, workDays: [] }).length, 1);
    assert.equal(errorsOf({ ...DAY, workDays: [0] }).length, 1);
    assert.equal(errorsOf({ ...DAY, daysOff: ["2027-02-30"] }).length, 1);
    assert.equal(errorsOf({ ...DAY, daysOff: Array.from({ length: TODAY_LIMITS.daysOff + 1 }, () => "2027-01-01") }).length, 1);
    assert.equal(errorsOf({ ...DAY, syncMinutes: 1 }).length, 1);
    assert.equal(errorsOf({ ...DAY, syncMinutes: 30.5 }).length, 1);
    assert.equal(errorsOf({ ...DAY, briefingAt: "8:00" }).length, 1);
    assert.equal(errorsOf({ ...DAY, quietHours: { from: "22:00", until: "22:00" } }).length, 1);
    assert.equal(errorsOf({ ...DAY, quietHours: { from: "22:00" } }).length, 1);
    assert.equal(errorsOf({ ...DAY, reviewWaitHours: 0 }).length, 1);
    assert.equal(errorsOf({ ...DAY, discoveryOn: "yes" }).length, 1);
    assert.equal(errorsOf([]).length, 1);
    assert.equal(errorsOf(null).length, 1);
  });

  test("a local time and a local day are ones that exist", () => {
    assert.ok(isLocalTime("00:00") && isLocalTime("23:59"));
    assert.ok(!isLocalTime("24:00") && !isLocalTime("08:0") && !isLocalTime(800));
    assert.ok(isLocalDay("2028-02-29") && !isLocalDay("2027-02-29") && !isLocalDay("2027-13-01") && !isLocalDay("0099-01-01"));
  });
});
