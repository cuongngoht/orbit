// WHAT ARRIVED IN A GMAIL LABEL, THROUGH THE MAILBOX'S HISTORY (0.8.2), over a scripted way out: the first cursor the
// mailbox's history id when the source is made; each page of the label's history asked in the mailbox's turn, for
// messages added and labels added; a label added that is another label passed over, each id once; a round read from
// where its FIRST page said the mailbox stood, so nothing that happens while it is read is missed; a history id Gmail no
// longer has said as a lost cursor; a cursor Orbit Web did not write refused before anything is asked; and an arrived
// message read once as metadata, never its text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bySecret } from "../../../infra/oauth/oauth.js";
import { json, scriptedHttp, type Scripted } from "../../../testing/scripted-http.js";
import { EmailProviderError, MAIL_HEADERS, type MailboxCall } from "../application/email-provider.port.js";
import { GMAIL, GoogleMail, HISTORY_IDS, historyCursor, historyCursorOf } from "./google.js";

const CLIENT = { clientId: "1234567890-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-Client-Secret" };
const TOKEN = "ya29.access-token";
const LABEL = "Label_42";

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

const added = (id: string) => ({ message: { id, threadId: `t-${id}`, labelIds: [LABEL] } });
const labelled = (id: string, labelIds: string[]) => ({ message: { id, threadId: `t-${id}` }, labelIds });

test("the first cursor is where the mailbox's history stands when the source is made", async () => {
  const { http, g, call, turns } = scripted(json(200, { emailAddress: "lin@gmail.example", messagesTotal: 3, historyId: "98765" }), json(200, { historyId: 4321 }), json(200, { emailAddress: "lin@gmail.example" }));
  assert.equal(await g.syncStart(call, LABEL, "2026-12-04T10:00:00Z"), '{"s":"98765"}');
  assert.equal(http.asked[0]?.url, `${GMAIL}/users/me/profile`);
  assert.equal(http.asked[0]?.headers?.authorization, `Bearer ${TOKEN}`);
  // A history id written as a number is the same history id.
  assert.equal(await g.syncStart(call, LABEL, "2026-12-04T10:00:00Z"), '{"s":"4321"}');
  await refused(g.syncStart(call, LABEL, "2026-12-04T10:00:00Z"), /named no place in the mailbox's history/, "unavailable");
  await refused(g.syncStart(call, "bad.label", "2026-12-04T10:00:00Z"), /not a label's id/);
  assert.equal(http.asked.length, 3);
  assert.equal(turns(), 3);
});

test("a round of the label's history: messages and labels added -- a label added that is another passed over, each id once -- and the next round starts where the round's FIRST page said the mailbox stood", async () => {
  const { http, g, call } = scripted(
    json(200, {
      history: [
        { id: "101", messagesAdded: [added("m-1"), added("m-2")] },
        { id: "102", labelsAdded: [labelled("m-3", ["STARRED"]), labelled("m-4", [LABEL, "UNREAD"])] },
        { id: "103", messagesAdded: [added("m-1"), { message: { id: "bad id" } }, { message: {} }] },
        { id: "104", labelsRemoved: [labelled("m-5", [LABEL])], messagesDeleted: [added("m-6")] },
      ],
      nextPageToken: "page-2",
      historyId: "200",
    }),
    json(200, { history: [{ id: "150", messagesAdded: [added("m-7")] }], historyId: "260" }),
    json(200, { historyId: "260" }),
  );
  const page1 = await g.changes(call, LABEL, '{"s":"100"}', 100);
  assert.deepEqual(page1, { lost: false, arrived: ["m-1", "m-2", "m-4"], cursor: historyCursor({ s: "100", n: "200", p: "page-2" }), more: true });
  const u1 = new URL(http.asked[0]?.url ?? "");
  assert.equal(u1.origin + u1.pathname, `${GMAIL}/users/me/history`);
  assert.deepEqual([...u1.searchParams], [
    ["startHistoryId", "100"],
    ["labelId", LABEL],
    ["maxResults", "25"],
    ["historyTypes", "messageAdded"],
    ["historyTypes", "labelAdded"],
  ]);
  // The round's second page is asked from where the round started, by its page token; its own later history id is not
  // where the next round starts -- the first page's is.
  const page2 = await g.changes(call, LABEL, page1.lost ? "" : page1.cursor, 10);
  assert.deepEqual(page2, { lost: false, arrived: ["m-7"], cursor: '{"s":"200"}', more: false });
  const u2 = new URL(http.asked[1]?.url ?? "");
  assert.equal(u2.searchParams.get("startHistoryId"), "100");
  assert.equal(u2.searchParams.get("pageToken"), "page-2");
  assert.equal(u2.searchParams.get("maxResults"), "10");
  // A round with nothing in it moves on to where the mailbox stands.
  assert.deepEqual(await g.changes(call, LABEL, '{"s":"200"}', 25), { lost: false, arrived: [], cursor: '{"s":"260"}', more: false });
});

test("a page is read for so many ids; a history id Gmail no longer has is a lost cursor, and nothing else is", async () => {
  const many = Array.from({ length: HISTORY_IDS + 3 }, (_v, i) => added(`m-${i}`));
  const { g, call } = scripted(json(200, { history: [{ id: "101", messagesAdded: many }], historyId: "102" }));
  const page = await g.changes(call, LABEL, '{"s":"100"}', 25);
  assert.ok(!page.lost);
  assert.equal(page.arrived.length, HISTORY_IDS);
  const lost = scripted(json(404, { error: { code: 404, message: "Requested entity was not found.", errors: [{ reason: "notFound" }] } }));
  assert.deepEqual(await lost.g.changes(lost.call, LABEL, '{"s":"100"}', 25), { lost: true });
  const not: Array<[Scripted, RegExp, string]> = [
    [json(400, { error: { errors: [{ reason: "invalidArgument" }] } }), /refused it \(400, invalidArgument\)/, "refused"],
    [json(403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } }), /asks Orbit Web to wait/, "throttled"],
    [json(429, {}), /asks Orbit Web to wait/, "throttled"],
    [json(401, {}), /no longer honours this sign-in/, "auth"],
    [json(503, {}), /failed \(503\)/, "unavailable"],
  ];
  for (const [answer, said, problem] of not) {
    const { g: gg, call: c } = scripted(answer);
    await refused(gg.changes(c, LABEL, '{"s":"100"}', 25), said, problem);
  }
});

