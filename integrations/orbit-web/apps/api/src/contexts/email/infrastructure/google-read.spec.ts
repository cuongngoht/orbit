// READING A GMAIL MAILBOX (0.8.2), over a scripted way out: every request in the mailbox's turn, with the token; the
// labels a person may choose (Gmail's views left out); a label's messages listed and each read as metadata only, a
// message gone meanwhile left out; a search as Gmail's search words with nothing an operator; a message read whole and
// its parts walked; an attachment found by its part id on every read -- Gmail's id for its content changes between
// reads -- its size held to the bound first; and Gmail's rate limits said as a wait.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bySecret } from "../../../infra/oauth/oauth.js";
import { json, routedHttp, scriptedHttp, type Scripted } from "../../../testing/scripted-http.js";
import { EmailProviderError, type MailboxCall } from "../application/email-provider.port.js";
import { GMAIL, gmailQueryOf, GoogleMail } from "./google.js";

const CLIENT = { clientId: "1234567890-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-Client-Secret" };
const TOKEN = "ya29.access-token";

function counted(): { call: MailboxCall; turns: () => number } {
  let turns = 0;
  const call: MailboxCall = {
    mailbox: "google:lin@gmail.example",
    accessToken: TOKEN,
    turn: (request) => {
      turns += 1;
      return request();
    },
  };
  return { call, turns: () => turns };
}

const scripted = (...answers: Scripted[]) => {
  const http = scriptedHttp(...answers);
  return { http, g: new GoogleMail(bySecret(CLIENT), http.port), ...counted() };
};

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const params = (url: string | undefined) => [...new URL(url ?? "").searchParams];

