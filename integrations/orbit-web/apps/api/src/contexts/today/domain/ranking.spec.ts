import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_TODAY_FILTER, TODAY_TIERS, type TodayMission } from "@orbit-web/contracts";
import { ofItem, ofOrbitWork, type Entry, type FoundItem } from "./entry.js";
import { orbitKey, type OrbitWork } from "./orbit-work.js";
import { planned, type KeptPlan } from "./plan.js";
import { byRank, isTheirs, momentOf, passes, placed, type Placed } from "./ranking.js";

const HCM = "Asia/Ho_Chi_Minh";
// Monday 28 December 2026, 08:00 in Ho Chi Minh City.
const NOW = Date.parse("2026-12-28T01:00:00Z");
const WEEK = { timezone: HCM, workDays: [1, 2, 3, 4, 5], daysOff: [] as string[], briefingAt: "08:00" };
const MOMENT = momentOf(WEEK, NOW);
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FRIDAY = "2026-12-25T02:00:00.000Z";
const LONG_AGO = "2026-11-02T02:00:00.000Z";

const item = (n: number, o: Partial<FoundItem> = {}, round: Partial<FoundItem["round"]> = {}): FoundItem => ({
  id: id(n), provider: "github", kind: "issue", label: `#${n}`, title: `Item ${n}`, url: `https://github.com/acme/app/issues/${n}`, place: "acme/app", itemType: null, providerState: "open", draft: false, author: "lan", assignee: "ann",
  dueAt: null, dueFrom: null, unsure: false, checkedAt: new Date(NOW).toISOString(), firstSeenAt: LONG_AGO, watchedSince: LONG_AGO, talk: null, sources: [id(900)], mission: null, prepared: null, ...o,
  round: { number: 1, reason: "assigned", startedAt: LONG_AGO, basis: "provider", ended: null, ...round },
});
const work = (n: number, o: Partial<OrbitWork> = {}): OrbitWork => ({
  key: orbitKey("decision", id(n)), kind: "decision", type: "delivery_channel", title: `Decision ${n}`, reason: null, mission: { id: id(500), title: "A mission", state: "open" }, assignmentId: null, turn: null, waiting: null, needs: [],
  since: LONG_AGO, dueAt: null, notice: false, settled: null, ...o,
});
const listOf = (items: FoundItem[], own: OrbitWork[] = []): Entry[] => [...items.map((i) => ofItem(i, HCM)), ...ofOrbitWork(own, HCM)];
const said = (p: Placed): string => `${p.group}/${p.tier}`;
const only = (e: Entry[]): string => said(placed(e, MOMENT)[0] as Placed);

test("a day is the person's own, and what is new began with their last working day", () => {
  assert.equal(MOMENT.day, "2026-12-28");
  // Midnight of Friday where they are; the weekend is not a working day.
  assert.equal(new Date(MOMENT.newSince).toISOString(), "2026-12-24T17:00:00.000Z");
  assert.equal(new Date(momentOf({ ...WEEK, daysOff: ["2026-12-25"] }, NOW).newSince).toISOString(), "2026-12-23T17:00:00.000Z");
  // Late on Sunday evening in New York it is Monday already in Ho Chi Minh City.
  assert.equal(momentOf({ ...WEEK, timezone: "America/New_York" }, NOW).day, "2026-12-27");
});

const talk = (n: number, lastAt: string, o: Partial<FoundItem> = {}): FoundItem =>
  item(n, { provider: "microsoft_teams", kind: "conversation", label: "", title: `Chat ${n}`, place: "", talk: { type: "oneOnOne", account: null, messages: 1, lastAt, excerpt: "Hello", mention: false }, ...o }, { reason: "messaged", startedAt: lastAt });

test("somebody who wrote waits: after a review, before what is only new, whoever has waited longest first", () => {
  const list = placed(listOf([item(1, {}, { startedAt: FRIDAY }), talk(2, "2026-12-28T00:50:00.000Z"), talk(3, "2026-12-28T00:10:00.000Z"), item(4, { kind: "pull_request" }, { reason: "review_requested" })]), MOMENT);
  assert.deepEqual(list.map((p) => [p.view.title, said(p)]), [["Item 4", "today/review"], ["Chat 3", "today/message"], ["Chat 2", "today/message"], ["Item 1", "today/new"]]);
  // One they keep after they answered it presses no more than anything else they follow.
  const kept = talk(5, FRIDAY, { talk: { type: "oneOnOne", account: null, messages: 0, lastAt: null, excerpt: null, mention: false } });
  assert.notEqual(placed(listOf([kept]), MOMENT)[0]?.tier, "message");
});

