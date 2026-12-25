// ONE READING of a source tree (src/frontend/reading.mjs, 0.7.0, ADR 0066). An import of tens of thousands of records goes
// on for a while: what it was decided on is what every record of it is dated by, whatever somebody edits meanwhile, and
// git is asked each thing once instead of once a batch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asRead } from "../src/frontend/reading.mjs";

// The port of a tree whose scopes hash to `hashes`, null for one that is gone; one it does not name could not be answered
// for, and `hashes: null` is no checkout at all. Everything it is asked is written down.
function treeOf(hashes, over = {}) {
  const asked = [];
  const answers = (scopes) => Object.fromEntries(scopes.filter((s) => Object.hasOwn(hashes, s)).map((s) => [s, hashes[s]]));
  const noted = (name, answer) => (...args) => (asked.push([name, ...args]), answer(...args));
  const source = { root: "/x", files: noted("files", () => ["a.mjs"]), commit: noted("commit", () => "abc1234"), branch: noted("branch", () => "main"), read: noted("read", (rel) => `text of ${rel}`), search: noted("search", () => []), changed: noted("changed", () => []), fingerprints: noted("fingerprints", (scopes) => (hashes === null ? null : answers(scopes))), ...over };
  return { asked, source };
}

test("a scope is asked about once, in whatever company it is asked again, and only what is new is asked", () => {
  const { asked, source } = treeOf({ src: { hash: "1" }, docs: { hash: "2" }, test: { hash: "3" } });
  const tree = asRead(source);
  assert.deepEqual(tree.fingerprints(["src", "docs"]), { src: { hash: "1" }, docs: { hash: "2" } });
  assert.deepEqual(tree.fingerprints(["docs", "test"]), { docs: { hash: "2" }, test: { hash: "3" } });
  assert.deepEqual(tree.fingerprints(["test", "src"]), { test: { hash: "3" }, src: { hash: "1" } });
  assert.deepEqual(asked, [["fingerprints", ["src", "docs"]], ["fingerprints", ["test"]]]);
});

test("what it answered first stands: the listing, the commit and each scope, whatever moves afterwards", () => {
  const now = { src: { hash: "before" } };
  const { asked, source } = treeOf(now, { files: () => ["one.mjs"], commit: () => "abc1234" });
  const tree = asRead(source);
  const first = [tree.files(), tree.commit(), tree.fingerprints(["src"])];
  now.src = { hash: "after" };
  Object.assign(source, { files: () => ["two.mjs"], commit: () => "def5678" });
  assert.deepEqual([tree.files(), tree.commit(), tree.fingerprints(["src"])], first);
  assert.deepEqual(asRead(source).fingerprints(["src"]), { src: { hash: "after" } }, "and the next command reads for itself");
  assert.equal(asked.length, 2);
});

// src/freshness.mjs tells the two apart: a scope the index no longer holds is GONE, and one nobody could answer for is
// unknown.
test("a scope that is gone is null, and one its repository could not answer for is left out, however often it is asked", () => {
  const { asked, source } = treeOf({ gone: null, src: { hash: "1" } });
  const tree = asRead(source);
  for (const _ of [1, 2]) assert.deepEqual(tree.fingerprints(["gone", "other::src", "src"]), { gone: null, src: { hash: "1" } });
  assert.equal(asked.length, 1);
});

test("no checkout is still no answer at all, and nothing asked is not a question", () => {
  const { asked, source } = treeOf(null, { files: () => null, commit: () => null });
  const tree = asRead(source);
  assert.deepEqual([tree.fingerprints(["src"]), tree.files(), tree.commit()], [null, null, null]);
  assert.deepEqual(tree.fingerprints([]), {});
  assert.deepEqual(asked, [["fingerprints", ["src"]]]);
});

test("everything else the port answers is asked as it was", () => {
  const { asked, source } = treeOf({}, { roots: [{ alias: "one" }] });
  const tree = asRead(source);
  for (const _ of [1, 2]) assert.deepEqual([tree.root, tree.roots, tree.branch(), tree.read("a.mjs"), tree.search("x"), tree.changed("abc")], ["/x", [{ alias: "one" }], "main", "text of a.mjs", [], []]);
  assert.equal(asked.length, 8);
});
