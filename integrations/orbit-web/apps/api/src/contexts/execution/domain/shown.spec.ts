import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CriterionAnswer, EvidenceKind } from "@orbit-web/contracts";
import { tellsOf } from "./command-line.js";
import { saysNothing, sizeInWords } from "./file-says.js";
import { evidenceOf, inTheWay, lookUp, namedIn, type Asked, type HandedIn, type OfItsAttempt, type SeenAttempt, type SeenCommand } from "./shown.js";

const QUERY = "0b6c1f0e-1111-4222-8333-444455556666";
// (The morning it worked, by the minute.)
const at = (minute: number): string => `2027-01-04T02:${String(minute).padStart(2, "0")}:00.000Z`;
const ran = (command: string, exitCode: number | null = 0, timedOut = false): SeenCommand => ({ command, exitCode, timedOut, tells: tellsOf(command), at: at(30) });
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const seen = (over: Partial<SeenAttempt> = {}): SeenAttempt => ({
  files: [{ name: "analysis.md", size: 2048, wrong: null }, { name: "empty.md", size: 0, wrong: "it is empty" }],
  inputs: [{ name: "request.json", at: at(1) }],
  about: '{"found":[{"url":"https://github.com/acme/tools/issues/4","title":"Login fails"}]}',
  shell: true,
  commands: new Map([ran("npm test"), ran("npm test", 1), ran("npm test | tail -5"), ran("echo ok"), ran("sleep 900 && npm test", null, true)].map((c, i) => [i + 1, c])),
  queries: [{ id: QUERY, database: "Sales", ok: true, rows: 1, at: at(20) }, { id: QUERY.replace("0b", "1b"), database: "Sales", ok: false, rows: 0, at: at(21) }],
  repositories: [{ name: "acme/tools", at: at(2), commit: COMMIT }, { name: "Fabrikam/Fiber/Web", at: null, commit: null }], read: [{ name: "support@acme.example", at: at(12) }], hosts: [{ name: "docs.example.com", at: at(15) }], elsewhere: false,
  ...over,
});

describe("what a hand-in names is looked for by itself", () => {
  it("its commands by their numbers, its queries by their receipts and its pages by their hosts, each once", () => {
    const claims = [{ text: "It is so.", from: ["https://Docs.example.com/a", "https://docs.example.com/b", `query:${QUERY.toUpperCase()}`, "command:2", "https://[not", "what I know"] }];
    assert.deepEqual(namedIn({ answers: { criteria: [answer(1, "yes", "command:12", "command:2", "file:a.md")], limits: [] }, claims }), { commands: [2, 12], queries: [QUERY], hosts: ["docs.example.com"] });
  });
});

