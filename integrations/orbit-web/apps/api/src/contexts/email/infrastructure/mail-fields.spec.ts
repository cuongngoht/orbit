// WHAT A PROVIDER SAYS OF A MESSAGE, BOUNDED (0.8.2): text cut never inside a character, an id of plain characters, a date
// that is one, an address that is one, a Message-ID in its brackets, a media type or the one that says nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAIL_HEADER_CHARS } from "../application/email-provider.port.js";
import { addressOf, contentTypeOf, cut, dateOf, idOf, mailHeadersOf, messageIdOf, sizeOf } from "./mail-fields.js";

test("a text is cut at the bound, never between the halves of a character outside the basic plane", () => {
  assert.equal(cut("abc", 5), "abc");
  assert.equal(cut("abcdef", 3), "abc");
  assert.equal(cut("ab\u{1F4E7}", 3), "ab");
  assert.equal(cut("ab\u{1F4E7}", 4), "ab\u{1F4E7}");
  assert.equal(cut("\u{1F4E7}", 0), "");
});

test("an id is printable characters without a space, never dots alone (a path's \".\" or \"..\"); a date is one; a size is a whole number", () => {
  assert.equal(idOf("AAMkAD+/=-_"), "AAMkAD+/=-_");
  assert.deepEqual([idOf("a.b"), idOf(".a"), idOf("a..")], ["a.b", ".a", "a.."]);
  for (const bad of ["", "has space", "new\nline", "é", 7, null, "x".repeat(1025), ".", "..", "..."]) assert.equal(idOf(bad), null, String(bad));
  assert.deepEqual([dateOf("2026-12-03T09:00:00Z"), dateOf(0), dateOf("yesterday"), dateOf(Number.NaN), dateOf(-1), dateOf(null)], ["2026-12-03T09:00:00.000Z", "1970-01-01T00:00:00.000Z", null, null, null, null]);
  assert.deepEqual([sizeOf(10), sizeOf(-1), sizeOf(1.5), sizeOf("10")], [10, 0, 0, 0]);
});

test("an address is one: something@something without a space or a bracket, its name cut and dropped when it says nothing", () => {
  assert.deepEqual(addressOf(" Ada ", " ada@contoso.example "), { name: "Ada", address: "ada@contoso.example" });
  assert.deepEqual(addressOf("ada@contoso.example", "ada@contoso.example"), { name: null, address: "ada@contoso.example" });
  assert.deepEqual(addressOf("n".repeat(300), "a@b")?.name, "n".repeat(200));
  for (const bad of ["no-at", "a b@c", "a@b@c", "<a@b>", '"a"@b', `${"a".repeat(201)}@b`, ""]) assert.equal(addressOf(null, bad), null, bad);
  assert.equal(addressOf(null, 7), null);
});

test("a Message-ID is in its brackets; a media type is one, lower case, or the type that says nothing", () => {
  assert.deepEqual([messageIdOf(" <a.b@c> "), messageIdOf("a.b@c"), messageIdOf("<a b@c>"), messageIdOf("<>")], ["<a.b@c>", null, null, null]);
  assert.deepEqual([contentTypeOf("Application/PDF; name=x.pdf"), contentTypeOf("text/plain"), contentTypeOf("evil"), contentTypeOf(null), contentTypeOf("a/b\nc")], ["application/pdf", "text/plain", "application/octet-stream", "application/octet-stream", "application/octet-stream"]);
});

test("of a message's headers, only those Orbit Web reads are kept: the first of each, unfolded, none longer than it reads -- a longer one is as though absent", () => {
  const fields = [
    { name: " IN-REPLY-TO ", value: "<a@x.example>" },
    { name: "In-Reply-To", value: "<b@x.example>" },
    { name: "References", value: "<a@x.example>\r\n\t<c@x.example>\n <d@x.example>" },
    { name: "Precedence", value: "x".repeat(MAIL_HEADER_CHARS + 1) },
    { name: "Precedence", value: "bulk" },
    { name: "Subject", value: "never kept" },
    { name: "x-orbit-web-outbound", value: "4f1e9a2b-7c3d-4e5f-8a9b-0c1d2e3f4a5b" },
    "not a field",
    { name: "Auto-Submitted" },
  ];
  assert.deepEqual(mailHeadersOf(fields), { "in-reply-to": "<a@x.example>", references: "<a@x.example> <c@x.example> <d@x.example>", "x-orbit-web-outbound": "4f1e9a2b-7c3d-4e5f-8a9b-0c1d2e3f4a5b" });
  assert.deepEqual(mailHeadersOf(null), {});
  // Only so many fields are looked at: a mail cannot make Orbit Web read without end.
  const many = [...Array.from({ length: 500 }, (_, i) => ({ name: "Received", value: `hop ${i}` })), { name: "Precedence", value: "bulk" }];
  assert.deepEqual(mailHeadersOf(many), {});
});
