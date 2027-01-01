import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AUTONOMY_MODES, usualAutonomySettings, type AutonomySettings } from "@orbit-web/contracts";
import { cannotHave, looksAgain, readProfile, standingOf, type Holder, type StoredProfile } from "./profile.js";

const NOW = Date.parse("2027-01-01T02:00:00Z"); // Friday, 09:00 in Hanoi.
const DAVID: Holder = { kind: "permanent", factory: false, employment: "active" };
const stored = (over: Partial<StoredProfile> = {}, settings: Partial<Record<keyof AutonomySettings, unknown>> = {}): StoredProfile => ({
  employeeId: "3f0b6a52-6f3e-4b51-9d0c-2f6d0a8a1c11",
  enabled: true,
  settings: { ...usualAutonomySettings("Asia/Ho_Chi_Minh"), ...settings },
  pausedAt: null,
  pauseUntil: null,
  pauseReason: null,
  version: 3,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  updatedBy: "user:an",
  ...over,
});
const state = (s: StoredProfile | null, h: Holder = DAVID, stopped = false, now = NOW): string => standingOf(s === null ? null : readProfile(s), h, stopped, now).state;

describe("whether an employee may look for work", () => {
  test("without a profile it is off, whoever it is: an employee, a manager, the CEO", () => {
    assert.equal(state(null), "off");
    assert.equal(looksAgain(standingOf(null, DAVID, false, NOW), NOW), null);
  });

  test("on is exactly true: nothing else that could be read as it", () => {
    assert.equal(state(stored()), "on");
    for (const enabled of [false, null, undefined, "true", "t", 1, {}, []]) assert.equal(state(stored({ enabled })), "off", JSON.stringify(enabled));
  });

  test("a profile that says anything unknown is off, and says what", () => {
    const broken: [Partial<Record<keyof AutonomySettings, unknown>>, RegExp][] = [
      [{ mode: "full" }, /mode must be one of/],
      [{ mode: null }, /mode must be one of/],
      [{ mode: undefined }, /mode must be one of/],
      [{ timezone: "Hanoi" }, /timezone must be/],
      [{ workingDays: [] }, /workingDays must be/],
      [{ workingHours: { from: "25:00", until: "26:00" } }, /workingHours must be/],
      [{ limits: { ...usualAutonomySettings("UTC").limits, dailyRuns: null } }, /limits\.dailyRuns must be/],
      [{ limits: undefined }, /limits must be/],
      [{ expiresAt: "never" }, /expiresAt must be/],
    ];
    for (const [over, what] of broken) {
      const p = readProfile(stored({}, over));
      assert.equal(p.enabled, false, JSON.stringify(over));
      assert.match(p.problems.join("; "), what);
      const s = standingOf(p, DAVID, false, NOW);
      assert.equal(s.state, "off");
      assert.match(s.words, /cannot be read/);
    }
    assert.equal(state(stored({ settings: { ...usualAutonomySettings("UTC"), everything: true } })), "off", "a field nobody knows");
  });

  test("the emergency stop, its end and its pause come before its hours", () => {
    assert.equal(state(stored(), DAVID, true), "stopped");
    assert.equal(state(stored({ enabled: false }), DAVID, true), "off", "a stop switches nobody on, and says nothing of who is off");
    assert.equal(state(stored({}, { expiresAt: "2027-01-01T02:00:00Z" })), "expired");
    assert.equal(state(stored({}, { effectiveFrom: "2027-01-02T00:00:00Z" })), "not_yet");
    assert.equal(state(stored({ pausedAt: "2026-12-31T00:00:00Z", pauseReason: "" })), "paused");
    assert.equal(state(stored({ pausedAt: "2026-12-31T00:00:00Z", pauseUntil: "2027-01-08T00:00:00Z", pauseReason: "" })), "paused");
    assert.equal(state(stored({ pausedAt: "2026-12-31T00:00:00Z", pauseUntil: "2027-01-01T02:00:00Z", pauseReason: "" })), "on", "a pause that is over holds nothing");
  });

  test("outside its hours it rests, and it is known until when", () => {
    const evening = Date.parse("2027-01-01T12:00:00Z");
    const s = standingOf(readProfile(stored()), DAVID, false, evening);
    assert.equal(s.state, "resting");
    assert.equal(s.until, "2027-01-04T01:00:00.000Z");
    assert.equal(looksAgain(s, evening), Date.parse("2027-01-04T01:00:00Z"));
  });

  test("who does not work now looks for nothing; who cannot have one never does", () => {
    for (const employment of ["suspended", "candidate"] as const) assert.equal(state(stored(), { ...DAVID, employment }), "away", employment);
    assert.equal(state(stored(), { ...DAVID, employment: "probation" }), "on");
    assert.equal(cannotHave({ ...DAVID, kind: "assistant" }), "assistant");
    assert.equal(cannotHave({ ...DAVID, factory: true }), "factory");
    for (const employment of ["archived", "deleted"] as const) assert.equal(cannotHave({ ...DAVID, employment }), "left");
    for (const h of [{ ...DAVID, kind: "assistant" }, { ...DAVID, factory: true }, { ...DAVID, employment: "archived" }] as Holder[]) assert.equal(state(stored(), h), "off");
  });

  test("every mode there is can be on; none is a way to be off", () => {
    for (const mode of AUTONOMY_MODES) assert.equal(state(stored({}, { mode })), "on", mode);
  });
});
