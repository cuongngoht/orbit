import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Work } from "./already.js";
import { AT_ONCE, gatheringOf, sortOut, type AtIt, type Before, type LeftOut, type Said, type ToDo } from "./gathering.js";
import type { Gathering, Item, OccurrenceFacts } from "./occurrence.js";

const at = (minutes: number): string => new Date(Date.parse("2027-01-04T02:00:00Z") + minutes * 60_000).toISOString();
const item = (n: number | string, over: Partial<Item> = {}): Item => ({ subject: `thing:${n}`, round: "1", what: "time", workType: "issue", title: `Thing ${n}`, url: null, facts: {}, source: "event_source:1", causalDepth: 0, reference: `thing ${n}`, repositories: [], ...over });
const news = (n: number | string, minutes: number, over: Partial<Item> = {}): ToDo => ({ item: item(n, over), newsAt: at(minutes) });
const there = (n: number | string, over: Partial<Item> = {}): ToDo => ({ item: item(n, over), newsAt: null });
const said = (found: ToDo[], over: Partial<Said> = {}): Said => ({ source: "event_source:1", found, until: at(60), stays: false, ...over });
type Asked = Parameters<typeof gatheringOf>[0];
// (Of a report: it is given everything there is.)
const ALL: Asked = { kind: "report", workTypes: [], conditions: { all: [] } };
const given = (d: Asked, of: Said[], had: Item[], until: string, over: { waited?: Before["waited"]; atIt?: AtIt } = {}): Gathering => gatheringOf(d, of, { had, waited: over.waited ?? [] }, over.atIt ?? new Map(), until);
const subjects = (g: { items: Item[] }): string[] => g.items.map((i) => i.subject.slice(6));

