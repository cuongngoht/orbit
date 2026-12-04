// A MAIL THAT ARRIVED, AS AN EVENT: its ids, what it says of the mail (never its text), and the loop guards that keep
// mail from starting work -- the mailbox's own and Orbit Web's, a machine's, and mail too deep in automation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTOMATION_LIMITS } from "@orbit-web/contracts";
import { ANSWERED_IDS, answeredIdsOf, arrivedMailOf, bodyKeyOf, externalIdOf, isAutomatic, outboundIdOf, type ArrivalContext } from "./arrived-mail.js";
import type { MailArrival } from "./email-provider.port.js";

const OUTBOUND = "0b7f2a51-3c3e-4f8e-9a40-6d2f1c9e7b10";

const arrival = (over: Partial<MailArrival> = {}): MailArrival => ({
  id: "AAMkAD-msg-1",
  folderIds: ["inbox-1"],
  setAside: false,
  from: { name: "Lin Customer", address: "lin@Customer.example" },
  to: [{ name: "Ops", address: "ops@contoso.example" }],
  cc: [],
  replyTo: [],
  subject: "Order 42 is late",
  receivedAt: "2026-12-04T10:00:00.000Z",
  hasAttachments: false,
  internetMessageId: "<m1@customer.example>",
  threadId: "thread-1",
  headers: { "message-id": "<m1@customer.example>" },
  ...over,
});

const ctx = (over: Partial<ArrivalContext> = {}): ArrivalContext => ({
  connectionId: "c0ffee00-0000-4000-8000-000000000001",
  mailbox: "ops@contoso.example",
  folder: { id: "inbox-1", name: "Inbox" },
  ownOutbound: false,
  answeredDepth: null,
  ...over,
});

test("the event's id is the provider's id for the message -- a digest of one no event id can be -- and its Message-ID names it too, whatever its case", () => {
  assert.equal(externalIdOf("AAMkAD-msg-1"), "AAMkAD-msg-1");
  for (const id of ["x".repeat(201), "has space", "tab\there", "nön-ascii"]) {
    const e = externalIdOf(id);
    assert.match(e, /^sha256:[0-9a-f]{64}$/, id);
    assert.equal(externalIdOf(id), e, "the same id is the same event");
  }
  assert.notEqual(externalIdOf("x".repeat(201)), externalIdOf("x".repeat(202)));
  assert.equal(bodyKeyOf(null), null);
  assert.match(bodyKeyOf("<A@B.example>") ?? "", /^[0-9a-f]{64}$/);
  assert.equal(bodyKeyOf("<A@B.example>"), bodyKeyOf("<a@b.example>"));
  assert.notEqual(bodyKeyOf("<a@b.example>"), bodyKeyOf("<a@c.example>"));
});

test("Orbit Web's own outbound is named by its id alone, and the mails a mail answers by their Message-IDs, the last answered first", () => {
  assert.equal(outboundIdOf({ "x-orbit-web-outbound": ` ${OUTBOUND.toUpperCase()} ` }), OUTBOUND);
  for (const v of ["", "not-an-id", `${OUTBOUND} extra`, "../etc"]) assert.equal(outboundIdOf({ "x-orbit-web-outbound": v }), null, v);
  assert.equal(outboundIdOf({}), null);
  assert.deepEqual(answeredIdsOf({ "in-reply-to": "<c@x.example>", references: "<a@x.example> <b@x.example>\t<c@x.example> junk <not an id>" }), ["<c@x.example>", "<b@x.example>", "<a@x.example>"]);
  assert.deepEqual(answeredIdsOf({}), []);
  const many = Array.from({ length: ANSWERED_IDS + 5 }, (_v, i) => `<r${i}@x.example>`).join(" ");
  const ids = answeredIdsOf({ references: many });
  assert.equal(ids.length, ANSWERED_IDS);
  assert.equal(ids[0], `<r${ANSWERED_IDS + 4}@x.example>`, "the latest of a thread first");
});

test("a machine's mail is known by Auto-Submitted other than no, or by a bulk, junk or automatic-reply Precedence", () => {
  const automatic = ["auto-replied", "Auto-Generated", "auto-generated; owner-email=a@b.example", "auto-notified", "something-else"];
  for (const v of automatic) assert.equal(isAutomatic({ "auto-submitted": v }), true, v);
  for (const v of ["no", "No", " no ", "no; reason=person", ""]) assert.equal(isAutomatic({ "auto-submitted": v }), false, JSON.stringify(v));
  for (const v of ["bulk", "JUNK", " auto_reply "]) assert.equal(isAutomatic({ precedence: v }), true, v);
  for (const v of ["list", "first-class", "normal", ""]) assert.equal(isAutomatic({ precedence: v }), false, v);
  assert.equal(isAutomatic({}), false);
});

