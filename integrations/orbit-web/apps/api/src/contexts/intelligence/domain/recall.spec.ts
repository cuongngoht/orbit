// WHAT AN EMPLOYEE RECALLS, AS IT ASKS AND AS IT IS ANSWERED (0.8.2): words only -- nothing it sends is a search operator
// -- each matched as the start of a word; the notes found told by what they are, then their text, cut to a size, the whole
// within an answer's size with room for its frame, and what was left out said.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recallAnswer, recallAskOf, RECALL_LIMITS, searchVectorOf, tsqueryOf, wordsIn, wordsOf, type Recalled } from "./recall.js";

const bytesOf = (s: string): number => new TextEncoder().encode(s).length;
// A mathematical script capital A: one character, two UTF-16 code units, four UTF-8 bytes.
const ASTRAL = "\u{1d49c}";

const note = (n: Partial<Recalled> & { body?: string } = {}): Recalled => {
  const { body = "Step one.\nStep two.", ...rest } = n;
  const r: Omit<Recalled, "content"> = { name: "check-quota", kind: "lesson", title: "Check the quota first", summary: "A full desk refuses a publish.", tags: ["desk", "quota"], keptAt: "2026-12-04T10:11:12.000Z", ...rest };
  return { ...r, content: `${JSON.stringify({ kind: r.kind, title: r.title, summary: r.summary, tags: r.tags, evidence: [] })}\n---\n${body}\n`, ...(n.content === undefined ? {} : { content: n.content }) };
};

test("the words of a query: letters, marks and digits only, lowercased and composed, each once -- never an operator", () => {
  assert.deepEqual(wordsOf("Deploy the API v2 -- DEPLOY again!"), ["deploy", "the", "api", "v2", "again"]);
  assert.deepEqual(wordsOf("a & b | !c <-> d:* (e) 'f' \"g\" \\h"), ["a", "b", "c", "d", "e", "f", "g", "h"]);
  assert.deepEqual(wordsOf("snake_case kebab-case 2024"), ["snake", "case", "kebab", "2024"]);
  // Composed (NFC): a decomposed é is the é a note's text holds.
  assert.deepEqual(wordsOf("Café"), ["café"]);
  assert.deepEqual(wordsOf("Triển khai Kho DỮ LIỆU"), ["triển", "khai", "kho", "dữ", "liệu"]);
  // A mark nothing composes with stays with its letter.
  assert.deepEqual(wordsOf("q̇x"), ["q̇x"]);
  assert.deepEqual(wordsOf("!!! ... ---"), []);
});

test("at most 12 words of at most 40 characters each -- counted in characters, never in halves of one", () => {
  const many = Array.from({ length: 20 }, (_, i) => `w${i}`);
  assert.deepEqual(wordsOf(many.join(" ")), many.slice(0, 12));
  assert.deepEqual(wordsOf("a".repeat(50)), ["a".repeat(40)]);
  const astral = wordsOf(ASTRAL.repeat(45));
  assert.equal([...(astral[0] ?? "")].length, 40);
  assert.equal(astral[0], ASTRAL.repeat(40));
  // Two words alike in their first 40 characters are one.
  assert.deepEqual(wordsOf(`${"x".repeat(40)}a ${"x".repeat(40)}b`), ["x".repeat(40)]);
});

test("experience_search is asked a query of 1 to 200 characters naming a word, and a whole number of notes from 1 to 5", () => {
  assert.deepEqual(recallAskOf({ query: "quota" }), { words: ["quota"], limit: RECALL_LIMITS.defaultLimit });
  assert.equal(RECALL_LIMITS.defaultLimit, 3);
  assert.deepEqual(recallAskOf({ query: "Quota DESK", limit: 5 }), { words: ["quota", "desk"], limit: 5 });
  assert.deepEqual(recallAskOf({ query: "x".repeat(200), limit: 1 }), { words: ["x".repeat(40)], limit: 1 });
  // 200 characters, however many code units each takes -- as its schema counts them.
  assert.ok("words" in recallAskOf({ query: ASTRAL.repeat(200) }));
  const query = "query is the words to look for: 1 to 200 characters.";
  for (const q of [undefined, null, 42, ["quota"], "", "   ", "x".repeat(201), ASTRAL.repeat(201)]) assert.deepEqual(recallAskOf({ query: q }), { problem: query }, JSON.stringify(q));
  const limit = "limit is how many notes at most: a whole number from 1 to 5.";
  for (const l of [0, 6, -1, 2.5, "3", Number.NaN, Number.POSITIVE_INFINITY, true]) assert.deepEqual(recallAskOf({ query: "quota", limit: l }), { problem: limit }, String(l));
  assert.deepEqual(recallAskOf({ query: "!!! ???" }), { problem: "query names no word to look for (a word is letters or digits)." });
});

