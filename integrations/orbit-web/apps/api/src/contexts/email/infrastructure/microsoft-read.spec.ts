// READING AN OUTLOOK MAILBOX THROUGH GRAPH (0.8.2), over a scripted way out: every request in the mailbox's turn, with
// the token and immutable ids; the folders by path, which is which by Graph's well-known names (and a folder inside junk
// or deleted items set aside as they are), bounded; a folder's messages newest first, each field bounded; a next page
// only by Graph's own link to the same listing, kept whole; a search as one KQL clause nothing can bend; a message's text
// as Graph gives it as text; and a FILE attachment's bytes, its size held to the bound before a byte is fetched.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { HttpRequest } from "../../../infra/egress/https.js";
import { EgressError } from "../../../infra/egress/pinned-request.js";
import { bySecret } from "../../../infra/oauth/oauth.js";
import { json, routedHttp, scriptedHttp, text, type Scripted } from "../../../testing/scripted-http.js";
import { EmailProviderError, MAIL_HEADER_CHARS, type FolderStanding, type MailboxCall } from "../application/email-provider.port.js";
import { FOLDER_DEPTH, GRAPH, kqlOf, MARKED_MAILBOXES, MicrosoftMail } from "./microsoft.js";

const CLIENT = { clientId: "11111111-2222-3333-4444-555555555555", clientSecret: "Client-Secret-Value", tenant: "organizations" };
const TOKEN = "at-graph-token";
const FILE = "#microsoft.graph.fileAttachment";