test("the order of what presses: held up, overdue, due today, a review, new, and the rest", () => {
  const list = placed(
    listOf([
      item(1), // theirs since long ago
      item(2, {}, { startedAt: FRIDAY }), // since their last working day
      item(3, { kind: "pull_request", dueAt: null }, { reason: "review_requested" }),
      item(4, { dueAt: "2026-12-28T00:00:00Z", dueFrom: "Release 1" }),
      item(5, { dueAt: "2026-12-27T00:00:00Z" }),
    ]),
    MOMENT,
  );
  assert.deepEqual(list.map((p) => [p.view.label, p.tier]), [["#5", "overdue"], ["#4", "due_today"], ["#3", "review"], ["#2", "new"], ["#1", "follow_up"]]);
  assert.deepEqual([...new Set(list.map((p) => TODAY_TIERS.indexOf(p.tier)))], [1, 2, 3, 5, 6]);
});

test("a day without a time is over when it ends; a moment is over when it comes", () => {
  assert.equal(only(listOf([], [work(1, { dueAt: "2026-12-28T00:59:00.000Z" })])), "decide/overdue");
  assert.equal(only(listOf([], [work(1, { dueAt: "2026-12-28T01:01:00.000Z" })])), "decide/due_today");
  assert.equal(only(listOf([item(1, { provider: "azure_devops", kind: "work_item", dueAt: "2026-12-27T17:00:00Z" })])), "today/due_today");
  // Due tomorrow is no reason to stand first: it stands where it would have, before what is due later.
  const later = placed(listOf([item(1, { dueAt: "2026-12-30T00:00:00Z" }), item(2, { dueAt: "2026-12-29T00:00:00Z" }), item(3)]), MOMENT);
  assert.deepEqual(later.map((p) => [p.view.label, p.tier]), [["#2", "follow_up"], ["#1", "follow_up"], ["#3", "follow_up"]]);
});

test("within a tier: the nearest due, then what has waited longest, then the key", () => {
  const list = placed(
    listOf([
      item(9, { dueAt: "2026-12-26T00:00:00Z" }),
      item(8, { dueAt: "2026-12-24T00:00:00Z" }, { startedAt: FRIDAY }),
      item(7, { dueAt: "2026-12-26T00:00:00Z" }, { startedAt: "2026-10-01T00:00:00.000Z" }),
      item(6, { dueAt: "2026-12-26T00:00:00Z" }),
    ]),
    MOMENT,
  );
  assert.deepEqual(list.map((p) => p.view.label), ["#8", "#7", "#6", "#9"]);
});

test("what was there at the first reading is not called new, whenever that was", () => {
  assert.equal(only(listOf([item(1, {}, { startedAt: FRIDAY, basis: "found" })])), "today/follow_up");
  assert.equal(only(listOf([item(1, {}, { startedAt: FRIDAY, basis: "observed" })])), "today/new");
});

test("whose move it is: a decision is the person's, a lead's review is the lead's, and what a lead needs first holds it up", () => {
  const lead = work(1, { key: orbitKey("review", id(1)), kind: "review", type: "lead_blocked", turn: { id: id(70), name: "Mai" }, waiting: { id: id(71), name: "Lan" }, needs: [orbitKey("decision", id(2)), orbitKey("decision", id(99))] });
  const list = placed(listOf([], [lead, work(2, { type: "desk_publication" }), work(3, { type: "desk_publication" })]), MOMENT);
  assert.deepEqual(list.map((p) => [p.view.title, said(p)]), [["Decision 2", "decide/blocking"], ["Decision 3", "decide/follow_up"], ["Decision 1", "waiting/review"]]);
  assert.deepEqual(list[2]?.view.needs, [{ key: orbitKey("decision", id(2)), type: "desk_publication", title: "Decision 2" }], "it names the decision there is, and no other");
  assert.deepEqual(list.map(isTheirs), [true, true, false]);
});