test("the search the words make: any of them, each as the start of a word -- each quoted, as it was read", () => {
  assert.equal(tsqueryOf(["deploy", "v2"]), "'deploy':* | 'v2':*");
  assert.equal(tsqueryOf(["dữ"]), "'dữ':*");
});

test("a note's words and a query's are read by one rule: a path's and a file name's words apart, a capital lowercased alike", () => {
  const text = "Set it in /etc/nginx/nginx.conf; run it from package.json, in İstanbul (snake_case, v2.1).";
  assert.deepEqual(wordsIn(text), ["set", "it", "in", "etc", "nginx", "nginx", "conf", "run", "it", "from", "package", "json", "in", "i̇stanbul", "snake", "case", "v2", "1"]);
  // Whatever a query says a word with, it is the word the note was read to hold.
  for (const q of ["nginx", "NGINX.conf", "Package.JSON", "İSTANBUL", "i̇stanbul"]) for (const w of wordsOf(q)) assert.ok(wordsIn(text).includes(w), `${q}: ${w}`);
  // Decomposed or composed, one word.
  assert.deepEqual(wordsIn("Cafe\u0301 café"), ["café", "café"]);
  // At most 40 characters each, as a query's are cut.
  assert.deepEqual(wordsIn(`${"y".repeat(45)} z`), ["y".repeat(40), "z"]);
});

test("what a note is searched by: its title's words weighed A, its summary's and tags' B, its text's after its header D -- each where it stands", () => {
  const vector = searchVectorOf({ title: "Export Reports", summary: "How reports export.", tags: ["csv-files"], content: '{"kind":"lesson"}\n---  \t\nReports open in /usr/bin/excel.\n' });
  assert.equal(vector, "'export':1A,5B 'reports':2A,4B,8D 'how':3B 'csv':6B 'files':7B 'open':9D 'in':10D 'usr':11D 'bin':12D 'excel':13D");
  // Never its header: what the header says is only what its fields say.
  assert.doesNotMatch(searchVectorOf({ title: "T", summary: "S", tags: [], content: '{"kind":"lesson","secret":"zebra"}\n---\nText.\n' }), /zebra|kind|lesson/);
  // A note refused says nothing to be found by.
  assert.equal(searchVectorOf({ title: null, summary: null, tags: [], content: null }), "");
  // As PostgreSQL keeps it: a word at most 256 places, none past 16,383.
  const often = searchVectorOf({ title: null, summary: null, tags: [], content: `h\n---\n${"a ".repeat(300)}` });
  assert.equal(often.split(",").length, 256);
  const far = searchVectorOf({ title: null, summary: null, tags: [], content: `h\n---\n${"b ".repeat(16_383)}c d` });
  assert.match(far, /'c':16383D 'd':16383D$/);
});