function counted(mailbox: string | null = "microsoft:ada"): { call: MailboxCall; turns: () => number } {
  let turns = 0;
  const call: MailboxCall = {
    mailbox,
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

const at = (url: string | undefined) => {
  const u = new URL(url ?? "");
  return { path: decodeURIComponent(u.pathname), params: Object.fromEntries(u.searchParams) };
};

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

const everyRequest = (asked: HttpRequest[], prefer = 'IdType="ImmutableId"') => {
  for (const r of asked) {
    assert.equal(r.method, "GET");
    assert.equal(r.headers?.authorization, `Bearer ${TOKEN}`);
    assert.equal(r.headers?.prefer, prefer, r.url);
  }
};

const folder = (id: string, displayName: string, parentFolderId: string, childFolderCount = 0) => ({ id, displayName, parentFolderId, childFolderCount });

test("a mailbox's folders, by path: which is which by Graph's well-known names, a folder inside junk set aside as junk", async () => {
  const top = /\/me\/mailFolders\?\$top=100&\$select=/;
  const nextTop = `${GRAPH}/me/mailFolders?%24top=100&%24select=id,displayName,parentFolderId,childFolderCount&%24skip=100`;
  const { port, asked } = routedHttp([
    [`${GRAPH}/me/mailFolders/inbox?$select=id`, json(200, { id: "F-INBOX" })],
    [`${GRAPH}/me/mailFolders/sentitems?$select=id`, json(200, { id: "F-SENT" })],
    [`${GRAPH}/me/mailFolders/drafts?$select=id`, json(200, { id: "F-DRAFTS" })],
    // A mailbox without an archive answers 404 for it.
    [`${GRAPH}/me/mailFolders/archive?$select=id`, json(404, { error: { code: "ErrorItemNotFound" } })],
    [`${GRAPH}/me/mailFolders/junkemail?$select=id`, json(200, { id: "F-JUNK" })],
    [`${GRAPH}/me/mailFolders/deleteditems?$select=id`, json(200, { id: "F-TRASH" })],
    [nextTop, json(200, { value: [folder("F-ZETA", "Zeta", "F-ROOT")] })],
    [
      top,
      json(200, {
        value: [folder("F-INBOX", "Inbox", "F-ROOT", 1), folder("F-SENT", "Sent Items", "F-ROOT"), folder("F-DRAFTS", "Drafts", "F-ROOT"), folder("F-JUNK", "Junk Email", "F-ROOT", 1), folder("F-TRASH", "Deleted Items", "F-ROOT"), folder("F-PROJ", "Projects", "F-ROOT"), folder("bad.id", "A folder whose id is no id", "F-ROOT")],
        "@odata.nextLink": nextTop,
      }),
    ],
    [/\/me\/mailFolders\/F-INBOX\/childFolders\?/, json(200, { value: [folder("F-CUST", "Customers", "F-INBOX")] })],
    [/\/me\/mailFolders\/F-JUNK\/childFolders\?/, json(200, { value: [folder("F-JQ", "Quarantine", "F-JUNK")] })],
  ]);
  const { call, turns } = counted();
  const listed = await new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, port).folders(call);
  assert.deepEqual(listed, {
    folders: [
      { id: "F-INBOX", name: "Inbox", kind: "inbox" },
      { id: "F-SENT", name: "Sent Items", kind: "sent" },
      { id: "F-DRAFTS", name: "Drafts", kind: "drafts" },
      { id: "F-CUST", name: "Inbox/Customers", kind: "other" },
      { id: "F-PROJ", name: "Projects", kind: "other" },
      { id: "F-ZETA", name: "Zeta", kind: "other" },
      { id: "F-JUNK", name: "Junk Email", kind: "junk" },
      { id: "F-JQ", name: "Junk Email/Quarantine", kind: "junk" },
      { id: "F-TRASH", name: "Deleted Items", kind: "trash" },
    ],
    truncated: false,
  });
  everyRequest(asked);
  assert.equal(turns(), asked.length, "every request waited for its turn");
  assert.deepEqual(at(asked.find((r) => top.test(r.url))?.url).params, { $top: "100", $select: "id,displayName,parentFolderId,childFolderCount" });
});

test("a mailbox with more folders than Orbit Web lists says so: two hundred at most, thirty requests at most", async () => {
  const known = (["inbox", "sentitems", "drafts", "archive", "junkemail", "deleteditems"] as const).map((n): [string, Scripted] => [`${GRAPH}/me/mailFolders/${n}?$select=id`, json(200, { id: `F-${n}` })]);
  // 250 folders, a hundred a page.
  const wide = routedHttp([
    ...known,
    [
      /\/me\/mailFolders\?/,
      (r) => {
        const skip = Number(new URL(r.url).searchParams.get("$skip") ?? 0);
        const value = Array.from({ length: Math.min(100, 250 - skip) }, (_, i) => folder(`F-${skip + i}`, `Folder ${String(skip + i).padStart(3, "0")}`, "F-ROOT"));
        return json(200, { value, ...(skip + 100 < 250 ? { "@odata.nextLink": `${GRAPH}/me/mailFolders?$top=100&$select=id&$skip=${skip + 100}` } : {}) });
      },
    ],
  ]);
  const many = await new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, wide.port).folders(counted().call);
  assert.deepEqual([many.folders.length, many.truncated], [200, true]);

  // A folder inside a folder inside a folder... forty deep: thirty requests, then it says it listed less than there is.
  const deep = routedHttp([
    ...known,
    [/\/me\/mailFolders\?/, json(200, { value: [folder("D-0", "D0", "F-ROOT", 1)] })],
    [
      /\/childFolders\?/,
      (r) => {
        const n = Number(/\/mailFolders\/D-(\d+)\/childFolders/.exec(r.url)?.[1]);
        return json(200, { value: [folder(`D-${n + 1}`, `D${n + 1}`, `D-${n}`, n + 1 < 40 ? 1 : 0)] });
      },
    ],
  ]);
  const nested = await new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, deep.port).folders(counted().call);
  assert.equal(nested.truncated, true);
  assert.equal(deep.asked.filter((r) => !r.url.includes("?$select=id")).length, 30);
  assert.ok(nested.folders.every((f) => f.name.length <= 200));
});

