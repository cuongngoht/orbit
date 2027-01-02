// What whoever did the work says of it, what a colleague says of it, and what shows something: read as they are written, and
// refused with what is wrong with them.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RESPONSIBILITY_KINDS } from "./responsibilities.js";
import { EVIDENCE_KINDS, readAnswers, readVerdict, shownOf, usualEvidence, VERIFICATION_LIMITS, verdictForm, type Shown } from "./verification.js";

describe("what shows something", () => {
  const is: [string, Shown][] = [
    ["file:report.md", { kind: "file", name: "report.md" }],
    [" File : /output/report v2.md ", { kind: "file", name: "report v2.md" }],
    ["input:/input/request.json", { kind: "input", name: "request.json" }],
    ["command:12", { kind: "command", n: 12 }],
    ["query: 0B6C1F0E-1111-4222-8333-444455556666", { kind: "query", id: "0b6c1f0e-1111-4222-8333-444455556666" }],
    ["repository:acme/tools", { kind: "repository", name: "acme/tools", path: null }],
    ["repository:Fabrikam/Fiber/My web:/src/app.ts", { kind: "repository", name: "Fabrikam/Fiber/My web", path: "src/app.ts" }],
    ["https://github.com/acme/tools/issues/4", { kind: "page", url: "https://github.com/acme/tools/issues/4" }],
    // (Nothing that can be looked for.)
    ["the mail Lan wrote on 2 October", { kind: "words", words: "the mail Lan wrote on 2 October" }],
    ["command:npm test", { kind: "words", words: "command:npm test" }],
    ["query:the sales of May", { kind: "words", words: "query:the sales of May" }],
    ["file:", { kind: "words", words: "file:" }],
    ["https://localhost", { kind: "words", words: "https://localhost" }],
    ["database:sales", { kind: "words", words: "database:sales" }],
  ];
  for (const [ref, shown] of is) test(ref.trim(), () => assert.deepEqual(shownOf(ref), shown));
});

