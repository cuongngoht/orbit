// A GMAIL MESSAGE AS ITS PARTS (0.8.2): a stranger's tree walked only so deep and so wide, its text and attachments
// found by what each part is; and its headers read as a mail writes them -- an address list with commas in quotes, names
// in RFC 2047's encoded words, a snippet's escapes -- every one bounded.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addressesOf, charsetOf, decodeText, decodeWords, headerText, MIME_DEPTH, MIME_PARTS, unescapeSnippet, walkMime } from "./gmail-mime.js";

const text = (partId: string, data = "x", mimeType = "text/plain") => ({ partId, mimeType, body: { size: data.length, data: Buffer.from(data).toString("base64url") } });

test("the text is the first plain part that is no attachment, else the first HTML one; attachments are named by part id", () => {
  const walk = walkMime({
    mimeType: "multipart/mixed",
    parts: [
      { partId: "0", mimeType: "multipart/alternative", parts: [text("0.0", "<p>html</p>", "text/html"), text("0.1", "plain")] },
      { ...text("1", "an attached text"), filename: "notes.txt" },
      { partId: "2", mimeType: "text/plain", headers: [{ name: "Content-Disposition", value: "attachment" }], body: { size: 3, attachmentId: "A2" } },
      { partId: "../3", mimeType: "application/pdf", filename: "no-part-id.pdf", body: { size: 1, attachmentId: "A3" } },
      text("4", "a second plain text"),
    ],
  });
  assert.equal(walk.text?.kind, "text");
  assert.equal(Buffer.from(walk.text?.data ?? "", "base64url").toString(), "plain");
  assert.deepEqual(
    walk.files.map((f) => [f.partId, f.name, f.contentType, f.attachmentId]),
    [
      ["1", "notes.txt", "text/plain", null],
      ["2", "attachment", "text/plain", "A2"],
    ],
  );
  assert.equal(walk.truncated, false);
  const htmlOnly = walkMime({ mimeType: "multipart/alternative", parts: [text("0", "<p>only</p>", "text/html")] });
  assert.equal(htmlOnly.text?.kind, "html");
  assert.equal(walkMime({ mimeType: "image/png", body: { size: 1 } }).text, null);
});

test("a tree deeper or wider than Orbit Web walks is walked that far, and says so", () => {
  // Twelve multiparts nested, the text at the bottom: never reached.
  let deep: Record<string, unknown> = text("1.1.1.1.1.1.1.1.1.1.1.1", "deep");
  for (let i = 0; i < MIME_DEPTH + 2; i += 1) deep = { partId: "1", mimeType: "multipart/mixed", parts: [deep] };
  const walked = walkMime(deep);
  assert.deepEqual([walked.text, walked.truncated], [null, true]);
  // More parts than are read: the first MIME_PARTS only.
  const wide = walkMime({ mimeType: "multipart/mixed", parts: Array.from({ length: MIME_PARTS + 50 }, (_, i) => ({ ...text(String(i)), filename: `f${i}.txt` })) });
  assert.equal(wide.truncated, true);
  assert.equal(wide.files.length, 50, "attachments are named only so many");
  assert.deepEqual(walkMime("not a part"), { text: null, files: [], truncated: false });
});

test("an address list: commas inside quotes or brackets separate nothing; names decoded; what is no address skipped", () => {
  assert.deepEqual(addressesOf('"Lovelace, Ada" <ada@contoso.example>, bob@y.example, "Q \\"Quote\\" R" <q@z.example>, =?utf-8?Q?=C3=89lise?= <elise@x.example>, undisclosed-recipients:;, <not an address>, Grace <grace@x.example'), [
    { name: "Lovelace, Ada", address: "ada@contoso.example" },
    { name: null, address: "bob@y.example" },
    { name: 'Q "Quote" R', address: "q@z.example" },
    { name: "Élise", address: "elise@x.example" },
  ]);
  assert.equal(addressesOf(Array.from({ length: 80 }, (_, i) => `u${i}@x.example`).join(", ")).length, 50);
  assert.deepEqual(addressesOf(undefined), []);
});

test("encoded words are decoded in their charset, adjacent ones joined; text in a charset this runtime does not know is read as UTF-8", () => {
  assert.equal(decodeWords("=?utf-8?B?w4lxdWlwZQ==?= =?ISO-8859-1?Q?caf=E9_cr=E8me?= plain"), "Équipecafé crème plain");
  assert.equal(decodeWords("no words here =? or ?= alone"), "no words here =? or ?= alone");
  assert.equal(decodeText(Buffer.from("plain"), "x-no-such-charset"), "plain");
  assert.equal(charsetOf('text/plain; charset="Windows-1252"'), "windows-1252");
  assert.equal(charsetOf("text/plain"), "utf-8");
  assert.equal(headerText("  Re:\r\n  =?utf-8?Q?R=C3=A9sum=C3=A9?=\t", 100), "Re: Résumé");
  assert.equal(headerText("x".repeat(300), 10), "x".repeat(10));
});

test("a snippet's escapes are undone; anything else stays as written", () => {
  assert.equal(unescapeSnippet("Tom &amp; Jerry&#39;s &lt;b&gt; &quot;x&quot; &#x1F4E7; &unknown; &#0; &#xD800;"), "Tom & Jerry's <b> \"x\" \u{1F4E7} &unknown; &#0; &#xD800;");
});
