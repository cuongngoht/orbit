// WHAT IS LET OF A TEAMS ACCOUNT, AND WHAT IS PROPOSED TO SEND WITH IT (0.9.0, F9): conversations by Microsoft's own ids and
// nothing else; proposing only where there is a chat to propose to; a text a person could have typed; and a person's word on
// a message nobody knows the fate of.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { checkEditTeamsOutbound, checkReconcileTeamsOutbound, conversationAccessOf, TEAMS_LIMITS, TEAMS_OUTBOUND_CANCELLABLE, TEAMS_OUTBOUND_ENDED, TEAMS_OUTBOUND_STATES, teamsConversationKind, teamsTextOf, teamsTextProblem, type UpdateConversationAccess } from "./teams.js";

const TENANT = "7c1d0f7e-0000-4000-8000-00000000000a";
const TEAM = "7c1d0f7e-0000-4000-8000-00000000000b";
const CHAT = `teams:chat:${TENANT}:19:sales@thread.v2`;
const CHANNEL = `teams:channel:${TENANT}:${TEAM}:19:general@thread.tacv2`;

function changes(list: unknown): { value: UpdateConversationAccess[]; errors: string[] } {
  const errors: string[] = [];
  return { value: conversationAccessOf(list, errors), errors };
}

describe("a conversation", () => {
  test("is a chat of an account or a channel of a team, by Microsoft's own ids", () => {
    assert.equal(teamsConversationKind(CHAT), "chat");
    assert.equal(teamsConversationKind(`teams:chat:${TENANT}:48:notes`), "chat");
    assert.equal(teamsConversationKind(CHANNEL), "channel");
    const none = [`teams:chats:${TENANT}:${TEAM}`, `teams:thread:${TENANT}:${TEAM}:19:general@thread.tacv2:1616964509832`, `teams:chat:${TENANT}:../messages`, `teams:chat:${TENANT}:`, `teams:chat:19:sales@thread.v2`, `${CHAT}?x=1`, `${CHAT}\n`, "", 12, null, undefined];
    for (const key of none) assert.equal(teamsConversationKind(key), null, String(key));
  });
});

describe("what is let of one account", () => {
  const connectionId = randomUUID();

  test("the conversations chosen, for a while or until it is taken back, and proposing only when it is said", () => {
    assert.deepEqual(changes([{ connectionId, enabled: true, conversations: [CHAT, CHANNEL] }]), { value: [{ connectionId, enabled: true, conversations: [CHAT, CHANNEL], propose: false, expiresInDays: null }], errors: [] });
    assert.deepEqual(changes([{ connectionId, enabled: true, conversations: [CHAT], propose: true, expiresInDays: 30 }]).value[0], { connectionId, enabled: true, conversations: [CHAT], propose: true, expiresInDays: 30 });
    assert.equal(changes([{ connectionId, enabled: true, conversations: [CHAT], expiresInDays: "keep" }]).value[0]?.expiresInDays, "keep");
    assert.deepEqual(changes([{ connectionId, enabled: false }]), { value: [{ connectionId, enabled: false, conversations: [], propose: false, expiresInDays: null }], errors: [] });
  });

  test("anything else is refused, and says what is wrong", () => {
    const wrong: [unknown, RegExp][] = [
      [{ connectionId: "ann", enabled: true, conversations: [CHAT] }, /connectionId must be/],
      [{ connectionId, conversations: [CHAT] }, /enabled must be true or false/],
      [{ connectionId, enabled: true }, /must name 1 to 50 of the account's conversations/],
      [{ connectionId, enabled: true, conversations: [] }, /must name 1 to 50/],
      [{ connectionId, enabled: true, conversations: ["19:sales@thread.v2"] }, /by their keys/],
      [{ connectionId, enabled: true, conversations: [CHAT, CHAT] }, /names one twice/],
      [{ connectionId, enabled: true, conversations: Array.from({ length: TEAMS_LIMITS.grantConversations + 1 }, (_, i) => `teams:chat:${TENANT}:19:c${i}@thread.v2`) }, /must name 1 to 50/],
      [{ connectionId, enabled: true, conversations: [CHANNEL], propose: true }, /proposed to chats only/],
      [{ connectionId, enabled: true, conversations: [CHAT], propose: "yes" }, /propose must be true or false/],
      [{ connectionId, enabled: true, conversations: [CHAT], expiresInDays: 0 }, /expiresInDays must be 1-365/],
      [{ connectionId, enabled: true, conversations: [CHAT], expiresInDays: 366 }, /expiresInDays must be 1-365/],
      [{ connectionId, enabled: false, conversations: [CHAT] }, /is turned off/],
      [{ connectionId, enabled: false, propose: true }, /is turned off/],
      [{ connectionId, enabled: true, conversations: [CHAT], recipients: ["x"] }, /recipients is not a field/],
      ["everything", /must be an object/],
    ];
    for (const [change, why] of wrong) assert.match(changes([change]).errors.join("; "), why, JSON.stringify(change));
    assert.match(changes([]).errors.join(), /must name 1 to 10 Teams accounts/);
    assert.match(changes("all").errors.join(), /must name 1 to 10 Teams accounts/);
    const once = { connectionId, enabled: true, conversations: [CHAT] };
    assert.deepEqual(changes([once, once]).errors, [`conversations names the account ${connectionId} twice`]);
  });
});

describe("a message somebody proposes", () => {
  test("is text a person could have typed, its line ends as one character", () => {
    assert.equal(teamsTextOf("Hello\r\nLan\rthanks \n\n"), "Hello\nLan\nthanks");
    assert.equal(teamsTextProblem("Chào Lan,\n\tgiá mới ở trang 2. 👍"), null);
    assert.equal(teamsTextProblem("x".repeat(TEAMS_LIMITS.textChars)), null);
    assert.match(String(teamsTextProblem(" \n ")), /empty/);
    assert.match(String(teamsTextProblem("x".repeat(TEAMS_LIMITS.textChars + 1))), /longer than 4000/);
    assert.match(String(teamsTextProblem("a\u0000b")), /nobody can read/);
    assert.match(String(teamsTextProblem("a\u001b[31mb")), /nobody can read/);
  });

  test("may be put in the owner's own words, and in nothing else", () => {
    assert.deepEqual(checkEditTeamsOutbound({ text: "Yes, page 2.\r\n" }), { ok: true, value: { text: "Yes, page 2." } });
    for (const body of [{}, { text: "" }, { text: 1 }, { text: "x", conversation: CHAT }, null, "x"]) assert.equal(checkEditTeamsOutbound(body).ok, false, JSON.stringify(body));
  });

  test("whose fate nobody knows is settled by a person's word", () => {
    for (const outcome of ["sent", "not_sent", "resend"]) assert.deepEqual(checkReconcileTeamsOutbound({ outcome }), { ok: true, value: { outcome } });
    for (const body of [{}, { outcome: "again" }, { outcome: "sent", text: "x" }, null]) assert.equal(checkReconcileTeamsOutbound(body).ok, false, JSON.stringify(body));
  });

  test("ends, is called off or is settled: every state is in one place", () => {
    const open = TEAMS_OUTBOUND_STATES.filter((s) => !TEAMS_OUTBOUND_ENDED.includes(s));
    assert.deepEqual(open, ["awaiting_approval", "ready", "sending", "unknown"]);
    assert.ok(TEAMS_OUTBOUND_CANCELLABLE.every((s) => open.includes(s)));
  });
});