describe("what its employee says of its result", () => {
  const answer = (number: unknown, over: Record<string, unknown> = {}): Record<string, unknown> => ({ number, met: "yes", how: "It is in the report.", shown_by: ["file:report.md"], ...over });
  const asked = (criteria: unknown, limits: unknown = [], n = 2) => readAnswers({ criteria, limits }, { criteria: n, asked: true });
  const refused = (r: ReturnType<typeof asked>, ...why: RegExp[]): void => {
    assert.ok(!r.ok, JSON.stringify(r));
    for (const w of why) assert.match(r.errors.join(" | "), w);
  };
  test("each criterion once, in their order, whichever comes first", () => {
    const r = asked([answer("2", { met: "cannot", how: "Nobody\r\nknows\u0000 it." }), answer(1)], ["The log was cut \uD83D."]);
    assert.deepEqual(r, {
      ok: true,
      value: {
        criteria: [{ n: 1, met: "yes", how: "It is in the report.", shownBy: ["file:report.md"] }, { n: 2, met: "cannot", how: "Nobody\nknows  it.", shownBy: ["file:report.md"] }],
        limits: ["The log was cut  ."],
      },
    });
  });
  test("what is missing, and what nobody can read, is said", () => {
    refused(asked([answer(1)]), /nothing of criterion 2/);
    refused(asked(undefined), /nothing of criterion 1, 2/);
    refused(asked([answer(1), answer(1), answer(2)]), /criterion 1 more than once/);
    refused(asked([answer(3), answer(2, { met: "maybe" })]), /criterion 3: number must be the criterion's own, 1-2/, /criterion 2: met must be one of yes, partly, no, cannot/);
    refused(asked([answer(1, { how: " " }), answer(2, { shown_by: [4] })]), /criterion 1: how says/, /criterion 2: shown_by is a list/);
    refused(asked([answer(1, { how: "x".repeat(VERIFICATION_LIMITS.howLength + 1) }), answer(2)]), /criterion 1: how says/);
    refused(asked([answer(1), answer(2)], ["", "x"]), /limits is a list/);
    refused(asked([7, answer(2)]), /criteria\[0\]: number/);
    // (Of one that was answered in a way nobody can read it is not said as well that it was not answered.)
    const r = asked([answer(1), answer(2, { met: "ok" })]);
    assert.ok(!r.ok && r.errors.length === 1, JSON.stringify(r));
  });
  test("where nobody asks for it, what can be read of it is kept", () => {
    const r = readAnswers({ criteria: [answer(2), answer(2, { how: "again" }), answer(9), "x"], limits: [] }, { criteria: 3, asked: false });
    assert.deepEqual(r, { ok: true, value: { criteria: [{ n: 2, met: "yes", how: "It is in the report.", shownBy: ["file:report.md"] }], limits: [] } });
    assert.deepEqual(readAnswers({}, { criteria: 1, asked: false }), { ok: true, value: { criteria: [], limits: [] } });
    assert.ok(!readAnswers({ limits: [1] }, { criteria: 1, asked: false }).ok, "what it says it does not know is read, or refused");
  });
});

describe("what a colleague says of it", () => {
  const verdict = (over: Record<string, unknown> = {}): string => JSON.stringify({ criteria: [{ number: 1, met: "yes", why: "It says so." }, { number: 2, met: "no", why: "It is not there." }], corrections: ["Say why."], summary: "Nearly.", ...over });
  test("every criterion, what has to change, and what they make of it", () => {
    assert.deepEqual(readVerdict(`\uFEFF${verdict()}`, 2), {
      ok: true,
      value: { criteria: [{ n: 1, met: "yes", why: "It says so." }, { n: 2, met: "no", why: "It is not there." }], corrections: ["Say why."], summary: "Nearly." },
    });
    assert.ok(readVerdict(verdict({ criteria: [{ number: 1, met: "cannot_tell", why: "x" }], corrections: [] }), 1).ok, "what nobody can tell needs no correction");
  });
  const wrong: [string, string, number, RegExp][] = [
    ["no JSON", "fine!", 1, /not valid JSON/],
    ["a list", "[]", 1, /not one JSON object/],
    ["a field of its own", verdict({ passed: true }), 2, /passed is not one of its fields/],
    ["a criterion it leaves out", verdict(), 3, /nothing of criterion 3/],
    ["a criterion nobody asked about", verdict(), 1, /criterion 2: number must be 1\b/],
    ["one of them twice", verdict({ criteria: [{ number: 1, met: "yes", why: "x" }, { number: 1, met: "no", why: "x" }] }), 1, /more than once/],
    ["a word that is none", verdict({ criteria: [{ number: 1, met: "ok", why: "x" }] }), 1, /met must be one of yes, partly, no, cannot_tell/],
    ["no reason", verdict({ criteria: [{ number: 1, met: "yes", why: "" }] }), 1, /why must be/],
    ["nothing to change where something is wrong", verdict({ corrections: [] }), 2, /corrections must say what has to change/],
    ["no list of what to change", verdict({ corrections: "all of it" }), 2, /corrections must be a list/],
    ["nothing as a whole", verdict({ summary: " " }), 2, /summary must be/],
  ];
  for (const [what, file, n, why] of wrong) {
    test(`refused: ${what}`, () => {
      const r = readVerdict(file, n);
      assert.ok(!r.ok);
      assert.match(r.errors.join(" | "), why);
    });
  }
  test("the form says how many there are to speak to, and every word it may use", () => {
    const form = verdictForm(4);
    assert.match(form, /each of the 4 acceptance criteria/);
    for (const w of ["cannot_tell", "corrections", "summary"]) assert.ok(form.includes(w), w);
  });
});

test("every kind of work has something its results are looked at for, and its files and its criteria always", () => {
  for (const k of RESPONSIBILITY_KINDS) {
    const of = usualEvidence(k);
    assert.deepEqual(of.slice(0, 2), ["deliverables", "criteria"], k);
    assert.ok(of.every((e) => EVIDENCE_KINDS.includes(e)) && new Set(of).size === of.length, k);
  }
  assert.ok(usualEvidence("research").includes("sources") && usualEvidence("business_analysis").includes("limits") && usualEvidence("verify").includes("revision"));
});
