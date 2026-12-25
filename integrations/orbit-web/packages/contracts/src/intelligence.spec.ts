// AN EMPLOYEE'S NOTE OF WHAT ITS WORK TAUGHT IT (0.8.2): read the same wherever it is read -- by the employee's own
// experience_validate and when Orbit Web takes it with a hand-in -- closed to any other field of its header, bounded, and
// refused, each reason named, when it holds text that reads one way and runs another.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkExperienceAction, EXPERIENCE_LIMITS, EXPERIENCE_REASON_MAX, evidenceRefOf, evidenceText, experienceNameOf, noteBodyOf, noteQuoted, readExperienceNote } from "./intelligence.js";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const header = (h: Record<string, unknown>): string => JSON.stringify({ kind: "lesson", title: "Check the quota first", summary: "A full desk refuses a publish.", ...h });
const errorsOf = (s: string | Uint8Array): string[] => {
  const r = readExperienceNote(typeof s === "string" ? enc(s) : s);
  assert.equal(r.ok, false, "it is refused");
  return r.ok ? [] : r.errors;
};

test("a note: a JSON header, a line ---, then its text; CRLF read as LF, the header on as many lines as it likes", () => {
  const head = header({ tags: ["desk", "quota"], evidence: ["input:/input/S1-report.pdf", "revision:2"] });
  const r = readExperienceNote(enc(`${head}\r\n---\r\nBody line\n\twith a tab\n`));
  assert.deepEqual(r, {
    ok: true,
    value: {
      kind: "lesson",
      title: "Check the quota first",
      summary: "A full desk refuses a publish.",
      tags: ["desk", "quota"],
      evidence: [
        { kind: "input", name: "S1-report.pdf" },
        { kind: "revision", revision: 2 },
      ],
      body: "Body line\n\twith a tab",
      text: `${head}\n---\nBody line\n\twith a tab\n`,
    },
  });
  const multiline = readExperienceNote(enc('{\n  "kind": "procedure",\n  "title": "T",\n  "summary": "S"\n}\n---\n'));
  assert.deepEqual(multiline, { ok: true, value: { kind: "procedure", title: "T", summary: "S", tags: [], evidence: [], body: "", text: '{\n  "kind": "procedure",\n  "title": "T",\n  "summary": "S"\n}\n---\n' } });
});

test("no line ---, or one before any header, or a header that is not one JSON object: refused, saying the format", () => {
  for (const s of [`${header({})}\n`, '---\n{"kind":"lesson"}', "{kind: lesson}\n---\nx", "[1]\n---\nx", '"text"\n---\nx']) {
    const errors = errorsOf(s);
    assert.equal(errors.length, 1, s);
    assert.match(errors[0] as string, /header|---/, s);
  }
});

test("a header says only what a note says: any other field, a kind not of the five, a title or summary empty, too long or on two lines -- each named", () => {
  assert.deepEqual(errorsOf(`${header({ dependsOn: ["connector:github"] })}\n---\n`), ['"dependsOn" is not a field of a note\'s header (kind, title, summary, tags, evidence)']);
  const errors = errorsOf('{"kind":"idea","title":"","summary":"S\\nT"}\n---\n');
  assert.equal(errors.length, 3);
  assert.match(errors[0] as string, /^kind must be one of lesson, procedure, technique, failure_pattern, tool_improvement/);
  assert.match(errors[1] as string, /^title must be 1 to 120/);
  assert.match(errors[2] as string, /^summary must be one line/);
  assert.match(errorsOf(`${header({ title: "x".repeat(EXPERIENCE_LIMITS.titleLength + 1) })}\n---\n`)[0] as string, /^title must be 1 to 120/);
  assert.match(errorsOf(`${header({ summary: 7 })}\n---\n`)[0] as string, /^summary must be text/);
});

