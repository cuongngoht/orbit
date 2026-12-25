// src/memory/support.mjs is the ONE definition of how independent sessions
// make a record certain -- engineering and project knowledge both reconcile by
// it, each consumer imports it directly.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_SUPPORT, counted, derive, ownWords, settled, stoodOf, supportOf } from "../src/memory/support.mjs";

const at = (day) => ({ host: "laptop-a", at: `2026-09-${day}T10:00:00.000Z` });


test("two independent sessions and nothing against is certain; a contradiction keeps it possible", () => {
  const one = counted(NO_SUPPORT, at("20"), "seen");
  const two = counted(one, at("21"), "seen");
  assert.deepEqual([derive(one), derive(two)], ["possible", "certain"]);
  assert.equal(derive(counted(two, at("22"), "contested")), "possible");
});

test("A, B, A is two sessions and never three", () => {
  const s = [at("20"), at("21"), at("20")].reduce((support, seen) => counted(support, seen, "seen"), NO_SUPPORT);
  assert.equal(s.sessions, 2);
});

test("unsupported record support is refused without seeding historical observations", () => {
  assert.throws(() => supportOf({ evidence: ["a"], lastSeenBy: at("20") }), /Unsupported record support schema/);
});

test("settled says why, and never claims more than the support shows", () => {
  const out = settled({ id: "x" }, counted(NO_SUPPORT, at("20"), "seen"), "said once");
  assert.deepEqual([out.confidence, out.because], ["possible", "said once"]);
});

// ---- a record that leaves, and one that came from another machine (0.7.0, ADR 0066) ----

const standing = (...lists) => lists.reduce((s, [day, list]) => counted(s, at(day), list), NO_SUPPORT);

const EVERY_STANDING = [standing(), standing(["20", "seen"]), standing(["20", "seen"], ["21", "seen"]), standing(["20", "contested"]), standing(["20", "seen"], ["21", "contested"])];

test("a sentence made of this machine's counts is told from one somebody said, however many it counts", () => {
  for (const support of EVERY_STANDING) assert.equal(ownWords(settled({}, support).because), undefined, JSON.stringify(support));
  assert.equal(ownWords("12 independent session(s), 0 contradicting"), undefined);
  assert.equal(ownWords("the handler reserves before it answers"), "the handler reserves before it answers");
  assert.equal(ownWords(undefined), undefined);
});

test("a record no session here stands behind says so, unless somebody said why it is so", () => {
  assert.match(settled({}, NO_SUPPORT).because, /no session here has confirmed it/);
  assert.equal(settled({}, NO_SUPPORT, "read in the handler").because, "read in the handler");
  assert.equal(settled({}, NO_SUPPORT).confidence, "possible");
});

test("how a record stood is one word, and a contradiction is not hidden behind the sessions that agreed", () => {
  assert.deepEqual(EVERY_STANDING.map(stoodOf), ["possible", "possible", "certain", "contested", "contested"]);
});
