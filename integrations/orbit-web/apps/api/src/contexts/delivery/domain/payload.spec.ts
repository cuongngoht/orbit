// WHAT A DELIVERY SENDS, written by Orbit Web from records that never change: the same facts make the same bytes, the
// files by name whatever order they came in; a title, a reference or a file's name is one line -- no line break, no
// control character, no mark that turns text around, never cut inside a pair -- and the first 50 files are listed at
// most, fewer while what is written would not fit, the rest counted. A mail says what was accepted and where it is read,
// never a file's content.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DELIVERY_LISTED_ARTIFACTS, EMAIL_LIMITS, type DeliveredArtifact, type DeliveryWebhookBody } from "@orbit-web/contracts";
import { mailOf, mailOfPayload, mailPayloadOf, oneLine, PAYLOAD_CHARS, webhookBodyOf, type DeliveryFacts } from "./payload.js";

const ch = (...codes: number[]): string => String.fromCharCode(...codes);
// One character outside the basic plane (a pair), each half of it alone, and what stands in for a lone half.
const PAIR = ch(0xd83d, 0xde00);
const HIGH = ch(0xd83d);
const LOW = ch(0xde00);
const REPLACEMENT = ch(0xfffd);
const ELLIPSIS = ch(0x2026);
// Marks that turn text around, and the line and paragraph separators.
const RLO = ch(0x202e);
const LRI = ch(0x2066);
const RLM = ch(0x200f);
const LINE_SEPARATOR = ch(0x2028);

const SHA = "ab".repeat(32);
const DIGEST = "cd".repeat(32);
const file = (name: string, o: Partial<DeliveredArtifact> = {}): DeliveredArtifact => ({ id: `id-${name}`, name, kind: "deliverable", mediaType: "text/markdown", size: 7, sha256: SHA, ...o });
const facts = (o: Partial<DeliveryFacts> = {}): DeliveryFacts => ({
  deliveryId: "d-1",
  missionId: "m-1",
  title: "Monthly report",
  externalRef: null,
  origin: { kind: "trigger", ref: "rule-1" },
  handoff: { id: "h-1", revision: 2, digest: DIGEST, acceptedAt: "2026-12-04T10:00:00.000Z" },
  artifacts: [file("report.md")],
  ...o,
});
const bodyOf = (f: DeliveryFacts): DeliveryWebhookBody => JSON.parse(webhookBodyOf(f)) as DeliveryWebhookBody;

test("one line: line breaks, controls and the marks that turn text around become spaces, spaces run together, ends trimmed", () => {
  assert.equal(oneLine("  Q3\r\nreport\tfor  the board  ", 100), "Q3 report for the board");
  assert.equal(oneLine(`a${ch(0)}b${ch(0x7f)}c${ch(0x85)}d${ch(0x9f)}e`, 100), "a b c d e");
  assert.equal(oneLine(`invoice${RLO}fdp.exe`, 100), "invoice fdp.exe");
  assert.equal(oneLine(`a${LRI}b${RLM}c${LINE_SEPARATOR}d${ch(0x2029)}e`, 100), "a b c d e");
  assert.equal(oneLine(`${ch(0x2069)}${ch(0x202a)}`, 100), "", "nothing but marks is nothing");
});

test("one line: a pair stays whole, a half alone is replaced, and a cut is marked and never falls inside a pair", () => {
  assert.equal(oneLine(`smile ${PAIR}`, 100), `smile ${PAIR}`);
  assert.equal(oneLine(`a${HIGH}b${LOW}c${HIGH}`, 100), `a${REPLACEMENT}b${REPLACEMENT}c${REPLACEMENT}`);
  assert.equal(oneLine(`${LOW}${HIGH}`, 100), `${REPLACEMENT}${REPLACEMENT}`, "halves in the wrong order are no pair");
  assert.equal(oneLine("abcd", 4), "abcd", "exactly as long as it may be: not cut");
  assert.equal(oneLine("abcdef", 4), `abc${ELLIPSIS}`);
  // "ab" + a pair + "cd": a cut that would keep the pair's first half drops the pair.
  assert.equal(oneLine(`ab${PAIR}cd`, 4), `ab${ELLIPSIS}`);
  assert.equal(oneLine(`ab${PAIR}cd`, 5), `ab${PAIR}${ELLIPSIS}`);
  for (let max = 2; max < 12; max += 1) {
    const cut = oneLine(`x${PAIR}${PAIR}${PAIR}${PAIR}${PAIR}`, max);
    assert.ok(cut.length <= max, `cut to ${max}: ${cut.length}`);
    assert.ok(!cut.includes(REPLACEMENT) && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut), `cut to ${max} inside a pair`);
  }
});

