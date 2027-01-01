import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { usualAutonomySettings, type AutonomyStandingView, type ResponsibilityTrigger } from "@orbit-web/contracts";
import { document } from "../../../testing/autonomy-rows.js";
import { apart, backoff, inTurn, looksFrom, nextLook, owed, type Next } from "./looks.js";
import type { Responsibility } from "./responsibility.js";

// Monday to Friday, 08:00 to 18:00, in Ho Chi Minh City (UTC+7).
const WORKS = usualAutonomySettings("Asia/Ho_Chi_Minh");
const MINUTE = 60_000;
const HOUR = 3_600_000;
const ms = (at: string): number => Date.parse(at);
// Monday the 4th of January 2027, 09:00 there.
const MON = ms("2027-01-04T02:00:00Z");
const day = (n: number, at = "09:00"): number => ms(`2027-01-${String(n).padStart(2, "0")}T${at}:00+07:00`);

type Timed = Extract<ResponsibilityTrigger, { kind: "time" }>;
const timed = (over: Partial<Timed> = {}): Timed => ({ kind: "time", rule: { kind: "daily", at: "09:00" }, timezone: null, missed: "run_once", catchUp: 1, ...over });
const on: AutonomyStandingView = { state: "on", words: "On.", until: null };
const r = (over: Partial<Pick<Responsibility, "state" | "pause" | "problems">> = {}, d = document()) => ({ state: "enabled" as const, pause: null, problems: [], document: d, ...over });
const FACTS = { granted: true, started: 0 };

describe("from when on a responsibility may be looked at", () => {
  test("now, where it is on, a person said yes to it and its employee works", () => {
    assert.equal(looksFrom(r(), FACTS, on, MON), MON);
  });

  test("never by itself, where a person has to change something first", () => {
    for (const state of ["draft", "disabled", "retired"] as const) assert.equal(looksFrom(r({ state }), FACTS, on, MON), null, state);
    assert.equal(looksFrom(r({ problems: ["name must be text"] }), FACTS, on, MON), null, "what it says cannot be read");
    assert.equal(looksFrom(r(), { ...FACTS, granted: false }, on, MON), null, "nobody said yes to it");
    assert.equal(looksFrom(r({}, document({ expiry: { at: new Date(MON).toISOString(), afterStarts: null } })), FACTS, on, MON), null, "its time is over");
    assert.equal(looksFrom(r({}, document({ expiry: { at: null, afterStarts: 3 } })), { granted: true, started: 3 }, on, MON), null, "it began as many as it may");
    for (const state of ["off", "stopped", "expired", "paused", "away"] as const) assert.equal(looksFrom(r(), FACTS, { state, words: "", until: null }, MON), null, state);
    assert.equal(looksFrom(r({ state: "paused", pause: { since: new Date(MON).toISOString(), until: null, reason: "" } }), FACTS, on, MON), null, "paused until somebody resumes it");
  });

  test("later by itself: when its employee works again, and when its own pause is over -- whichever comes last", () => {
    const resting: AutonomyStandingView = { state: "resting", words: "", until: new Date(MON + 5 * HOUR).toISOString() };
    const paused = (hours: number) => r({ state: "paused", pause: { since: new Date(MON).toISOString(), until: new Date(MON + hours * HOUR).toISOString(), reason: "" } });
    assert.equal(looksFrom(r(), FACTS, resting, MON), MON + 5 * HOUR);
    assert.equal(looksFrom(paused(2), FACTS, on, MON), MON + 2 * HOUR);
    assert.equal(looksFrom(paused(2), FACTS, resting, MON), MON + 5 * HOUR);
    assert.equal(looksFrom(paused(9), FACTS, resting, MON), MON + 9 * HOUR);
  });
});

describe("when it is looked at next", () => {
  const next = (t: ResponsibilityTrigger, over: Partial<Next> = {}): number | null => nextLook(t, { id: "a", now: MON, from: MON, works: WORKS, since: MON, retryAt: null, moreAt: null, ...over });

  test("what comes by the hour: at its next time, and no sooner", () => {
    assert.equal(next(timed()), day(5), "09:00 tomorrow: 09:00 today has been dealt with");
    assert.equal(next(timed({ rule: { kind: "weekdays", days: [5], at: "15:00" } })), day(8, "15:00"));
    assert.equal(next(timed({ rule: { kind: "once", on: "2027-01-02", at: "09:00" } })), null, "one day that is over has no next");
    assert.equal(next(timed(), { from: null }), null);
    assert.equal(next(timed(), { from: day(6, "10:00") }), day(6, "10:00"), "not before it may be");
  });

  test("what waits for an event is looked at when one comes -- and about once an hour all the same, while its employee works", () => {
    const event: ResponsibilityTrigger = { kind: "event", events: ["orbit.work_blocked"] };
    const anyway = next(event) as number;
    assert.ok(anyway >= MON + HOUR && anyway < MON + HOUR + 5 * MINUTE, "nobody says so when a source it watches is paused, or taken from it");
    const night = day(4, "17:30");
    assert.equal(next(event, { now: night, from: night }), day(5, "08:00"), "an idle one is nobody's business at night");
    assert.equal(next(event, { retryAt: MON + 7 * MINUTE }), MON + 7 * MINUTE, "a source that could not be read");
    assert.equal(next(event, { moreAt: MON + MINUTE, retryAt: MON + 7 * MINUTE }), MON + MINUTE, "more than one look takes");
    assert.equal(next({ kind: "manual" }, { moreAt: MON }), null);
  });

  test("what has to become so is looked at again and again, while its employee works", () => {
    const condition: ResponsibilityTrigger = { kind: "condition", condition: { kind: "review_waiting", hours: 4 }, everyMinutes: 60 };
    const at = next(condition) as number;
    assert.ok(at >= MON + HOUR && at < MON + HOUR + 5 * MINUTE, "an hour later, and at a moment of its own");
    assert.equal(next(condition), at, "the same moment each time it is asked");
    assert.notEqual(next(condition, { id: "b" }), at, "and not everybody's");
    const late = day(4, "17:30");
    assert.equal(next(condition, { now: late, from: late }), day(5, "08:00"), "nobody looks at night");
    const friday = day(8, "17:30");
    assert.equal(next(condition, { now: friday, from: friday }), day(11, "08:00"), "or at the weekend");
    assert.equal(next(condition, { retryAt: MON + 2 * MINUTE }), MON + 2 * MINUTE);
  });

  test("moments of their own are spread, and always the same", () => {
    const at = Array.from({ length: 500 }, (_, i) => apart(`responsibility-${i}`, 1_000));
    assert.ok(at.every((x) => x >= 0 && x < 1_000));
    assert.ok(new Set(at.map((x) => Math.floor(x / 100))).size === 10, "in every tenth of it");
  });

  test("what fails waits longer each time, an hour and a bit at most", () => {
    const waits = [1, 2, 3, 4, 5, 6, 7, 8, 50].map((n) => backoff(n, "x") / MINUTE);
    [1, 2, 4, 8, 16, 32, 60, 60, 60].forEach((minutes, i) => assert.ok((waits[i] as number) >= minutes && (waits[i] as number) <= minutes * 1.2, `${i}: ${waits[i]}`));
    assert.ok(backoff(0, "x") >= MINUTE);
  });
});