test("what the event says of a mail is what it is -- ids, addresses, its subject made one plain line, when, flags -- and never its text", () => {
  const many = Array.from({ length: 30 }, (_v, i) => ({ name: null, address: `p${i}@x.example` }));
  const m = arrivedMailOf(
    arrival({
      from: { name: "Lin \u202eremotsuC\u202c\nCustomer", address: "lin@Customer.EXAMPLE" },
      to: many,
      cc: [{ name: "  ", address: "cc@x.example" }],
      subject: "Order\r\n 42\u200b is\tlate \u2066now\u2069",
      hasAttachments: true,
      headers: { "message-id": "<m1@customer.example>", "in-reply-to": "<o@contoso.example>" },
    }),
    ctx({ folder: { id: "inbox-1", name: "Customers\u202e" } }),
  );
  assert.ok(m !== null);
  assert.equal(m.connectionId, ctx().connectionId);
  assert.equal(m.folderId, "inbox-1");
  assert.equal(m.externalEventId, "AAMkAD-msg-1");
  assert.equal(m.bodyKey, bodyKeyOf("<m1@customer.example>"));
  assert.equal(m.receivedAt, "2026-12-04T10:00:00.000Z");
  assert.equal(m.causalDepth, 0);
  assert.equal(m.ignored, null);
  const f = m.fields as Record<string, unknown>;
  assert.deepEqual(Object.keys(f), ["message", "mailbox", "folder", "from", "to", "cc", "replyTo", "subject", "receivedAt", "hasAttachments", "isReply", "answersOwnMail"]);
  assert.deepEqual(f.message, { id: "AAMkAD-msg-1", internetMessageId: "<m1@customer.example>", threadId: "thread-1" });
  assert.equal(f.mailbox, "ops@contoso.example");
  assert.deepEqual(f.folder, { id: "inbox-1", name: "Customers" });
  assert.deepEqual(f.from, { address: "lin@Customer.EXAMPLE", name: "Lin remotsuC Customer", domain: "customer.example" });
  assert.equal((f.to as unknown[]).length, 20, "a list of addresses is cut short");
  assert.deepEqual(f.cc, [{ address: "cc@x.example", name: null }]);
  assert.equal(f.subject, "Order 42 is late now");
  assert.equal(f.hasAttachments, true);
  assert.equal(f.isReply, true);
  assert.equal(f.answersOwnMail, false);
  assert.ok(!JSON.stringify(f).includes("preview") && !JSON.stringify(f).includes("body"));
  // A mail that says no time it was received is taken by no source.
  assert.equal(arrivedMailOf(arrival({ receivedAt: null }), ctx()), null);
  assert.deepEqual((arrivedMailOf(arrival({ from: null, internetMessageId: null }), ctx()) as { fields: Record<string, unknown>; bodyKey: string | null }).fields.from, null);
});

test("the loop guards: the mailbox's own mail and Orbit Web's, then a machine's, then mail too deep in automation -- each kept ignored, in that order", () => {
  const reason = (a: Partial<MailArrival>, c: Partial<ArrivalContext> = {}) => arrivedMailOf(arrival(a), ctx(c))?.ignored;
  // The mailbox wrote it (whatever case its address is in), or it is one of Orbit Web's own -- which also says it is
  // automated: own mail is told first.
  assert.equal(reason({ from: { name: null, address: "OPS@contoso.example" } }), "own_mail");
  assert.equal(reason({ headers: { "x-orbit-web-outbound": OUTBOUND, "auto-submitted": "auto-generated" } }, { ownOutbound: true }), "own_mail");
  // Another's X-Orbit-Web-Outbound -- another account's, another installation's, or a sender's word -- is an automation's.
  assert.equal(reason({ headers: { "x-orbit-web-outbound": OUTBOUND } }), "auto_reply");
  assert.equal(reason({ headers: { "x-orbit-web-outbound": "whatever" } }), "auto_reply");
  assert.equal(reason({ headers: { "auto-submitted": "auto-replied" } }), "auto_reply");
  assert.equal(reason({ headers: { precedence: "bulk" } }, { answeredDepth: 50 }), "auto_reply");
  // Its depth is one more than the deepest of Orbit Web's mails it answers; past the deepest a chain may go, too deep.
  const max = AUTOMATION_LIMITS.maxCausalDepth;
  const deep = arrivedMailOf(arrival(), ctx({ answeredDepth: max - 1 }));
  assert.equal(deep?.causalDepth, max);
  assert.equal(deep?.ignored, null);
  assert.equal((deep?.fields as Record<string, unknown>).answersOwnMail, true);
  const tooDeep = arrivedMailOf(arrival(), ctx({ answeredDepth: max }));
  assert.equal(tooDeep?.causalDepth, max + 1);
  assert.equal(tooDeep?.ignored, "too_deep");
  assert.equal(arrivedMailOf(arrival(), ctx({ answeredDepth: 1000 }))?.causalDepth, 100, "the column takes no more");
  assert.equal(reason({}, { answeredDepth: 0 }), null);
});