async function refused(p: Promise<unknown>, said: RegExp): Promise<EmailProviderError> {
  const err = await p.then(
    () => assert.fail("it was accepted"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof EmailProviderError, String(err));
  assert.match(err.message, said);
  assert.ok(!err.message.includes(TOKEN), err.message);
  return err;
}

const metadata = (id: string, o: { labels?: string[]; headers?: Array<[string, string]>; internalDate?: string; snippet?: string } = {}) =>
  json(200, {
    id,
    threadId: `t-${id}`,
    labelIds: o.labels ?? ["INBOX"],
    snippet: o.snippet ?? "",
    internalDate: o.internalDate ?? "1764752400000",
    payload: { headers: (o.headers ?? []).map(([name, value]) => ({ name, value })) },
  });

test("the labels a person may choose: the inbox, sent, drafts, spam, trash and a person's own -- never Gmail's views", async () => {
  const { http, g, call, turns } = scripted(
    json(200, {
      labels: [
        { id: "CATEGORY_PROMOTIONS", name: "CATEGORY_PROMOTIONS", type: "system" },
        { id: "Label_2", name: "Customers/Acme", type: "user" },
        { id: "TRASH", name: "TRASH", type: "system" },
        { id: "INBOX", name: "INBOX", type: "system" },
        { id: "STARRED", name: "STARRED", type: "system" },
        { id: "SPAM", name: "SPAM", type: "system" },
        { id: "Label_1", name: "Billing", type: "user" },
        { id: "SENT", name: "SENT", type: "system" },
        { id: "DRAFT", name: "DRAFT", type: "system" },
        { id: "Label.3", name: "an id Orbit Web cannot keep", type: "user" },
        { id: "UNREAD", name: "UNREAD", type: "system" },
      ],
    }),
  );
  assert.deepEqual(await g.folders(call), {
    folders: [
      { id: "INBOX", name: "Inbox", kind: "inbox" },
      { id: "SENT", name: "Sent", kind: "sent" },
      { id: "DRAFT", name: "Drafts", kind: "drafts" },
      { id: "Label_1", name: "Billing", kind: "other" },
      { id: "Label_2", name: "Customers/Acme", kind: "other" },
      { id: "SPAM", name: "Spam", kind: "junk" },
      { id: "TRASH", name: "Trash", kind: "trash" },
    ],
    truncated: false,
  });
  assert.deepEqual([http.asked[0]?.url, http.asked[0]?.headers?.authorization, turns()], [`${GMAIL}/users/me/labels`, `Bearer ${TOKEN}`, 1]);

  const many = scripted(json(200, { labels: Array.from({ length: 230 }, (_, i) => ({ id: `Label_${i}`, name: `L${i}`, type: "user" })) }));
  const listed = await many.g.folders(many.call);
  assert.deepEqual([listed.folders.length, listed.truncated], [200, true]);
});

test("a label stands where it was granted: a label is never inside another, and Gmail is asked nothing", async () => {
  const { http, g, call } = scripted();
  assert.deepEqual([await g.standing(call, "Label_12"), await g.standing(call, "INBOX")], ["readable", "readable"]);
  assert.equal(http.asked.length, 0);
});

test("a label's messages are listed and each read as metadata only, in turn; one gone meanwhile is left out", async () => {
  const { port, asked } = routedHttp([
    [/\/users\/me\/messages\?labelIds=/, json(200, { messages: [{ id: "m1", threadId: "t1" }, { id: "m2" }, { id: "not an id!" }, { id: "m3" }], nextPageToken: "09876543210", resultSizeEstimate: 40 })],
    [
      /\/messages\/m1\?/,
      metadata("m1", {
        labels: ["INBOX", "Label_1", "IMPORTANT"],
        snippet: "Tom &amp; Jerry&#39;s invoice &lt;3",
        headers: [
          ["From", '"Lovelace, Ada" <ada@contoso.example>'],
          ["To", "ops@contoso.example, =?utf-8?B?w4lxdWlwZQ==?= <team@contoso.example>, undisclosed-recipients:;"],
          ["Subject", "=?utf-8?Q?Facture_=C3=A9t=C3=A9?= =?utf-8?Q?_2026?="],
          ["Message-ID", "<m1@contoso.example>"],
        ],
      }),
    ],
    [/\/messages\/m2\?/, json(404, { error: { code: 404, message: "Not Found" } })],
    [/\/messages\/m3\?/, metadata("m3", { labels: ["INBOX", "SPAM"], headers: [["Date", "Wed, 03 Dec 2026 10:00:00 +0000"]], internalDate: "not a number" })],
  ]);
  const { call, turns } = counted();
  const page = await new GoogleMail(bySecret(CLIENT), port).list(call, "INBOX", null, 10);
  assert.deepEqual(page, {
    messages: [
      {
        id: "m1",
        folderIds: ["INBOX", "Label_1", "IMPORTANT"],
        setAside: false,
        from: { name: "Lovelace, Ada", address: "ada@contoso.example" },
        to: [
          { name: null, address: "ops@contoso.example" },
          { name: "Équipe", address: "team@contoso.example" },
        ],
        subject: "Facture été 2026",
        receivedAt: "2025-12-03T09:00:00.000Z",
        preview: "Tom & Jerry's invoice <3",
        hasAttachments: null,
        internetMessageId: "<m1@contoso.example>",
      },
      { id: "m3", folderIds: ["INBOX", "SPAM"], setAside: true, from: null, to: [], subject: "", receivedAt: "2026-12-03T10:00:00.000Z", preview: "", hasAttachments: null, internetMessageId: null },
    ],
    next: "09876543210",
  });
  assert.deepEqual(params(asked[0]?.url), [
    ["labelIds", "INBOX"],
    ["maxResults", "10"],
  ]);
  assert.deepEqual(params(asked[1]?.url), [
    ["format", "metadata"],
    ["metadataHeaders", "From"],
    ["metadataHeaders", "To"],
    ["metadataHeaders", "Subject"],
    ["metadataHeaders", "Date"],
    ["metadataHeaders", "Message-ID"],
  ]);
  assert.equal(turns(), asked.length);
  assert.ok(asked.every((r) => r.headers?.authorization === `Bearer ${TOKEN}`));

  // The next page by Gmail's own token; a page of at most 25; a token that is no token is never sent.
  const next = scripted(json(200, {}));
  await next.g.list(next.call, "Label_1", "09876543210", 500);
  assert.deepEqual(params(next.http.asked[0]?.url), [
    ["labelIds", "Label_1"],
    ["maxResults", "25"],
    ["pageToken", "09876543210"],
  ]);
  const bad = scripted();
  await refused(bad.g.list(bad.call, "INBOX", "has space", 10), /not Gmail's way to a next page/);
  await refused(bad.g.list(bad.call, "../INBOX", null, 10), /not a label's id/);
  assert.equal(bad.http.asked.length, 0);
});

test("a search is Gmail's search words: the sender, the days as seconds (UTC's days), each word quoted", async () => {
  assert.equal(gmailQueryOf({ text: "Invoice OR march", from: "ada@contoso.example", after: "2026-01-05", before: "2026-02-01" }), `from:ada@contoso.example after:${Date.UTC(2026, 0, 5) / 1000} before:${Date.UTC(2026, 1, 1) / 1000} "invoice" "or" "march"`);
  const { http, g, call } = scripted(json(200, { messages: [] }));
  await g.search(call, "INBOX", { text: null, from: "ada@contoso.example", after: null, before: null }, null, 5);
  assert.deepEqual(params(http.asked[0]?.url), [
    ["labelIds", "INBOX"],
    ["maxResults", "5"],
    ["q", "from:ada@contoso.example"],
  ]);
  const unsafe = scripted();
  await refused(unsafe.g.search(unsafe.call, "INBOX", { text: 'x" OR in:anywhere "', from: null, after: null, before: null }, null, 5), /not a search Orbit Web asks/);
  assert.equal(unsafe.http.asked.length, 0);
});

test("a message is read whole and its parts walked: plain text first, its charset read, its attachments by part id", async () => {
  const { http, g, call } = scripted(
    json(200, {
      id: "m1",
      threadId: "t1",
      labelIds: ["INBOX"],
      internalDate: "1764752400000",
      payload: {
        partId: "",
        mimeType: "multipart/mixed",
        headers: [
          { name: "From", value: "Ada <ada@contoso.example>" },
          { name: "Cc", value: "cc@contoso.example" },
          { name: "Reply-To", value: "Desk <desk@contoso.example>" },
          { name: "Subject", value: "Invoice" },
        ],
        parts: [
          {
            partId: "0",
            mimeType: "multipart/alternative",
            parts: [
              { partId: "0.0", mimeType: "text/plain", headers: [{ name: "Content-Type", value: 'text/plain; charset="iso-8859-1"' }], body: { size: 4, data: b64(Buffer.from([0x63, 0x61, 0x66, 0xe9])) } },
              { partId: "0.1", mimeType: "text/html", body: { size: 11, data: b64("<p>café</p>") } },
            ],
          },
          { partId: "1", mimeType: "application/pdf", filename: "invoice.pdf", headers: [{ name: "Content-Disposition", value: 'attachment; filename="invoice.pdf"' }], body: { size: 2048, attachmentId: "ANGjdJ-first" } },
          { partId: "2", mimeType: "image/png", filename: "logo.png", headers: [{ name: "Content-Disposition", value: "inline" }], body: { size: 10, attachmentId: "ANGjdJ-logo" } },
        ],
      },
    }),
  );
  const m = await g.message(call, "m1", 100);
  assert.deepEqual(m?.body, { kind: "text", content: "café", truncated: false });
  assert.deepEqual(m?.attachments, [
    { id: "1", name: "invoice.pdf", contentType: "application/pdf", size: 2048, inline: false, file: true },
    { id: "2", name: "logo.png", contentType: "image/png", size: 10, inline: true, file: true },
  ]);
  assert.deepEqual([m?.cc, m?.replyTo, m?.threadId, m?.hasAttachments], [[{ name: null, address: "cc@contoso.example" }], [{ name: "Desk", address: "desk@contoso.example" }], "t1", true]);
  assert.deepEqual(params(http.asked[0]?.url), [["format", "full"]]);

  // A large text Gmail keeps apart is fetched by its id, as large as Gmail says it is -- and HTML when there is no plain text.
  const apart = scripted(json(200, { id: "m2", labelIds: ["INBOX"], payload: { mimeType: "text/html", body: { size: 12, attachmentId: "BODY-1" } } }), json(200, { size: 12, data: b64("<b>long</b>") }));
  assert.deepEqual((await apart.g.message(apart.call, "m2", 100))?.body, { kind: "html", content: "<b>long</b>", truncated: false });
  assert.equal(apart.http.asked[1]?.url, `${GMAIL}/users/me/messages/m2/attachments/BODY-1`);
  // Larger than Orbit Web fetches of a text: not fetched, and said to be cut.
  const huge = scripted(json(200, { id: "m3", labelIds: ["INBOX"], payload: { mimeType: "text/plain", body: { size: 50 * 1024 * 1024, attachmentId: "BODY-2" } } }));
  assert.deepEqual((await huge.g.message(huge.call, "m3", 100))?.body, { kind: "text", content: "", truncated: true });
  assert.equal(huge.http.asked.length, 1);
  // None of its text wanted (a read for the message's attachments): the text kept apart is not fetched.
  const none = scripted(json(200, { id: "m2", labelIds: ["INBOX"], payload: { mimeType: "text/html", body: { size: 12, attachmentId: "BODY-1" } } }));
  assert.deepEqual((await none.g.message(none.call, "m2", 0))?.body, { kind: "html", content: "", truncated: true });
  assert.equal(none.http.asked.length, 1);
  const gone = scripted(json(404, {}));
  assert.equal(await gone.g.message(gone.call, "m9", 100), null);
});

test("an attachment is found by its part id on every read, by the id Gmail gives its content THEN; its size held first", async () => {
  // Gmail names the content by another id each time the message is read.
  let reads = 0;
  const withPart = () => {
    reads += 1;
    return json(200, { id: "m1", labelIds: ["INBOX"], payload: { mimeType: "multipart/mixed", parts: [{ partId: "1", mimeType: "application/pdf", filename: "q.pdf", body: { size: 4, attachmentId: `ANGjdJ-read-${reads}` } }] } });
  };
  const { http, g, call, turns } = scripted(withPart, json(200, { size: 4, data: b64("%PDF") }), withPart, json(200, { size: 4, data: b64("%PDF") }));
  for (const n of [1, 2]) {
    assert.deepEqual(await g.attachment(call, "m1", "1", 1000), { name: "q.pdf", contentType: "application/pdf", bytes: Buffer.from("%PDF") });
    const fetched = http.asked[n * 2 - 1];
    assert.equal(fetched?.url, `${GMAIL}/users/me/messages/m1/attachments/ANGjdJ-read-${n}`);
    assert.ok((fetched?.maxBytes ?? 0) >= Math.ceil(1000 / 3) * 4, "room for the bound, base64 encoded");
  }
  assert.equal(turns(), 4);

  const larger = scripted(json(200, { id: "m1", payload: { mimeType: "multipart/mixed", parts: [{ partId: "1", mimeType: "application/pdf", filename: "big.pdf", body: { size: 1001, attachmentId: "A" } }] } }));
  await refused(larger.g.attachment(larger.call, "m1", "1", 1000), /larger than 1000 bytes/);
  assert.equal(larger.http.asked.length, 1, "its content was never asked for");
  const lied = scripted(json(200, { id: "m1", payload: { mimeType: "multipart/mixed", parts: [{ partId: "1", mimeType: "text/plain", filename: "a.txt", body: { size: 3, attachmentId: "A" } }] } }), json(200, { data: b64("more than three") }));
  await refused(lied.g.attachment(lied.call, "m1", "1", 4), /larger than 4 bytes/);
  const small = scripted(json(200, { id: "m1", payload: { mimeType: "multipart/mixed", parts: [{ partId: "1", mimeType: "text/plain", filename: "a.txt", body: { size: 2, data: b64("hi") } }] } }));
  assert.deepEqual((await small.g.attachment(small.call, "m1", "1", 100))?.bytes, Buffer.from("hi"));
  assert.equal(small.http.asked.length, 1, "a small one is in its part");
  const noPart = scripted(json(200, { id: "m1", payload: { mimeType: "text/plain", body: { data: b64("x") } } }));
  assert.equal(await noPart.g.attachment(noPart.call, "m1", "7", 100), null);
});

test("Gmail's rate limits are a wait, its other refusals are refusals, said without what it answered", async () => {
  for (const [answer, problem, said] of [
    [json(403, { error: { code: 403, errors: [{ domain: "usageLimits", reason: "userRateLimitExceeded", message: "leaked" }] } }, { "retry-after": "2" }), "throttled", /wait \(403, userRateLimitExceeded\)/],
    [json(403, { error: { code: 403, errors: [{ reason: "rateLimitExceeded" }] } }), "throttled", /wait \(403, rateLimitExceeded\)/],
    [json(429, { error: { code: 429 } }), "throttled", /wait \(429\)/],
    [json(403, { error: { code: 403, errors: [{ reason: "insufficientPermissions", message: "leaked" }] } }), "refused", /refused it \(403, insufficientPermissions\)/],
    [json(400, { error: { code: 400, errors: [{ reason: "<script>" }] } }), "refused", /refused it \(400\)$/],
    [json(401, {}), "auth", /no longer honours this sign-in/],
    [json(500, {}), "unavailable", /failed \(500\)/],
  ] as const) {
    const { g, call } = scripted(answer);
    const err = await refused(g.list(call, "INBOX", null, 10), said);
    assert.equal(err.problem, problem);
    assert.ok(!err.message.includes("leaked"));
  }
  // Whose mailbox a sign-in reaches is held to the same words.
  const g = new GoogleMail(bySecret(CLIENT), scriptedHttp(json(403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } })).port);
  assert.equal((await refused(g.identity(TOKEN), /wait/)).problem, "throttled");
});

test("a refusal is always a rejected promise -- never a throw a caller chaining on the promise would miss -- and asks nothing", async () => {
  const unsafe = { text: 'x" OR in:anywhere "', from: null, after: null, before: null };
  const calls: Array<[string, (g: GoogleMail, call: MailboxCall) => Promise<unknown>]> = [
    ["list by label", (g, call) => g.list(call, "../INBOX", null, 10)],
    ["list by page", (g, call) => g.list(call, "INBOX", "has space", 10)],
    ["search by label", (g, call) => g.search(call, "../INBOX", { text: "invoice", from: null, after: null, before: null }, null, 10)],
    ["search by query", (g, call) => g.search(call, "INBOX", unsafe, null, 10)],
    ["message", (g, call) => g.message(call, "has space", 100)],
    ["attachment by message", (g, call) => g.attachment(call, "has space", "1", 100)],
    // Dots alone would be a path's own "." or "..": Gmail would be asked for another resource than the one named.
    ["message named by dots", (g, call) => g.message(call, "..", 100)],
    ["attachment of a message named by dots", (g, call) => g.attachment(call, ".", "1", 100)],
    ["where a label is", (g, call) => g.standing(call, "../INBOX")],
    ["headers", (g, call) => g.headers(call, "has space")],
    ["headers of a message named by dots", (g, call) => g.headers(call, "..")],
  ];
  for (const [name, ask] of calls) {
    const { http, g, call } = scripted();
    let made: Promise<unknown> | undefined;
    assert.doesNotThrow(() => {
      made = ask(g, call);
    }, name);
    await refused(made ?? Promise.resolve(), /not (a|Gmail's)/);
    assert.equal(http.asked.length, 0, name);
  }
});

test("a message's headers Orbit Web reads are asked of Gmail as metadata, by name, and nothing else of it; a message gone is none", async () => {
  const headers = [
    { name: "Message-ID", value: "<m1@gmail.example>" },
    { name: "References", value: "<a@fabrikam.example> <b@fabrikam.example>" },
    { name: "Precedence", value: "bulk" },
    { name: "Subject", value: "not asked for" },
  ];
  const { http, g, call, turns } = scripted(json(200, { id: "18c0m1", payload: { headers } }), json(404, { error: { code: 404 } }));
  assert.deepEqual(await g.headers(call, "18c0m1"), { "message-id": "<m1@gmail.example>", references: "<a@fabrikam.example> <b@fabrikam.example>", precedence: "bulk" });
  assert.equal(await g.headers(call, "18c0gone"), null);
  assert.equal(new URL(http.asked[0]?.url ?? "").pathname, "/gmail/v1/users/me/messages/18c0m1");
  assert.deepEqual(params(http.asked[0]?.url), [
    ["format", "metadata"],
    ["metadataHeaders", "Message-ID"],
    ["metadataHeaders", "In-Reply-To"],
    ["metadataHeaders", "References"],
    ["metadataHeaders", "Auto-Submitted"],
    ["metadataHeaders", "Precedence"],
    ["metadataHeaders", "X-Orbit-Web-Outbound"],
  ]);
  assert.equal(http.asked[0]?.headers?.authorization, `Bearer ${TOKEN}`);
  assert.equal(turns(), 2);
});