describe("which of its times are owed", () => {
  const due = (t: Timed, since: number, now: number): { make: string[]; missed: number } => {
    const o = owed(t, WORKS, since, now);
    return { make: o.make.map((d) => d.key), missed: o.missed?.times ?? 0 };
  };

  test("a time that came is owed once; what is not there yet is not", () => {
    assert.deepEqual(due(timed(), day(4, "08:00"), day(4, "08:59")), { make: [], missed: 0 });
    assert.deepEqual(due(timed(), day(4, "08:00"), day(4)), { make: ["2027-01-04T09:00"], missed: 0 });
    assert.deepEqual(due(timed(), day(4), day(4, "17:00")), { make: [], missed: 0 }, "it was dealt with");
  });

  // Nobody was there from Monday evening to Friday at ten: Tuesday's to Friday's.
  const [since, now] = [day(4, "18:00"), day(8, "10:00")];
  test("after an absence: none, the last, or the last few -- as its document says, and never more", () => {
    assert.deepEqual(due(timed({ missed: "skip" }), since, now), { make: [], missed: 4 }, "an hour late is missed");
    assert.deepEqual(due(timed({ missed: "skip" }), since, day(8, "09:10")), { make: ["2027-01-08T09:00"], missed: 3 }, "a few minutes late is not");
    assert.deepEqual(due(timed({ missed: "run_once" }), since, now), { make: ["2027-01-08T09:00"], missed: 3 });
    assert.deepEqual(due(timed({ missed: "catch_up", catchUp: 3 }), since, now), { make: ["2027-01-06T09:00", "2027-01-07T09:00", "2027-01-08T09:00"], missed: 1 });
    assert.deepEqual(due(timed({ missed: "catch_up", catchUp: 7 }), since, now), { make: ["2027-01-05T09:00", "2027-01-06T09:00", "2027-01-07T09:00", "2027-01-08T09:00"], missed: 0 });
  });

  test("the first and the last of those nothing is done for are said", () => {
    const { missed } = owed(timed({ missed: "skip" }), WORKS, since, now);
    assert.deepEqual(missed, { times: 4, first: day(5), last: day(8) });
  });

  test("a year's absence of every five minutes is a handful of thousands looked through, and one made up for", () => {
    const began = performance.now();
    const o = owed(timed({ rule: { kind: "every", minutes: 5 }, missed: "run_once" }), WORKS, ms("2026-01-04T02:00:00Z"), MON + 3 * HOUR);
    assert.equal(o.make.length, 1);
    assert.ok((o.missed?.times ?? 0) < 600, `only the last two days of it: ${o.missed?.times}`);
    assert.ok(performance.now() - began < 1_000);
  });
});

describe("the times of it that did not begin yet", () => {
  const dues = (n: number) => Array.from({ length: n }, (_, i) => ({ at: i, key: `k${i}` }));
  const turn = (t: Timed, waiting: number, n: number): [number, number] => {
    const x = inTurn(t, waiting, dues(n));
    return [x.make.length, x.drop];
  };

  test("the day's later time stands in the place of the earlier", () => {
    assert.deepEqual(turn(timed(), 0, 1), [1, 0]);
    assert.deepEqual(turn(timed(), 1, 1), [1, 1]);
    assert.deepEqual(turn(timed({ missed: "catch_up", catchUp: 3 }), 1, 1), [1, 0], "as many as it catches up with may wait");
    assert.deepEqual(turn(timed({ missed: "catch_up", catchUp: 3 }), 2, 3), [3, 2]);
  });

  test("of every few minutes one waits at a time, and no other is made meanwhile", () => {
    const often = timed({ rule: { kind: "every", minutes: 15 } });
    assert.deepEqual(turn(often, 1, 1), [0, 0]);
    assert.deepEqual(turn(often, 0, 1), [1, 0]);
    assert.deepEqual(turn(timed({ rule: { kind: "hourly", minute: 0 }, missed: "catch_up", catchUp: 3 }), 1, 3), [2, 0]);
  });
});