describe("what something an employee names comes to", () => {
  const of: [string, boolean | null, boolean, RegExp][] = [
    ["file:analysis.md", true, true, /^analysis\.md, 2 KB$/],
    ["file:/output/empty.md", true, false, /it is empty/],
    ["file:report.md", false, false, /there is no report\.md/],
    ["input:request.json", true, true, /given to read/],
    ["input:secrets.json", false, false, /was given no secrets\.json/],
    ["command:1", true, true, /^`npm test` ended well$/],
    ["command:2", true, true, /ended with exit code 1/],
    ["command:3", true, false, /only of what it ran last/],
    ["command:4", true, false, /only prints/],
    ["command:5", true, true, /did not end in its time/],
    ["command:9", false, false, /ran no command 9/],
    ["command:0", false, false, /ran no command 0/],
    [`query:${QUERY}`, true, true, /read Sales: 1 row$/],
    [`query:${QUERY.replace("0b", "1b")}`, true, false, /was not answered/],
    [`query:${QUERY.replace("0b", "2b")}`, false, false, /that receipt/],
    ["repository:ACME/tools:src/app.ts", true, true, /^src\/app\.ts in acme\/tools, as it was at 0123456789ab$/],
    ["repository:Fabrikam/Fiber/Web", true, true, /^Fabrikam\/Fiber\/Web$/],
    ["repository:acme/other", false, false, /was not given acme\/other/],
    ["https://github.com/acme/tools/issues/4#issuecomment-1", true, true, /named in what the work was begun about/],
    ["https://github.com/acme/tools/pull/7", true, true, /a page of acme\/tools/],
    ["https://dev.azure.com/Fabrikam/Fiber/_workitems/edit/12", true, true, /a page of Fabrikam\/Fiber\/Web/],
    ["https://github.com/acme/toolshed", false, false, /nothing it did in this attempt reached github\.com/],
    ["https://docs.example.com/a%20page", true, true, /its sandbox reached docs\.example\.com/],
    ["https://elsewhere.example/x", false, false, /reached elsewhere\.example/],
    ["a mail in Support@acme.example of 2 October", true, true, /it read support@acme\.example/],
    ["what everybody knows", null, false, /nothing Orbit Web can look for/],
  ];
  for (const [ref, there, counts, words] of of) {
    it(ref, () => {
      const x = lookUp(ref, seen());
      assert.deepEqual([x.ref, x.there, x.counts], [ref, there, counts], x.words);
      assert.match(x.words, words);
    });
  }
  it("with when it was given that, ran it or first read from there -- and no time where nobody knows one", () => {
    const of: [string, string | null][] = [
      ["input:request.json", at(1)], ["command:1", at(30)], [`query:${QUERY}`, at(20)], ["repository:acme/tools", at(2)], ["https://docs.example.com/a", at(15)], ["a mail in support@acme.example", at(12)],
      ["file:analysis.md", null], ["repository:Fabrikam/Fiber/Web", null], ["https://github.com/acme/tools/pull/7", null], ["https://github.com/acme/tools/issues/4", null], ["input:secrets.json", null], ["what everybody knows", null],
    ];
    for (const [ref, when] of of) assert.equal(lookUp(ref, seen()).at, when, ref);
  });
  it("a page is not called made up where pages may have come to it on a way Orbit Web does not see", () => {
    const x = lookUp("https://elsewhere.example/x", seen({ elsewhere: true }));
    assert.deepEqual([x.there, x.counts], [null, true]);
  });
});

const answer = (n: number, met: CriterionAnswer["met"], ...shownBy: string[]): CriterionAnswer => ({ n, met, how: `It is ${met}.`, shownBy });
const handedIn = (over: { criteria?: CriterionAnswer[]; limits?: string[]; claims?: HandedIn["claims"]; deliverables?: HandedIn["deliverables"] } = {}): HandedIn => ({
  answers: { criteria: over.criteria ?? [answer(1, "yes", "file:analysis.md"), answer(2, "yes", "command:1")], limits: over.limits ?? ["Only the last ten runs were kept."] },
  claims: over.claims ?? [{ text: "The token is read before it is written.", from: ["repository:acme/tools:src/login.ts"] }],
  deliverables: over.deliverables ?? [{ name: "analysis.md", required: true }, { name: "fix.patch", required: false }],
});
const ALL: EvidenceKind[] = ["deliverables", "criteria", "sources", "limits", "commands"];
const asked = (...shows: EvidenceKind[]): Asked => ({ shows: shows.length > 0 ? shows : ALL, criteria: ["The cause is named.", "Its tests pass."] });
const said = (kind: OfItsAttempt, h: HandedIn, a: Asked = asked()): [string, string[]] => {
  const e = evidenceOf(kind, h, seen(), a);
  assert.equal(e.outcome === "PASSED", e.keys.length === 0, `${kind}: what did not pass has a name`);
  return [e.outcome, e.keys];
};

