// WHAT ARRIVED IN AN OUTLOOK FOLDER, THROUGH GRAPH'S DELTA (0.8.2), over a scripted way out: the first delta built and
// not asked -- only what was created in the folder, only ids, received from a little before the moment asked; each page
// asked in the mailbox's turn with immutable ids and the page size; a deleted or moved-out message passed over; the
// next page and the next round only by Graph's own links to that folder's delta, kept whole; a sync state Graph no
// longer has said as a lost cursor, and nothing else said so; and an arrived message read once, never its text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bySecret } from "../../../infra/oauth/oauth.js";
import { json, scriptedHttp, type Scripted } from "../../../testing/scripted-http.js";
import { EmailProviderError, type MailboxCall } from "../application/email-provider.port.js";
import { DELTA_IDS, DELTA_MARGIN_MS, deltaFolderOf, GRAPH, MicrosoftMail } from "./microsoft.js";

const CLIENT = { clientId: "11111111-2222-3333-4444-555555555555", clientSecret: "Client-Secret-Value", tenant: "organizations" };
const TOKEN = "at-graph-token";
const FOLDER = "AAMkAGI2T/Customers+1=";
const ENCODED = encodeURIComponent(FOLDER);

function counted(): { call: MailboxCall; turns: () => number } {
  let turns = 0;
  const call: MailboxCall = {
    mailbox: "microsoft:ada",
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
  return { http, ms: new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, http.port), ...counted() };
};