// WHERE A FOLDER STANDS: read up its parents to a folder every mailbox has. The marks are Graph's well-known folders;
// each other folder's parent is Graph's answer for it (a folder this table does not name, Graph does not have; null:
// Graph names no parent).
const MARKS = ["msgfolderroot", "inbox", "sentitems", "drafts", "junkemail", "deleteditems"] as const;
const markRoutes = (except: readonly string[] = []): Array<[string, Scripted]> => MARKS.filter((n) => !except.includes(n)).map((n): [string, Scripted] => [`${GRAPH}/me/mailFolders/${n}?$select=id`, json(200, { id: `F-${n}` })]);
const WALK = /^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/mailFolders\/([^/?]+)\?\$select=id,parentFolderId$/;
const walkRoute = (parents: Record<string, string | null>): [RegExp, Scripted] => [
  WALK,
  (r) => {
    const id = decodeURIComponent(WALK.exec(r.url)?.[1] ?? "");
    const parent = parents[id];
    return parent === undefined ? json(404, { error: { code: "ErrorItemNotFound" } }) : json(200, { id, ...(parent === null ? {} : { parentFolderId: parent }) });
  },
];
const markRequests = (asked: HttpRequest[]): number => asked.filter((r) => r.url.endsWith("?$select=id")).length;

test("where a granted folder stands now, read up its parents: below the top, the inbox, sent items or drafts it is read; inside junk or deleted items it is set aside; one Graph does not have is gone; a way up that cannot be followed is not known", async () => {
  const parents: Record<string, string | null> = {
    "F-CUST": "F-inbox",
    "F-PROJ": "F-msgfolderroot",
    "F-ARCH": "F-msgfolderroot",
    "F-OLD": "F-ARCH",
    "F-BIN": "F-PROJ2",
    "F-PROJ2": "F-deleteditems",
    "F-JQ": "F-junkemail",
    "F-ORPHAN": null,
    "F-LOST": "F-NOWHERE",
    "F-A": "F-B",
    "F-B": "F-A",
    ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`F-D${i}`, i === 39 ? "F-msgfolderroot" : `F-D${i + 1}`])),
  };
  const { port, asked } = routedHttp([...markRoutes(), walkRoute(parents)]);
  const ms = new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, port);
  const { call, turns } = counted();
  const walked = (): number => asked.filter((r) => WALK.test(r.url)).length;
  const cases: Array<[string, FolderStanding, number]> = [
    ["F-inbox", "readable", 0],
    ["F-CUST", "readable", 1],
    ["F-PROJ", "readable", 1],
    // The archive is walked past, to the top.
    ["F-OLD", "readable", 2],
    // A folder a person moved into deleted items (deleting one moves it there), inside a folder of its own there.
    ["F-BIN", "set_aside", 2],
    ["F-JQ", "set_aside", 1],
    ["F-deleteditems", "set_aside", 0],
    ["F-GONE", "gone", 1],
    ["F-ORPHAN", "unknown", 1],
    ["F-LOST", "unknown", 2],
    ["F-A", "unknown", 2],
    // Forty deep: Orbit Web reads FOLDER_DEPTH of its parents, then says it cannot tell.
    ["F-D0", "unknown", FOLDER_DEPTH],
  ];
  for (const [id, standing, requests] of cases) {
    const before = walked();
    assert.equal(await ms.standing(call, id), standing, id);
    assert.equal(walked() - before, requests, `${id}: folders read`);
  }
  assert.equal(markRequests(asked), MARKS.length, "the folders every mailbox has were asked once for the mailbox");
  everyRequest(asked);
  assert.equal(turns(), asked.length, "every request waited for its turn");
  assert.deepEqual(at(asked.find((r) => WALK.test(r.url))?.url), { path: "/v1.0/me/mailFolders/F-CUST", params: { $select: "id,parentFolderId" } });
  // Another mailbox has marks of its own; a call that is no mailbox's (a sign-in's) asks them every time.
  await ms.standing(counted("microsoft:grace").call, "F-CUST");
  assert.equal(markRequests(asked), 2 * MARKS.length);
  await ms.standing(counted(null).call, "F-CUST");
  await ms.standing(counted(null).call, "F-CUST");
  assert.equal(markRequests(asked), 4 * MARKS.length);
});

