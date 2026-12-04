// A MAIL, AS ORBIT WEB SENDS ONE (0.8.2, P4-3): plain text in base64 under headers Orbit Web wrote, each one line
// (or folded where RFC 5322 folds) -- a value that would break one is refused, never cleaned -- saying an automation sent
// it and which outbound it is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dateHeader, isMailboxAddress, mimeOf, MimeRefusal, outboundMessageId, REFERENCES_KEPT, subjectHeader, type OutboundMime } from "./mime-builder.js";

const ch = String.fromCodePoint;
const ID = "4f1e9a2b-7c3d-4e5f-8a9b-0c1d2e3f4a5b";
const MAIL: OutboundMime = {
  from: "ada@contoso.example",
  to: ["lin@fabrikam.example"],
  cc: [],
  subject: "Your invoice",
  text: "Hello Lin,\nthe invoice is attached.\n\nAda",
  messageId: `<${ID}@contoso.example>`,
  inReplyTo: null,
  references: [],
  date: new Date("2026-12-04T09:30:05Z"),
  outboundId: ID,
};

// Its header fields, each unfolded into one line, and its body.
const split = (mime: string): { headers: string[]; body: string } => {
  const at = mime.indexOf("\r\n\r\n");
  return { headers: mime.slice(0, at).split(/\r\n(?![ \t])/), body: mime.slice(at + 4) };
};
const decoded = (body: string): string => Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8");
// Whether every line ends CRLF, none is longer than RFC 5322 allows, and no CR or LF stands alone.
const wellFormed = (mime: string): boolean => mime.endsWith("\r\n") && !/\r(?!\n)|(?<!\r)\n/.test(mime) && mime.split("\r\n").every((l) => l.length <= 998);

