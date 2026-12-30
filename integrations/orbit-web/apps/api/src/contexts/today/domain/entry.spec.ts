import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_TODAY_PLAN } from "@orbit-web/contracts";
import { isListed, itemIdOf, itemKey, ofItem, ofOrbitWork, type FoundItem } from "./entry.js";
import { orbitKey, orbitKeyOf, type OrbitWork } from "./orbit-work.js";

const ID = "11111111-1111-4111-8111-111111111111";
const PULL: FoundItem = {
  id: ID, provider: "github", kind: "pull_request", label: "#7", title: "Faster search", url: "https://github.com/acme/app/pull/7", place: "acme/app", itemType: null, providerState: "open", draft: false, author: "lan", assignee: "ann",
  dueAt: null, dueFrom: null, unsure: false, checkedAt: "2026-12-26T01:00:00.000Z", firstSeenAt: "2026-12-25T01:30:00.000Z", watchedSince: "2026-12-01T00:00:00.000Z", talk: null, sources: [], mission: null, prepared: null,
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

const TALK: FoundItem = {
  ...PULL, provider: "microsoft_teams", kind: "conversation", label: "", title: "Lan", url: "https://teams.microsoft.com/l/chat/19%3Aabc%40thread.v2/0?tenantId=t", place: "", itemType: "oneOnOne", providerState: "", author: "Lan", assignee: null,
  round: { ...PULL.round, reason: "messaged" }, talk: { type: "oneOnOne", account: null, messages: 2, lastAt: "2026-12-26T00:59:00.000Z", excerpt: "Can you look?", mention: false },
};

test("a conversation in which something waits is said by who waits for an answer, and what they wrote", () => {
  const e = ofItem(TALK, "UTC");
  assert.deepEqual([e.talks, e.reviews, e.view.waiting, e.view.talk], [true, false, { name: "Lan", employeeId: null }, TALK.talk]);
  // Nothing is shown of what a chat does not have: a number, a state, a place.
  assert.deepEqual([e.view.label, e.view.state, e.view.place, e.view.type], [null, null, null, null]);
  // One they keep though they answered it waits for nobody.
  const kept = ofItem({ ...TALK, talk: { type: "oneOnOne", account: null, messages: 0, lastAt: null, excerpt: null, mention: false } }, "UTC");
  assert.deepEqual([kept.talks, kept.view.waiting], [false, null]);
});

test("a conversation nobody named is called by what it is, wherever it is told of", () => {
  const called = (o: Partial<FoundItem>, type: "oneOnOne" | "group" | "meeting" | "channel"): string => ofItem({ ...TALK, ...o, talk: { type, account: null, messages: 1, lastAt: null, excerpt: null, mention: false } }, "UTC").view.title;
  assert.deepEqual([called({ title: "" }, "oneOnOne"), called({ title: "" }, "group"), called({ title: "" }, "meeting"), called({ title: "", place: "Design/General" }, "channel")], ["Chat", "Group chat", "Meeting chat", "Thread in Design/General"]);
  assert.equal(called({ title: "Launch" }, "group"), "Launch");
  // Anything else is called as its provider calls it.
  assert.equal(ofItem({ ...PULL, title: "" }, "UTC").view.title, "");
});

// A list that goes back a week, and for conversations a day.
const [WEEK, DAY] = [Date.parse("2026-12-19T02:00:00.000Z"), Date.parse("2026-12-25T02:00:00.000Z")];

test("of the conversations that are over, only those the person answered or put away lately are told", () => {
  const over = (how: "answered" | "handled" | "read" | "request_withdrawn" | "closed", at = "2026-12-26T01:00:00.000Z"): boolean => isListed(ofItem({ ...TALK, round: { ...TALK.round, ended: { at, how } } }, "UTC"), WEEK, DAY);
  assert.deepEqual([over("answered"), over("handled"), over("read"), over("request_withdrawn"), over("closed")], [true, true, false, false, false]);
  assert.equal(over("answered", "2026-12-25T01:59:00.000Z"), false);
  assert.equal(isListed(ofItem(TALK, "UTC"), WEEK, DAY), true, "one that goes on");
});

test("anything else that is over is told for a week -- longer, while the person has yet to say whether the work they gave of it goes on", () => {
  const over = (at: string, asks: boolean | null): boolean => isListed(ofItem({ ...PULL, mission: asks === null ? null : { id: ID, title: "Look at it", state: "open", purpose: "delegation", asks }, round: { ...PULL.round, ended: { at, how: "closed" } } }, "UTC"), WEEK, DAY);
  assert.deepEqual([over("2026-12-20T00:00:00.000Z", null), over("2026-12-20T00:00:00.000Z", true)], [true, true]);
  assert.deepEqual([over("2026-12-18T00:00:00.000Z", null), over("2026-12-18T00:00:00.000Z", false), over("2026-12-18T00:00:00.000Z", true)], [false, false, true]);
});

test("what is of Orbit's own is said by its owner's words, with no address outside", () => {
  const w: OrbitWork = {
    key: orbitKey("decision", ID), kind: "decision", type: "information", title: "Which price?", reason: "Assume 10 or 12?", mission: { id: ID, title: "Price it", state: "open" }, assignmentId: ID, turn: null, waiting: { id: ID, name: "Binh" }, needs: [],
    since: "2026-12-25T01:00:00.000Z", dueAt: null, notice: false, settled: null,
  };
  const [e] = ofOrbitWork([w], "UTC");
  assert.deepEqual([e?.view.origin, e?.view.url, e?.view.state, e?.view.said, e?.view.checkedAt], ["orbit", null, null, "Assume 10 or 12?", null]);
  assert.deepEqual(e?.view.waiting, { name: "Binh", employeeId: ID });
  assert.deepEqual(e?.view.mission, { id: ID, title: "Price it", state: "open", purpose: null, asks: false });
  assert.deepEqual([e?.decides, e?.reviews, e?.blocks, e?.itemId, e?.round, e?.firstSeenAt], [true, false, true, null, 0, w.since]);
});
