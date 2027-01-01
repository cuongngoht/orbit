import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { alreadyOf, givenBefore, leftOutOf, roundBegan, standsOf, type Work } from "./already.js";

const NOW = Date.parse("2027-01-04T02:00:00Z");
const MINUTE = 60_000;
const at = (minutes: number): string => new Date(NOW + minutes * MINUTE).toISOString();
const by = (over: Partial<Work> = {}): Work => ({ missionId: "m1", whose: "colleague", stands: "at_work", round: "opened", began: at(-60), exact: true, ...over });
const found = (round = "opened", foundAt = at(-30)) => ({ round, foundAt });
const said = (o: { round: string; foundAt: string }, ...works: Work[]): string | null => {
  const v = alreadyOf(o, works, NOW);
  return v === null ? null : `${v.to} ${"reason" in v ? v.reason.code : ""}${"decision" in v ? ` ${v.decision}` : ""}${"missionId" in v && v.missionId !== undefined ? ` ${v.missionId}` : ""}`;
};

test("how a mission stands is its own state and that of the work it hangs on", () => {
  assert.deepEqual([standsOf("open", "RUNNING"), standsOf("open", "BLOCKED"), standsOf("open", "AWAITING_ACCEPTANCE"), standsOf("completed", "COMPLETED"), standsOf("cancelled", "CANCELLED"), standsOf("failed", "FAILED_FINAL")], ["at_work", "at_work", "handed_in", "done", null, null]);
});

test("when a round began is in its name, where that is said at all", () => {
  for (const first of ["opened", "1", "completed"]) assert.equal(roundBegan(first), -Infinity, first);
  assert.equal(roundBegan("reopened-2027-01-03T10:00:00.000Z"), Date.parse("2027-01-03T10:00:00Z"));
  assert.equal(roundBegan("in review-2027-01-03T10:00:00Z"), Date.parse("2027-01-03T10:00:00Z"));
  assert.equal(roundBegan("2027-01-03T10:00:00.000Z"), Date.parse("2027-01-03T10:00:00Z"));
  for (const no of ["3f2a".repeat(10), "hand-in-2", "revision-3", "due-2027-01-09T10:00:00.000Z", "review-77"]) assert.equal(roundBegan(no), null, no);
});

describe("what becomes of something found, by the work there is about it", () => {
  test("nobody is at it, and nobody was", () => {
    assert.equal(said(found()), null);
  });

  test("a colleague is at it: that work stands for it; its own employee is: it is part of that", () => {
    assert.equal(said(found(), by()), "LINKED linked LINK_EXISTING_WORK m1");
    assert.equal(said(found(), by({ whose: "own" })), "LINKED joined JOIN_EXISTING_WORK m1");
    assert.equal(said(found(), by({ whose: "given", exact: false })), "LINKED linked LINK_EXISTING_WORK m1", "or what a person gave somebody");
  });

  test("its own goes before a colleague's, what is known for certain before what is not, the first before the later", () => {
    const of = (...works: Work[]): string | null => said(found(), ...works)?.split(" ").at(-1) ?? null;
    assert.equal(of(by({ missionId: "a" }), by({ missionId: "b", whose: "own" })), "b");
    assert.equal(of(by({ missionId: "a", whose: "given", exact: false }), by({ missionId: "b", whose: "given" })), "b");
    assert.equal(of(by({ missionId: "a", began: at(-5) }), by({ missionId: "b", began: at(-50) })), "b");
  });

  test("it was handed in: a person's look at it is what is missing", () => {
    assert.equal(said(found(), by({ stands: "handed_in" })), "LINKED handed_in REQUEST_REVIEW m1");
    assert.equal(said(found(), by({ stands: "handed_in" }), by({ missionId: "m2" })), "LINKED linked LINK_EXISTING_WORK m2", "unless somebody is at it beside that");
  });

  test("it was done, in this round: it is not done again", () => {
    assert.equal(said(found(), by({ stands: "done" })), "NO_ACTION done_already IGNORE_DUPLICATE m1");
  });

  test("what was given with other things, or for nobody knows what, says of what is over only that it was over -- unless it began after this was found", () => {
    assert.equal(said(found(), by({ stands: "done", whose: "given", exact: false })), null);
    assert.equal(said(found(), by({ stands: "done", whose: "given", exact: false, began: at(-10) })), "NO_ACTION done_already IGNORE_DUPLICATE m1");
  });

  test("an issue that was opened again is work of its own -- once those are done who are at it as it was", () => {
    const again = found(`reopened-${at(-40)}`);
    assert.equal(said(again, by({ stands: "done" })), null);
    assert.equal(said(again, by({ stands: "handed_in" })), null);
    assert.equal(said(again, by()), "DEFERRED earlier_at_work m1");
    assert.equal(said(again, by({ began: at(-20) })), "LINKED linked LINK_EXISTING_WORK m1", "whoever began after it was opened again knows that");
  });

  test("another commit is another thing to look at: what was found of the one before it says nothing of it", () => {
    const next = found("bbbb");
    assert.equal(said(next, by({ round: "aaaa", stands: "done" })), null);
    assert.equal(said(next, by({ round: "aaaa", stands: "handed_in" })), null);
    assert.equal(said(next, by({ round: "aaaa" })), "DEFERRED earlier_at_work m1");
    assert.equal(said(next, by({ round: "bbbb" })), "LINKED linked LINK_EXISTING_WORK m1");
    assert.equal(said(next, by({ round: null, began: at(-5) })), "LINKED linked LINK_EXISTING_WORK m1", "what began after it was found is about it");
    assert.equal(said(next, by({ round: null, began: at(-90) })), "DEFERRED earlier_at_work m1");
  });

  test("the same waits for a yes: whoever asked first goes first", () => {
    const asked = by({ missionId: null, stands: "about_to" });
    assert.equal(said(found(), asked), "DEFERRED asked_already");
    assert.equal(said(found("bbbb"), { ...asked, round: "aaaa" }), null, "but not for what was asked of another commit");
    assert.equal(said(found(), asked, by({ missionId: "m2" })), "LINKED linked LINK_EXISTING_WORK m2", "what is begun is there, whatever waits beside it");
  });
});

describe("one of several things there are to do about", () => {
  test("is left out for good where it is being done or was, and for now where somebody is at it as it was", () => {
    assert.equal(leftOutOf("opened", []), null);
    for (const stands of ["at_work", "handed_in", "done"] as const) assert.equal(leftOutOf("opened", [by({ stands })]), "done", stands);
    assert.equal(leftOutOf("bbbb", [by({ round: "aaaa" })]), "waits");
    assert.equal(leftOutOf("opened", [by({ stands: "about_to", missionId: null })]), "waits");
    assert.equal(leftOutOf("bbbb", [by({ round: "aaaa", stands: "done" })]), null);
  });

  test("what its employee was given among others, and is over, is counted and not taken for done", () => {
    const among = by({ whose: "own", stands: "done", exact: false });
    assert.equal(leftOutOf("opened", [among]), null);
    assert.equal(givenBefore("opened", [among, { ...among, missionId: "m2" }, by({ stands: "done", exact: false }), by({ whose: "own" })]), 2);
  });
});