test("a mail is plain text in base64, under headers Orbit Web wrote, saying an automation sent it and which outbound it is", () => {
  const mime = mimeOf(MAIL);
  assert.ok(wellFormed(mime));
  const { headers, body } = split(mime);
  assert.deepEqual(headers, [
    "From: ada@contoso.example",
    "To: lin@fabrikam.example",
    "Subject: Your invoice",
    "Date: Fri, 04 Dec 2026 09:30:05 +0000",
    `Message-ID: <${ID}@contoso.example>`,
    "Auto-Submitted: auto-generated",
    `X-Orbit-Web-Outbound: ${ID}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ]);
  assert.equal(decoded(body), "Hello Lin,\r\nthe invoice is attached.\r\n\r\nAda");
  assert.ok(body.split("\r\n").every((l) => l.length <= 76));
});

test("nothing an employee writes becomes a header or a part: a value that would break a header is refused, the text stays text", () => {
  for (const subject of ["Hi\r\nBcc: eve@evil.example", "Hi\nBcc: eve@evil.example", "Hi\rBcc: x", `Hi${ch(0x85)}Bcc: x`, `Hi${ch(0x2028)}Bcc: x`, `Hi${ch(0)}`, "Hi\tthere"]) {
    assert.throws(() => mimeOf({ ...MAIL, subject }), MimeRefusal, JSON.stringify(subject));
  }
  // A recipient is an address as an allow-list keeps one: lower case, no name, no list, no route.
  for (const to of ["lin@fabrikam.example\r\nBcc: eve@evil.example", "Lin <lin@fabrikam.example>", "lin@fabrikam.example, eve@evil.example", "lin@@fabrikam.example", "lin@fabrikam", "lin@fabrikam..example", "Lin@fabrikam.example", "@fabrikam.example", ""]) {
    assert.throws(() => mimeOf({ ...MAIL, to: [to] }), MimeRefusal, JSON.stringify(to));
    assert.throws(() => mimeOf({ ...MAIL, cc: [to] }), MimeRefusal, JSON.stringify(to));
  }
  assert.throws(() => mimeOf({ ...MAIL, to: [] }), MimeRefusal);
  for (const from of ["Ada <ada@contoso.example>", "ada@contoso.example\r\nBcc: eve@evil.example", "ada@contoso", "a da@contoso.example", `${"a".repeat(65)}@contoso.example`]) {
    assert.throws(() => mimeOf({ ...MAIL, from }), MimeRefusal, JSON.stringify(from));
  }
  assert.throws(() => mimeOf({ ...MAIL, messageId: "<a b@contoso.example>" }), MimeRefusal);
  assert.throws(() => mimeOf({ ...MAIL, messageId: "<a@contoso.example>\r\nBcc: eve@evil.example" }), MimeRefusal);
  assert.throws(() => mimeOf({ ...MAIL, outboundId: "x\r\nBcc: eve@evil.example" }), MimeRefusal);
  // A text that looks like headers and a part of its own is still only text.
  const text = "Thanks.\r\n\r\n--b\r\nContent-Type: text/html\r\n\r\n<script>x()</script>\r\nBcc: eve@evil.example";
  const mime = mimeOf({ ...MAIL, text });
  assert.ok(wellFormed(mime));
  assert.doesNotMatch(mime, /Bcc|text\/html|<script>/);
  assert.equal(decoded(split(mime).body), text);
});

test("the mailbox's own address is sent from as its provider names it -- RFC 5322's dot-atom, a guest's '#' included", () => {
  for (const from of ["user_contoso.com#EXT#@tenant.onmicrosoft.example", "Ada.Lovelace@Contoso.example", "a+b@x.example"]) {
    assert.ok(isMailboxAddress(from), from);
    assert.ok(mimeOf({ ...MAIL, from }).startsWith(`From: ${from}\r\n`));
  }
  for (const from of [".ada@contoso.example", "ada.@contoso.example", "ad..a@contoso.example", "ada@-contoso.example", "ada@contoso.example."]) assert.ok(!isMailboxAddress(from), from);
});

test("many recipients are folded one address to a line, never past a line's length; more than twenty in To or Cc are refused", () => {
  const many = Array.from({ length: 20 }, (_, i) => `${"r".repeat(60)}${i}@${"d".repeat(60)}.fabrikam.example`);
  const mime = mimeOf({ ...MAIL, to: many, cc: many });
  assert.ok(wellFormed(mime));
  const lines = mime.split("\r\n");
  assert.equal(lines.filter((l) => l.includes("@") && l.includes("fabrikam")).length, 40);
  const { headers } = split(mime);
  assert.deepEqual(headers.find((h) => h.startsWith("To: "))?.slice(4).split(",\r\n "), many);
  assert.deepEqual(headers.find((h) => h.startsWith("Cc: "))?.slice(4).split(",\r\n "), many);
  assert.throws(() => mimeOf({ ...MAIL, to: [...many, "x@fabrikam.example"] }), MimeRefusal);
  assert.throws(() => mimeOf({ ...MAIL, cc: [...many, "x@fabrikam.example"] }), MimeRefusal);
});

test("a subject that is not plain ASCII is encoded in words of at most 75 characters that never split a character", () => {
  const subject = `Báo giá tháng 12 ${ch(0x1f4c8)} ${"đơn hàng ".repeat(12)}`.slice(0, 200);
  const header = subjectHeader(subject);
  const words = header.split("\r\n ");
  assert.ok(words.length > 1);
  assert.ok(words.every((w) => /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(w) && w.length <= 75), header);
  // Each word decodes to whole characters, and together they are the subject.
  const parts = words.map((w) => Buffer.from(w.slice(10, -2), "base64").toString("utf8"));
  assert.ok(parts.every((p) => !p.includes(ch(0xfffd))));
  assert.equal(parts.join(""), subject);
  // Plain ASCII that would read as an encoded word is encoded too, so it reads as what it says.
  assert.match(subjectHeader("=?UTF-8?B?SGk=?="), /^=\?UTF-8\?B\?/);
  assert.equal(subjectHeader("Plain words"), "Plain words");
  assert.equal(subjectHeader(""), "");
  assert.ok(wellFormed(mimeOf({ ...MAIL, subject })));
});

test("a reply names the mail it answers and its thread, one Message-ID to a line; one Orbit Web would not write is refused", () => {
  const thread = Array.from({ length: REFERENCES_KEPT }, (_, i) => `<m${i}@fabrikam.example>`);
  const mime = mimeOf({ ...MAIL, inReplyTo: "<m9@fabrikam.example>", references: thread });
  assert.ok(wellFormed(mime));
  const { headers } = split(mime);
  assert.ok(headers.includes("In-Reply-To: <m9@fabrikam.example>"));
  assert.deepEqual(headers.find((h) => h.startsWith("References: "))?.slice("References: ".length).split("\r\n "), thread);
  for (const inReplyTo of ["<m1@x>\r\nBcc: eve@evil.example", `<${"x".repeat(300)}@x>`, "m1@x", "<a<b@x>"]) {
    assert.throws(() => mimeOf({ ...MAIL, inReplyTo }), MimeRefusal, inReplyTo);
    assert.throws(() => mimeOf({ ...MAIL, inReplyTo: "<m1@x>", references: [inReplyTo] }), MimeRefusal, inReplyTo);
  }
  assert.throws(() => mimeOf({ ...MAIL, inReplyTo: "<m1@x>", references: [...thread, "<m10@x>"] }), MimeRefusal);
});

test("an outbound's Message-ID is its own id at the mailbox's domain", () => {
  assert.equal(outboundMessageId(ID, "Ada@Contoso.Example"), `<${ID}@contoso.example>`);
  assert.equal(outboundMessageId(ID, "Ada <ada@contoso.example>"), null);
  assert.equal(outboundMessageId("not-an-id", "ada@contoso.example"), null);
});

test("a date is RFC 5322's, in UTC", () => {
  assert.equal(dateHeader(new Date("2026-01-05T00:00:00Z")), "Mon, 05 Jan 2026 00:00:00 +0000");
  assert.equal(dateHeader(new Date("2026-12-31T23:59:59.999Z")), "Thu, 31 Dec 2026 23:59:59 +0000");
});