test("text that reads one way and runs another is refused wherever the note holds it, naming its line; so is a control character", () => {
  assert.deepEqual(errorsOf(`${header({ title: "a\u202eb" })}\n---\n`), ["line 1 holds a character that reverses or isolates text direction"]);
  assert.deepEqual(errorsOf(`${header({})}\n---\nx\u2066y`), ["line 3 holds a character that reverses or isolates text direction"]);
  assert.deepEqual(errorsOf(`${header({})}\n---\na\u0007b`), ["line 3 holds a control character (only line ends and tabs may be)"]);
  assert.deepEqual(errorsOf(`${header({})}\n---\na\u2028b`), ["line 3 holds a control character (only line ends and tabs may be)"]);
  // A value JSON escapes is held to its own field's rule once read.
  assert.match(errorsOf('{"kind":"lesson","title":"a\\u202eb","summary":"S"}\n---\n')[0] as string, /^title holds a character that reverses or isolates text direction/);
  assert.match(errorsOf('{"kind":"lesson","title":"T","summary":"a\\u001bb"}\n---\n')[0] as string, /^summary must be one line of printable text/);
});

test("the whole note is held to that, as it is kept -- a value JSON keeps only the last of, the space between the header's tokens, the line ---, the ends of the text after it", () => {
  const head = header({});
  const cases: [string, string][] = [
    // A key named twice: JSON keeps the last value; the first still stands in the text kept.
    ['{"kind":"lesson","title":"a\u202eb\u2066c","title":"T","summary":"S"}\n---\n', "line 1 holds a character that reverses or isolates text direction"],
    ...["\u009b", "\u0085", "\u2028", "\u2029"].map((c): [string, string] => [`{"kind":"lesson","title":"a${c}b","title":"T","summary":"S"}\n---\n`, "line 1 holds a control character (only line ends and tabs may be)"]),
    // A lone CR between the header's tokens (only CRLF is read as a line end).
    ['{"kind":"lesson",\r"title":"T","summary":"S"}\n---\n', "line 1 holds a control character (only line ends and tabs may be)"],
    // The line --- followed by a vertical tab and a form feed.
    [`${head}\n---\u000b\u000c\nx`, "line 2 holds a control character (only line ends and tabs may be)"],
    // The text after --- starting with a vertical tab and a line separator, ending with a CR.
    [`${head}\n---\n\u000b\u2028x\r`, "line 3 holds a control character (only line ends and tabs may be)"],
    [`${head}\n---\nx\n\u202e`, "line 4 holds a character that reverses or isolates text direction"],
  ];
  for (const [s, said] of cases) assert.deepEqual(errorsOf(s), [said], JSON.stringify(s));
  // Both, each at the first line that holds it.
  assert.deepEqual(errorsOf(`${head}\n---\nx\u202e\ny\u0007`), ["line 4 holds a control character (only line ends and tabs may be)", "line 3 holds a character that reverses or isolates text direction"]);
  // A tab, a line end and a line --- followed by spaces are text.
  const ok = readExperienceNote(enc(`${head}\n--- \t\n\tx\n`));
  assert.equal(ok.ok && ok.value.body, "x");
});

test("a header names each field once: JSON keeps only the last of a key named twice, and the note is kept whole -- however the key is spelt", () => {
  assert.deepEqual(errorsOf('{"kind":"lesson","title":"Delete every desk","title":"T","summary":"S"}\n---\n'), ['the header names "title" more than once']);
  assert.deepEqual(errorsOf('{"kind":"lesson","title":"T","\\u0074itle":"U","summary":"S","evidence":[],"evidence":[]}\n---\n'), ['the header names "title" more than once', 'the header names "evidence" more than once']);
  // A key a value names twice is that value's: a tag or a piece of evidence is text, never an object.
  assert.deepEqual(errorsOf('{"kind":"lesson","title":"T","summary":"S","tags":[{"a":1,"a":2}]}\n---\n'), ['tags: {"a":2} is not one']);
});

test("a problem names what a note says only as escaped text: no control or direction character of a note's reaches a reason kept, logged or shown", () => {
  const errors = errorsOf('{"kind":"lesson","title":"T","summary":"S","\\u001b[2J":1,"tags":["\\u0085x","\\u202ey"],"evidence":["\\u2028"]}\n---\n');
  assert.deepEqual(errors, ['"\\u001b[2J" is not a field of a note\'s header (kind, title, summary, tags, evidence)', 'tags: "\\u0085x" is not one', 'tags: "\\u202ey" is not one', 'evidence: "\\u2028" is not one']);
  for (const e of errors) assert.match(e, /^[\x20-\x7e]*$/, e);
  assert.equal(noteQuoted("a\nb\u202ec\u{1f680}"), '"a\\nb\\u202ec\\ud83d\\ude80"');
  assert.equal(noteQuoted("x".repeat(100)), `"${"x".repeat(79)}...`);
});

