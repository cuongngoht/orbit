import assert from "node:assert/strict";
import { test } from "node:test";
import type { HearingSource } from "../infrastructure/teams-subscriptions.repository.js";
import { conversationIn } from "./teams-notifications.service.js";
import { hearingOf, secretDigestOf } from "./teams-subscriptions.service.js";

const T = "11111111-2222-3333-4444-555555555555";
const TEAM = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const source = (o: Partial<HearingSource> = {}): HearingSource => ({ connectionId: "c", scopeKey: "teams:chats:x", wanted: true, told: true, toldAt: null, trouble: null, ...o });
const trouble = { code: "not_reached", message: "Microsoft called and got no answer" };

test("how an account hears: what fails for one of its places is said of it, and what nobody wants is not", () => {
  const cases: [HearingSource[], boolean, unknown[]][] = [
    [[source()], true, ["told", null, null]],
    [[source({ toldAt: "2026-11-20T09:00:00.000Z" }), source({ toldAt: "2026-11-20T10:00:00.000Z" })], true, ["told", "2026-11-20T10:00:00.000Z", null]],
    [[source(), source({ told: false })], true, ["starting", null, null]],
    [[source(), source({ told: false, trouble })], true, ["failing", null, trouble]],
    // It is told by another's of the same place: what its own could not do is no matter.
    [[source({ trouble })], true, ["told", null, null]],
    [[source({ wanted: false, told: false, trouble })], true, ["off", null, null]],
    [[], true, ["off", null, null]],
    [[source({ told: false, trouble })], false, ["unreachable", null, null]],
  ];
  for (const [sources, callable, said] of cases) {
    const h = hearingOf(sources, callable);
    assert.deepEqual([h.state, h.lastAt, h.trouble], said, JSON.stringify(sources));
  }
});

test("a call names a conversation of the place it was asked for, or none", () => {
  const [chats, channel] = [`teams:chats:${T}:${TEAM}`, `teams:channel:${T}:${TEAM}:19:c@thread.tacv2`];
  const inChannel = { chatId: null, teamId: TEAM, channelId: "19:c@thread.tacv2", rootId: "17" };
  assert.equal(conversationIn({ chatId: "19:x@thread.v2" }, chats), `teams:chat:${T}:19:x@thread.v2`);
  assert.equal(conversationIn(inChannel, channel), `teams:thread:${T}:${TEAM}:19:c@thread.tacv2:17`);
  assert.deepEqual([conversationIn(inChannel, chats), conversationIn({ chatId: "19:x@thread.v2" }, channel), conversationIn({ ...inChannel, channelId: "19:d@thread.tacv2" }, channel), conversationIn({ ...inChannel, teamId: T }, channel)], [null, null, null, null]);
});

test("of a secret only a digest is kept, which another one does not have", () => {
  assert.match(secretDigestOf("a"), /^[0-9a-f]{64}$/);
  assert.notEqual(secretDigestOf("a"), secretDigestOf("b"));
});
