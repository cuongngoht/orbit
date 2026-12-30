import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamsApi, TeamsChat, TeamsMessage, TeamsPerson } from "../../../infra/microsoft/teams.api.js";
import { talkOf, TeamsConversations } from "./teams.conversations.js";

const ME = "me";
const MINE = new Set([ME, "me-elsewhere"]);
const at = (minute: number): string => new Date(Date.parse("2026-11-20T09:00:00Z") + minute * 60_000).toISOString();
const wrote = (minute: number, by: string | null, o: Partial<TeamsMessage> = {}): TeamsMessage => ({ id: `${minute}`, at: at(minute), by: by === null ? null : { id: by, name: by === ME ? "Ann" : by }, subject: null, text: `text ${minute}`, mentions: [], deleted: false, attachments: 0, ...o });
const room = (o: Partial<TeamsChat> = {}): TeamsChat => ({ id: "19:x", type: "oneOnOne", topic: null, viewpoint: { hidden: false, readAt: at(0) }, last: null, ...o });

// Teams with one chat in it, and what it was asked.
function teams(o: { chat?: TeamsChat; messages?: TeamsMessage[]; more?: boolean; people?: TeamsPerson[]; pages?: TeamsMessage[][] }): { of: TeamsConversations; asked: string[] } {
  const asked: string[] = [];
  const said = <T>(what: string, v: T): Promise<T> => (asked.push(what), Promise.resolve(v));
  const api = {
    chat: () => said("chat", o.chat ?? room()),
    chatMessages: () => said("messages", { values: o.messages ?? [], next: o.more === true ? "x" : null }),
    chatMembers: () => said("members", o.people ?? []),
    post: () => said("post", (o.messages ?? [])[0]),
    replies: (...a: unknown[]) => {
      const page = Number(a[4] ?? 0);
      return said("replies", { values: o.pages?.[page] ?? [], next: page + 1 < (o.pages?.length ?? 0) ? String(page + 1) : null });
    },
  } as unknown as TeamsApi;
  return { of: new TeamsConversations(api), asked };
}
const none = (): Promise<null> => Promise.resolve(null);

test("a chat of two is called by the other one, without asking who is in it", async () => {
  const t = teams({ messages: [wrote(2, ME), wrote(1, "Lan")] });
  const c = await t.of.chat("h", "19:x", MINE, none, {});
  assert.deepEqual([c.title, c.messages.map((m) => m.id), t.asked], ["Lan", ["1", "2"], ["chat", "messages"]]);
  // Nobody but the person wrote there: now it is asked.
  const quiet = teams({ messages: [wrote(1, ME)], people: [{ id: ME, name: "Ann" }, { id: "b", name: "Binh" }] });
  assert.deepEqual([(await quiet.of.chat("h", "19:x", MINE, none, {})).title, quiet.asked.at(-1)], ["Binh", "members"]);
});

test("a group is called as it was named, or by the first of its people, and never by the person's own names", async () => {
  assert.equal((await teams({ chat: room({ type: "group", topic: "Release" }) }).of.chat("h", "19:x", MINE, none, {})).title, "Release");
  const people = ["A", "B", "C", "D", "E"].map((name) => ({ id: name, name }));
  assert.equal((await teams({ chat: room({ type: "group" }), people: [{ id: "me-elsewhere", name: "Ann" }, ...people] }).of.chat("h", "19:x", MINE, none, {})).title, "A, B, C +2");
  assert.equal((await teams({ chat: room({ type: "group" }), people: [{ id: "x", name: null }] }).of.chat("h", "19:x", MINE, none, {})).title, null);
});

test("how the person has it comes from the chat, and from the list of chats when the chat does not say", async () => {
  let asked = 0;
  const listed = (): Promise<TeamsChat["viewpoint"]> => ((asked += 1), Promise.resolve({ hidden: true, readAt: at(5) }));
  const c = await teams({ messages: [wrote(1, "Lan")] }).of.chat("h", "19:x", MINE, listed, {});
  assert.deepEqual([c.readAt, c.hidden, asked], [at(0), false, 0]);
  const unsaid = await teams({ chat: room({ viewpoint: null }), messages: [wrote(1, "Lan")] }).of.chat("h", "19:x", MINE, listed, {});
  assert.deepEqual([unsaid.readAt, unsaid.hidden, asked], [at(5), true, 1]);
});

test("a thread is read with all its replies, the first first, up to an end", async () => {
  const c = await teams({ messages: [wrote(0, "Lan", { subject: "Ticket" })], pages: [[wrote(3, "B"), wrote(2, "A")], [wrote(1, "Lan")]] }).of.read("h", { chat: null, channel: { tenant: "t", teamId: "t", channelId: "c" }, root: "0" }, MINE, {});
  assert.deepEqual([c.type, c.title, c.messages.map((m) => m.id), c.more], ["channel", "Ticket", ["0", "1", "2", "3"], false]);
  const long = teams({ messages: [wrote(0, "Lan")], pages: Array.from({ length: 20 }, (_, i) => [wrote(i + 1, "A")]) });
  const read = await long.of.thread("h", { tenant: "t", teamId: "t", channelId: "c" }, "0", {});
  assert.deepEqual([read.messages.length, read.more, long.asked.filter((a) => a === "replies").length], [9, true, 8]);
});

test("what waits is worked out from people's words: not an app's, not Teams' own, not what was deleted", () => {
  const messages = [wrote(1, "Lan", { mentions: ["me-elsewhere"] }), wrote(2, null), wrote(3, "Lan", { deleted: true }), wrote(4, "me-elsewhere"), wrote(5, "Binh", { mentions: ["somebody"] })];
  const t = talkOf({ type: "group", title: null, messages, more: false, readAt: null, hidden: false }, MINE);
  assert.deepEqual(t.said.map((s) => [s.id, s.by, s.mine, s.mention]), [["1", "Lan", false, true], ["4", "me-elsewhere", true, false], ["5", "Binh", false, false]]);
  assert.deepEqual([t.named, talkOf({ type: "channel", title: null, messages, more: false, readAt: null, hidden: false }, MINE).named], [false, true]);
});
