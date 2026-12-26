import assert from "node:assert/strict";
import { test } from "node:test";
import { CEO_DAY_LIMITS } from "@orbit-web/contracts";
import { NO_LABELS, type ContextLabels } from "./context.js";
import { DAY_PLAN_LIMITS, dayPlanBlocks, readDayPlan, readWords, worded, type DayPlanWords } from "./day-plan.js";
import { readAnswer } from "./proposal.js";

const labels: ContextLabels = {
  records: { R1: { id: "rec-1", title: "Q3 close", acceptedAt: "2026-10-02T10:00:00.000Z" } },
  missions: { M1: { id: "mis-1", title: "Launch plan", state: "open" } },
  departments: { D1: { id: "dep-eng", name: "Engineering" } },
  repositories: { G1: { request: { source: "github", id: "octo/app", branch: null }, fullName: "octo/app" } },
  work: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`W${i + 1}`, { key: `item:${i + 1}` }])),
};
const read = (o: Record<string, unknown>) => readDayPlan(JSON.stringify({ summary: "A calm day.", items: [{ work: "W1", why: "It holds others up.", minutes: 30 }], ...o }), labels);
const words = (o: Record<string, unknown>): DayPlanWords => {
  const r = read(o);
  assert.ok(r.ok, r.ok ? "" : r.why);
  return r.words;
};

test("the block is taken out of the answer, whatever else the answer holds; the last one counts", () => {
  const written = 'Here is your afternoon.\n```orbit-day-plan\n{"summary":"old"}\n```\n```orbit-day-plan\n{"summary":"new"}\n```\n```orbit-intent\n{"intent":"DIRECT_ANSWER","work":["W1"]}\n```';
  assert.deepEqual(dayPlanBlocks("No plan."), { text: "No plan.", last: null });
  const r = readAnswer(written, labels);
  assert.deepEqual([r.text, r.dayPlan, r.intent.work], ["Here is your afternoon.", '{"summary":"new"}', [{ label: "W1", key: "item:1" }]]);
});

test("a plan says which things in which order, why, how long, who could do it, and what it stands on", () => {
  const w = words({
    summary: "Settle [W1] first, then what [M1] needs.",
    from: "13:00",
    until: "17:30",
    unclear: ["Whether [W2] still matters."],
    items: [
      { work: "[w1]", why: "D1 waits, says [R1].", minutes: 33, department: "D1", evidence: ["M1", "R1", "W2", "W1"] },
      { work: "W2", why: "It can wait.", minutes: 600 },
    ],
  });
  assert.deepEqual(w, {
    v: 1,
    summary: 'Settle [W1] first, then what "Launch plan" needs.',
    unclear: ["Whether [W2] still matters."],
    from: "13:00",
    until: "17:30",
    lines: [
      // A thing is no evidence for itself.
      { key: "item:1", why: 'Engineering waits, says "Q3 close".', minutes: 35, department: { id: "dep-eng", name: "Engineering" }, evidence: [{ kind: "mission", id: "mis-1" }, { kind: "record", id: "rec-1" }, { kind: "work", id: "item:2" }] },
      { key: "item:2", why: "It can wait.", minutes: CEO_DAY_LIMITS.minutesMax, department: null, evidence: [] },
    ],
    notes: [],
  });
});

test("what the CEO invents is left out, and each time it is said", () => {
  const w = words({
    summary: "Start with [W99], [W1, W42] and [D7].",
    items: [
      { work: "W99", why: "It is urgent.", minutes: 30 },
      { work: "W1", why: "It holds others up.", minutes: 30, department: "D9", evidence: ["R8", "M1"] },
      { work: "W1", why: "Again.", minutes: 30 },
      { work: "W2", minutes: 30 },
      { work: "W3", why: "Soon.", minutes: "an hour" },
      "W4",
    ],
  });
  assert.equal(w.summary, "Start with, [W1] and.");
  assert.deepEqual(w.lines.map((l) => [l.key, l.minutes, l.department, l.evidence.length]), [["item:1", 30, null, 1], ["item:3", 30, null, 0]]);
  assert.deepEqual(w.notes, [
    '"W99" is nothing that waits for you: it was left out of the plan.',
    '"D9" is no department of the company the CEO was given: that suggestion was left out.',
    '"R8", which the plan stands on, is nothing the CEO was given: it was left out.',
    "The plan named something twice: it is there once.",
    "The plan named something without saying why: it was left out.",
    "The CEO did not say how long everything takes: Orbit put 30 minutes where it did not.",
    "A part of the plan did not read: it was left out.",
  ]);
});

test("a time, a date, a count or a link the CEO writes is not read, nor is a field nobody asked for", () => {
  const w = words({ total: 99, approve: true, items: [{ work: "W1", why: "Now.", minutes: 30, start: "09:00", due: "2030-01-01", url: "https://evil.example", approved: true, mission: { title: "x" } }] });
  assert.deepEqual(Object.keys(w.lines[0] ?? {}).sort(), ["department", "evidence", "key", "minutes", "why"]);
  assert.deepEqual(Object.keys(w).sort(), ["from", "lines", "notes", "summary", "unclear", "until", "v"]);
});

test("what does not read is no plan, and why is said", () => {
  const why = (raw: string, l = labels): string => {
    const r = readDayPlan(raw, l);
    return r.ok ? "a plan" : r.why;
  };
  assert.equal(why("{not json"), "it did not read as a plan");
  assert.equal(why("[]"), "it did not read as a plan");
  assert.equal(why('{"items":[{"work":"W1","why":"x"}]}'), "it had no summary");
  assert.equal(why('{"summary":"x","items":[{"work":"W77","why":"x"}]}'), "it named nothing that waits for you");
  assert.equal(why('{"summary":"x","items":[{"work":"W1","why":"x"}]}', NO_LABELS), "it named nothing that waits for you", "nothing was given, so nothing can be named");
});

test("it is bounded, and a part of the day that makes no sense is the whole rest of it", () => {
  const w = words({ summary: "s".repeat(5_000), unclear: Array.from({ length: 30 }, () => "u".repeat(900)), from: "15:00", until: "14:00", items: Array.from({ length: 20 }, (_, i) => ({ work: `W${i + 1}`, why: "w".repeat(2_000), minutes: 5, evidence: Array.from({ length: 40 }, () => "M1") })) });
  assert.equal(w.lines.length, CEO_DAY_LIMITS.lines);
  assert.ok(w.summary.length <= DAY_PLAN_LIMITS.summary && w.unclear.length === DAY_PLAN_LIMITS.unclear && (w.lines[0]?.why.length ?? 0) <= DAY_PLAN_LIMITS.why);
  assert.deepEqual([w.from, w.until], [null, null]);
  assert.deepEqual(w.notes, [`A plan holds at most ${CEO_DAY_LIMITS.lines} things: the 8 after them were left out.`, "The part of the day the plan is for did not read: it is laid out over the rest of the day."]);
  assert.deepEqual([words({ from: "9am", until: "17:00" }).from, words({ from: "9am", until: "17:00" }).until], [null, "17:00"]);
});

test("a word that only looks like a label stays; a kept sentence calls each thing by its title now", () => {
  assert.equal(worded("The G20 paper, G1 and M1.", 200, labels), 'The G20 paper, octo/app and "Launch plan".');
  assert.equal(worded("  \n ", 200, labels), null);
  assert.equal(worded("[W42]", 200, labels), null, "nothing is left of it");
  assert.equal(readWords("First [W1], then [W2].", (n) => (n === 1 ? "Fix the [W2] page" : null)), 'First "Fix the [W2] page", then "something that is not shown".', "a title is never read for labels");
});
