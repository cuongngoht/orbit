import assert from "node:assert/strict";
import { test } from "node:test";
import { TODAY_BRIEFING_LIMITS } from "@orbit-web/contracts";
import { briefingOf, type BriefingDocument, type BriefingFacts, type ItemNews } from "./briefing.js";
import { ofItem, ofOrbitWork, type Entry, type FoundItem } from "./entry.js";
import { orbitKey, type OrbitWork } from "./orbit-work.js";
import { planned, type KeptPlan } from "./plan.js";
import { momentOf, placed } from "./ranking.js";

const HCM = "Asia/Ho_Chi_Minh";
// Wednesday 6 January 2027, 08:00 in Ho Chi Minh City.
const NOW = Date.parse("2027-01-06T01:00:00Z");
const DAY = 86_400_000;
const iso = (at: number): string => new Date(at).toISOString();
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const key = (n: number): string => `item:${id(n)}`;
const YESTERDAY = iso(NOW - DAY);
const LONG_AGO = iso(NOW - 40 * DAY);
const [A, B] = [id(900), id(901)];
const WEEK = { timezone: HCM, workDays: [1, 2, 3, 4, 5], daysOff: [] as string[], briefingAt: "08:00" };

const item = (n: number, o: Partial<FoundItem> = {}, round: Partial<FoundItem["round"]> = {}): FoundItem => ({
  id: id(n), provider: "github", kind: "issue", label: `#${n}`, title: `A provider's title ${n}`, url: `https://github.com/acme/app/issues/${n}`, place: "acme/app", itemType: null, providerState: "open", draft: false, author: "lan", assignee: "ann",
  dueAt: null, dueFrom: null, unsure: false, checkedAt: iso(NOW), firstSeenAt: LONG_AGO, watchedSince: LONG_AGO, talk: null, sources: [A], mission: null, prepared: null, ...o, round: { number: 1, reason: "assigned", startedAt: LONG_AGO, basis: "provider", ended: null, ...round },
});
const work = (n: number, o: Partial<OrbitWork> = {}): OrbitWork => ({
  key: orbitKey("decision", id(n)), kind: "decision", type: "delivery_channel", title: `Decision ${n}`, reason: null, mission: null, assignmentId: null, turn: null, waiting: null, needs: [], since: LONG_AGO, dueAt: null, notice: false, settled: null, ...o,
});
const entriesOf = (items: FoundItem[], own: OrbitWork[] = []): Entry[] => [...items.map((i) => ofItem(i, HCM)), ...ofOrbitWork(own, HCM)];

const facts = (entries: Entry[], o: Partial<BriefingFacts> = {}, plans: Map<string, KeptPlan> = new Map()): BriefingFacts => ({
  entries: placed(planned(entries, plans, NOW), momentOf(WEEK, NOW)),
  news: new Map(),
  lastMoved: new Map(),
  before: null,
  staleDays: 5,
  sources: { watched: 1, updated: 1, paused: 0, hidden: 0, behind: [] },
  complete: true,
  watched: [{ id: A, shown: true }],
  upTo: 100,
  now: NOW,
  ...o,
});
const before = (o: Partial<NonNullable<BriefingFacts["before"]>> = {}): BriefingFacts["before"] => ({ madeAt: YESTERDAY, seen: { [A]: 50 }, own: { open: [], done: [] }, ...o });
const news = (...n: [number, Partial<ItemNews>][]): Map<string, ItemNews> => new Map(n.map(([i, x]) => [id(i), { began: false, changes: 0, events: [], ...x }]));
const part = (d: BriefingDocument, section: string): string[] => d.parts.find((p) => p.section === section)?.lines.map((l) => l.key) ?? [];

test("the first one says how things stand, and nothing of what happened", () => {
  const d = briefingOf(
    facts(entriesOf([item(1, { dueAt: "2027-01-04T00:00:00Z" }), item(2, { dueAt: "2027-01-06T00:00:00Z" }), item(3, { kind: "pull_request" }, { reason: "review_requested" }), item(4, {}, { startedAt: YESTERDAY }), item(5)], [work(6, { type: "blocked" })]), {
      news: news([4, { began: true }]),
    }),
  );
  assert.equal(d.since, null);
  assert.deepEqual(d.news, { new: 0, changed: 0, done: 0 });
  assert.deepEqual(d.parts.map((p) => [p.section, p.total]), [["decide", 1], ["overdue", 1], ["due_today", 1], ["review", 1]]);
  assert.deepEqual(d.top.map((l) => [l.key, l.tier]), [[orbitKey("decision", id(6)), "blocking"], [key(1), "overdue"], [key(2), "due_today"]]);
  assert.deepEqual([d.needsYou, d.pressing.blocking, d.pressing.overdue, d.pressing.new, d.pressing.follow_up], [6, 1, 1, 1, 1]);
});