test("where a folder stands is not known in a mailbox whose junk or trash cannot be found; marks asked at once are asked once, marks that could not be asked are asked again, and a process remembers so many mailboxes' marks", async () => {
  // A mailbox whose deleted items Graph does not find: no folder of it is said to stand anywhere.
  const noTrash = routedHttp([...markRoutes(["deleteditems"]), [`${GRAPH}/me/mailFolders/deleteditems?$select=id`, json(404, { error: { code: "ErrorItemNotFound" } })], walkRoute({ "F-CUST": "F-inbox" })]);
  assert.equal(await new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, noTrash.port).standing(counted().call, "F-CUST"), "unknown");
  // Graph asks Orbit Web to wait while the marks are asked: the read is refused with the wait, and the marks are asked again.
  let waits = 1;
  const flaky = routedHttp([
    [`${GRAPH}/me/mailFolders/msgfolderroot?$select=id`, () => (waits-- > 0 ? json(429, {}, { "retry-after": "2" }) : json(200, { id: "F-msgfolderroot" }))],
    ...markRoutes(["msgfolderroot"]),
    walkRoute({ "F-CUST": "F-inbox" }),
  ]);
  const ms = new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, flaky.port);
  const { call } = counted();
  const err = await refused(ms.standing(call, "F-CUST"), /^Finding where the folder is: Microsoft Graph asks Orbit Web to wait \(429\)/);
  assert.deepEqual([err.problem, err.retryAfterMs], ["throttled", 2_000]);
  assert.deepEqual(await Promise.all([ms.standing(call, "F-CUST"), ms.standing(call, "F-inbox")]), ["readable", "readable"]);
  assert.equal(markRequests(flaky.asked), 2 * MARKS.length, "asked again once, for both reads asking at once");
  // MARKED_MAILBOXES mailboxes are remembered; one more, and the one remembered longest ago is asked again.
  const many = routedHttp([...markRoutes(), walkRoute({})]);
  const wide = new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, many.port);
  for (let i = 0; i <= MARKED_MAILBOXES; i += 1) await wide.standing(counted(`microsoft:m${i}`).call, "F-inbox");
  assert.equal(markRequests(many.asked), (MARKED_MAILBOXES + 1) * MARKS.length);
  await wide.standing(counted(`microsoft:m${MARKED_MAILBOXES}`).call, "F-inbox");
  assert.equal(markRequests(many.asked), (MARKED_MAILBOXES + 1) * MARKS.length, "the last remembered still is");
  await wide.standing(counted("microsoft:m0").call, "F-inbox");
  assert.equal(markRequests(many.asked), (MARKED_MAILBOXES + 2) * MARKS.length, "the first was forgotten");
});

