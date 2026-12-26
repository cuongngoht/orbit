import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_TODAY_PLAN } from "@orbit-web/contracts";
import { itemIdOf, itemKey, ofItem, ofOrbitWork, type FoundItem } from "./entry.js";
import { orbitKey, orbitKeyOf, type OrbitWork } from "./orbit-work.js";

const ID = "11111111-1111-4111-8111-111111111111";
const PULL: FoundItem = {
  id: ID, provider: "github", kind: "pull_request", label: "#7", title: "Faster search", url: "https://github.com/acme/app/pull/7", place: "acme/app", itemType: null, providerState: "open", draft: false, author: "lan", assignee: "ann",
  dueAt: null, dueFrom: null, unsure: false, checkedAt: "2026-12-26T01:00:00.000Z", firstSeenAt: "2026-12-25T01:30:00.000Z", sources: [], mission: null,
  round: { number: 3, reason: "review_requested", startedAt: "2026-12-25T01:00:00.000Z", basis: "provider", ended: null },
};

test("a key names one item, or one thing of Orbit's own, and nothing else", () => {
  assert.equal(itemIdOf(itemKey(ID)), ID);
  for (const other of ["", "item:", `item:${ID}x`, "item:../x", ID, orbitKey("decision", ID)]) assert.equal(itemIdOf(other), null, other);
  assert.deepEqual(orbitKeyOf(orbitKey("approval", `apr-${ID}`)), { kind: "approval", id: `apr-${ID}` });
  for (const other of ["orbit:secret:1", "orbit:decision:", itemKey(ID)]) assert.equal(orbitKeyOf(other), null, other);
});

test("an entry knows which time it is the person's, and since when Orbit has seen it", () => {
  const e = ofItem(PULL, "UTC");
  assert.deepEqual([e.round, e.firstSeenAt, e.planned, e.view.plan], [3, "2026-12-25T01:30:00.000Z", null, NO_TODAY_PLAN]);
});

test("who waits is said where it is known: the author of a change whose review is asked for, until it is given", () => {
  assert.deepEqual(ofItem(PULL, "UTC").view.waiting, { name: "lan", employeeId: null });
  assert.equal(ofItem({ ...PULL, author: null }, "UTC").view.waiting, null);
  assert.equal(ofItem({ ...PULL, round: { ...PULL.round, ended: { at: "2026-12-26T01:00:00.000Z", how: "reviewed" } } }, "UTC").view.waiting, null);
  // Somebody wrote an issue; whether they wait for it, nobody said.
  assert.equal(ofItem({ ...PULL, kind: "issue", round: { ...PULL.round, reason: "assigned" } }, "UTC").view.waiting, null);
});

test("what is of Orbit's own is said by its owner's words, with no address outside", () => {
  const w: OrbitWork = {
    key: orbitKey("decision", ID), kind: "decision", type: "information", title: "Which price?", reason: "Assume 10 or 12?", mission: { id: ID, title: "Price it", state: "open" }, assignmentId: ID, turn: null, waiting: { id: ID, name: "Binh" }, needs: [],
    since: "2026-12-25T01:00:00.000Z", dueAt: null, notice: false, settled: null,
  };
  const [e] = ofOrbitWork([w], "UTC");
  assert.deepEqual([e?.view.origin, e?.view.url, e?.view.state, e?.view.said, e?.view.checkedAt], ["orbit", null, null, "Assume 10 or 12?", null]);
  assert.deepEqual(e?.view.waiting, { name: "Binh", employeeId: ID });
  assert.deepEqual(e?.view.mission, { id: ID, title: "Price it", state: "open", purpose: null });
  assert.deepEqual([e?.decides, e?.reviews, e?.blocks, e?.itemId, e?.round, e?.firstSeenAt], [true, false, true, null, 0, w.since]);
});