test("it copies nothing of a provider's: references, and Orbit's own titles", () => {
  const d = briefingOf(facts(entriesOf([item(1, { dueAt: "2027-01-04T00:00:00Z" })], [work(2)])));
  assert.ok(!JSON.stringify(d).includes("A provider's title"));
  assert.deepEqual(d.top.map((l) => l.title), [null, "Decision 2"]);
});

test("later ones: what became theirs, what changed and what ended since, each once", () => {
  const d = briefingOf(
    facts(
      entriesOf([
        item(1, {}, { startedAt: YESTERDAY }), // new, and changed since
        item(2), // changed
        item(3), // nothing
        item(4, {}, { ended: { at: iso(NOW - 3_600_000), how: "closed" } }),
        item(5, {}, { ended: { at: iso(NOW - 3 * DAY), how: "reviewed" } }), // told of by an earlier one
        item(6, {}, { ended: { at: YESTERDAY, how: "closed" } }), // it began and ended between the two
      ]),
      { before: before(), news: news([1, { began: true, changes: 1, events: [60, 55] }], [2, { changes: 2, events: [71, 70] }], [4, { events: [80] }], [6, { began: true, events: [61, 60] }]) },
    ),
  );
  assert.deepEqual([part(d, "new"), part(d, "changed"), part(d, "done")], [[key(1)], [key(2)], [key(4), key(6)]]);
  assert.deepEqual(d.news, { new: 1, changed: 1, done: 2 });
  assert.deepEqual(d.parts.find((p) => p.section === "changed")?.lines[0]?.events, [71, 70]);
  assert.deepEqual(d.parts.find((p) => p.section === "done")?.lines[0]?.ended, { at: iso(NOW - 3_600_000), how: "closed", said: null });
});

test("a source that could not be shown keeps where it was, and brings what happened in it the day it can be", () => {
  const away = briefingOf(facts(entriesOf([]), { before: before({ seen: { [A]: 50, [B]: 20, [id(902)]: 7 } }), watched: [{ id: A, shown: true }, { id: B, shown: false }] }));
  assert.deepEqual(away.seen, { [A]: 100, [B]: 20 }, "and one that is not watched any more is let go");
  const back = briefingOf(facts(entriesOf([item(1, { sources: [B] })]), { before: before({ madeAt: YESTERDAY, seen: away.seen }), watched: [{ id: B, shown: true }], news: news([1, { began: true, events: [21] }]), upTo: 140 }));
  assert.deepEqual([part(back, "new"), back.seen], [[key(1)], { [B]: 140 }]);
});

test("of a source shown for the first time: what was there is no news, what became theirs since the last briefing is", () => {
  const d = briefingOf(
    facts(entriesOf([item(1, { sources: [B] }), item(2, { sources: [B] }, { startedAt: iso(NOW - 3_600_000) }), item(3, { sources: [B] }, { startedAt: iso(NOW - 3_600_000), basis: "found" }), item(4, { sources: [B] }, { ended: { at: iso(NOW - 60_000), how: "closed" } })]), { before: before(), watched: [{ id: A, shown: true }, { id: B, shown: true }] }),
  );
  assert.deepEqual([part(d, "new"), part(d, "done")], [[key(2)], []]);
  assert.deepEqual(d.seen, { [A]: 100, [B]: 100 });
});

test("inside Orbit, what the briefing before did not have is new, and what was settled since is done, once", () => {
  const settled = (n: number, at: number): OrbitWork => work(n, { settled: { at: iso(at), how: "accepted" } });
  const lead = { id: id(70), name: "Mai" };
  const first = briefingOf(facts(entriesOf([], [work(1), work(2), work(8, { turn: lead }), settled(3, NOW - 3_600_000), settled(4, NOW - 3 * DAY)])));
  assert.deepEqual(first.own, { open: [orbitKey("decision", id(1)), orbitKey("decision", id(2))], done: [orbitKey("decision", id(3))] });
  const d = briefingOf(facts(entriesOf([], [work(1), work(5, { type: "blocked" }), work(9, { turn: lead }), settled(2, NOW + 3_600_000), settled(3, NOW - 3_600_000)]), { before: before({ own: first.own }), now: NOW + DAY }));
  assert.deepEqual([part(d, "new"), part(d, "done")], [[orbitKey("decision", id(5))], [orbitKey("decision", id(2))]]);
});