test("a folder's messages, newest first, each field bounded -- and the next page only by Graph's own link, kept whole", async () => {
  const id = "AAMkAD/x+y=";
  const nextLink = `${GRAPH}/me/mailFolders/AAMkAD/x+y=/messages?%24select=id,subject&%24top=2&%24orderby=receivedDateTime+desc&%24skip=2`;
  const { http, ms, call, turns } = scripted(
    json(200, {
      value: [
        {
          id: "MSG-1",
          parentFolderId: id,
          from: { emailAddress: { name: "Ada Lovelace", address: "ada@contoso.example" } },
          toRecipients: [{ emailAddress: { name: "Ops", address: "ops@contoso.example" } }, { emailAddress: { name: "No address" } }],
          subject: `  ${"s".repeat(1200)}`,
          receivedDateTime: "2026-12-03T09:00:00Z",
          bodyPreview: "Please see the attached invoice.",
          hasAttachments: true,
          internetMessageId: "<abc@contoso.example>",
        },
        { id: "has a space", subject: "an id Orbit Web cannot keep" },
        { id: "MSG-2", parentFolderId: id, from: null, toRecipients: "not a list", subject: 7, receivedDateTime: "yesterday", hasAttachments: "no", internetMessageId: "no brackets" },
      ],
      "@odata.nextLink": nextLink,
    }),
    json(200, { value: [] }),
  );
  const page = await ms.list(call, id, null, 2);
  assert.deepEqual(at(http.asked[0]?.url), { path: `/v1.0/me/mailFolders/${id}/messages`, params: { $select: "id,parentFolderId,from,toRecipients,subject,receivedDateTime,bodyPreview,hasAttachments,internetMessageId", $top: "2", $orderby: "receivedDateTime desc" } });
  assert.ok(http.asked[0]?.url.includes("/mailFolders/AAMkAD%2Fx%2By%3D/messages"), "a folder's id is one segment of the address");
  assert.deepEqual(page.messages, [
    {
      id: "MSG-1",
      folderIds: [id],
      setAside: false,
      from: { name: "Ada Lovelace", address: "ada@contoso.example" },
      to: [{ name: "Ops", address: "ops@contoso.example" }],
      subject: "s".repeat(1000),
      receivedAt: "2026-12-03T09:00:00.000Z",
      preview: "Please see the attached invoice.",
      hasAttachments: true,
      internetMessageId: "<abc@contoso.example>",
    },
    { id: "MSG-2", folderIds: [id], setAside: false, from: null, to: [], subject: "", receivedAt: null, preview: "", hasAttachments: null, internetMessageId: null },
  ]);
  assert.equal(page.next, nextLink, "the link is kept whole");
  await ms.list(call, id, nextLink, 2);
  assert.equal(http.asked[1]?.url, new URL(nextLink).href, "and followed as Graph wrote it");
  everyRequest(http.asked);
  assert.equal(turns(), 2);
});

test("a link to a next page is followed only to Graph, on the same listing, with nothing added but the page's own", async () => {
  const id = "F-INBOX";
  const same = `${GRAPH}/me/mailFolders/${id}/messages?$select=id&$top=2&$orderby=receivedDateTime%20desc`;
  for (const link of [
    `https://graph.microsoft.com.evil.example/v1.0/me/mailFolders/${id}/messages?$skip=2`,
    `http://graph.microsoft.com/v1.0/me/mailFolders/${id}/messages?$skip=2`,
    `https://graph.microsoft.com:8443/v1.0/me/mailFolders/${id}/messages?$skip=2`,
    `https://user:pw@graph.microsoft.com/v1.0/me/mailFolders/${id}/messages?$skip=2`,
    `${GRAPH}/me/mailFolders/F-OTHER/messages?$skip=2`,
    `${GRAPH}/me/messages?$skip=2`,
    `${GRAPH}/me/mailFolders/${id}/messages/../../F-OTHER/messages?$skip=2`,
    `${GRAPH}/users/someone@else.example/mailFolders/F-OTHER/messages?$skip=2`,
    `${same}&$filter=isRead%20eq%20false`,
    `${same}&$skip=2&$skip=4`,
    `${same}&$skip=2#fragment`,
    "not a link",
    `${same}&$skip=${"9".repeat(5000)}`,
  ]) {
    const { http, ms, call } = scripted();
    await refused(ms.list(call, id, link, 2), /does not follow/);
    assert.equal(http.asked.length, 0, link);
  }
  // Graph may write the signed-in user as users/<their id>, and the folder's id encoded or not: the same listing.
  for (const link of [`${GRAPH}/users/0f9a1c2e-0000-4000-8000-000000000001/mailFolders/${id}/messages?$skip=2`, `${GRAPH}/me/mailFolders/F%2DINBOX/messages?%24skiptoken=abc`]) {
    const { http, ms, call } = scripted(json(200, { value: [] }));
    await ms.list(call, id, link, 2);
    assert.equal(http.asked.length, 1, link);
  }
  // A link Graph answered that leads elsewhere is not handed on.
  const { ms, call } = scripted(json(200, { value: [], "@odata.nextLink": `${GRAPH}/me/mailFolders/F-OTHER/messages?$skip=2` }));
  await refused(ms.list(call, id, null, 2), /does not follow/);
});