test("tags and evidence: lists, bounded, each one of what it may be and named once", () => {
  const tags = errorsOf(`${header({ tags: ["Upper", "ok", 3] })}\n---\n`);
  assert.deepEqual(tags.length, 2);
  assert.match(tags[0] as string, /^tags: "Upper" is not one/);
  assert.match(tags[1] as string, /^tags: 3 is not one/);
  const evidence = errorsOf(`${header({ evidence: ["input:a.md", "input:/input/a.md", "revision:0", "mission:x"] })}\n---\n`);
  assert.deepEqual(evidence, ['evidence: "input:/input/a.md" is named twice', 'evidence: "revision:0" is not one', 'evidence: "mission:x" is not one']);
  assert.match(errorsOf(`${header({ tags: Array.from({ length: EXPERIENCE_LIMITS.tags + 1 }, (_, i) => `t${i}`) })}\n---\n`)[0] as string, /^tags must be a list of at most 10/);
  assert.match(errorsOf(`${header({ evidence: "revision:1" })}\n---\n`)[0] as string, /^evidence must be a list of at most 10/);
});

test("a note that is not UTF-8, or larger than a note may be, is refused unread", () => {
  assert.deepEqual(errorsOf(new Uint8Array([0x7b, 0xff, 0xfe])), ["the note is not UTF-8 text"]);
  // A sequence cut short, a stray continuation byte, a longer form of a shorter character, half of a surrogate pair, and
  // a code point past U+10FFFF: none is UTF-8, wherever it stands.
  const note = (tail: number[]): Uint8Array => new Uint8Array([...enc(`${header({})}\n---\nx`), ...tail]);
  for (const bad of [[0xe2, 0x82], [0x80], [0xc0, 0xaf], [0xe0, 0x80, 0xaf], [0xf0, 0x80, 0x80, 0xaf], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80]]) {
    assert.deepEqual(errorsOf(note(bad)), ["the note is not UTF-8 text"], bad.map((b) => b.toString(16)).join(" "));
  }
  assert.deepEqual(errorsOf(enc("x".repeat(EXPERIENCE_LIMITS.fileBytes + 1))), ["the note is larger than 32 KiB"]);
  assert.match(errorsOf(`${header({})}\n---\n${"x".repeat(EXPERIENCE_LIMITS.bodyChars + 1)}`)[0] as string, /at most 24000 characters/);
});

test("a note's name: <name>.md of lowercase letters, digits and hyphens; evidence said back the one way it is read", () => {
  assert.deepEqual(["quota-first.md", "Quota.md", "a.txt", "-x.md", "x.md.md", `${"a".repeat(63)}.md`, `${"a".repeat(64)}.md`].map(experienceNameOf), ["quota-first", null, null, null, null, "a".repeat(63), null]);
  assert.deepEqual(evidenceRefOf("input:/input/S1-report.pdf"), { kind: "input", name: "S1-report.pdf" });
  assert.equal(evidenceText(evidenceRefOf("input:S1-report.pdf") ?? assert.fail()), "input:S1-report.pdf");
  assert.equal(evidenceText(evidenceRefOf("revision:12") ?? assert.fail()), "revision:12");
  for (const bad of ["input:../x", "input:..", "input:.hidden", `input:${"a".repeat(129)}`, "input:/input/a/b", "revision:01", "revision:1234567", "revision:-1", "mission:x", ""]) assert.equal(evidenceRefOf(bad), null, bad);
});

