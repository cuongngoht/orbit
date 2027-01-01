// A mail, and what was written in a Teams conversation, as something found.
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectPayload } from "../../automation/domain/projection.js";
import type { EventTaken } from "./event-findings.js";
import { ofMail, ofTurn } from "./message-findings.js";

const source = { id: "s1", name: "Customers" };
const event = (fields: unknown, over: Partial<EventTaken> = {}): EventTaken => ({ id: "e1", eventType: "MailReceived", receivedAt: "2027-01-04T02:00:00Z", projection: projectPayload(fields), causalDepth: 0, correlationId: null, ...over });

const MAIL = {
  message: { id: "AAMk1", internetMessageId: "<ABC.1@Mail.Example>", threadId: "t1" }, mailbox: "support@acme.example", folder: { id: "f1", name: "Inbox" }, from: { address: "hoa@client.example", name: "Hòa Lê", domain: "client.example" },
  to: [{ address: "support@acme.example", name: null }], cc: [], replyTo: [], subject: "Our parcel is late", receivedAt: "2027-01-04T01:59:00Z", hasAttachments: false, isReply: false, answersOwnMail: false,
};

test("a mail says who wrote, where and when, and by what to read it -- and is one thing wherever it arrived", () => {
  const f = ofMail(event(MAIL), source);
  assert.deepEqual([f.subject, f.round, f.what, f.workType, f.title, f.reference, f.entry, f.source, f.url], ["mail:<abc.1@mail.example>", "1", "email.mail_received", "mail", "Our parcel is late", "Customers", "e1", "event_source:s1", null]);
  assert.deepEqual(f.facts, {
    sender: "hoa@client.example", senderName: "Hòa Lê", senderDomain: "client.example", mailbox: "support@acme.example", folder: "Inbox", message: "AAMk1", receivedAt: "2027-01-04T01:59:00Z", hasAttachments: false, isReply: false, answersOwnMail: false, to: ["support@acme.example"],
  });
  assert.equal(ofMail(event({ ...MAIL, mailbox: "sales@acme.example", message: { ...MAIL.message, id: "other" } }, { id: "e2" }), { id: "s2", name: "Sales" }).subject, f.subject);
});
test("a mail without an id of its own is the one of its mailbox; one that says nothing of itself is still one", () => {
  assert.equal(ofMail(event({ ...MAIL, message: { id: "AAMk1", internetMessageId: null, threadId: null }, subject: "" }), source).subject, "mail:s1:aamk1");
  const bare = ofMail(event(null, { projection: null }), source);
  assert.deepEqual([bare.subject, bare.title, bare.facts], ["mail:s1:e1", "(no subject)", {}]);
});
test("what others wrote in one go is one thing, and never a word of it is kept", () => {
  const said = {
    conversation: { key: "19:abc@thread.v2", kind: "group", type: "chat", name: "Release planning" }, thread: null, account: "an@acme.example", from: { id: "u7", name: "Minh Trần" }, people: ["Minh Trần", "Vy"], messages: 3, more: false, namesYou: true, answered: false,
    firstAt: "2027-01-04T01:58:00Z", lastAt: "2027-01-04T01:59:00Z", message: "1767", url: "https://teams.microsoft.com/l/chat/19%3Aabc%40thread.v2/0",
  };
  const f = ofTurn(event(said, { eventType: "TeamsMessageReceived", correlationId: "c9" }), source);
  assert.deepEqual([f.subject, f.what, f.workType, f.title, f.reference, f.correlationId, f.url], ["teams:message:19:abc@thread.v2:1767", "teams.message_received", "message", "Minh Trần wrote 3 messages in Release planning", "Customers", "c9", said.url]);
  assert.deepEqual([f.facts.sender, f.facts.senderId, f.facts.conversation, f.facts.conversationKey, f.facts.people, f.facts.namesYou, "thread" in f.facts], ["Minh Trần", "u7", "Release planning", "19:abc@thread.v2", ["Minh Trần", "Vy"], true, false]);
  assert.equal(ofTurn(event({ ...said, from: { id: "u7", name: null }, messages: 1 }), source).title, "Somebody wrote in Release planning");
});
