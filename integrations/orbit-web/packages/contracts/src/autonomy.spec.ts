// WHAT AN EMPLOYEE'S AUTONOMY IS SET TO: the usual settings are valid and begin nothing; what is not known is refused,
// never guessed; and there is no way to switch anybody on by saving settings.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AUTONOMY_BOUNDS, AUTONOMY_LIMIT_NAMES, AUTONOMY_MODES, checkAutonomySettings, checkDisableAutonomy, checkNothing, checkPauseAutonomy, checkStopAutonomy, usualAutonomySettings, type AutonomySettings } from "./index.js";

const usual = (over: Partial<Record<keyof AutonomySettings, unknown>> = {}): Record<string, unknown> => ({ ...usualAutonomySettings("Asia/Ho_Chi_Minh"), ...over });
const errorsOf = (body: unknown): string[] => {
  const c = checkAutonomySettings(body);
  return c.ok ? [] : c.errors;
};
const refused = (over: Partial<Record<keyof AutonomySettings, unknown>>, what: RegExp): void => assert.ok(errorsOf(usual(over)).some((e) => what.test(e)), `${JSON.stringify(over)}: ${errorsOf(usual(over)).join("; ") || "accepted"}`);

describe("an employee's autonomy settings", () => {
  test("the usual ones are valid, only look, ask before anything begins, and read nobody's own day", () => {
    const c = checkAutonomySettings(usual());
    assert.ok(c.ok);
    assert.equal(c.value.mode, "observe");
    assert.equal(c.value.backgroundAllowed, false);
    assert.equal(c.value.reviewFirst, true);
    assert.equal(c.value.readsToday, false);
    assert.equal(c.value.limits.concurrentRuns, 1);
    assert.deepEqual(c.value.workingDays, [1, 2, 3, 4, 5]);
  });

  test("whether somebody is on is no setting: naming it is refused", () => {
    assert.deepEqual(errorsOf({ ...usual(), enabled: true }), ["enabled is not a field of this request"]);
  });

  test("a mode nobody knows is refused, and off is none", () => {
    for (const mode of ["off", "OBSERVE", "full", "", null, undefined, 1]) refused({ mode }, /^mode must be one of/);
    for (const mode of AUTONOMY_MODES) assert.deepEqual(errorsOf(usual({ mode })), []);
  });

  test("every limit is a whole number within its bounds, and all of them are named", () => {
    const limits = usualAutonomySettings("UTC").limits;
    for (const n of AUTONOMY_LIMIT_NAMES) {
      const { min, max } = AUTONOMY_BOUNDS[n];
      for (const bad of [min - 1, max + 1, 1.5, "1", null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) refused({ limits: { ...limits, [n]: bad } }, new RegExp(`^limits\\.${n} must be`));
    }
    refused({ limits: { ...limits, tokens: 5 } }, /^tokens is not a field of limits/);
    refused({ limits: { ...limits, hourlyRuns: 9, dailyRuns: 3 } }, /cannot be more than/);
    refused({ limits: undefined }, /^limits must be/);
  });

  test("its days and hours are real ones, and said in one form", () => {
    const c = checkAutonomySettings(usual({ workingDays: [5, 1, 3], daysOff: ["2027-02-17", "2027-01-01", "2027-02-17"], quietHours: { from: "22:00", until: "06:00" } }));
    assert.ok(c.ok);
    assert.deepEqual(c.value.workingDays, [1, 3, 5]);
    assert.deepEqual(c.value.daysOff, ["2027-01-01", "2027-02-17"]);
    for (const workingDays of [[], [0], [8], [1, 1], "1", [1.5], null]) refused({ workingDays }, /^workingDays must be/);
    for (const daysOff of [["2027-02-30"], ["17/02/2027"], [5], "2027-01-01", null]) refused({ daysOff }, /^daysOff must be/);
    for (const workingHours of [{ from: "08:00" }, { from: "8:00", until: "18:00" }, { from: "08:00", until: "24:00" }, [], "08:00"]) refused({ workingHours }, /^workingHours must be/);
    refused({ workingHours: { from: "08:00", until: "08:00" } }, /same time/);
    refused({ quietHours: { from: "22:00", until: "06:00", days: [1] } }, /^days is not a field of quietHours/);
    refused({ timezone: "Hanoi" }, /^timezone must be/);
    refused({ timezone: "+07:00" }, /^timezone must be/);
  });

  test("it ends after it begins, at times that are times", () => {
    refused({ effectiveFrom: "2027-01-02T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z" }, /after effectiveFrom/);
    refused({ expiresAt: "tomorrow" }, /^expiresAt must be/);
    refused({ expiresAt: undefined }, /^expiresAt must be/);
    const c = checkAutonomySettings(usual({ effectiveFrom: "2027-01-01T07:00:00+07:00", expiresAt: "2027-06-01T00:00:00Z" }));
    assert.ok(c.ok);
    assert.equal(c.value.effectiveFrom, "2027-01-01T00:00:00.000Z");
  });

  test("a body that is none is refused", () => {
    for (const body of [null, undefined, [], "on", 1]) assert.deepEqual(errorsOf(body), ["the body must be a JSON object"]);
  });
});

test("a pause ends at a time to come, or when somebody ends it; never years away", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  assert.deepEqual(checkPauseAutonomy({}, now), { ok: true, value: { until: null, reason: "" } });
  assert.deepEqual(checkPauseAutonomy({ until: "2027-01-08T08:00:00+07:00", reason: "  on  leave " }, now), { ok: true, value: { until: "2027-01-08T01:00:00.000Z", reason: "on leave" } });
  for (const until of ["2026-12-31T00:00:00Z", "2027-01-01T00:00:00Z", "2030-01-01T00:00:00Z", "soon", 5]) assert.ok(!checkPauseAutonomy({ until }, now).ok, String(until));
  assert.ok(!checkPauseAutonomy({ reason: "x".repeat(301) }, now).ok);
});

test("switching off says whether its work is stopped too; the emergency stop has to", () => {
  assert.deepEqual(checkDisableAutonomy(undefined), { ok: true, value: { stopWork: false } });
  assert.deepEqual(checkDisableAutonomy({ stopWork: true }), { ok: true, value: { stopWork: true } });
  assert.ok(!checkDisableAutonomy({ stopWork: "yes" }).ok);
  assert.ok(!checkDisableAutonomy({ enable: true }).ok);
  assert.ok(!checkStopAutonomy({ reason: "" }).ok);
  assert.deepEqual(checkStopAutonomy({ reason: "", stopWork: false }), { ok: true, value: { reason: "", stopWork: false } });
  assert.deepEqual(checkNothing(undefined), { ok: true, value: {} });
  assert.ok(!checkNothing({ enabled: true }).ok);
});