describe("what each kind of evidence comes to", () => {
  it("everything that was asked for passes, and nothing stands in its way", () => {
    for (const k of ALL) assert.deepEqual(said(k as OfItsAttempt, handedIn()), ["PASSED", []], k);
    assert.deepEqual(inTheWay(handedIn(), seen(), asked()), []);
  });
  it("its files: every one it had to hand in, and one it may leave out where it is there", () => {
    const of = (...names: [string, boolean][]) => said("deliverables", handedIn({ deliverables: names.map(([name, required]) => ({ name, required })) }));
    assert.deepEqual(of(["report.md", true]), ["FAILED", ["file:report.md"]]);
    assert.deepEqual(of(["analysis.md", true], ["empty.md", false]), ["PARTIAL", ["file:empty.md"]]);
  });
  it("its criteria: what is said to be met has to be shown, and what is not met is not", () => {
    const of = (...criteria: CriterionAnswer[]) => said("criteria", handedIn({ criteria }), asked("criteria"));
    assert.deepEqual(of(answer(1, "yes", "file:analysis.md"), answer(2, "yes", "everybody knows")), ["PARTIAL", ["criterion:2"]]);
    assert.deepEqual(of(answer(1, "yes"), answer(2, "yes", "command:4")), ["INSUFFICIENT_EVIDENCE", ["criterion:1", "criterion:2"]]);
    assert.deepEqual(of(answer(1, "yes", "file:analysis.md"), answer(2, "no")), ["PARTIAL", ["criterion:2"]]);
    assert.deepEqual(of(answer(1, "cannot"), answer(2, "no")), ["FAILED", ["criterion:1", "criterion:2"]]);
    assert.deepEqual(of(answer(1, "partly", "file:analysis.md"), answer(2, "no")), ["PARTIAL", ["criterion:1", "criterion:2"]]);
    assert.deepEqual(of(answer(1, "yes", "file:analysis.md")), ["PARTIAL", ["criterion:2"]], "and one it does not speak to");
  });
  it("a command that did not end well shows a criterion met only where nobody asked that what it ran did", () => {
    const h = handedIn({ criteria: [answer(1, "yes", "command:2"), answer(2, "yes", "command:1")] });
    assert.deepEqual(said("criteria", h, asked("criteria")), ["PASSED", []], "it shows that it fails, as somebody who looks into it has to");
    assert.deepEqual(said("criteria", h, asked("criteria", "commands")), ["PARTIAL", ["criterion:1"]]);
  });
  it("its claims: each says where it is from, and nothing it names is made up", () => {
    const of = (...claims: HandedIn["claims"]) => said("sources", handedIn({ claims }));
    assert.deepEqual(of(), ["INSUFFICIENT_EVIDENCE", ["sources"]]);
    assert.deepEqual(of({ text: "a", from: [] }), ["INSUFFICIENT_EVIDENCE", ["sources"]]);
    assert.deepEqual(of({ text: "a", from: [] }, { text: "b", from: ["the mail Lan wrote"] }), ["PARTIAL", ["sources"]]);
    assert.deepEqual(of({ text: "a", from: ["file:report.md"] }, { text: "b", from: ["input:request.json"] }), ["PARTIAL", ["sources"]]);
  });
  it("what its claims are from is as old as the oldest of it", () => {
    const of = (...from: string[]): string | undefined => evidenceOf("sources", handedIn({ claims: [{ text: "a", from: from.slice(0, 1) }, { text: "b", from: from.slice(1) }] }), seen(), asked()).asOf;
    assert.equal(of(`query:${QUERY}`, "a mail in support@acme.example", "command:1"), at(12));
    assert.equal(of("file:analysis.md", "what everybody knows"), undefined, "none of it has a time");
  });
  it("what it does not know is said, or it is not", () => {
    assert.deepEqual(said("limits", handedIn({ limits: [] })), ["INSUFFICIENT_EVIDENCE", ["limits"]]);
  });
  it("what it ran: one that tries its result and ended well, whatever else it ran", () => {
    const of = (...names: string[]) => said("commands", handedIn({ criteria: [answer(1, "yes", ...names), answer(2, "yes", "file:analysis.md")], claims: [] }));
    assert.deepEqual(of("command:2", "command:1"), ["PASSED", []]);
    assert.deepEqual(of("command:2"), ["FAILED", ["commands"]]);
    assert.deepEqual(of("command:3", "command:4"), ["INSUFFICIENT_EVIDENCE", ["commands"]]);
    assert.deepEqual(of(), ["INSUFFICIENT_EVIDENCE", ["commands"]]);
  });
});