test("a note found is told by what it is, then its text after its header; a long text cut, saying so", () => {
  const one = recallAnswer([note({ kind: "failure_pattern" }), note({ name: "plain", title: "Plain", summary: "No tags.", tags: [], body: "Just this." })], 0);
  assert.equal(one.shown, 2);
  assert.equal(
    one.text,
    [
      "Your kept notes that match, best first (2):",
      '1. "Check the quota first" -- a failure pattern you keep as check-quota, kept 2026-12-04\nSummary: A full desk refuses a publish.\nTags: desk, quota\nStep one.\nStep two.',
      '2. "Plain" -- a lesson you keep as plain, kept 2026-12-04\nSummary: No tags.\nJust this.',
    ].join("\n\n"),
  );
  // Whatever line --- ended its header, the text after it -- never the header.
  const spaced = recallAnswer([note({ content: '{"kind":"lesson","title":"T","summary":"S"}\n---  \nAfter.\n' })], 0);
  assert.match(spaced.text, /\nAfter\.$/);
  assert.doesNotMatch(spaced.text, /"kind"/);
  // Cut at 12,000 characters, never inside one: the 12,000th here takes two code units.
  const long = recallAnswer([note({ body: `${"a".repeat(RECALL_LIMITS.noteChars - 1)}${ASTRAL}${ASTRAL}` })], 0);
  assert.ok(long.text.endsWith(`\n${"a".repeat(RECALL_LIMITS.noteChars - 1)}${ASTRAL}\n(cut: the note's text is longer than 12,000 characters)`), long.text.slice(-120));
  const exact = recallAnswer([note({ body: `${"a".repeat(RECALL_LIMITS.noteChars - 2)}${ASTRAL}${ASTRAL}` })], 0);
  assert.ok(exact.text.endsWith(`${ASTRAL}${ASTRAL}`));
  assert.doesNotMatch(exact.text, /\(cut:/);
});

test("an answer gives as many notes as fit in 48 KiB with room for its frame, best first, and says how many did not fit", () => {
  // Each about 20 KB: two fit, the third does not.
  const big = (i: number): Recalled => note({ name: `n${i}`, title: `T${i}`, body: "é".repeat(10_000) });
  const said = recallAnswer([big(1), big(2), big(3)], 0);
  assert.equal(said.shown, 2);
  assert.match(said.text, /^Your kept notes that match, best first \(2\):\n\n1\. "T1"/);
  assert.match(said.text, /\n\n2\. "T2"/);
  assert.doesNotMatch(said.text, /"T3"/);
  assert.match(said.text, /\n\n1 more matching note did not fit in one answer \(at most 48 KiB\): ask for fewer at once, or with other words\.$/);
  assert.ok(bytesOf(said.text) <= RECALL_LIMITS.answerBytes - RECALL_LIMITS.frameBytes / 2, String(bytesOf(said.text)));
});

test("five notes as large as a kept note can be: the first always fits, and the whole stays within an answer with its fence", () => {
  // A kept note is at most 32 KiB, its header's title, summary and tags among them -- here all of it in four-byte characters.
  const header = JSON.stringify({ kind: "tool_improvement", title: ASTRAL.repeat(120), summary: ASTRAL.repeat(600), tags: Array.from({ length: 10 }, (_, i) => `${i}`.padEnd(40, "t")), evidence: [] });
  const room = 32 * 1024 - bytesOf(`${header}\n---\n`);
  const content = `${header}\n---\n${ASTRAL.repeat(Math.floor(room / 4))}${"x".repeat(room % 4)}`;
  assert.equal(bytesOf(content), 32 * 1024);
  const largest: Recalled = { name: "n".repeat(63), kind: "tool_improvement", title: ASTRAL.repeat(120), summary: ASTRAL.repeat(600), tags: Array.from({ length: 10 }, (_, i) => `${i}`.padEnd(40, "t")), keptAt: "2026-12-04T00:00:00.000Z", content };
  const said = recallAnswer([largest, largest, largest, largest, largest], 4);
  assert.equal(said.shown, 1);
  assert.match(said.text, /\n\n4 more matching notes did not fit in one answer \(at most 48 KiB\): ask for fewer at once, or with other words\.\n\n4 matching notes are no longer recalled \(their files in your desk were not what you kept, or they rest on what you are no longer let use\): left out\.$/);
  // The fence an answer is given (a begin and an end line, under 128 bytes) still fits.
  assert.ok(bytesOf(said.text) + 128 <= RECALL_LIMITS.answerBytes, String(bytesOf(said.text)));
});

test("notes that matched but are no longer recalled are said, one or many; none given back is said as such", () => {
  assert.equal(
    recallAnswer([], 2).text,
    "None of your kept notes that match could be given back.\n\n2 matching notes are no longer recalled (their files in your desk were not what you kept, or they rest on what you are no longer let use): left out.",
  );
  const one = recallAnswer([note()], 1);
  assert.equal(one.shown, 1);
  assert.match(one.text, /\n\n1 matching note is no longer recalled \(its file in your desk was not what you kept, or it rests on what you are no longer let use\): left out\.$/);
  assert.deepEqual(recallAnswer([], 0), { text: "None of your kept notes that match could be given back.", shown: 0 });
});
