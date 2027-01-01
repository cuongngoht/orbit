// What is kept of everything known of one thing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { factsWithin, sizeOf } from "./facts.js";

test("what fits is kept whole, in its order", () => {
  const facts = { state: "open", labels: ["bug", "ưu tiên"], draft: false, hours: 4, severity: null };
  assert.deepEqual(factsWithin(facts), facts);
  assert.deepEqual(Object.keys(factsWithin(facts)), Object.keys(facts));
});
test("the first of it comes first; of a list its first entries stay; what has no room is not said to be known", () => {
  const facts = { labels: Array.from({ length: 64 }, (_, i) => `label ${i}`), title: "x".repeat(400), state: "open" };
  const kept = factsWithin(facts, 300);
  assert.ok(Array.isArray(kept.labels) && kept.labels.length === 16 && kept.labels[0] === "label 0");
  assert.equal("title" in kept, false);
  assert.equal(kept.state, "open");
  assert.ok(sizeOf(kept) <= 300);
  assert.deepEqual(factsWithin({ labels: ["y".repeat(900)], none: [] }, 100), { none: [] }, "a list none of which fits is not said to be empty");
  assert.deepEqual(factsWithin(facts, -5), {});
});