test("a cursor Orbit Web did not write is a lost cursor: nothing is asked of it, and the label's sync starts afresh", async () => {
  const bad = ["", "100", "{}", '{"s":100}', '{"s":"0"}', '{"s":"01"}', '{"s":"1","x":"2"}', '{"s":"1","n":"2"}', '{"s":"1","p":"tok"}', '{"s":"1","n":"2","p":"has space"}', '{"s":"1","n":"x","p":"tok"}', `{"s":"1","n":"2","p":"${"t".repeat(5000)}"}`, "[]", '["s"]', "null", "not json"];
  for (const cursor of bad) {
    assert.equal(historyCursorOf(cursor), null, cursor);
    const { http, g, call } = scripted();
    assert.deepEqual(await g.changes(call, LABEL, cursor, 25), { lost: true }, cursor);
    assert.equal(http.asked.length, 0, cursor);
  }
  const { http, g, call } = scripted();
  await refused(g.changes(call, "bad.label", '{"s":"1"}', 25), /not a label's id/);
  assert.equal(http.asked.length, 0);
  assert.deepEqual(historyCursorOf('{"s":"1","n":"2","p":"tok"}'), { s: "1", n: "2", p: "tok" });
  assert.deepEqual(historyCursorOf('{"s":"18446744073709551615"}'), { s: "18446744073709551615", n: null, p: null });
});

test("an arrived message is read once as metadata -- who it is from and to, its subject and date, the headers Orbit Web reads -- never its text; a message gone is none", async () => {
  const { http, g, call } = scripted(
    json(200, {
      id: "m-1",
      threadId: "t-1",
      labelIds: [LABEL, "SPAM"],
      snippet: "never read",
      internalDate: "1796378460000",
      payload: {
        headers: [
          { name: "From", value: '"Lin Customer" <lin@customer.example>' },
          { name: "To", value: "Ada <ada@contoso.example>, not-an-address" },
          { name: "Cc", value: "cc@customer.example" },
          { name: "Reply-To", value: "replies@customer.example" },
          { name: "Subject", value: "=?UTF-8?B?SGVsbG8g8J+Ri+KAiw==?=" },
          { name: "Message-ID", value: "<m1@customer.example>" },
          { name: "Precedence", value: "bulk" },
          { name: "References", value: "<a@x.example>\r\n <b@x.example>" },
        ],
      },
    }),
    json(404, { error: { code: 404 } }),
  );
  const a = await g.arrival(call, "m-1");
  const u = new URL(http.asked[0]?.url ?? "");
  assert.equal(u.origin + u.pathname, `${GMAIL}/users/me/messages/m-1`);
  assert.equal(u.searchParams.get("format"), "metadata");
  const asked = u.searchParams.getAll("metadataHeaders");
  for (const h of ["From", "To", "Cc", "Reply-To", "Subject", "Date", ...Object.values(MAIL_HEADERS)]) assert.ok(asked.includes(h), h);
  assert.equal(new Set(asked).size, asked.length);
  assert.deepEqual(a, {
    id: "m-1",
    folderIds: [LABEL, "SPAM"],
    setAside: true,
    from: { name: "Lin Customer", address: "lin@customer.example" },
    to: [{ name: "Ada", address: "ada@contoso.example" }],
    cc: [{ name: null, address: "cc@customer.example" }],
    replyTo: [{ name: null, address: "replies@customer.example" }],
    subject: "Hello 👋\u200b",
    receivedAt: "2026-12-04T10:01:00.000Z",
    hasAttachments: null,
    internetMessageId: "<m1@customer.example>",
    threadId: "t-1",
    headers: { "message-id": "<m1@customer.example>", precedence: "bulk", references: "<a@x.example> <b@x.example>" },
  });
  assert.equal(await g.arrival(call, "m-gone"), null);
  const before = http.asked.length;
  await refused(g.arrival(call, "bad id"), /not a message's id/);
  assert.equal(http.asked.length, before);
});
