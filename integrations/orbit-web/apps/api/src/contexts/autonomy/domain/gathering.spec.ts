import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AT_ONCE, gatheringOf, type Said, type ToDo } from "./gathering.js";
import type { Item, OccurrenceFacts } from "./occurrence.js";

const at = (minutes: number): string => new Date(Date.parse("2027-01-04T02:00:00Z") + minutes * 60_000).toISOString();
const item = (n: number | string, over: Partial<Item> = {}): Item => ({ subject: `thing:${n}`, round: "1", what: "time", workType: "issue", title: `Thing ${n}`, url: null, facts: {}, source: "event_source:1", causalDepth: 0, reference: `thing ${n}`, repositories: [], ...over });
const news = (n: number | string, minutes: number, over: Partial<Item> = {}): ToDo => ({ item: item(n, over), newsAt: at(minutes) });
const there = (n: number | string, over: Partial<Item> = {}): ToDo => ({ item: item(n, over), newsAt: null });
const said = (found: ToDo[], over: Partial<Said> = {}): Said => ({ source: "event_source:1", found, until: at(60), ...over });
const ALL = { workTypes: [], conditions: { all: [] } };
const subjects = (g: { items: Item[] }): string[] => g.items.map((i) => i.subject.slice(6));

describe("what one piece of work is given to do", () => {
  test("news first, the oldest first, and then what simply is there", () => {
    const g = gatheringOf(ALL, [said([there("a"), news("b", 30)]), said([news("c", 10)])], [], at(60));
    assert.deepEqual([subjects(g), g.leftOut, g.until], [["c", "b", "a"], 0, at(60)]);
  });

  test("news is given once; what is there is there again", () => {
    const g = gatheringOf(ALL, [said([news("b", 30), there("a")])], [item("b"), item("a")], at(60));
    assert.deepEqual(subjects(g), ["a"]);
    assert.deepEqual(subjects(gatheringOf(ALL, [said([news("b", 30, { round: "2" })])], [item("b")], at(60))), ["b"], "another round of it is news");
  });

  test("only what is its business: its kinds of work, its conditions, none of its own work, no endless chain", () => {
    const d = { workTypes: ["issue" as const], conditions: { all: [{ field: "labels", op: "contains" as const, value: "bug" }] } };
    const bug: OccurrenceFacts = { labels: ["bug"] };
    const g = gatheringOf(d, [said([there(1, { facts: bug }), there(2), there(3, { facts: bug, workType: "task" }), there(4, { facts: { ...bug, ownWork: true } }), there(5, { facts: bug, causalDepth: 9 })])], [], at(60));
    assert.deepEqual([subjects(g), g.leftOut], [["1"], 0], "and what is not is not said to be left out");
  });

  test("the same thing twice is one thing", () => {
    assert.deepEqual(subjects(gatheringOf(ALL, [said([there(1)]), said([there(1), news(1, 5)])], [], at(60))), ["1"]);
  });

  test("what there is no room for waits if it is news, and is counted either way", () => {
    const many = Array.from({ length: AT_ONCE + 20 }, (_, i) => news(i, i));
    const g = gatheringOf(ALL, [said(many, { until: at(500) })], [], at(500));
    assert.deepEqual([g.items.length, g.leftOut, g.until, g.next], [AT_ONCE, 20, at(500), { "event_source:1": at(AT_ONCE) }], "read on from the first that was left");
    const next = gatheringOf(ALL, [said(many.filter((t) => Date.parse(t.newsAt as string) >= Date.parse(g.next["event_source:1"] as string)), { until: at(500) })], g.items, at(500));
    assert.deepEqual([next.items.length, next.leftOut], [20, 0], "and nothing is dropped");
    const standing = gatheringOf(ALL, [said(Array.from({ length: AT_ONCE + 5 }, (_, i) => there(i)))], [], at(60));
    assert.deepEqual([standing.items.length, standing.leftOut, standing.next], [AT_ONCE, 5, { "event_source:1": at(60) }]);
  });

  test("each of its sources is read on from where it was read to, or from the first of its own that was left", () => {
    const today = { source: "today" };
    assert.deepEqual(gatheringOf(ALL, [said([news(1, 5)], { until: at(5) }), said([there(2, today)], { ...today, until: at(70) })], [], at(60)).next, { "event_source:1": at(5), today: at(70) });
    const many = [said(Array.from({ length: AT_ONCE }, (_, i) => news(i, i))), said([news("late", 200, today)], { ...today, until: at(300) })];
    assert.deepEqual(gatheringOf(ALL, many, [], at(300)).next, { "event_source:1": at(60), today: at(200) });
  });

  test("it is never more than is kept, however much is said of each", () => {
    const long = "ă".repeat(1_000);
    const facts = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`event.f${i}`, long]));
    const g = gatheringOf(ALL, [said(Array.from({ length: AT_ONCE }, (_, i) => there(i, { facts, title: "ă".repeat(300) })))], [], at(60));
    assert.ok(new TextEncoder().encode(JSON.stringify(g)).length < 65_536);
    assert.ok(g.items.length > 10 && g.items.length + g.leftOut === AT_ONCE);
    const few = gatheringOf(ALL, [said([there(1, { facts })])], [], at(60));
    assert.deepEqual(few.items[0]?.facts, facts, "one alone is said whole");
  });

  test("nothing there is nothing", () => {
    assert.deepEqual(gatheringOf(ALL, [said([])], [], at(60)), { items: [], leftOut: 0, until: at(60), next: { "event_source:1": at(60) } });
  });
});