test("a due date does not wait with what was put off or given to a team; what was put off is not theirs to do now", () => {
  const plans = new Map<string, KeptPlan>([[key(1), { round: 1, position: null, slot: null, snoozedUntil: iso(NOW + DAY), waitingOn: null, version: 1 }]]);
  const d = briefingOf(facts(entriesOf([item(1, { dueAt: "2027-01-04T00:00:00Z" }), item(2, { dueAt: "2027-01-06T00:00:00Z", mission: { id: id(5), title: "M", state: "open", purpose: "delegation", asks: false } })]), {}, plans));
  assert.deepEqual([part(d, "overdue"), part(d, "due_today"), d.needsYou, d.top], [[key(1)], [key(2)], 0, []]);
});

test("what nothing happened to for as long as the person said, unless it was put off until a time", () => {
  const plans = new Map<string, KeptPlan>([
    [key(2), { round: 1, position: null, slot: null, snoozedUntil: iso(NOW + DAY), waitingOn: null, version: 1 }],
    [key(3), { round: 1, position: null, slot: null, snoozedUntil: null, waitingOn: { who: "Cara", since: LONG_AGO }, version: 1 }],
  ]);
  const still = iso(NOW - 5 * DAY);
  const d = briefingOf(facts(entriesOf([item(1), item(2), item(3), item(4)]), { lastMoved: new Map([[id(1), still], [id(2), still], [id(3), still], [id(4), iso(NOW - 4 * DAY)]]) }, plans));
  assert.deepEqual(part(d, "stale"), [key(1), key(3)]);
  assert.equal(d.parts.find((p) => p.section === "stale")?.lines[0]?.stillSince, still);
});

test("nothing is said to stand still for a time in which it was not read", () => {
  const read = { checkedAt: iso(NOW - DAY) };
  const moved = (days: number): string => iso(NOW - days * DAY);
  const d = briefingOf(facts(entriesOf([item(1, read), item(2, read), item(3, { unsure: true })]), { lastMoved: new Map([[id(1), moved(5)], [id(2), moved(6)], [id(3), moved(9)]]) }));
  assert.deepEqual(part(d, "stale"), [key(2)]);
});

test("what the person pinned comes first, before what presses", () => {
  const plans = new Map<string, KeptPlan>([[key(5), { round: 1, position: 1, slot: null, snoozedUntil: null, waitingOn: null, version: 1 }]]);
  const d = briefingOf(facts(entriesOf([item(1, { dueAt: "2027-01-04T00:00:00Z" }), item(5)]), {}, plans));
  assert.deepEqual(d.top.map((l) => [l.key, l.tier, l.pinned]), [[key(5), "follow_up", true], [key(1), "overdue", false]]);
});

test("every part is counted whole and named in part; the document stays small", () => {
  const many = Array.from({ length: 1_000 }, (_, n) => item(n + 1, { dueAt: "2027-01-04T00:00:00Z" }));
  const own = Array.from({ length: 1_000 }, (_, n) => work(n + 2_000, { title: "t".repeat(500) }));
  const d = briefingOf(facts(entriesOf(many, own)));
  assert.deepEqual(d.parts.map((p) => [p.section, p.total, p.lines.length]), [["decide", 1_000, TODAY_BRIEFING_LIMITS.lines], ["overdue", 1_000, TODAY_BRIEFING_LIMITS.lines]]);
  assert.ok(Buffer.byteLength(JSON.stringify(d)) < 200_000);
});

test("who wrote and waits is told by itself, and not once more as something new", () => {
  const chat = (n: number, messages: number, round: Partial<FoundItem["round"]> = {}): FoundItem =>
    item(n, { provider: "microsoft_teams", kind: "conversation", label: "", place: "", itemType: "oneOnOne", providerState: "", talk: { type: "oneOnOne", account: null, messages, lastAt: messages === 0 ? null : iso(NOW - 3_600_000), excerpt: null, mention: false } }, { reason: "messaged", startedAt: iso(NOW - 3_600_000), ...round });
  const d = briefingOf(
    facts(entriesOf([chat(1, 2), item(2, {}, { startedAt: iso(NOW - 3_600_000) }), chat(3, 0, { ended: { at: iso(NOW - 60_000), how: "answered" } })]), {
      before: before(),
      news: news([1, { began: true }], [2, { began: true }], [3, { began: true }]),
    }),
  );
  assert.deepEqual([part(d, "messages"), part(d, "new"), part(d, "changed"), part(d, "done")], [[key(1)], [key(2)], [], [key(3)]]);
  assert.deepEqual([d.needsYou, d.pressing.message, d.news], [2, 1, { new: 1, changed: 0, done: 1 }]);
  // Nothing of what was written is in the document: it is kept for months.
  assert.ok(!JSON.stringify(d).includes("provider's title"));
});
