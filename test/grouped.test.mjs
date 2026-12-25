// The leaf that groups a list and leaves out its repeats (src/grouped.mjs): in the order things came, and in one pass.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { groupedBy, inPieces, uniqueBy } from "../src/grouped.mjs";

test("a group keeps the order its members came in, and the groups the order their first member did", () => {
  const byLetter = groupedBy(["b1", "a1", "b2", "c1", "a2"], (x) => x[0]);
  assert.deepEqual([...byLetter], [["b", ["b1", "b2"]], ["a", ["a1", "a2"]], ["c", ["c1"]]]);
  assert.deepEqual(uniqueBy(["b1", "a1", "b2", "c1", "a2"], (x) => x[0]), ["b1", "a1", "c1"]);
  assert.deepEqual([[...groupedBy([], String)], uniqueBy([], String)], [[], []]);
});

test("a key is only a key: whatever a record calls itself, it lands in its own group", () => {
  assert.deepEqual([...groupedBy(["constructor", "__proto__", "constructor"], (x) => x)], [["constructor", ["constructor", "constructor"]], ["__proto__", ["__proto__"]]]);
});

test("two hundred thousand that share one key cost one pass", () => {
  const began = performance.now();
  const list = Array.from({ length: 200000 }, (_, i) => i);
  assert.deepEqual([groupedBy(list, () => "one").get("one").length, uniqueBy(list, () => "one")], [200000, [0]]);
  assert.ok(performance.now() - began < 2000);
});

test("a list in pieces is every one of it, in order, so many at a time", () => {
  assert.deepEqual(inPieces([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual([inPieces([1, 2], 2), inPieces([1], 200), inPieces([], 200)], [[[1, 2]], [[1]], []]);
});

test("it is a leaf: it imports nothing, so any side may ask it", () => {
  assert.doesNotMatch(readFileSync(new URL("../src/grouped.mjs", import.meta.url), "utf8"), /\bimport\b.*from|\bimport\s*\(/);
});