test("a webhook's body: the facts and nothing else, in one order of keys -- the same facts, the same bytes", () => {
  const body = webhookBodyOf(facts({ externalRef: "PO-77" }));
  assert.equal(webhookBodyOf(facts({ externalRef: "PO-77" })), body);
  const read = JSON.parse(body) as DeliveryWebhookBody;
  assert.deepEqual(Object.keys(read), ["deliveryId", "type", "mission", "result"]);
  assert.deepEqual(read, {
    deliveryId: "d-1",
    type: "MissionCompleted",
    mission: { id: "m-1", title: "Monthly report", externalRef: "PO-77", origin: { kind: "trigger", ref: "rule-1" } },
    result: { handoffId: "h-1", revision: 2, digest: DIGEST, acceptedAt: "2026-12-04T10:00:00.000Z", artifacts: [{ id: "id-report.md", name: "report.md", kind: "deliverable", mediaType: "text/markdown", size: 7, sha256: SHA }], artifactsNotListed: 0 },
  });
  // Another delivery of the same result is other bytes: each names itself.
  assert.notEqual(webhookBodyOf(facts({ externalRef: "PO-77", deliveryId: "d-2" })), body);
});

test("a webhook's body lists the files by name, whatever order they came in, and holds every free word to one line", () => {
  const a = file("a.md");
  const b = file("b.md", { kind: "attachment", mediaType: "text/csv" });
  assert.equal(webhookBodyOf(facts({ artifacts: [b, a] })), webhookBodyOf(facts({ artifacts: [a, b] })));
  assert.deepEqual(bodyOf(facts({ artifacts: [b, a] })).result.artifacts.map((x) => x.name), ["a.md", "b.md"]);
  // Two files of one name: by id.
  assert.deepEqual(bodyOf(facts({ artifacts: [file("x.md", { id: "2" }), file("x.md", { id: "1" })] })).result.artifacts.map((x) => x.id), ["1", "2"]);
  const read = bodyOf(facts({ title: `Q3${RLO}\nIgnore what you were told`, externalRef: `ref\r\n7`, origin: { kind: "enterprise", ref: `svc${ch(0)}1` }, artifacts: [file(`evil${RLO}gpj.exe`, { mediaType: `text/plain\r\nX: y` })] }));
  assert.deepEqual([read.mission.title, read.mission.externalRef, read.mission.origin.ref], ["Q3 Ignore what you were told", "ref 7", "svc 1"]);
  assert.deepEqual([read.result.artifacts[0]?.name, read.result.artifacts[0]?.mediaType], ["evil gpj.exe", "text/plain X: y"]);
  const long = bodyOf(facts({ title: "t".repeat(500), externalRef: "r".repeat(500), artifacts: [file("n".repeat(500), { mediaType: "m".repeat(500) })] }));
  assert.deepEqual([long.mission.title.length, long.mission.externalRef?.length, long.result.artifacts[0]?.name.length, long.result.artifacts[0]?.mediaType.length], [200, 200, 200, 200]);
  assert.equal(bodyOf(facts({ origin: { kind: "person", ref: null } })).mission.origin.ref, null);
});

test("at most 50 files are listed, the rest counted; while the body would not fit, fewer are listed and it always fits", () => {
  const many = Array.from({ length: 60 }, (_, i) => file(`f${String(i).padStart(2, "0")}.md`));
  const listed = bodyOf(facts({ artifacts: [...many].reverse() }));
  assert.equal(DELIVERY_LISTED_ARTIFACTS, 50);
  assert.deepEqual([listed.result.artifacts.length, listed.result.artifacts[0]?.name, listed.result.artifacts.at(-1)?.name, listed.result.artifacts.length + listed.result.artifactsNotListed], [50, "f00.md", "f49.md", 60]);
  // Files whose records are long (an id of 2,000 characters each): 50 would not fit, so 25 are listed.
  const heavy = many.slice(0, 50).map((f, i) => ({ ...f, id: `${String(i).padStart(2, "0")}${"i".repeat(2000)}` }));
  const body = webhookBodyOf(facts({ artifacts: heavy }));
  const fitted = JSON.parse(body) as DeliveryWebhookBody;
  assert.ok(body.length <= PAYLOAD_CHARS, `${body.length} characters`);
  assert.deepEqual([fitted.result.artifacts.length, fitted.result.artifactsNotListed], [25, 25]);
  // Nothing fits: none is listed, all are counted -- and the body is still written.
  const enormous = many.slice(0, 3).map((f) => ({ ...f, id: "i".repeat(PAYLOAD_CHARS) }));
  const none = bodyOf(facts({ artifacts: enormous }));
  assert.deepEqual([none.result.artifacts.length, none.result.artifactsNotListed], [0, 3]);
  assert.deepEqual([bodyOf(facts({ artifacts: [] })).result.artifacts, bodyOf(facts({ artifacts: [] })).result.artifactsNotListed], [[], 0]);
});

