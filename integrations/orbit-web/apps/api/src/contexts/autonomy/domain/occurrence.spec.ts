import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AUTONOMY_OCCURRENCE_STATES, isSettledOccurrence, SETTLED_AUTONOMY_OCCURRENCES, type AutonomyOccurrenceState } from "@orbit-web/contracts";
import { maySay, moved, STEPS, type Mover, type Occurrence, type Shows } from "./occurrence.js";

const AT = "2027-01-01T02:00:00.000Z";
const LATER = "2027-01-01T03:00:00.000Z";
const inState = (state: AutonomyOccurrenceState, over: Partial<Occurrence> = {}): Occurrence => ({
  id: "o", responsibilityId: "r", employeeId: "e", revision: 1, subject: "github:issue:1:2", round: "1", what: "github.issue_assigned", workType: "issue", title: "Rounding is wrong", url: null,
  facts: {}, source: "event_source:s", entry: "e1", correlationId: "c", causalDepth: 0, reference: "octo/app#2", repositories: [], gathered: null, failures: 0, priority: null, putOff: null, state, decision: null, reason: null, failure: null, dueAt: AT, takenBy: null, tries: 0,
  authorizationId: null, approvalId: null, missionId: null, readingId: null, beganAt: null, foundAt: AT, settledAt: null, updatedAt: AT, version: 1, ...over,
});
// Everything a step could ask to be shown.
const ALL: Shows = { reason: { code: "why", words: "Because." }, dueAt: LATER, hand: "h", failure: "TRANSIENT", authorizationId: "a", approvalId: "p", missionId: "m" };
const MOVERS: readonly Mover[] = ["sweep", "person", "system"];

