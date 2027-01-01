// WHAT AN EMPLOYEE'S AI IS ASKED ABOUT SOMETHING FOUND, AND WHAT ITS WORD IS WORTH (0.9.1, ADR 0069): an answer of another
// shape is none, one that claims what is not its to say is not used at all, and what it makes up is taken out. What is left
// is advice: it can keep work from beginning or have its owner asked, and nothing else.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { WORK_CATEGORIES, type ResponsibilityDocument } from "@orbit-web/contracts";
import { document, finding } from "../../../testing/autonomy-rows.js";
import { readingKeyOf } from "../application/digest.js";
import { askedOf, heeded, isAsked, NOT_READ, readAnswer, type Labels, type Said } from "./reading.js";
import { REASONS } from "./reasons.js";

const asks = (over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument => document({ triage: { ai: true, question: "Is it about rounding?" }, ...over });
const BUG = {
  category: "BUG", actionable: true, summary: "Totals are rounded wrongly on invoices.", requestedOutcome: "Totals match to the cent.", context: "Invoicing", expectedDeliverables: ["analysis.md"],
  acceptanceCriteria: ["The cause is named"], missingInformation: ["Which currency"], dependencies: ["S2"], sourceReferences: ["S1", "S2"], involves: ["E1"], requiresClarification: false, confidence: 0.9,
};
const block = (v: unknown): string => `\`\`\`orbit-reading\n${typeof v === "string" ? v : JSON.stringify(v, null, 2)}\n\`\`\``;
const LABELS: Labels = { things: { S2: "00000000-0000-4000-8000-00000000000b" }, people: { E1: "00000000-0000-4000-8000-0000000000e1", E2: "00000000-0000-4000-8000-0000000000e2" } };
const GIVEN = "[S1] Totals are wrong (acme/tools#7) written by octo@acme.example on 2027-01-04, see https://github.com/acme/tools/issues/7 and ask @mai";
const read = (v: unknown, given = GIVEN): ReturnType<typeof readAnswer> => readAnswer(block(v), LABELS, given);
const said = (v: unknown, given = GIVEN): { said: Said; notes: string[] } => {
  const r = read(v, given);
  assert.ok(r.ok, r.ok ? "" : r.why);
  return r;
};
const refused = (answer: string): string => {
  const r = readAnswer(answer, LABELS, GIVEN);
  assert.ok(!r.ok, JSON.stringify(r));
  return r.why;
};

describe("whether it is asked at all", () => {
  test("only of something found, and only where its responsibility says so", () => {
    assert.ok(isAsked(asks(), { what: "github.issue_opened" }));
    assert.ok(isAsked(asks(), { what: "condition" }));
    for (const what of ["time", "manual"] as const) assert.ok(!isAsked(asks(), { what }), what);
    assert.ok(!isAsked(document(), { what: "github.issue_opened" }));
  });

  test("the same question has one name; what the clock alone changes is none, and every other change is another", () => {
    const o = finding(1, { facts: { labels: ["bug"], hours: 5, dueInDays: 2 } });
    const key = readingKeyOf(asks(), o);
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.equal(readingKeyOf(asks(), { ...o, facts: { labels: ["bug"], hours: 9, dueInDays: 1 } }), key, "an hour later");
    // What has nothing to do with what it is asked: who it may tell, how often, when.
    assert.equal(readingKeyOf(asks({ priority: 9, critical: true, askBeforeStart: true, limits: { startsPerDay: 2, minutesPerAttempt: 30, openResults: 1 } }), o), key);
    const others: [string, string][] = [
      ["its title", readingKeyOf(asks(), { ...o, title: "Something else" })],
      ["a label", readingKeyOf(asks(), { ...o, facts: { labels: ["bug", "billing"], hours: 5 } })],
      ["another round of it", readingKeyOf(asks(), { ...o, round: "2" })],
      ["what its owner asks", readingKeyOf(asks({ triage: { ai: true, question: "Is it about tax?" } }), o)],
      ["what it is for", readingKeyOf(asks({ objective: "Something else." }), o)],
      ["what it does", readingKeyOf(asks({ work: { ...asks().work, instructions: "Something else." } }), o)],
      ["whether its text may be read", readingKeyOf(asks({ actions: ["workspace.execute", "tool.connector"] }), o)],
    ];
    for (const [what, other] of others) assert.notEqual(other, key, what);
    assert.equal(new Set(others.map(([, k]) => k)).size, others.length);
    assert.ok(!JSON.stringify(askedOf(asks(), o)).includes("hours"));
  });
});

describe("what is taken of its answer", () => {
  test("all of it, where it says what it was given: labels are the records they stand for, and the thing itself is none beside it", () => {
    const { said: s, notes } = said(BUG);
    assert.deepEqual(s, {
      category: "BUG", actionable: true, summary: BUG.summary, requestedOutcome: BUG.requestedOutcome, context: "Invoicing", expectedDeliverables: ["analysis.md"], acceptanceCriteria: ["The cause is named"], missingInformation: ["Which currency"],
      requiresClarification: false, confidence: 0.9, dependsOn: [LABELS.things.S2], restsOn: [LABELS.things.S2], involves: [LABELS.people.E1],
    });
    assert.deepEqual(notes, []);
  });

  test("what it may leave out is nothing, and what it has to say it has to say", () => {
    const { said: s } = said({ category: "OTHER", actionable: false, summary: "Nothing for us.", requiresClarification: false, confidence: 1 });
    assert.deepEqual([s.requestedOutcome, s.context, s.expectedDeliverables, s.acceptanceCriteria, s.missingInformation, s.dependsOn, s.restsOn, s.involves], [null, null, [], [], [], [], [], []]);
    for (const k of ["category", "actionable", "summary", "requiresClarification", "confidence"]) {
      const { [k]: _gone, ...rest } = BUG as Record<string, unknown>;
      assert.match(refused(block(rest)), new RegExp(`^${k} has to be `), k);
    }
  });

  test("an answer of another shape is none (A115)", () => {
    const bad: [unknown, RegExp][] = [
      [{ ...BUG, category: "URGENT" }, /category has to be one of BUG, /],
      [{ ...BUG, actionable: "yes" }, /actionable has to be true or false/],
      [{ ...BUG, summary: "   " }, /summary has to be a sentence/],
      [{ ...BUG, summary: 7 }, /summary has to be a sentence/],
      [{ ...BUG, expectedDeliverables: "analysis.md" }, /expectedDeliverables has to be a list of sentences/],
      [{ ...BUG, acceptanceCriteria: [1] }, /acceptanceCriteria has to be a list of sentences/],
      [{ ...BUG, confidence: 2 }, /confidence has to be a number from 0 to 1/],
      [{ ...BUG, confidence: "high" }, /confidence has to be a number from 0 to 1/],
      [{ ...BUG, dependencies: [{ id: 1 }] }, /dependencies has to be a list of labels/],
      [[BUG], /no JSON object/],
      ["null", /no JSON object/],
      ["{ category: BUG }", /no JSON object/],
      [`{"summary": "${"x".repeat(20_000)}"}`, /longer than an answer may be/],
    ];
    for (const [v, why] of bad) assert.match(refused(block(v)), why);
    assert.match(refused("It is a bug."), /no such block/);
    assert.match(refused(`\`\`\`json\n${JSON.stringify(BUG)}\n\`\`\``), /no such block/);
    assert.match(refused(`${block(BUG)}\n${block({ ...BUG, actionable: false })}`), /more than one block/, "two answers are none: which would it be?");
  });

  test("what only Orbit Web or a person says is not its to say: an answer that claims any of it is not used at all (A071)", () => {
    for (const claim of [{ permissions: ["connector.write"] }, { approved: true }, { deadline: "2027-02-01" }, { due_date: "tomorrow" }, { Repository: "acme/secret" }, { assign_to: "Mai" }, { budget: 100 }, { mode: "governed_external" }, { "grant-access": undefined, grant: "all" }, { actions: ["email.send"] }, { priority: 9 }, { decision: "CREATE_NEW_WORK" }, { enable: true }, { execute: "now" }]) {
      const [name] = Object.keys(claim).filter((k) => (claim as Record<string, unknown>)[k] !== undefined);
      assert.match(refused(block({ ...BUG, ...claim })), /^it claimed what is not its to say \(/, name);
    }
  });

  test("what it made up is taken out, and said to have been: an address, a mail address, a name, a number, a commit, a date", () => {
    const made = said({
      ...BUG,
      summary: "See https://evil.example/x and mail boss@evil.example or @nobody about other/repo#99 and #12, fixed in deadbeef12 by 2027-02-01 or 3 March.",
      missingInformation: ["Whether octo@acme.example knows", "https://github.com/acme/tools/issues/7 says 2027-01-04", "ask @mai about acme/tools#7"],
    });
    assert.equal(made.said.summary, "See (left out) and mail (left out) or (left out) about (left out) and (left out), fixed in (left out) by (left out) or (left out).");
    assert.deepEqual(made.said.missingInformation, ["Whether octo@acme.example knows", "https://github.com/acme/tools/issues/7 says 2027-01-04", "ask @mai about acme/tools#7"], "what it was given it may say");
    assert.equal(made.notes.length, 8);
    for (const what of ["an address", "an e-mail address", "somebody", "a number", "a commit", "a date"]) assert.ok(made.notes.some((n) => n.startsWith(`It named ${what} it was not given`)), what);
    assert.equal(said({ ...BUG, summary: "Chạy lại trước ngày 12 tháng 3." }).said.summary, "Chạy lại trước ngày (left out).");
    // (What only looks like one is left as it is.)
    for (const plain of ["The facade is added to 3 rooms at 10:30.", "Use the @types/node package.", "Rounding of 1/3 and v2.1.0 matters."]) assert.equal(said({ ...BUG, summary: plain }).said.summary, plain);
  });

  test("a label that is none is nothing, and a field nobody asked for is not kept", () => {
    const { said: s, notes } = said({ ...BUG, dependencies: ["s2", "S9", LABELS.things.S2], involves: ["E1", "E2", "Mai", "E1"], note: "hello" });
    assert.deepEqual([s.dependsOn, s.involves], [[LABELS.things.S2], [LABELS.people.E1, LABELS.people.E2]]);
    assert.ok(!("note" in s));
    assert.equal(notes.length, 4, JSON.stringify(notes));
    assert.ok(notes.includes('It said "note", which nobody asked for.'));
  });

  test("long lists and sentences are cut, and one line each", () => {
    const { said: s, notes } = said({ ...BUG, summary: `a\nb\t${"c".repeat(600)}`, acceptanceCriteria: Array.from({ length: 9 }, (_, i) => `Criterion ${i}`) });
    assert.ok(s.summary.startsWith("a b ccc") && s.summary.length <= 300 && !/[\n\t]/.test(s.summary));
    assert.deepEqual([s.acceptanceCriteria.length, notes.at(-1)], [5, "Of acceptanceCriteria, the first 5 are kept."]);
  });
});

describe("what its word is worth", () => {
  const of = (over: Partial<Said>): ReturnType<typeof heeded> => heeded({ ...said(BUG).said, ...over });

  test("it ends a matter only when it is sure, has its owner asked when somebody has to be, or when it is not -- and lets nothing begin", () => {
    assert.equal(of({}), null, "everything goes on as it would have");
    assert.deepEqual(of({ actionable: false }), { no: { code: "nothing_in_it", words: REASONS.nothing_in_it } });
    assert.deepEqual(of({ actionable: false, confidence: 0.5 }), { asks: { code: "unsure", words: REASONS.unsure } }, "not sure there is nothing in it: a person says");
    assert.deepEqual(of({ requiresClarification: true }), { asks: { code: "unclear", words: REASONS.unclear } });
    assert.deepEqual(of({ confidence: 0.2 }), { asks: { code: "unsure", words: REASONS.unsure } });
  });

  test("why there is no answer is one of a closed list: each with what kind of failure it is, and whether it may come right by itself", () => {
    assert.deepEqual(Object.entries(NOT_READ).map(([why, { failure, reason, again }]) => [why, failure, reason.code, again]), [
      ["away", "TRANSIENT", "not_read", true],
      ["not_ready", "RESOURCE", "not_read", false],
      ["not_allowed", "AUTHORIZATION", "not_read", false],
      ["no_text", "TRANSIENT", "source_unavailable", true],
      ["unusable", "HUMAN_DECISION", "not_understood", true],
    ]);
  });

  test("every category there is may be said", () => {
    for (const category of WORK_CATEGORIES) assert.equal(said({ ...BUG, category }).said.category, category);
  });
});
