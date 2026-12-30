import assert from "node:assert/strict";
import { test } from "node:test";
import type { Said, Talk } from "./conversation.js";
import { changesOf, FACT_LENGTHS, factsOf, firstSight, gone, heard, isStale, NO_CONVERSATION, read, saysNothingNew, unread, type Asked, type Conclusion, type Facts, type KnownItem, type Observation, type Standing } from "./observation.js";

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
  ...NO_CONVERSATION,
  createdAt: T0,
  revision: T0,
  order: Date.parse(T0),
  ...o,
});
const said = (standing: Standing, o: Partial<Facts> = {}): Observation => ({ objectKey: "github:pull:1:7", kind: "pull_request", standing, facts: facts(o) });
const asked = (o: Partial<Asked> = {}): Asked => ({ askedAt: T1, since: null, readBefore: true, reason: "review_requested", elsewhere: false, waits: null, ...o });
const known = (o: Partial<KnownItem> = {}): KnownItem => ({
  id: "i",
  objectKey: "github:pull:1:7",
  kind: "pull_request",
  facts: { ...facts(), order: Date.parse(T0) },
  askedAt: T0,
  status: "open",
  round: { number: 1, open: true, startedAt: T0 },
  emptied: false,
  handledAt: null,
  kept: null,
  givenUpTo: null,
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
  const again = read(before, said("mine", { order: Date.parse(T1) }), asked({ since: { at: T1, by: "bob", after: { how: "reviewed", at: null } } }));
  assert.deepEqual([again.status, again.ends, again.begins], ["open", null, { number: 2, startedAt: T1, basis: "provider", requestedBy: "bob" }]);
  assert.deepEqual(typesOf(again), ["round_started"]);
  // Not named by the provider: Orbit saw it, and it was not theirs the last time Orbit looked -- whatever was read of the
  // source before.
  assert.equal(read(before, said("mine"), asked({ readBefore: false })).begins?.basis, "observed");
});