describe("what one piece of work is given to do", () => {
  test("news first, the oldest first, and then what simply is there", () => {
    const g = given(ALL, [said([there("a"), news("b", 30)]), said([news("c", 10)])], [], at(60));
    assert.deepEqual([subjects(g), g.leftOut, g.until], [["c", "b", "a"], 0, at(60)]);
  });

  test("news is given once; what is there is there again", () => {
    const g = given(ALL, [said([news("b", 30), there("a")])], [item("b"), item("a")], at(60));
    assert.deepEqual(subjects(g), ["a"]);
    assert.deepEqual(subjects(given(ALL, [said([news("b", 30, { round: "2" })])], [item("b")], at(60))), ["b"], "another round of it is news");
  });

  test("only what is its business: its kinds of work, its conditions, none of its own work, no endless chain", () => {
    const d = { kind: "report" as const, workTypes: ["issue" as const], conditions: { all: [{ field: "labels", op: "contains" as const, value: "bug" }] } };
    const bug: OccurrenceFacts = { labels: ["bug"] };
    const g = given(d, [said([there(1, { facts: bug }), there(2), there(3, { facts: bug, workType: "task" }), there(4, { facts: { ...bug, ownWork: true } }), there(5, { facts: bug, causalDepth: 9 })])], [], at(60));
    assert.deepEqual([subjects(g), g.leftOut], [["1"], 0], "and what is not is not said to be left out");
  });

  test("what became of each thing there is, each once (for whoever asks why one is not among them)", () => {
    const d: Asked = { kind: "investigate", workTypes: [], conditions: { all: [{ field: "labels", op: "contains", value: "bug" }] } };
    const bug = { facts: { labels: ["bug"] } };
    const atWork: Work = { missionId: "m", whose: "colleague", stands: "at_work", round: "1", began: at(0), exact: true };
    const many = Array.from({ length: AT_ONCE }, (_, i) => news(`n${i}`, i, bug));
    const found = [news("had", 1, bug), news("own", 2, { facts: { ...bug.facts, ownWork: true } }), news("deep", 3, { ...bug, causalDepth: 9 }), news("other", 4), news("theirs", 5, bug), ...many, there("last", bug)];
    const { gathering, things } = sortOut(d, [said(found), said([there("other", bug), there("n1", bug)])], { had: [item("had")], waited: [] }, new Map([["thing:theirs", [atWork]]]), at(600));
    const became = new Map(things.map((t) => [t.item.subject.slice(6), t.out]));
    assert.deepEqual(["had", "own", "deep", "theirs", "n0", "n1", "last"].map((n) => became.get(n)), ["handed_over", "own_work", "too_deep", "taken", null, null, "no_room"] satisfies (LeftOut | null)[]);
    assert.equal(became.get("other"), "no_room", "as whoever knows that it is its business says");
    assert.deepEqual([things.length, things.filter((t) => t.out === null).length], [5 + AT_ONCE + 1, gathering.items.length]);
  });

  test("the same thing twice is one thing", () => {
    assert.deepEqual(subjects(given(ALL, [said([there(1)]), said([there(1), news(1, 5)])], [], at(60))), ["1"]);
  });

  test("what there is no room for waits if it is news, and is counted either way", () => {
    const many = Array.from({ length: AT_ONCE + 20 }, (_, i) => news(i, i));
    const g = given(ALL, [said(many, { until: at(500) })], [], at(500));
    assert.deepEqual([g.items.length, g.leftOut, g.until, g.next], [AT_ONCE, 20, at(500), { "event_source:1": at(AT_ONCE) }], "read on from the first that was left");
    const next = given(ALL, [said(many.filter((t) => Date.parse(t.newsAt as string) >= Date.parse(g.next["event_source:1"] as string)), { until: at(500) })], g.items, at(500));
    assert.deepEqual([next.items.length, next.leftOut], [20, 0], "and nothing is dropped");
    const standing = given(ALL, [said(Array.from({ length: AT_ONCE + 5 }, (_, i) => there(i)))], [], at(60));
    assert.deepEqual([standing.items.length, standing.leftOut, standing.next], [AT_ONCE, 5, { "event_source:1": at(60) }]);
  });

  test("each of its sources is read on from where it was read to, or from the first of its own that was left", () => {
    const today = { source: "today" };
    assert.deepEqual(given(ALL, [said([news(1, 5)], { until: at(5) }), said([there(2, today)], { ...today, until: at(70) })], [], at(60)).next, { "event_source:1": at(5), today: at(70) });
    const many = [said(Array.from({ length: AT_ONCE }, (_, i) => news(i, i))), said([news("late", 200, today)], { ...today, until: at(300) })];
    assert.deepEqual(given(ALL, many, [], at(300)).next, { "event_source:1": at(60), today: at(200) });
  });

  test("it is never more than is kept, however much is said of each", () => {
    const long = "ă".repeat(1_000);
    const facts = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`event.f${i}`, long]));
    const g = given(ALL, [said(Array.from({ length: AT_ONCE }, (_, i) => there(i, { facts, title: "ă".repeat(300) })))], [], at(60));
    assert.ok(new TextEncoder().encode(JSON.stringify(g)).length < 65_536);
    assert.ok(g.items.length > 10 && g.items.length + g.leftOut === AT_ONCE);
    const few = given(ALL, [said([there(1, { facts })])], [], at(60));
    assert.deepEqual(few.items[0]?.facts, facts, "one alone is said whole");
  });

  test("nothing there is nothing", () => {
    assert.deepEqual(given(ALL, [said([])], [], at(60)), { items: [], leftOut: 0, until: at(60), next: { "event_source:1": at(60) }, taken: [], waits: [] });
  });
});

