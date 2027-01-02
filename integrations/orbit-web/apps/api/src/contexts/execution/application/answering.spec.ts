// What an employee is told of a result that has to be shown, the tool it hands in with, and how what it sends is read: what was
// asked for is asked of it, what is missing is said, and no more of it than it can mend at once.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EVIDENCE_KINDS, type EvidenceKind } from "@orbit-web/contracts";
import { notYet, readToShow, submitToShow, toldToShow, unreadVerdict } from "./answering.js";

interface Schema {
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  maximum?: number;
}
const schemaOf = (shows: EvidenceKind[], criteria = 2): Schema => submitToShow(shows, criteria, { type: "array" }).inputSchema as Schema;

describe("what it is told", () => {
  test("each thing its result has to show has words of its own, and where there is none nothing is said", () => {
    assert.equal(toldToShow([]), "");
    const all = toldToShow(EVIDENCE_KINDS);
    assert.equal(new Set(EVIDENCE_KINDS.map((k) => toldToShow([k]))).size, EVIDENCE_KINDS.length);
    assert.equal(all.split("\n").filter((l) => l.startsWith("- ")).length, EVIDENCE_KINDS.length);
  });

  test("the tool asks for what has to be shown, and for nothing else", () => {
    assert.deepEqual(schemaOf([]).required, ["summary"]);
    assert.deepEqual(schemaOf(["criteria", "limits", "sources"]).required, ["summary", "criteria", "limits", "claims"]);
    assert.deepEqual(schemaOf(["sources"]).properties?.claims?.items?.required, ["text", "from"]);
    assert.deepEqual(schemaOf(["criteria"]).properties?.claims?.items?.required, ["text"]);
    assert.equal(schemaOf(["criteria"], 3).properties?.criteria?.items?.properties?.number?.maximum, 3);
  });
});

describe("what it sends", () => {
  const met = { number: 1, met: "yes", how: "It is in there.", shown_by: ["file:summary.md"] };

  test("its answers, and where each of its claims is from, in their order", () => {
    const r = readToShow({ summary: "Done.", criteria: [met], limits: ["Nobody was asked."], claims: [{ text: "a", from: ["file:a.md", " "] }, { text: "b" }, { text: "c", from: "input:request.json" }] }, ["criteria", "sources"], 1);
    assert.ok(r.ok);
    assert.deepEqual(r.value.answers, { criteria: [{ n: 1, met: "yes", how: "It is in there.", shownBy: ["file:summary.md"] }], limits: ["Nobody was asked."] });
    assert.deepEqual(r.value.from, [["file:a.md"], [], ["input:request.json"]]);
  });

  test("a criterion it does not speak to is said, and so is one there is not; where nobody asked for that, what makes no sense is left out", () => {
    const of = (criteria: unknown[], shows: EvidenceKind[]): string[] => {
      const r = readToShow({ criteria }, shows, 2);
      return r.ok ? r.value.answers.criteria.map((a) => `${a.n}: ${a.met}`) : r.errors;
    };
    assert.match(of([met], ["criteria"]).join(), /says nothing of criterion 2/);
    assert.match(of([met, { ...met, number: 5 }], ["criteria"]).join(), /criterion 5/);
    assert.deepEqual(of([met], ["sources"]), ["1: yes"]);
    assert.deepEqual(of([{ ...met, number: 5 }], ["sources"]), []);
  });

  test("of much that is missing the first is said, and how much more there is", () => {
    const words = notYet(Array.from({ length: 40 }, (_, n) => `thing ${n + 1} is missing`));
    assert.match(words, /^Nothing was handed in yet:\n- thing 1 is missing\n/);
    assert.match(words, /\n- thing 30 is missing\n- and 10 more\n/);
    assert.match(words, /an honest "no" or "cannot" is always taken/);
  });
});

describe("what a colleague says", () => {
  const verdict = (over: Record<string, unknown> = {}): Buffer => Buffer.from(JSON.stringify({ criteria: [{ number: 1, met: "yes", why: "I ran it." }], corrections: [], summary: "It is right.", ...over }));

  test("is taken where it can be read, and else it is said what is wrong with it", () => {
    assert.equal(unreadVerdict(verdict(), 1), null);
    assert.match(unreadVerdict(null, 1) ?? "", /^What you found goes into verdict\.json in \/output, and it is not there\. verdict\.json is one JSON object/);
    assert.match(unreadVerdict(verdict(), 2) ?? "", /criteria says nothing of criterion 2/);
    assert.match(unreadVerdict(Buffer.from("Looks good to me."), 1) ?? "", /it is not valid JSON/);
    assert.match(unreadVerdict(verdict({ criteria: [{ number: 1, met: "no", why: "It is not." }] }), 1) ?? "", /corrections/);
    assert.match(unreadVerdict(Buffer.alloc(300_000, 32), 1) ?? "", /is larger than 256 KiB/);
  });
});
