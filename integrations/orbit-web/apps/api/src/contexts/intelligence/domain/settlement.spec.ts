// WHAT A MISSION'S END MAKES OF THE NOTES ITS WORK LEFT (0.8.2): kept only with the hand-in a person's acceptance of the
// mission's result covers; discarded otherwise; waiting while the mission is open and its work goes on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settle, type NoteToSettle, type WorkFacts } from "./settlement.js";

const note = (id: string, assignmentId: string, revision: number, state = "validated"): NoteToSettle => ({ id, assignmentId, revision, state });
const work = (entries: [string, WorkFacts][]): Map<string, WorkFacts> => new Map(entries);

test("a completed mission: the note taken with its work's accepted hand-in is accepted -- a part's as much as the root's -- and every other is discarded, saying why", () => {
  const facts = work([
    ["root", { state: "COMPLETED", acceptedRevision: 2 }],
    ["part", { state: "COMPLETED", acceptedRevision: 1 }],
    ["never", { state: "CANCELLED", acceptedRevision: null }],
  ]);
  const out = settle("completed", [note("a", "root", 2), note("b", "root", 1), note("c", "part", 1), note("d", "never", 1), note("e", "gone", 1)], facts);
  assert.deepEqual(
    out.map((s) => [s.id, s.state]),
    [
      ["a", "accepted"],
      ["b", "discarded"],
      ["c", "accepted"],
      ["d", "discarded"],
      ["e", "discarded"],
    ],
  );
  assert.match(out[0]?.reason ?? "", /accepted, with hand-in 2/);
  assert.match(out[1]?.reason ?? "", /Hand-in 2 of its work was accepted, not hand-in 1/);
  assert.match(out[3]?.reason ?? "", /No hand-in of its work was accepted/);
});

test("a cancelled or failed mission discards every note waiting for it, saying how it ended", () => {
  const facts = work([["root", { state: "COMPLETED", acceptedRevision: 1 }]]);
  for (const end of ["cancelled", "failed"] as const) {
    const out = settle(end, [note("a", "root", 1), note("b", "part", 3)], facts);
    assert.deepEqual(
      out.map((s) => s.state),
      ["discarded", "discarded"],
      end,
    );
    assert.match(out[0]?.reason ?? "", new RegExp(`mission ${end === "cancelled" ? "was cancelled" : "failed"}`));
  }
});

test("an open mission: a note of work cancelled or failed is discarded; one of work still going on -- or a part only its lead accepted -- waits", () => {
  const facts = work([
    ["cancelled", { state: "CANCELLED", acceptedRevision: null }],
    ["failed", { state: "FAILED_FINAL", acceptedRevision: null }],
    ["led", { state: "COMPLETED", acceptedRevision: 1 }],
    ["going", { state: "AWAITING_ACCEPTANCE", acceptedRevision: null }],
  ]);
  const out = settle("open", [note("a", "cancelled", 1), note("b", "failed", 1), note("c", "led", 1), note("d", "going", 1), note("e", "unknown", 1)], facts);
  assert.deepEqual(
    out.map((s) => [s.id, s.state, s.reason]),
    [
      ["a", "discarded", "Its work was cancelled."],
      ["b", "discarded", "Its work failed."],
    ],
  );
});

test("only a validated note moves: one refused stays refused, and one that moved never moves back", () => {
  const facts = work([["root", { state: "COMPLETED", acceptedRevision: 1 }]]);
  for (const state of ["candidate", "invalid", "accepted", "discarded", "published", "active", "quarantined", "retired"]) {
    assert.deepEqual(settle("completed", [note("a", "root", 1, state)], facts), [], state);
    assert.deepEqual(settle("cancelled", [note("a", "root", 1, state)], facts), [], state);
  }
});