test("a search is one KQL clause of the sender, the days and the words -- nothing in it Graph reads as an operator", async () => {
  assert.equal(kqlOf({ text: "Invoice OR March", from: "ada@contoso.example", after: "2026-01-05", before: "2026-02-01" }), "from:ada@contoso.example received>=01/05/2026 received<02/01/2026 invoice or march");
  const { http, ms, call } = scripted(json(200, { value: [] }));
  await ms.search(call, "F-INBOX", { text: "invoice", from: null, after: null, before: null }, null, 50);
  assert.deepEqual(at(http.asked[0]?.url), { path: "/v1.0/me/mailFolders/F-INBOX/messages", params: { $search: '"invoice"', $select: "id,parentFolderId,from,toRecipients,subject,receivedDateTime,bodyPreview,hasAttachments,internetMessageId", $top: "25" } });
  for (const q of [
    { text: '" OR from:boss "', from: null, after: null, before: null },
    { text: null, from: 'ada@x.example" OR "', after: null, before: null },
    { text: null, from: null, after: "01/05/2026", before: null },
  ]) {
    const unsafe = scripted();
    await refused(unsafe.ms.search(unsafe.call, "F-INBOX", q, null, 25), /not a search Orbit Web asks/);
    assert.equal(unsafe.http.asked.length, 0);
  }
});

