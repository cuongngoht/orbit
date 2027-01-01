import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { noResources, type AutonomyStandingView, type ResponsibilityDocument, type ResponsibilityState } from "@orbit-web/contracts";
import { assertMay, changedParts, covered, covers, isActive, isMaterial, responsibilityStanding, type ResponsibilityAct, type StandingFacts } from "./responsibility.js";

const NOW = Date.parse("2027-01-01T02:00:00Z");
const document = (over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument => ({
  name: "Look into new bugs", description: "", objective: "No bug waits a day.", kind: "investigate",
  trigger: { kind: "event", events: ["github.issue_assigned"] }, sources: [], workTypes: [], conditions: { all: [] }, triage: { ai: false, question: "" },
  work: { instructions: "Find the cause.", deliverables: [{ name: "analysis.md", required: true }], acceptanceCriteria: ["The cause is named"] },
  actions: ["repository.read"], resources: noResources(), verification: { by: "nobody", reviewerId: null, evidence: [] },
  limits: { startsPerDay: 5, minutesPerAttempt: 60, openResults: 3 }, askBeforeStart: false, escalation: { to: "owner", afterHours: 24 }, notify: { findings: true, problems: true },
  priority: 5, critical: false, independent: false, expiry: { at: null, afterStarts: null }, ...over,
});

describe("what a person's yes covers", () => {
  test("its name, whom it tells and how much it matters are not covered: changing them keeps the yes", () => {
    const d = document();
    for (const over of [{ name: "Bugs" }, { description: "New words" }, { escalation: { to: "manager", afterHours: 4 } }, { notify: { findings: false, problems: true } }, { priority: 9 }] as Partial<ResponsibilityDocument>[]) {
      const parts = changedParts(d, document(over));
      assert.deepEqual(parts, Object.keys(over));
      assert.equal(isMaterial(parts), false);
      assert.deepEqual(covered(document(over)), covered(d));
    }
  });

  test("everything that it may reach or do is: what it watches, when, what it uses, how much, and what it is told to do", () => {
    const d = document();
    const changes: Partial<ResponsibilityDocument>[] = [
      { objective: "x" }, { kind: "review" }, { trigger: { kind: "manual" } }, { sources: [{ kind: "orbit", reach: "own" }] }, { workTypes: ["bug"] }, { conditions: { any: [] } }, { triage: { ai: true, question: "" } },
      { work: { ...d.work, instructions: "Delete it." } }, { actions: ["repository.read", "email.send"] }, { resources: { ...noResources(), recipients: ["lan@example.com"] } }, { verification: { by: "evidence", reviewerId: null, evidence: ["sources"] } },
      { limits: { ...d.limits, startsPerDay: 50 } }, { limits: { ...d.limits, startsPerDay: 1 } }, { askBeforeStart: true }, { critical: true }, { independent: true }, { expiry: { at: null, afterStarts: 3 } },
    ];
    for (const over of changes) assert.ok(isMaterial(changedParts(d, document(over))), JSON.stringify(over));
    assert.deepEqual(changedParts(d, document()), []);
    assert.equal(isMaterial([]), false);
  });
});

test("a yes covers exactly what was read, until it ends or its time is over", () => {
  const yes = { digest: "a", endedAt: null, expiresAt: null };
  assert.equal(covers(yes, "a", NOW), true);
  assert.equal(covers(null, "a", NOW), false);
  assert.equal(covers(yes, "b", NOW), false, "it says something else now");
  assert.equal(covers({ ...yes, endedAt: new Date(NOW - 1).toISOString() }, "a", NOW), false);
  assert.deepEqual([NOW + 1, NOW].map((t) => covers({ ...yes, expiresAt: new Date(t).toISOString() }, "a", NOW)), [true, false]);
});

describe("what may be done to it", () => {
  const may = (state: ResponsibilityState, act: ResponsibilityAct): boolean => {
    try {
      assertMay(state, act);
      return true;
    } catch {
      return false;
    }
  };

  test("nothing is done to one that is retired", () => {
    for (const act of ["change", "enable", "disable", "pause", "resume", "retire", "hand over", "run once"] as const) assert.equal(may("retired", act), false, act);
  });

  test("only what is on is paused, only what is paused is resumed, and only what was on is switched off", () => {
    assert.deepEqual((["draft", "disabled", "enabled", "paused"] as const).map((s) => [may(s, "pause"), may(s, "resume"), may(s, "disable")]), [[false, false, false], [false, false, false], [true, false, true], [false, true, true]]);
    assert.throws(() => assertMay("disabled", "pause"), /is switched off: it cannot be paused/);
  });
});

describe("how it stands", () => {
  const on: AutonomyStandingView = { state: "on", words: "On.", until: null };
  const none: StandingFacts = { granted: true, resultsWaiting: 0, atWork: 0, startedToday: 0, started: 0, failing: false };
  const code = (state: ResponsibilityState, over: Partial<StandingFacts> = {}, employee: AutonomyStandingView = on, d: ResponsibilityDocument = document()): string => responsibilityStanding({ state, pause: state === "paused" ? { since: "2026-12-31T00:00:00Z", until: null, reason: "" } : null, document: d, problems: [] }, employee, { ...none, ...over }, NOW).code;

  test("switched on is not enough: its employee has to be on too, and a yes in force", () => {
    assert.equal(code("enabled"), "watching");
    assert.equal(code("enabled", {}, { state: "off", words: "Off.", until: null }), "employee_off");
    assert.equal(code("enabled", {}, { state: "paused", words: "Paused.", until: null }), "employee_off");
    assert.equal(code("enabled", {}, { state: "stopped", words: "Stopped.", until: null }), "stopped");
    assert.equal(code("enabled", {}, { state: "resting", words: "Later.", until: "2027-01-04T01:00:00.000Z" }), "employee_resting");
    assert.equal(code("enabled", { granted: false }), "not_granted");
  });

  test("what a person set it to is said before anything else", () => {
    for (const state of ["draft", "disabled", "retired", "paused"] as const) assert.equal(code(state, { granted: false }, { state: "off", words: "Off.", until: null }), state);
  });

  test("what it says cannot be read: it is off, whatever a person set it to, and says why", () => {
    const s = responsibilityStanding({ state: "enabled", pause: null, document: {} as ResponsibilityDocument, problems: ["kind must be one of monitor"] }, on, none, NOW);
    assert.equal(s.code, "disabled");
    assert.match(s.words, /cannot be read \(kind must be/);
  });

  test("results nobody looked at hold it back, and so does its limit for a day", () => {
    assert.equal(code("enabled", { resultsWaiting: 3 }), "results_waiting");
    assert.equal(code("enabled", { resultsWaiting: 2, atWork: 1 }), "working");
    assert.equal(code("enabled", { startedToday: 5 }), "limit_reached");
  });

  test("a source that fails is said, never shown as nothing to do", () => {
    const s = responsibilityStanding({ state: "enabled", pause: null, document: document(), problems: [] }, on, { ...none, failing: true }, NOW);
    assert.equal(s.code, "source_failing");
    assert.ok(isActive(s));
  });

  test("it ends at its time, or after as many pieces of work as it was set to", () => {
    assert.equal(code("enabled", {}, on, document({ expiry: { at: "2027-01-01T02:00:00.000Z", afterStarts: null } })), "expired");
    assert.equal(code("enabled", { started: 2 }, on, document({ expiry: { at: null, afterStarts: 2 } })), "expired");
    assert.equal(code("enabled", { started: 1 }, on, document({ expiry: { at: null, afterStarts: 2 } })), "watching");
  });
});