test("a decision that comes after another of the person's waits for that one, and is theirs once it is settled", () => {
  const after = work(1, { type: "acceptance", needs: [orbitKey("approval", "apr-1")] });
  const first = work(2, { key: orbitKey("approval", "apr-1"), kind: "approval", type: "repository.pull_request" });
  assert.deepEqual(placed(listOf([], [after, first]), MOMENT).map((p) => [p.view.title, said(p), isTheirs(p)]), [["Decision 2", "decide/blocking", true], ["Decision 1", "waiting/review", false]]);
  assert.equal(only(listOf([], [after])), "decide/review", "nothing is named that is not asked for any more");
});

test("which decisions hold work up: those it waits for, and every approval", () => {
  for (const type of ["information", "external_action", "reconciliation", "unschedulable", "blocked"]) assert.equal(only(listOf([], [work(1, { type })])), "decide/blocking", type);
  for (const type of ["delivery_channel", "desk_publication", "record_publication"]) assert.equal(only(listOf([], [work(1, { type })])), "decide/follow_up", type);
  assert.equal(only(listOf([], [work(1, { type: "acceptance" })])), "decide/review");
  assert.equal(only(listOf([], [work(1, { key: orbitKey("approval", id(1)), kind: "approval", type: "connector.write", dueAt: "2026-12-28T00:00:00.000Z" })])), "decide/blocking");
});

test("what was delivered to be read is in the day, and nothing to do", () => {
  const [notice] = placed(listOf([], [work(1, { type: "report", notice: true, since: FRIDAY })]), MOMENT);
  assert.equal(said(notice as Placed), "today/follow_up");
  assert.equal(isTheirs(notice as Placed), false);
});

test("an item with a mission at work on it is delegated; once the mission ended it is the person's again", () => {
  const mission = (state: TodayMission["state"], asks = false): TodayMission => ({ id: id(500), title: "A mission", state, purpose: "delegation", asks });
  assert.equal(only(listOf([item(1, { mission: mission("open"), dueAt: "2026-12-27T00:00:00Z" })])), "delegated/overdue");
  for (const state of ["completed", "cancelled", "failed"] as const) assert.equal(only(listOf([item(1, { mission: mission(state) })])), "today/follow_up", state);
});

test("work that was given away comes back to be decided when what it is about changed, also when that is that it is over", () => {
  const mission: TodayMission = { id: id(500), title: "A mission", state: "open", purpose: "delegation", asks: true };
  assert.equal(only(listOf([item(1, { mission, dueAt: "2026-12-27T00:00:00Z" })])), "decide/overdue");
  assert.equal(only(listOf([item(1, { mission }, { ended: { at: "2026-12-27T10:00:00.000Z", how: "closed" } })])), "decide/follow_up", "its provider closed it while they work on it");
  assert.equal(only(listOf([item(1, { mission: { ...mission, asks: false } }, { ended: { at: "2026-12-27T10:00:00.000Z", how: "closed" } })])), "done/follow_up");
  // Somebody who wrote since just waits for them again: what was given of the conversation is what it was.
  assert.deepEqual([only(listOf([talk(2, "2026-12-28T00:50:00.000Z", { mission })])), only(listOf([talk(2, "2026-12-28T00:50:00.000Z", { mission: { ...mission, asks: false } })]))], ["today/message", "delegated/message"]);
  // Put off, it waits like anything else.
  const later: KeptPlan = { round: 1, position: null, slot: null, snoozedUntil: "2026-12-29T01:00:00.000Z", waitingOn: null, version: 1 };
  assert.equal(only(planned(listOf([item(1, { mission })]), new Map([[`item:${id(1)}`, later]]), NOW)), "waiting/follow_up");
});

