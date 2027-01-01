// When two who tell of something mean the same.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cameTo, exactly, known, lifeBegan, lifeCalled, REOPENED, type Moment } from "./moments.js";

const S = "github:issue:1:2";
const at = (minute: number, ms = 0): string => new Date(Date.UTC(2026, 11, 2, 9, minute, 0, ms)).toISOString();
// Told by whoever reads a list now and then: after one reading, and not later than the next.
const between = (from: number, to: number, what = REOPENED): Moment => ({ subject: S, what, after: at(from), at: at(to) });

test("an exact moment and a reading it falls into are one, whichever was told first", () => {
  const exact = exactly(S, REOPENED, at(7));
  assert.deepEqual(known([between(5, 10)], exact), between(5, 10));
  assert.deepEqual(known([exact], between(5, 10)), exact);
  assert.deepEqual(known([between(5, 10)], between(8, 12)), between(5, 10), "two who read at different times");
});
test("what was over before the one began, or began after it, is another", () => {
  assert.equal(known([between(5, 10)], exactly(S, REOPENED, at(5))), null, "it was so at the first reading already");
  assert.deepEqual(known([between(5, 10)], exactly(S, REOPENED, at(10))), between(5, 10));
  assert.equal(known([between(5, 10)], exactly(S, REOPENED, at(10, 1))), null);
  assert.equal(known([between(5, 10)], between(10, 15)), null);
  assert.equal(known([exactly(S, REOPENED, at(7))], exactly(S, REOPENED, at(7, 1))), null);
});
test("another thing's, or another kind, is no moment of it; of several it may be, it is the newest", () => {
  assert.equal(known([{ ...between(5, 10), subject: "github:issue:1:3" }], exactly(S, REOPENED, at(7))), null);
  assert.equal(known([between(5, 10, cameTo("Active"))], exactly(S, cameTo("Closed"), at(7))), null);
  assert.equal(known([exactly(S, REOPENED, at(6)), exactly(S, REOPENED, at(8))], between(5, 10))?.at, at(8));
});
test("a life begins with what was reopened last before it", () => {
  const of = [exactly(S, REOPENED, at(5)), exactly(S, REOPENED, at(20)), exactly(S, cameTo("Active"), at(25))];
  const lives = [4, 5, 19, 20, 50].map((m) => lifeCalled(lifeBegan(of, at(m))));
  assert.deepEqual(lives, ["opened", `reopened-${at(5)}`, `reopened-${at(5)}`, `reopened-${at(20)}`, `reopened-${at(20)}`]);
});