test("a message is read whole, its text as Graph gives it as text and cut where Orbit Web stops; its attachments only described", async () => {
  const astral = `${"x".repeat(9)}\u{1F4E7}`;
  const { http, ms, call } = scripted(
    json(200, {
      id: "MSG-1",
      parentFolderId: "F-INBOX",
      from: { emailAddress: { name: "Ada", address: "ada@contoso.example" } },
      toRecipients: [],
      ccRecipients: [{ emailAddress: { address: "cc@contoso.example" } }],
      replyTo: [{ emailAddress: { name: "Desk", address: "desk@contoso.example" } }],
      subject: "Invoice",
      receivedDateTime: "2026-12-03T09:00:00Z",
      hasAttachments: true,
      internetMessageId: "<abc@contoso.example>",
      conversationId: "CONV-1",
      body: { contentType: "text", content: astral },
    }),
    json(200, {
      value: [
        { "@odata.type": FILE, id: "ATT-1", name: "invoice.pdf", contentType: "application/pdf", size: 1234, isInline: false },
        { "@odata.type": "#microsoft.graph.itemAttachment", id: "ATT-2", name: "Forwarded", contentType: null, size: 99, isInline: false },
        { "@odata.type": FILE, id: "bad id", name: "skipped" },
      ],
    }),
  );
  const m = await ms.message(call, "MSG-1", 10);
  assert.deepEqual(m?.body, { kind: "text", content: "x".repeat(9), truncated: true }, "never half a character");
  assert.deepEqual([m?.cc, m?.replyTo, m?.threadId], [[{ name: null, address: "cc@contoso.example" }], [{ name: "Desk", address: "desk@contoso.example" }], "CONV-1"]);
  assert.deepEqual(m?.attachments, [
    { id: "ATT-1", name: "invoice.pdf", contentType: "application/pdf", size: 1234, inline: false, file: true },
    { id: "ATT-2", name: "Forwarded", contentType: "application/octet-stream", size: 99, inline: false, file: false },
  ]);
  const [read, described] = http.asked;
  assert.equal(read?.headers?.prefer, 'IdType="ImmutableId", outlook.body-content-type="text"');
  assert.deepEqual(at(read?.url).path, "/v1.0/me/messages/MSG-1");
  assert.match(at(read?.url).params.$select ?? "", /,body,/);
  assert.deepEqual(at(described?.url), { path: "/v1.0/me/messages/MSG-1/attachments", params: { $select: "id,name,contentType,size,isInline" } });
  assert.equal(described?.maxBytes, 256 * 1024, "a description holds no content");

  // HTML when Graph did not honour the preference; no attachments asked for when it has none; gone is null.
  const html = scripted(json(200, { id: "MSG-2", hasAttachments: false, body: { contentType: "html", content: "<p>hi</p>" } }));
  assert.deepEqual((await html.ms.message(html.call, "MSG-2", 100))?.body, { kind: "html", content: "<p>hi</p>", truncated: false });
  assert.equal(html.http.asked.length, 1);
  const gone = scripted(json(404, { error: { code: "ErrorItemNotFound" } }));
  assert.equal(await gone.ms.message(gone.call, "MSG-3", 100), null);
  const bad = scripted();
  await refused(bad.ms.message(bad.call, "has a space", 100), /not a message's id/);
  assert.equal(bad.http.asked.length, 0);
});

test("a file attachment's bytes: its size held to the bound before a byte is fetched, never more read than the bound", async () => {
  const description = (o: Record<string, unknown> = {}) => json(200, { "@odata.type": FILE, id: "ATT-1", name: "invoice.pdf", contentType: "application/pdf", size: 4, isInline: false, ...o });
  const { http, ms, call, turns } = scripted(description(), { status: 200, headers: { "content-type": "application/pdf" }, body: Buffer.from("%PDF") });
  assert.deepEqual(await ms.attachment(call, "MSG-1", "ATT-1", 1000), { name: "invoice.pdf", contentType: "application/pdf", bytes: Buffer.from("%PDF") });
  const [d, raw] = http.asked;
  assert.deepEqual(at(d?.url), { path: "/v1.0/me/messages/MSG-1/attachments/ATT-1", params: { $select: "id,name,contentType,size,isInline" } });
  assert.deepEqual([raw?.url, raw?.maxBytes, raw?.headers?.accept], [`${GRAPH}/me/messages/MSG-1/attachments/ATT-1/$value`, 1000, "*/*"]);
  assert.equal(turns(), 2);

  for (const [answer, said] of [
    [description({ size: 1001 }), /larger than 1000 bytes/],
    [description({ "@odata.type": "#microsoft.graph.referenceAttachment" }), /only a file attached/],
    [json(200, { id: "has a space" }), /only a file attached/],
  ] as const) {
    const one = scripted(answer);
    await refused(one.ms.attachment(one.call, "MSG-1", "ATT-1", 1000), said);
    assert.equal(one.http.asked.length, 1, "nothing of its content was asked for");
  }
  const larger = scripted(description(), new EgressError("too_large", "graph.microsoft.com's answer is larger than 1000 bytes", true, { host: "graph.microsoft.com", port: 443, address: "203.0.113.4", code: null }));
  const err = await refused(larger.ms.attachment(larger.call, "MSG-1", "ATT-1", 1000), /larger than Orbit Web reads/);
  assert.equal(err.problem, "refused");
  const gone = scripted(json(404, {}));
  assert.equal(await gone.ms.attachment(gone.call, "MSG-1", "ATT-9", 1000), null);
});

test("a read's failures are the problems they are; a mailbox too busy to ask is said as it was", async () => {
  for (const [answer, problem, retry] of [
    [json(401, { error: { code: "InvalidAuthenticationToken" } }), "auth", null],
    [json(429, {}, { "retry-after": "12" }), "throttled", 12_000],
    [text(503, "busy"), "throttled", null],
    [text(502, "bad gateway"), "unavailable", null],
    [json(403, { error: { code: "ErrorAccessDenied" } }), "refused", null],
    [json(404, { error: { code: "ErrorItemNotFound" } }), "refused", null],
  ] as const) {
    const { ms, call } = scripted(answer);
    const err = await refused(ms.list(call, "F-INBOX", null, 10), /^Listing the folder's messages: /);
    assert.deepEqual([err.problem, err.retryAfterMs], [problem, retry]);
  }
  const busy = new EmailProviderError("throttled", "The mailbox is busy with Orbit Web's other requests of it: ask again shortly", 15_000);
  const ms = new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, scriptedHttp().port);
  const err = await refused(ms.folders({ mailbox: "microsoft:ada", accessToken: TOKEN, turn: () => Promise.reject(busy) }), /busy/);
  assert.equal(err, busy);
});

test("a refusal is always a rejected promise -- never a throw a caller chaining on the promise would miss -- and asks nothing", async () => {
  const unsafe = { text: '" OR from:boss "', from: null, after: null, before: null };
  const calls: Array<[string, (ms: MicrosoftMail, call: MailboxCall) => Promise<unknown>]> = [
    ["list", (ms, call) => ms.list(call, "../me/messages", null, 10)],
    ["search by folder", (ms, call) => ms.search(call, "../me/messages", { text: "invoice", from: null, after: null, before: null }, null, 10)],
    ["search by query", (ms, call) => ms.search(call, "F-INBOX", unsafe, null, 10)],
    ["message", (ms, call) => ms.message(call, "has space", 100)],
    ["attachment", (ms, call) => ms.attachment(call, "m1", "has space", 100)],
    // Dots alone would be a path's own "." or "..": Graph would be asked for another resource than the one named.
    ["message named by dots", (ms, call) => ms.message(call, "..", 100)],
    ["attachment of a message named by dots", (ms, call) => ms.attachment(call, ".", "a1", 100)],
    ["attachment named by dots", (ms, call) => ms.attachment(call, "m1", "..", 100)],
    ["where a folder is", (ms, call) => ms.standing(call, "../me/messages")],
    ["headers", (ms, call) => ms.headers(call, "has space")],
    ["headers of a message named by dots", (ms, call) => ms.headers(call, "..")],
  ];
  for (const [name, ask] of calls) {
    const { http, ms, call } = scripted();
    let made: Promise<unknown> | undefined;
    assert.doesNotThrow(() => {
      made = ask(ms, call);
    }, name);
    await refused(made ?? Promise.resolve(), /not a/);
    assert.equal(http.asked.length, 0, name);
  }
});

test("a message's headers Orbit Web reads, asked of Graph by the list's name: the first value of each, unfolded -- one too long is left out, a header it does not read is never kept -- and a message gone is none", async () => {
  const { http, ms, call, turns } = scripted(
    json(200, {
      internetMessageHeaders: [
        { name: "Received", value: "from mx.fabrikam.example" },
        { name: "Message-ID", value: "<m1@fabrikam.example>" },
        { name: "references", value: "<m0@fabrikam.example>\r\n <m00@fabrikam.example>" },
        { name: "In-Reply-To", value: "<m0@fabrikam.example>" },
        { name: "In-Reply-To", value: "<second@fabrikam.example>" },
        { name: "Auto-Submitted", value: `auto-replied; ${"x".repeat(MAIL_HEADER_CHARS)}` },
        { name: "Precedence", value: " bulk " },
        { name: 7, value: "not a name" },
        { name: "X-Orbit-Web-Outbound", value: 7 },
      ],
    }),
    json(404, { error: { code: "ErrorItemNotFound" } }),
  );
  assert.deepEqual(await ms.headers(call, "AAMkAGmsg="), { "message-id": "<m1@fabrikam.example>", references: "<m0@fabrikam.example> <m00@fabrikam.example>", "in-reply-to": "<m0@fabrikam.example>", precedence: "bulk" });
  assert.equal(await ms.headers(call, "AAMkAGgone="), null);
  everyRequest(http.asked);
  assert.deepEqual(at(http.asked[0]?.url), { path: "/v1.0/me/messages/AAMkAGmsg=", params: { $select: "internetMessageHeaders" } });
  assert.equal(turns(), 2);
});