test("what the person put off waits; what they pinned stands first in its group, as they ordered it", () => {
  const plan = (o: Partial<KeptPlan>): KeptPlan => ({ round: 1, position: null, slot: null, snoozedUntil: null, waitingOn: null, version: 1, ...o });
  const key = (n: number): string => `item:${id(n)}`;
  const decision = orbitKey("decision", id(9));
  const plans = new Map([
    [key(1), plan({ snoozedUntil: "2026-12-28T02:00:00.000Z" })],
    [key(2), plan({ snoozedUntil: "2026-12-28T00:59:00.000Z" })], // its time has come
    [key(3), plan({ waitingOn: { who: "Cara", since: FRIDAY } })],
    [key(5), plan({ position: 12 })],
    [key(6), plan({ position: 2 })],
    [decision, plan({ round: 0, snoozedUntil: "2026-12-29T01:00:00.000Z" })],
  ]);
  const entries = listOf([item(1, { dueAt: "2026-12-27T00:00:00Z" }), item(2), item(3), item(4, { dueAt: "2026-12-27T00:00:00Z" }), item(5), item(6)], [work(9, { type: "blocked" }), work(10)]);
  const list = placed(planned(entries, plans, NOW), MOMENT);
  assert.deepEqual(list.map((p) => [p.view.title, said(p)]), [
    ["Decision 10", "decide/follow_up"],
    ["Item 6", "today/follow_up"], ["Item 5", "today/follow_up"], ["Item 4", "today/overdue"], ["Item 2", "today/follow_up"],
    ["Decision 9", "waiting/blocking"], ["Item 1", "waiting/overdue"], ["Item 3", "waiting/follow_up"],
  ]);
  assert.deepEqual([...list].sort(byRank).slice(0, 5).map((p) => p.view.title), ["Item 6", "Item 5", "Decision 9", "Item 1", "Item 4"], "of everything: the pinned, then what presses most, whatever its group");
});

test("what ended is among the handled, the last first", () => {
  const list = placed(
    listOf(
      [item(1, {}, { ended: { at: "2026-12-26T10:00:00.000Z", how: "closed" } }), item(2, { mission: { id: id(5), title: "M", state: "open", purpose: "mission", asks: false } }, { ended: { at: "2026-12-27T10:00:00.000Z", how: "reviewed" } })],
      [work(3, { type: "blocked", settled: { at: "2026-12-26T12:00:00.000Z", how: "accepted" } })],
    ),
    MOMENT,
  );
  assert.deepEqual(list.map((p) => [p.view.title, p.group, p.view.done?.how, p.view.done?.said]), [["Item 2", "done", "reviewed", null], ["Decision 3", "done", "settled", "accepted"], ["Item 1", "done", "closed", null]]);
});

test("the order is one text per thing, no two alike, and a list cut anywhere goes on from there", () => {
  const list = placed(listOf(Array.from({ length: 40 }, (_, n) => item(n + 1, { dueAt: n % 3 === 0 ? "2026-12-26T00:00:00Z" : null }, { startedAt: n % 2 === 0 ? FRIDAY : LONG_AGO })), [work(50), work(51, { dueAt: "2026-12-28T09:00:00.000Z" })]), MOMENT);
  assert.equal(new Set(list.map((p) => p.order)).size, list.length);
  const again = placed([...list].reverse(), MOMENT);
  assert.deepEqual(again.map((p) => p.view.key), list.map((p) => p.view.key), "whatever order they were read in");
  const cut = list[17] as Placed;
  assert.deepEqual(again.filter((p) => p.order > cut.order).map((p) => p.view.key), list.slice(18).map((p) => p.view.key));
});

test("a filter names where it is, what it is, and the provider's word for its state", () => {
  const list = listOf([item(1), item(2, { provider: "azure_devops", kind: "work_item", providerState: "Doing", sources: [id(901)] })], [work(3)]);
  const labels = (f: object): string[] => list.filter((e) => passes(e, { ...NO_TODAY_FILTER, ...f })).map((e) => e.view.title);
  assert.deepEqual(labels({}), ["Item 1", "Item 2", "Decision 3"]);
  assert.deepEqual(labels({ origin: "orbit" }), ["Decision 3"]);
  assert.deepEqual(labels({ source: id(901) }), ["Item 2"]);
  assert.deepEqual(labels({ kind: "issue" }), ["Item 1"]);
  assert.deepEqual(labels({ state: "Doing" }), ["Item 2"]);
  assert.deepEqual(labels({ state: "Doing", origin: "github" }), []);
});
