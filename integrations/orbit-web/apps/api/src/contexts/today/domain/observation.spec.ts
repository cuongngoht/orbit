import assert from "node:assert/strict";
import { test } from "node:test";
import { changesOf, FACT_LENGTHS, factsOf, firstSight, gone, isStale, read, saysNothingNew, unread, type Asked, type Facts, type KnownItem, type Observation, type Standing } from "./observation.js";

const T0 = "2026-03-02T01:00:00.000Z";
const T1 = "2026-03-02T01:30:00.000Z";

const facts = (o: Partial<Facts> = {}): Facts => ({
  label: "#7",
  title: "Totals are wrong",
  url: "https://github.com/octo/one/pull/7",
  place: "octo/one",
  itemType: null,
  providerState: "open",
  author: "bob",
  assignee: "ann",
  dueAt: null,
  dueFrom: null,
  baseRef: "main",
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  isDraft: false,
  isFork: false,
  createdAt: T0,
  revision: T0,
  order: Date.parse(T0),
  ...o,
});
const said = (standing: Standing, o: Partial<Facts> = {}): Observation => ({ objectKey: "github:pull:1:7", kind: "pull_request", standing, facts: facts(o) });
const asked = (o: Partial<Asked> = {}): Asked => ({ askedAt: T1, since: null, readBefore: true, reason: "review_requested", elsewhere: false, ...o });
const known = (o: Partial<KnownItem> = {}): KnownItem => ({
  id: "i",
  objectKey: "github:pull:1:7",
  kind: "pull_request",
  facts: { ...facts(), order: Date.parse(T0) },
  askedAt: T0,
  status: "open",
  round: { number: 1, open: true, startedAt: T0 },
  emptied: false,
  ...o,
});
const typesOf = (c: { events: { type: string }[] }): string[] => c.events.map((e) => e.type);

test("when a first round began is said with who says so", () => {
  const provider = firstSight(said("mine"), asked({ since: { at: T0, by: "bob", after: null } }));
  assert.deepEqual(provider.begins, { number: 1, startedAt: T0, basis: "provider", requestedBy: "bob" });
  assert.deepEqual(provider.events, [{ type: "found", detail: { reason: "review_requested", at: T0, basis: "provider", by: "bob" } }]);
  // Read whole before, and it was not there: it became theirs since.
  assert.equal(firstSight(said("mine"), asked()).begins?.basis, "observed");
  // The first reading of the source: it was so already, and nobody here knows since when.
  assert.deepEqual(firstSight(said("mine"), asked({ readBefore: false })).begins, { number: 1, startedAt: T1, basis: "found", requestedBy: null });
});

test("an older answer never replaces a newer one, and the same revision is ordered by when it was asked", () => {
  const k = known({ facts: { ...facts(), order: 10 }, askedAt: T0 });
  assert.equal(isStale(k, facts({ order: 9 }), T1), true);
  assert.equal(isStale(k, facts({ order: 11 }), "2026-03-01T00:00:00.000Z"), false);
  assert.equal(isStale(k, facts({ order: 10 }), T1), false);
  assert.equal(isStale(k, facts({ order: 10 }), "2026-03-01T00:00:00.000Z"), true);
  // No revision at all: only when it was asked.
  const byTime = known({ facts: { ...facts(), order: Date.parse(T1) }, askedAt: T1 });
  assert.equal(isStale(byTime, facts({ order: null }), T0), true);
  assert.equal(isStale(byTime, facts({ order: null }), "2026-03-02T02:00:00.000Z"), false);
});

test("an open item read again says what changed, and nothing when nothing did", () => {
  assert.deepEqual(read(known(), said("mine"), asked()), { facts: facts() as never, status: "open", ends: null, begins: null, events: [] });
  const c = read(known(), said("mine", { headSha: "c".repeat(40), dueAt: T1, dueFrom: "Milestone 1.0", order: Date.parse(T1) }), asked());
  assert.deepEqual(c.events, [
    { type: "due", detail: { from: null, to: T1 } },
    { type: "head", detail: { from: "b".repeat(40), to: "c".repeat(40) } },
  ]);
  assert.equal(c.begins, null);
  // The commit the target branch stands on moves by itself: no event for it.
  assert.deepEqual(read(known(), said("mine", { baseSha: "d".repeat(40) }), asked()).events, []);
  assert.equal(String(changesOf(facts(), facts({ title: "x".repeat(400) }))[0]?.detail.to).length, 200);
});

test("each way it stops being theirs ends the round as that, and only that", () => {
  for (const standing of ["unassigned", "request_withdrawn", "reviewed", "moved"] as const) {
    const c = read(known(), said(standing), asked());
    assert.deepEqual([c.status, c.ends, c.events], [standing, standing, [{ type: "round_ended", detail: { reason: standing } }]]);
  }
  const closed = read(known(), said("closed", { providerState: "merged" }), asked());
  assert.deepEqual([closed.status, closed.ends, typesOf(closed)], ["closed", "closed", ["state", "round_ended"]]);
});