async function refused(p: Promise<unknown>, said: RegExp, problem = "refused"): Promise<EmailProviderError> {
  const err = await p.then(
    () => assert.fail("it was accepted"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof EmailProviderError, String(err));
  assert.equal(err.problem, problem, err.message);
  assert.match(err.message, said);
  assert.ok(!err.message.includes(TOKEN), err.message);
  return err;
}

// A delta link as Graph writes one back: the folder in quotes, the token its own.
const link = (token: "$skiptoken" | "$deltatoken", value: string, folder = FOLDER) => `${GRAPH}/me/mailfolders('${folder}')/messages/delta?${token}=${value}`;

test("the first delta is built, never asked: only what was created in the folder, only ids, received from five minutes before the moment asked, to the second", async () => {
  const { http, ms, call } = scripted();
  const cursor = await ms.syncStart(call, FOLDER, "2026-12-04T10:00:00.789Z");
  assert.equal(http.asked.length, 0);
  const u = new URL(cursor);
  assert.equal(u.origin + decodeURIComponent(u.pathname), `${GRAPH}/me/mailFolders/${FOLDER}/messages/delta`);
  assert.deepEqual(Object.fromEntries(u.searchParams), { changeType: "created", $select: "id,receivedDateTime", $filter: "receivedDateTime ge 2026-12-04T09:55:00Z" });
  assert.equal(DELTA_MARGIN_MS, 5 * 60_000);
  // Encoded as a query is: a space as %20, never `+`.
  assert.ok(cursor.includes("receivedDateTime%20ge%202026-12-04T09%3A55%3A00Z"), cursor);
  await refused(ms.syncStart(call, "bad.id", "2026-12-04T10:00:00Z"), /not a folder's id/);
  await refused(ms.syncStart(call, FOLDER, "yesterday-ish"), /not a moment/);
  assert.equal(http.asked.length, 0);
});

test("a page of changes: asked in the mailbox's turn, immutable ids and the page size; a deleted, moved-out or unkeepable entry passed over, each id once; the next page by Graph's own link, then the next round's", async () => {
  const next = link("$skiptoken", "Gw-page-2");
  const delta = link("$deltatoken", "Gw-round-2");
  const { http, ms, call, turns } = scripted(
    json(200, {
      value: [{ id: "M-1", receivedDateTime: "2026-12-04T10:01:00Z" }, { id: "M-2", "@removed": { reason: "deleted" } }, { id: "M-1" }, { id: "bad id" }, { id: ".." }, { receivedDateTime: "2026-12-04T10:02:00Z" }, { id: "M-3" }],
      "@odata.nextLink": next,
    }),
    json(200, { value: [{ id: "M-4" }], "@odata.deltaLink": delta }),
  );
  const first = await ms.syncStart(call, FOLDER, "2026-12-04T10:00:00Z");
  const page1 = await ms.changes(call, FOLDER, first, 100);
  assert.deepEqual(page1, { lost: false, arrived: ["M-1", "M-3"], cursor: next, more: true });
  const page2 = await ms.changes(call, FOLDER, next, 10);
  assert.deepEqual(page2, { lost: false, arrived: ["M-4"], cursor: delta, more: false });
  assert.equal(http.asked[0]?.url, first);
  assert.equal(http.asked[1]?.url, next);
  for (const [i, size] of [25, 10].entries()) {
    const r = http.asked[i];
    assert.equal(r?.method, "GET");
    assert.equal(r?.headers?.authorization, `Bearer ${TOKEN}`);
    assert.equal(r?.headers?.prefer, `IdType="ImmutableId", odata.maxpagesize=${size}`);
    assert.equal(r?.headers?.accept, "application/json");
  }
  assert.equal(turns(), 2);
});

test("a page is read for so many ids, and a page with no way on is Graph's failure", async () => {
  const many = Array.from({ length: DELTA_IDS + 5 }, (_v, i) => ({ id: `M-${i}` }));
  const { ms, call } = scripted(json(200, { value: many, "@odata.deltaLink": link("$deltatoken", "d") }), json(200, { value: [{ id: "M-1" }] }));
  const first = await ms.syncStart(call, FOLDER, "2026-12-04T10:00:00Z");
  const page = await ms.changes(call, FOLDER, first, 25);
  assert.ok(!page.lost);
  assert.equal(page.arrived.length, DELTA_IDS);
  await refused(ms.changes(call, FOLDER, first, 25), /gave no way on/, "unavailable");
});

test("a sync state Graph no longer has is a lost cursor -- 410 Gone, or a refusal whose code says so -- and nothing else is", async () => {
  const lost: Scripted[] = [json(410, { error: { code: "SyncStateNotFound" } }, { location: `${GRAPH}/me/mailfolders('${FOLDER}')/messages/delta` }), json(400, { error: { code: "syncStateNotFound" } }), json(400, { error: { code: "syncStateInvalid" } }), json(403, { error: { code: "resyncRequired" } })];
  for (const answer of lost) {
    const { ms, call } = scripted(answer);
    assert.deepEqual(await ms.changes(call, FOLDER, link("$deltatoken", "old"), 25), { lost: true });
  }
  const not: Array<[Scripted, RegExp, string]> = [
    [json(404, { error: { code: "ErrorItemNotFound" } }), /refused it \(404, ErrorItemNotFound\)/, "refused"],
    [json(400, { error: { code: "ErrorInvalidRequest" } }), /refused it \(400, ErrorInvalidRequest\)/, "refused"],
    [json(500, { error: { code: "syncStateNotFound" } }), /failed \(500\)/, "unavailable"],
    [json(401, {}), /no longer honours this sign-in/, "auth"],
    [json(429, {}, { "retry-after": "7" }), /asks Orbit Web to wait/, "throttled"],
  ];
  for (const [answer, said, problem] of not) {
    const { ms, call } = scripted(answer);
    const err = await refused(ms.changes(call, FOLDER, link("$deltatoken", "old"), 25), said, problem);
    if (problem === "throttled") assert.equal(err.retryAfterMs, 7000);
  }
});

test("a way on Orbit Web does not follow -- anywhere but Graph, on that folder's delta, with a delta's parameters alone, none twice -- is a lost cursor: nothing is asked of it, and the folder's sync starts afresh", async () => {
  const refusedLinks = [
    `https://graph.example.com/v1.0/me/mailfolders('${FOLDER}')/messages/delta?$deltatoken=x`,
    `http://graph.microsoft.com/v1.0/me/mailfolders('${FOLDER}')/messages/delta?$deltatoken=x`,
    `https://user:pw@graph.microsoft.com/v1.0/me/mailfolders('${FOLDER}')/messages/delta?$deltatoken=x`,
    `${link("$deltatoken", "x")}#frag`,
    link("$deltatoken", "x", "AAMkAnotherFolder="),
    `${GRAPH}/me/mailfolders('${FOLDER}')/messages?$deltatoken=x`,
    `${GRAPH}/me/mailfolders('${FOLDER}')/childfolders/delta?$deltatoken=x`,
    `${GRAPH}/me/mailfolders('${FOLDER}')/messages/delta/extra?$deltatoken=x`,
    `${GRAPH}/me/messages/delta?$deltatoken=x`,
    `https://graph.microsoft.com/beta/me/mailfolders('${FOLDER}')/messages/delta?$deltatoken=x`,
    `${link("$deltatoken", "x")}&$expand=attachments`,
    `${link("$deltatoken", "x")}&$deltatoken=y`,
    link("$deltatoken", "x".repeat(4096)),
    "not a link",
    "",
  ];
  for (const bad of refusedLinks) {
    const { http, ms, call } = scripted();
    assert.deepEqual(await ms.changes(call, FOLDER, bad, 25), { lost: true }, bad);
    assert.equal(http.asked.length, 0, bad);
  }
  // A link Graph gave that leads elsewhere -- mid-way through a round, or to the next round -- is not followed either: the
  // cursor it would have been is never kept, and the folder is read afresh (a page re-asked from the cursor held would be
  // answered the same way for ever).
  for (const way of [{ "@odata.nextLink": link("$skiptoken", "p", "AAMkAnotherFolder=") }, { "@odata.deltaLink": `https://graph.example.com/v1.0/me/mailfolders('${FOLDER}')/messages/delta?$deltatoken=y` }]) {
    const { http, ms, call } = scripted(json(200, { value: [{ id: "M-1" }], ...way }));
    assert.deepEqual(await ms.changes(call, FOLDER, link("$deltatoken", "x"), 25), { lost: true }, JSON.stringify(way));
    assert.equal(http.asked.length, 1);
  }
});

test("a folder's delta as Graph may write it back: the folder in quotes or as a segment, encoded or not, the user as `me` or as theirs", () => {
  const forms = [
    `/v1.0/me/mailFolders/${ENCODED}/messages/delta`,
    `/v1.0/me/mailfolders('${FOLDER}')/messages/delta`,
    `/v1.0/me/MailFolders('${ENCODED}')/Messages/Delta`,
    `/v1.0/me/mailfolders(%27${ENCODED}%27)/messages/delta`,
    `/v1.0/users/0d2f1b3c-aaaa-bbbb-cccc-1234567890ab/mailfolders('${FOLDER}')/messages/delta`,
    `/v1.0/users('ada@contoso.example')/mailfolders('${FOLDER}')/messages/delta`,
  ];
  for (const f of forms) assert.equal(deltaFolderOf(f), FOLDER, f);
  for (const f of [`/v1.0/me/mailfolders('${FOLDER}')/messages`, `/v1.0/me/mailfolders/${ENCODED}/extra/messages/delta`, `/v1.0/me/mailfolders('a')('b')/messages/delta`, `/v1.0/groups/x/mailfolders('${FOLDER}')/messages/delta`, `/v1.0/me/mailfolders/%E0%A4%A/messages/delta`]) assert.equal(deltaFolderOf(f), null, f);
});

test("an arrived message is read once for who sent it to whom, its subject, when and its headers -- never its text or a preview; a message gone is none", async () => {
  const { http, ms, call, turns } = scripted(
    json(200, {
      id: "M-1",
      parentFolderId: FOLDER,
      from: { emailAddress: { name: "Lin Customer", address: "lin@customer.example" } },
      toRecipients: [{ emailAddress: { name: "Ada", address: "ada@contoso.example" } }, { emailAddress: { address: "not an address" } }],
      ccRecipients: [{ emailAddress: { address: "cc@customer.example" } }],
      replyTo: [{ emailAddress: { address: "replies@customer.example" } }],
      subject: `  ${"S".repeat(1200)}  `,
      receivedDateTime: "2026-12-04T10:01:00Z",
      hasAttachments: true,
      internetMessageId: "<m1@customer.example>",
      conversationId: "CONV-1",
      bodyPreview: "never read",
      body: { contentType: "text", content: "never read" },
      internetMessageHeaders: [
        { name: "Auto-Submitted", value: "auto-replied" },
        { name: "In-Reply-To", value: "<out-1@contoso.example>" },
        { name: "X-Orbit-Web-Outbound", value: "ob-1" },
        { name: "Received", value: "never kept" },
      ],
    }),
    json(404, { error: { code: "ErrorItemNotFound" } }),
    json(200, { parentFolderId: FOLDER }),
  );
  const a = await ms.arrival(call, "M-1");
  const u = new URL(http.asked[0]?.url ?? "");
  assert.equal(u.pathname, "/v1.0/me/messages/M-1");
  const select = (u.searchParams.get("$select") ?? "").split(",");
  assert.ok(!select.includes("body") && !select.includes("bodyPreview") && !select.includes("uniqueBody"), select.join(","));
  assert.ok(select.includes("internetMessageHeaders"));
  assert.equal(http.asked[0]?.maxBytes, 1024 * 1024);
  assert.equal(http.asked[0]?.headers?.prefer, 'IdType="ImmutableId"');
  assert.deepEqual(a, {
    id: "M-1",
    folderIds: [FOLDER],
    setAside: false,
    from: { name: "Lin Customer", address: "lin@customer.example" },
    to: [{ name: "Ada", address: "ada@contoso.example" }],
    cc: [{ name: null, address: "cc@customer.example" }],
    replyTo: [{ name: null, address: "replies@customer.example" }],
    subject: "S".repeat(1000),
    receivedAt: "2026-12-04T10:01:00.000Z",
    hasAttachments: true,
    internetMessageId: "<m1@customer.example>",
    threadId: "CONV-1",
    headers: { "auto-submitted": "auto-replied", "in-reply-to": "<out-1@contoso.example>", "x-orbit-web-outbound": "ob-1" },
  });
  assert.equal(await ms.arrival(call, "M-gone"), null);
  await refused(ms.arrival(call, "M-x"), /named no message/);
  const before = http.asked.length;
  await refused(ms.arrival(call, "bad id"), /not a message's id/);
  assert.equal(http.asked.length, before);
  assert.equal(turns(), 3);
});