describe("what is said when it is handed in", () => {
  const way = (h: HandedIn, a: Asked = asked()): string => inTheWay(h, seen(), a).join(" | ");
  it("is everything that is missing, each with what there is to do about it", () => {
    const w = way(handedIn({ criteria: [answer(1, "yes", "everybody knows"), answer(2, "yes", "command:3")], limits: [], claims: [{ text: "It is slow.", from: [] }], deliverables: [{ name: "report.md", required: true }] }));
    for (const r of [/report\.md is not there: write it into \/output/, /criterion 1 \("The cause is named\."\) shows that it is met/, /command:3: `npm test \| tail -5` ended well, which says so only/, /claim 1 \("It is slow\."\) does not say where it is from/, /limits says nothing/, /as a command of its own/]) assert.match(w, r);
  });
  it("is only what was asked for", () => {
    assert.equal(way(handedIn({ criteria: [], claims: [], limits: [], deliverables: [{ name: "analysis.md", required: true }] }), asked("deliverables")), "");
  });
  it("is nothing where it says itself that it is not done -- but what it names has to be there", () => {
    assert.equal(way(handedIn({ criteria: [answer(1, "cannot"), answer(2, "no")], limits: [], claims: [], deliverables: [{ name: "report.md", required: true }] })), "");
    assert.match(way(handedIn({ criteria: [answer(1, "cannot", "command:77"), answer(2, "no")] })), /^criterion 1 names command:77, and it ran no command 77/);
    assert.match(way(handedIn({ criteria: [answer(1, "partly", "file:analysis.md"), answer(2, "yes", "command:1")], limits: [] })), /^limits says nothing[^|]*$/, "what is met in part is taken, and is asked for everything else");
  });
});

describe("whether a file says anything", () => {
  const bytes = (...b: (number | string)[]): Uint8Array => Uint8Array.from(b.flatMap((x) => (typeof x === "number" ? [x] : [...Buffer.from(x)])));
  const of: [string, Uint8Array, RegExp | null][] = [
    ["a.md", bytes("# Bản phân tích"), null],
    ["a.md", bytes(), /empty/],
    ["a.md", bytes(" \n\n---\n"), /nothing is written/],
    ["a.md", bytes(0xff, 0x00, 0x80), /not text/],
    ["a.txt", bytes(0xff, 0xfe, 0x41, 0x00), null],
    ["a.json", bytes('{"a": 1}'), null],
    ["a.json", bytes('{"a": 1'), /not valid JSON/],
    ["a.PDF", bytes("%PDF-1.7 ..."), null],
    ["a.pdf", bytes("My report"), /not a PDF/],
    ["a.xlsx", bytes(0x50, 0x4b, 0x03, 0x04, 1), null],
    ["a.xlsx", bytes("a;b"), /not an Excel workbook/],
    ["a.png", bytes("no"), /not a PNG picture/],
    ["LICENSE", bytes("  "), null],
    ["a.bin", bytes(0), null],
  ];
  for (const [name, b, wrong] of of) it(`${name}: ${wrong === null ? "it does" : String(wrong)}`, () => (wrong === null ? assert.equal(saysNothing(name, b), null) : assert.match(saysNothing(name, b) ?? "", wrong)));
  it("a long text is looked at as far as it takes, whatever letter that ends in", () => {
    assert.equal(saysNothing("a.md", Uint8Array.from(Buffer.from(`${"ế".repeat(400_000)}`))), null);
  });
  it("sizes", () => assert.deepEqual([12, 2048, 3 * 1024 * 1024].map(sizeInWords), ["12 B", "2 KB", "3.0 MB"]));
});