describe("the states of an occurrence", () => {
  test("only the steps of the table are taken: every other pair is refused, whoever says it", () => {
    let taken = 0;
    for (const from of AUTONOMY_OCCURRENCE_STATES) for (const to of AUTONOMY_OCCURRENCE_STATES) for (const by of MOVERS) {
      const may = STEPS[to].by.includes(by) && (STEPS[to].from.includes(from) || (by === "person" && STEPS[to].asked?.includes(from) === true));
      assert.equal(maySay(from, to, by), may);
      if (may) {
        taken += 1;
        assert.equal(moved(inState(from), to, by, ALL, AT).state, to, `${from} -> ${to} by ${by}`);
      } else assert.throws(() => moved(inState(from), to, by, ALL, AT), /cannot become/, `${from} -> ${to} by ${by}`);
    }
    assert.ok(taken > 20);
  });

  test("nothing follows what is settled, and nothing becomes found again", () => {
    for (const from of SETTLED_AUTONOMY_OCCURRENCES) for (const to of AUTONOMY_OCCURRENCE_STATES) for (const by of MOVERS) assert.ok(!maySay(from, to, by), `${from} -> ${to}`);
    for (const from of AUTONOMY_OCCURRENCE_STATES) for (const by of MOVERS) assert.ok(!maySay(from, "DISCOVERED", by));
  });

  test("every state that is not settled can go on, and can be taken back by a person", () => {
    for (const s of AUTONOMY_OCCURRENCE_STATES.filter((x) => !isSettledOccurrence(x))) {
      assert.ok(maySay(s, "CANCELLED", "person"), s);
      assert.ok(AUTONOMY_OCCURRENCE_STATES.some((to) => to !== "CANCELLED" && to !== "SUPERSEDED" && maySay(s, to, "sweep")), s);
    }
  });

  test("its owner puts off whatever is not settled, or gives it to somebody else, wherever it stands; nobody else skips a step for that", () => {
    for (const s of AUTONOMY_OCCURRENCE_STATES) {
      const open = !isSettledOccurrence(s);
      assert.deepEqual([maySay(s, "DEFERRED", "person"), maySay(s, "LINKED", "person")], [open, open], s);
    }
    for (const by of ["sweep", "system"] as const) assert.deepEqual([maySay("DISCOVERED", "DEFERRED", by), maySay("BLOCKED", "DEFERRED", by), maySay("BLOCKED", "LINKED", by)], [false, false, false]);
  });

  test("what is put off stays put off through every other step, until its owner takes it up again", () => {
    const off = moved(inState("READY", { authorizationId: "a" }), "DEFERRED", "person", { reason: { code: "put_off", words: "Later." }, dueAt: LATER, putOff: { until: LATER } }, AT);
    assert.deepEqual([off.putOff, off.dueAt], [{ at: AT, until: LATER }, LATER]);
    const looked = moved(off, "EVALUATING", "sweep", { hand: "h", dueAt: LATER }, LATER);
    assert.deepEqual(looked.putOff, { at: AT, until: LATER });
    assert.equal(moved(looked, "DEFERRED", "person", { reason: { code: "taken_up", words: "Now." }, dueAt: LATER, putOff: null }, LATER).putOff, null);
    assert.deepEqual(moved(inState("BLOCKED"), "DEFERRED", "person", { reason: { code: "put_off", words: "Later." }, dueAt: LATER, putOff: { until: null } }, AT).putOff, { at: AT, until: null });
  });

  test("a step that does not bring what it has to is refused, and says what is missing", () => {
    for (const to of AUTONOMY_OCCURRENCE_STATES) {
      const { from, by, shows } = STEPS[to];
      if (from.length === 0 || shows.length === 0) continue;
      assert.throws(() => moved(inState(from[0]!), to, by[0]!, {}, AT), (err: Error & { details?: { lacks?: string[] } }) => assert.deepEqual(err.details?.lacks, [...shows]) === undefined, to);
    }
    assert.throws(() => moved(inState("EVALUATING"), "NO_ACTION", "sweep", { reason: { code: "", words: "" } }, AT), /only with its reason/);
  });

  test("begun work needs a person's yes: one kept from before counts, none does not", () => {
    assert.throws(() => moved(inState("READY"), "DISPATCHING", "sweep", { hand: "h", dueAt: LATER }, AT), /authorization/);
    const o = moved(inState("READY", { authorizationId: "a" }), "DISPATCHING", "sweep", { hand: "h", dueAt: LATER }, AT);
    assert.equal(o.takenBy, "h");
    assert.equal(o.dueAt, LATER);
    assert.equal(o.tries, 1);
  });

  test("what is settled is in nobody's hand and is not due; what is let go of is due when it says", () => {
    const linked = moved(inState("DISPATCHING", { takenBy: "h", dueAt: LATER, authorizationId: "a", tries: 2 }), "LINKED", "sweep", { missionId: "m", began: true, decision: "CREATE_NEW_WORK" }, AT);
    assert.deepEqual([linked.settledAt, linked.dueAt, linked.takenBy, linked.beganAt, linked.tries], [AT, null, null, AT, 0]);
    const joined = moved(inState("EVALUATING", { takenBy: "h" }), "LINKED", "sweep", { missionId: "m", decision: "LINK_EXISTING_WORK" }, AT);
    assert.equal(joined.beganAt, null, "work that was there was not begun by it");
    const later = moved(inState("EVALUATING", { takenBy: "h", tries: 1 }), "DEFERRED", "sweep", { reason: { code: "off_hours", words: "Outside its hours." }, dueAt: LATER }, AT);
    assert.deepEqual([later.dueAt, later.takenBy, later.settledAt, later.tries], [LATER, null, null, 1]);
    const blocked = moved(inState("EVALUATING", { takenBy: "h" }), "BLOCKED", "sweep", { reason: { code: "access_lost", words: "It may not read that any more." }, failure: "AUTHORIZATION" }, AT);
    assert.equal(blocked.dueAt, null, "what only a person can lift is not tried again by itself");
    assert.equal(moved({ ...blocked, dueAt: AT }, "EVALUATING", "sweep", { hand: "h2", dueAt: LATER }, AT).failure, null);
  });

  test("what something was before after all waits for its turn again: ready as it was, and in nobody's hand", () => {
    const o = moved(inState("DISPATCHING", { takenBy: "h", dueAt: LATER, authorizationId: "a", tries: 2, decision: "CREATE_NEW_WORK" }), "READY", "sweep", { decision: "CREATE_NEW_WORK", reason: { code: "busy", words: "It is at work." }, dueAt: LATER }, AT);
    assert.deepEqual([o.state, o.takenBy, o.dueAt, o.authorizationId, o.decision, o.reason?.code, o.tries], ["READY", null, LATER, "a", "CREATE_NEW_WORK", "busy", 0]);
  });

  test("whoever did not come back is taken over from", () => {
    assert.equal(moved(inState("EVALUATING", { takenBy: "gone" }), "EVALUATING", "sweep", { hand: "next", dueAt: LATER }, AT).takenBy, "next");
    assert.equal(moved(inState("DISPATCHING", { takenBy: "gone", authorizationId: "a" }), "EVALUATING", "sweep", { hand: "next", dueAt: LATER }, AT).takenBy, "next");
  });
});