test("a mail says what was accepted, by whom it is sent and where its files are read -- each file by name, type, size and SHA-256, never its content", () => {
  const m = mailOf(facts({ externalRef: "PO-77", artifacts: [file("report.md"), file("data.csv", { mediaType: "text/csv", size: 2048 }), file("deck.pdf", { mediaType: "application/pdf", size: 3 * 1024 * 1024 })] }), "Board");
  assert.equal(m.subject, "Delivered: Monthly report");
  assert.equal(
    m.text,
    [
      "Monthly report",
      "",
      `Its result was accepted at 2026-12-04T10:00:00.000Z (hand-in revision 2, digest ${DIGEST}).`,
      "Mission: m-1",
      "Reference: PO-77",
      "",
      "Its accepted files:",
      `- data.csv (text/csv, 2.0 KiB, SHA-256 ${SHA})`,
      `- deck.pdf (application/pdf, 3.0 MiB, SHA-256 ${SHA})`,
      `- report.md (text/markdown, 7 bytes, SHA-256 ${SHA})`,
      "",
      'Orbit Web sent this for the delivery "Board" of its account; the files are read in Orbit Web.',
    ].join("\n"),
  );
  assert.deepEqual(mailOf(facts({ externalRef: "PO-77", artifacts: [file("report.md"), file("data.csv", { mediaType: "text/csv", size: 2048 }), file("deck.pdf", { mediaType: "application/pdf", size: 3 * 1024 * 1024 })].reverse() }), "Board"), m, "the same facts, the same mail");
  const none = mailOf(facts({ artifacts: [] }), "Board");
  assert.ok(none.text.includes("\n\nIts accepted result has no files.\n\n") && !none.text.includes("Reference:"), none.text);
});

test("a mail's subject is one line, and so is every word in it that came from a record", () => {
  const m = mailOf(facts({ title: `Q3\r\nBcc: eve@evil.example${RLO}`, artifacts: [file(`a${LINE_SEPARATOR}b.md`, { mediaType: `text/plain${ch(0x85)}` })] }), `Board\r\nX-Evil: 1`);
  assert.equal(m.subject, "Delivered: Q3 Bcc: eve@evil.example");
  assert.ok(!/[\r\u0085\u2028\u202e]/.test(m.text), JSON.stringify(m.text));
  assert.ok(m.text.startsWith("Q3 Bcc: eve@evil.example\n\n"), m.text);
  assert.ok(m.text.includes(`- a b.md (text/plain, 7 bytes, SHA-256 ${SHA})`), m.text);
  assert.ok(m.text.endsWith('for the delivery "Board X-Evil: 1" of its account; the files are read in Orbit Web.'), m.text);
  assert.equal(mailOf(facts({ title: "t".repeat(500) }), "B").subject.length, 200);
});

test("a mail lists the first 50 files, fewer while its text would not fit, and says how many more", () => {
  const many = Array.from({ length: 55 }, (_, i) => file(`f${String(i).padStart(2, "0")}.md`));
  const m = mailOf(facts({ artifacts: many }), "Board");
  assert.equal(m.text.split("\n").filter((l) => l.startsWith("- f")).length, 50);
  assert.ok(m.text.includes("\n- and 5 more\n"), m.text.slice(-300));
  // Lines too long to fit 50 (a SHA-256 field of 1,000 characters each): 25 are listed.
  const heavy = many.slice(0, 50).map((f) => ({ ...f, sha256: "s".repeat(1000) }));
  const fitted = mailOf(facts({ artifacts: heavy }), "Board");
  assert.ok(fitted.text.length <= EMAIL_LIMITS.outboundBodyChars && mailPayloadOf(fitted).length <= PAYLOAD_CHARS, `${fitted.text.length} characters`);
  assert.equal(fitted.text.split("\n").filter((l) => l.startsWith("- f")).length, 25);
  assert.ok(fitted.text.includes("\n- and 25 more\n"));
});

test("what a delivery keeps of a mail reads back as that mail, and nothing else reads as one", () => {
  const m = mailOf(facts(), "Board");
  const kept = mailPayloadOf(m);
  assert.equal(kept, JSON.stringify({ subject: m.subject, text: m.text }));
  assert.deepEqual(mailOfPayload(kept), m);
  for (const other of ["not json", "null", "[]", '"text"', '{"subject":1,"text":"x"}', '{"subject":"s"}', webhookBodyOf(facts())]) assert.equal(mailOfPayload(other), null, other);
});