describe("what somebody is at already", () => {
  const LOOKS: Asked = { ...ALL, kind: "investigate" };
  const by = (over: Partial<Work> = {}): Work => ({ missionId: "m1", whose: "colleague", stands: "at_work", round: "1", began: at(0), exact: true, ...over });
  const at_ = (n: number | string, ...works: Work[]): AtIt => new Map([[`thing:${n}`, works]]);

  test("is not among what its work does something with, and is named beside it", () => {
    const g = given(LOOKS, [said([there("a"), there("b")])], [], at(60), { atIt: at_("a", by()) });
    assert.deepEqual([subjects(g), g.taken, g.leftOut], [["b"], ["thing a"], 0], "nor is it said that there was no room for it");
    for (const stands of ["handed_in", "done"] as const) assert.deepEqual(subjects(given(LOOKS, [said([there("a")])], [], at(60), { atIt: at_("a", by({ stands })) })), [], stands);
  });

  test("but a report is of everything, whoever is at what", () => {
    assert.deepEqual(subjects(given(ALL, [said([there("a"), there("b")])], [], at(60), { atIt: at_("a", by()) })), ["a", "b"]);
  });

  test("somebody who began before its last news does not know that news: it waits until they are done, and is not lost", () => {
    const atIt = at_("a", by({ round: "1", began: at(-60) }));
    const g = given(LOOKS, [said([news("a", 30, { round: `reopened-${at(20)}` })])], [], at(60), { atIt });
    assert.deepEqual([subjects(g), g.taken, g.waits.map((w) => [w.item.subject, w.newsAt]), g.next], [[], ["thing a"], [["thing:a", at(30)]], { "event_source:1": at(60) }], "its source is read on all the same");
    assert.deepEqual(subjects(given(LOOKS, [said([], { until: at(90) })], g.items, at(90), { waited: g.waits, atIt })), [], "they are at it still");
    const done = given(LOOKS, [said([], { until: at(120) })], [], at(120), { waited: g.waits, atIt: at_("a", by({ began: at(-60), stands: "done" })) });
    assert.deepEqual([subjects(done), done.waits], [["a"], []], "and then it is theirs to do");
  });

  test("what waits gives way to something newer about the same thing", () => {
    const waited = [{ item: item("a", { round: "sha1" }), newsAt: at(10) }];
    const g = given(LOOKS, [said([news("a", 50, { round: "sha2" })])], [], at(60), { waited });
    assert.deepEqual(g.items.map((i) => i.round), ["sha2"]);
  });

  test("what its source says again by itself is not kept to wait", () => {
    const g = given(LOOKS, [said([news("a", 30, { round: "sha2", source: "today" })], { source: "today", stays: true })], [], at(60), { atIt: at_("a", by({ round: "sha1", began: at(-60) })) });
    assert.deepEqual([g.taken, g.waits], [["thing a"], []]);
  });

  test("where more waits than is kept, its source is read again from the first of the rest", () => {
    const facts = { body: "x".repeat(2_000) };
    const many = Array.from({ length: 12 }, (_, i) => news(i, i, { round: "sha2", facts, title: "t".repeat(900) }));
    const g = given(LOOKS, [said(many)], [], at(60), { atIt: new Map(many.map((t) => [t.item.subject, [by({ round: "sha1", began: at(-60) })]])) });
    assert.ok(g.waits.length > 0 && g.waits.length < 12, String(g.waits.length));
    assert.equal(g.next["event_source:1"], at(g.waits.length));
  });

  test("what its employee was given among others before, and is there just as it was, is given again -- with how often", () => {
    const before = (...works: Work[]): (number | undefined)[] => given(LOOKS, [said([there("a")])], [], at(60), { atIt: at_("a", ...works) }).items.map((i) => i.before);
    const among = by({ whose: "own", stands: "done", exact: false });
    assert.deepEqual([before(), before(among), before(among, { ...among, missionId: "m2" })], [[undefined], [1], [2]]);
    assert.deepEqual(before({ ...among, whose: "colleague" }), [undefined], "what a colleague was given says nothing of it");
  });

  test("everything that is kept of it has room together", () => {
    const long = "ă".repeat(1_000);
    const many = Array.from({ length: 300 }, (_, i) => news(i, i, { round: "sha2", facts: { body: long, more: long }, title: "ă".repeat(300), reference: "ă".repeat(190) }));
    const g = given(LOOKS, [said(many)], [], at(400), { atIt: new Map(many.slice(0, 150).map((t) => [t.item.subject, [by({ round: "sha1", began: at(-60) })]])) });
    assert.ok(g.items.length > 0 && g.waits.length > 0 && g.taken.length > 0);
    // (As the database counts it: with a space after every colon and comma.)
    assert.ok(new TextEncoder().encode(JSON.stringify(g, null, 1).replace(/\n */g, " ")).length < 65_536);
  });
});