test("asked for again between two readings: by the provider's word the round under way ended, and the next began", () => {
  const again = read(known(), said("mine", { order: Date.parse(T1) }), asked({ since: { at: T1, by: "bob", after: { how: "reviewed", at: null } } }));
  assert.deepEqual([again.status, again.ends, again.begins], ["open", "reviewed", { number: 2, startedAt: T1, basis: "provider", requestedBy: "bob" }]);
  assert.deepEqual(typesOf(again), ["round_ended", "round_started"]);
  // The request the round began with is not another one; nor is one that has none before it, whatever two clocks say.
  for (const since of [{ at: T0, by: "bob", after: { how: "reviewed" as const, at: null } }, { at: T1, by: "bob", after: null }]) {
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

// ---- conversations ---------------------------------------------------------------------------------------------------------

const at = (minute: number): string => new Date(Date.parse(T0) + minute * 60_000).toISOString();
const wrote = (minute: number, o: Partial<Said> = {}): Said => ({ id: `m${minute}`, at: at(minute), by: "Lan", mine: false, mention: false, text: `text ${minute}`, ...o });
const talk = (said: Said[], o: Partial<Talk> = {}): Talk => ({ said, readAt: null, hidden: false, named: false, ...o });
const chat = (t: Talk, o: Partial<Facts> = {}): Observation => ({
  objectKey: "teams:chat:t:19:a@thread.v2",
  kind: "conversation",
  standing: "mine",
  facts: facts({ label: "", title: "Lan", place: "", providerState: "", author: null, assignee: null, baseRef: null, baseSha: null, headSha: null, isDraft: null, isFork: null, order: null, ...o }),
  talk: t,
});
// What the reading engine does with an answer about a conversation: what is known first, then what the answer says.
function answered(k: KnownItem | undefined, o: Observation, minute: number): Conclusion {
  const h = heard(o, k);
  const a = asked({ askedAt: at(minute), since: h.since, reason: "messaged", waits: h.waits });
  return k === undefined ? firstSight(h.observation, a) : read(k, h.observation, a);
}
// ... and what is known after it.
function after(k: KnownItem | undefined, c: Conclusion, minute: number, o: Partial<KnownItem> = {}): KnownItem {
  assert.ok(c.facts !== null);
  const round = c.begins === null ? { ...(k as KnownItem).round, open: c.status === "open" } : { number: c.begins.number, open: true, startedAt: c.begins.startedAt };
  return known({ objectKey: "teams:chat:t:19:a@thread.v2", kind: "conversation", facts: c.facts, askedAt: at(minute), status: c.status, round, ...o });
}

test("a conversation becomes the person's with the first message that waits, and is said by the one that names them", () => {
  const c = answered(undefined, chat(talk([wrote(1), wrote(2, { by: "Binh", mention: true, text: "@Ann see this" }), wrote(3)], { readAt: at(0) })), 4);
  assert.deepEqual(c.begins, { number: 1, startedAt: at(1), basis: "provider", requestedBy: "Lan" });
  assert.deepEqual({ messages: c.facts?.messages, last: c.facts?.lastMessageAt, mention: c.facts?.mention, excerpt: c.facts?.excerpt, author: c.facts?.author }, { messages: 3, last: at(3), mention: true, excerpt: "@Ann see this", author: "Binh" });
  assert.deepEqual(c.events, [{ type: "found", detail: { reason: "messaged", at: at(1), basis: "provider", by: "Binh", wroteAt: at(2), mention: true, thereAt: at(0) } }]);
  assert.ok(!JSON.stringify(c.events).includes("see this"), "no text is in an event");
});

test("many messages in a row are one round, and only one that names the person is news of it", () => {
  const first = after(undefined, answered(undefined, chat(talk([wrote(1)])), 2), 2);
  const more = answered(first, chat(talk([wrote(1), wrote(3), wrote(4)])), 5);
  assert.deepEqual([more.begins, more.ends, typesOf(more), more.facts?.messages, more.facts?.excerpt], [null, null, [], 3, "text 4"]);
  const named = answered(after(first, more, 5), chat(talk([wrote(1), wrote(3), wrote(4), wrote(6, { mention: true, by: "Binh" }), wrote(7)])), 8);
  assert.deepEqual(named.events, [{ type: "message", detail: { by: "Binh", wroteAt: at(6), mention: true, thereAt: null } }]);
  // The same answer again says nothing new.
  const k = after(first, named, 8);
  assert.equal(saysNothingNew(k, answered(k, chat(talk([wrote(1), wrote(3), wrote(4), wrote(6, { mention: true, by: "Binh" }), wrote(7)])), 9)), true);
});

test("it is over once they answered, read or handled it, and the text goes with it", () => {
  const k = after(undefined, answered(undefined, chat(talk([wrote(1)])), 2), 2);
  const cases: [Talk, string | null, Standing][] = [
    [talk([wrote(1), wrote(3, { mine: true, by: "Ann" })], { readAt: at(3) }), null, "answered"],
    [talk([wrote(1)], { readAt: at(1) }), null, "read"],
    [talk([wrote(1)]), at(1), "handled"],
    [talk([wrote(1)], { hidden: true }), null, "read"],
    // What they were written was taken back: they neither read it nor answered.
    [talk([]), null, "request_withdrawn"],
    [talk([], { readAt: at(0) }), null, "request_withdrawn"],
  ];
  for (const [t, handledAt, how] of cases) {
    const c = answered({ ...k, handledAt }, chat(t), 5);
    assert.deepEqual([c.status, c.ends, typesOf(c)], [how, how, ["round_ended"]], how);
    assert.deepEqual([c.facts?.messages, c.facts?.lastMessageAt, c.facts?.mention, c.facts?.excerpt, c.facts?.author], [0, null, false, null, null]);
    // Asked again, nothing more is said of it.
    assert.equal(saysNothingNew(after(k, c, 5, { handledAt }), answered(after(k, c, 5, { handledAt }), chat(t), 6)), true);
  }
});

test("answered is answered, whatever they read there afterwards, and whoever wrote after that", () => {
  const k = after(undefined, answered(undefined, chat(talk([wrote(1)])), 2), 2);
  const talked = [wrote(1), wrote(3, { mine: true }), wrote(4)];
  assert.deepEqual([answered(k, chat(talk(talked, { readAt: at(5) })), 6).ends, answered(k, chat(talk([...talked, wrote(7)], { readAt: at(5) })), 8).ends], ["answered", "answered"]);
});

test("one that was put off, or has its time set aside, stays when it was only read, and is over once they answered", () => {
  const k: KnownItem = { ...after(undefined, answered(undefined, chat(talk([wrote(1)])), 2), 2), kept: "until_answered" };
  assert.equal(answered(k, chat(talk([wrote(1)], { readAt: at(2) })), 3).status, "open");
  assert.equal(answered(k, chat(talk([wrote(1), wrote(2, { mine: true })], { readAt: at(3) })), 4).ends, "answered");
  // What they wrote before it began is no answer to it.
  assert.equal(answered(k, chat(talk([wrote(0, { mine: true }), wrote(1)], { readAt: at(3) })), 4).status, "open");
});

test("one that is over stays over as it ended, whatever is read there afterwards", () => {
  const k = after(undefined, answered(undefined, chat(talk([wrote(1)])), 2), 2);
  const said2 = [wrote(1), wrote(3, { mine: true })];
  const over = after(k, answered(k, chat(talk(said2)), 4), 4);
  const later = answered(over, chat(talk(said2, { readAt: at(5) })), 6);
  assert.deepEqual([over.status, later.status, later.ends, later.events], ["answered", "answered", null, []]);
});

test("a message after they had caught up begins the next round, also when nobody looked in between", () => {
  const k = after(undefined, answered(undefined, chat(talk([wrote(1)])), 2), 2);
  const c = answered(k, chat(talk([wrote(1), wrote(3, { mine: true }), wrote(4)])), 5);
  assert.deepEqual([c.ends, c.begins?.number, c.begins?.startedAt, typesOf(c)], ["answered", 2, at(4), ["round_ended", "round_started"]]);
  assert.equal(c.events[1]?.detail.thereAt, at(3));
  // The first of them was deleted: nobody caught up, and the round goes on.
  const taken = answered(k, chat(talk([wrote(3)], { readAt: at(0) })), 5);
  assert.deepEqual([taken.ends, taken.begins], [null, null]);
  // They marked it as unread again after it had ended: it is theirs again.
  const ended = after(k, answered(k, chat(talk([wrote(1)], { readAt: at(1) })), 5), 5);
  assert.deepEqual(answered(ended, chat(talk([wrote(1)], { readAt: at(0) })), 6).begins, { number: 2, startedAt: at(1), basis: "provider", requestedBy: "Lan" });
});

test("in a channel only what names them is theirs, and what they wrote there themselves answers it", () => {
  const named = { named: true };
  assert.equal(heard(chat(talk([wrote(1), wrote(2)], named)), undefined).observation.standing, "request_withdrawn");
  const c = answered(undefined, chat(talk([wrote(1), wrote(2, { mention: true }), wrote(3)], named)), 4);
  assert.deepEqual([c.facts?.messages, c.begins?.startedAt], [1, at(2)]);
  assert.equal(answered(after(undefined, c, 4), chat(talk([wrote(1), wrote(2, { mention: true }), wrote(3), wrote(5, { mine: true })], named)), 6).ends, "answered");
});

test("one the person keeps stays after it was read, says what is new in it, and ends by their word", () => {
  const k: KnownItem = { ...after(undefined, answered(undefined, chat(talk([wrote(1)])), 2), 2), kept: "until_done" };
  const quiet = answered(k, chat(talk([wrote(1)], { readAt: at(1) })), 3);
  assert.deepEqual([quiet.status, quiet.ends, quiet.begins, typesOf(quiet), quiet.facts?.messages, quiet.facts?.excerpt], ["open", null, null, [], 0, null]);
  const again = answered({ ...after(k, quiet, 3), kept: "until_done" }, chat(talk([wrote(1), wrote(4), wrote(5)], { readAt: at(1) })), 6);
  assert.deepEqual(again.events, [{ type: "message", detail: { by: "Lan", wroteAt: at(4), mention: false, thereAt: at(1) } }]);
  assert.deepEqual([again.ends, again.begins, again.facts?.messages], [null, null, 2]);
  // Nothing is planned with it any more, and it was read: the next look ends it.
  assert.equal(answered({ ...after(k, quiet, 3), kept: null }, chat(talk([wrote(1)], { readAt: at(1) })), 7).ends, "read");
});

test("the first message after they gave away what was written until then is news; the next ones are not, unless they name them", () => {
  const given: KnownItem = { ...after(undefined, answered(undefined, chat(talk([wrote(1), wrote(2)])), 3), 3), kept: "until_answered", givenUpTo: at(2) };
  const first = answered(given, chat(talk([wrote(1), wrote(2), wrote(4)])), 5);
  assert.deepEqual([first.status, first.begins, first.events], ["open", null, [{ type: "message", detail: { by: "Lan", wroteAt: at(4), mention: false, thereAt: null } }]]);
  const known2: KnownItem = { ...after(given, first, 5), kept: "until_answered", givenUpTo: at(2) };
  assert.deepEqual(typesOf(answered(known2, chat(talk([wrote(1), wrote(2), wrote(4), wrote(6)])), 7)), []);
  assert.deepEqual(typesOf(answered(known2, chat(talk([wrote(1), wrote(2), wrote(4), wrote(6, { mention: true })])), 7)), ["message"]);
  // They read it: it stays on their list for the work made of it, and is over once they answered.
  assert.deepEqual([answered(known2, chat(talk([wrote(1), wrote(2), wrote(4)], { readAt: at(5) })), 8).status, answered(known2, chat(talk([wrote(1), wrote(2), wrote(4), wrote(7, { mine: true })])), 8).ends], ["open", "answered"]);
});