test("something else that still finds it theirs keeps it open, and the round goes on", () => {
  const c = read(known(), said("moved", { place: "octo/two" }), asked({ elsewhere: true }));
  assert.deepEqual([c.status, c.ends, c.begins, c.events], ["open", null, null, []]);
  assert.deepEqual(gone(known(), "access_lost", true).status, "open");
});

test("reopened, or asked for again, is the next round: the one before stays ended", () => {
  const before = known({ status: "reviewed", round: { number: 1, open: false, startedAt: T0 } });
  const again = read(before, said("mine", { order: Date.parse(T1) }), asked({ since: { at: T1, by: "bob", after: "reviewed" } }));
  assert.deepEqual([again.status, again.ends, again.begins], ["open", null, { number: 2, startedAt: T1, basis: "provider", requestedBy: "bob" }]);
  assert.deepEqual(typesOf(again), ["round_started"]);
  // Not named by the provider: Orbit saw it, and it was not theirs the last time Orbit looked -- whatever was read of the
  // source before.
  assert.equal(read(before, said("mine"), asked({ readBefore: false })).begins?.basis, "observed");
});

test("asked for again between two readings: by the provider's word the round under way ended, and the next began", () => {
  const again = read(known(), said("mine", { order: Date.parse(T1) }), asked({ since: { at: T1, by: "bob", after: "reviewed" } }));
  assert.deepEqual([again.status, again.ends, again.begins], ["open", "reviewed", { number: 2, startedAt: T1, basis: "provider", requestedBy: "bob" }]);
  assert.deepEqual(typesOf(again), ["round_ended", "round_started"]);
  // The request the round began with is not another one; nor is one that has none before it, whatever two clocks say.
  for (const since of [{ at: T0, by: "bob", after: "reviewed" as const }, { at: T1, by: "bob", after: null }]) {
    const same = read(known(), said("mine"), asked({ since }));
    assert.deepEqual([same.ends, same.begins, same.events], [null, null, []]);
  }
});

test("an answer that says nothing new is told from one that does", () => {
  const same = read(known(), said("mine", { order: Date.parse(T1) }), asked());
  assert.equal(saysNothingNew(known(), same), true);
  // What nobody is told of is kept all the same: another author's name, the commit under the target branch, a revision.
  assert.equal(saysNothingNew(known(), read(known(), said("mine", { baseSha: "d".repeat(40) }), asked())), false);
  assert.equal(saysNothingNew(known(), read(known(), said("mine", { revision: T1 }), asked())), false);
  assert.equal(saysNothingNew(known({ status: "unknown" }), same), false);
  assert.equal(saysNothingNew(known({ emptied: true }), same), false);
  assert.equal(saysNothingNew(known(), read(known(), said("closed"), asked())), false);
});

test("one that can no longer be seen is hidden, not ended; seen again, the same round goes on", () => {
  const lost = gone(known(), "access_lost", false);
  assert.deepEqual([lost.status, lost.ends, typesOf(lost), lost.facts], ["access_lost", null, ["access_lost"], null]);
  const back = read(known({ status: "access_lost" }), said("mine"), asked());
  assert.deepEqual([back.status, back.begins, typesOf(back)], ["open", null, ["access_back"]]);
  // Told once.
  assert.deepEqual(gone(known({ status: "access_lost" }), "access_lost", false).events, []);
});

test("one the provider deleted is closed; one that could not be read is neither open nor closed", () => {
  const deleted = gone(known(), "closed", false);
  assert.deepEqual([deleted.status, deleted.ends, typesOf(deleted)], ["closed", "closed", ["round_ended"]]);
  assert.deepEqual([unread(known()).status, unread(known()).events], ["unknown", []]);
  assert.equal(unread(known({ status: "access_lost" })).status, "access_lost");
  assert.deepEqual(read(known({ status: "unknown" }), said("mine"), asked()).events, []);
});

test("what was let go of is taken up again without a word of what changed meanwhile", () => {
  const emptied = known({ emptied: true, facts: { ...facts({ title: "", assignee: null }), order: Date.parse(T0) } });
  assert.deepEqual(read(emptied, said("mine"), asked()).events, []);
});

test("a title is one line anybody can be shown: no control character, no half character, no more than is kept", () => {
  const kept = factsOf(facts({ title: " Totals\u0000 are\r\n\u2028wrong \ud83d ", assignee: "é".repeat(300), url: "https://x" }));
  assert.equal(kept.title, "Totals are wrong \ufffd");
  assert.equal(kept.assignee?.length, FACT_LENGTHS.assignee);
  assert.equal(kept.assignee?.endsWith("é…"), true);
  // Cut between two characters, never through one.
  const cut = factsOf(facts({ title: `${"x".repeat(498)}😀 and more` })).title;
  assert.equal(cut, `${"x".repeat(498)}…`);
  // What was kept, read again, is the same: nothing changed.
  assert.deepEqual(factsOf(kept), kept);
  assert.deepEqual([kept.order, kept.isDraft, kept.dueAt], [Date.parse(T0), false, null]);
});
