// One turn of a conversation: what of what was written is somebody else's and new, and what an event says of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamsConversation } from "@orbit-web/contracts";
import { eventOf, turnIn, type Turn, type Written } from "./turns.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const TEAM = "22222222-2222-4222-8222-222222222222";
const LAN = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Lan" };
const BINH = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Binh" };
const NOBODY = { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: null };
const at = (s: number): string => new Date(Date.parse("2027-01-05T08:00:00Z") + s * 1000).toISOString();
const said = (s: number, by: Written["by"] = LAN, more: Partial<Written> = {}): Written => ({ id: String(Date.parse(at(s))), at: at(s), by, mine: false, namesThem: false, ...more });
const mine = (s: number): Written => said(s, { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", name: "Ann" }, { mine: true });

const CHAT: TeamsConversation = { key: `teams:chat:${TENANT}:19:release@thread.v2`, type: "group", name: "Release 4" };
const CHANNEL: TeamsConversation = { key: `teams:channel:${TENANT}:${TEAM}:19:support@thread.tacv2`, type: "channel", name: "Platform › Support" };

test("a turn is what others wrote since it was last heard, whoever of them", () => {
  assert.equal(turnIn([], at(0)), null);
  assert.equal(turnIn([said(0), said(5)], at(5)), null, "heard already, to the moment");
  const t = turnIn([said(0), said(10), said(11, BINH)], at(5)) as Turn;
  assert.deepEqual([t.messages.map((m) => m.by.name), t.answered], [["Lan", "Binh"], false]);
});

test("what its person wrote is no turn, and says whether they answered already", () => {
  assert.equal(turnIn([mine(10), mine(20)], at(0)), null);
  const between = turnIn([said(10), mine(20), said(30)], at(0)) as Turn;
  assert.deepEqual([between.messages.length, between.answered], [2, false], "somebody wrote after them");
  assert.equal(turnIn([said(10), said(15), mine(20)], at(0))?.answered, true);
  assert.equal(turnIn([mine(1), said(10)], at(5))?.answered, false, "what they wrote before is no answer");
});

test("an event says who, where, when and how much, and never what", () => {
  const turn = turnIn([said(10), said(20, BINH, { namesThem: true }), said(21, NOBODY), said(30)], at(0)) as Turn;
  const e = eventOf({ conversation: CHAT, account: "ann@contoso.example", ref: { chat: "19:release@thread.v2", tenant: TENANT } }, turn, false);
  assert.deepEqual(e, {
    externalEventId: String(Date.parse(at(30))),
    at: at(30),
    fields: {
      conversation: { key: CHAT.key, kind: "chat", type: "group", name: "Release 4" },
      thread: null,
      account: "ann@contoso.example",
      from: LAN,
      people: ["Lan", "Binh"],
      messages: 4,
      more: false,
      namesYou: true,
      answered: false,
      firstAt: at(10),
      lastAt: at(30),
      message: String(Date.parse(at(30))),
      url: `https://teams.microsoft.com/l/chat/19%3Arelease%40thread.v2/0?tenantId=${TENANT}`,
    },
  });
});

test("in a channel an event is of one thread, and its id says so", () => {
  const root = String(Date.parse(at(0)));
  const ref = { chat: null, channel: { tenant: TENANT, teamId: TEAM, channelId: "19:support@thread.tacv2" }, root };
  const e = eventOf({ conversation: CHANNEL, account: "ann@contoso.example", ref }, turnIn([said(40, NOBODY)], at(0)) as Turn, true);
  assert.equal(e.externalEventId, `${root}:${Date.parse(at(40))}`);
  assert.deepEqual([e.fields.thread, e.fields.from, e.fields.people, e.fields.more, (e.fields.conversation as { kind: string }).kind], [root, NOBODY, [], true, "channel"]);
});

test("an event names so many people, the last who wrote first", () => {
  const many = Array.from({ length: 30 }, (_, i) => said(i + 1, { id: `${i}`.padStart(8, "0"), name: `P${i}` }));
  const { people } = eventOf({ conversation: CHAT, account: "a@b.example", ref: { chat: "19:release@thread.v2", tenant: TENANT } }, turnIn(many, at(0)) as Turn, true).fields as { people: string[] };
  assert.deepEqual([people.length, people[0], people.at(-1)], [20, "P29", "P10"]);
});