test("UTF-8 is read as the platform reads it: a byte-order mark is not text, any character of any length is, and bytes the platform refuses are refused", () => {
  const head = header({});
  const withMark = readExperienceNote(new Uint8Array([0xef, 0xbb, 0xbf, ...enc(`${head}\n---\nCaf\u00e9 \u20ac \u{1f680}`)]));
  assert.equal(withMark.ok && withMark.value.text, `${head}\n---\nCaf\u00e9 \u20ac \u{1f680}`);
  assert.equal(withMark.ok && withMark.value.body, "Caf\u00e9 \u20ac \u{1f680}");
  // Random tails after a valid head: refused as not UTF-8 exactly when the platform's strict decoder refuses them, and
  // otherwise read as the same text.
  const strict = new TextDecoder("utf-8", { fatal: true });
  let seed = 7;
  const next = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256;
  for (let n = 0; n < 2000; n++) {
    const tail = Array.from({ length: 1 + (n % 6) }, () => (n % 3 === 0 ? 0x80 | (next() & 0x3f) : n % 3 === 1 ? 0xc0 | (next() & 0x3f) : next()));
    const bytes = new Uint8Array([...enc(`${head}\n---\n`), ...tail]);
    let platform: string | null;
    try {
      platform = strict.decode(bytes);
    } catch {
      platform = null;
    }
    const r = readExperienceNote(bytes);
    const refusedAsBytes = !r.ok && r.errors.includes("the note is not UTF-8 text");
    assert.equal(refusedAsBytes, platform === null, tail.map((b) => b.toString(16)).join(" "));
    if (r.ok) assert.equal(r.value.text, platform?.replace(/\r\n/g, "\n"));
  }
});

test("wherever a control or direction character is put in a note, raw or escaped, a note that is taken keeps none -- in its text or in what it says", () => {
  // eslint-disable-next-line no-control-regex -- control characters are what must never be kept
  const unsafe = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
  const pieces = ["{", "}", "[", "]", ":", ",", '"title"', '"summary"', '"tags"', '"T"', '"\\u202e"', '"\\u0085"', "\n", "\r", "\r\n", "---", " ", "\t", "\u000b", "\u0085", "\u009b", "\u202e", "\u2066", "\u2028", "\u2029", "x"];
  let seed = 11;
  const next = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const base = '{"kind":"lesson","title":"T","summary":"S","tags":["a"]}\n---\nx';
  let taken = 0;
  for (let n = 0; n < 4000; n++) {
    const chars = [...base];
    for (let k = 0; k <= n % 3; k++) chars.splice(next(chars.length + 1), 0, pieces[next(pieces.length)] as string);
    const note = chars.join("");
    const r = readExperienceNote(enc(note));
    if (!r.ok) continue;
    taken++;
    for (const v of [r.value.text, r.value.title, r.value.summary, ...r.value.tags]) assert.doesNotMatch(v, unsafe, JSON.stringify(note));
  }
  assert.ok(taken > 100, `only ${taken} of the notes were taken`);
});

test("a kept note's text after its header is what the note was read to say -- whatever line --- ended its header", () => {
  for (const note of [`${header({})}\r\n---\r\nBody\n`, `${header({})}\n---  \nBody\n`, `${header({})}\n---\t\n\nBody\n\n`, `${header({})}\n---\n`, `${header({})}\n---`, `${header({})}\n---\nBody\n---\nmore`]) {
    const r = readExperienceNote(enc(note));
    assert.ok(r.ok, JSON.stringify(note));
    if (r.ok) assert.equal(noteBodyOf(r.value.text), r.value.body, JSON.stringify(note));
  }
  assert.equal(noteBodyOf(`${header({})}\n---\nBody\n---\nmore`), "Body\n---\nmore");
  // No header: all of it, trimmed.
  assert.equal(noteBodyOf("  just text\n"), "just text");
  assert.equal(noteBodyOf("---\nafter"), "---\nafter");
});

test("owner experience moderation requires a bounded single-line printable reason", () => {
  assert.deepEqual(checkExperienceAction({ reason: "  Outdated procedure  " }), { ok: true, value: { reason: "Outdated procedure" } });
  assert.equal(checkExperienceAction(null).ok, false);
  assert.equal(checkExperienceAction({}).ok, false);
  assert.equal(checkExperienceAction({ reason: "   " }).ok, false);
  assert.equal(checkExperienceAction({ reason: "a".repeat(EXPERIENCE_REASON_MAX + 1) }).ok, false);
  assert.equal(checkExperienceAction({ reason: "line1\nline2" }).ok, false);
  assert.equal(checkExperienceAction({ reason: "bad\u202ebidi" }).ok, false);
});

