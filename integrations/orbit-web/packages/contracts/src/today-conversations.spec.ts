import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkHandleTodayConversation,
  PROVIDER_OF_SOURCE,
  STREAMS_OF,
  TODAY_BRIEFING_SECTIONS,
  TODAY_EVENT_TYPES,
  TODAY_ITEM_STATUSES,
  TODAY_REMINDER_KINDS,
  TODAY_ROUND_ENDINGS,
  TODAY_SOURCE_KINDS,
  TODAY_TALK_DONE_HOURS,
  TODAY_TALK_LIMITS,
  TODAY_TEAMS_MINUTES,
  TODAY_TIERS,
} from "./index.js";

test("done is said up to when the person had read, in whatever way that moment is written", () => {
  assert.deepEqual(checkHandleTodayConversation({ upTo: null }), { ok: true, value: { upTo: null } });
  assert.deepEqual(checkHandleTodayConversation({ upTo: "2026-11-20T09:00:00.123Z" }), { ok: true, value: { upTo: "2026-11-20T09:00:00.123Z" } });
  assert.deepEqual(checkHandleTodayConversation({ upTo: "2026-11-20T16:00:00+07:00" }), { ok: true, value: { upTo: "2026-11-20T09:00:00.000Z" } });
  // "Everything there" is no moment: what was written since would be put away unseen.
  for (const body of [undefined, null, {}, [], { upTo: "now" }, { upTo: 7 }, { upTo: "2026-11-20" }, { upTo: "2026-13-20T09:00:00Z" }, { upTo: null, all: true }]) assert.equal(checkHandleTodayConversation(body).ok, false, JSON.stringify(body));
});

test("a conversation has its own endings, its own reminder and its own place in the day", () => {
  for (const how of ["answered", "read", "handled"] as const) assert.ok(TODAY_ROUND_ENDINGS.includes(how) && TODAY_ITEM_STATUSES.includes(how), how);
  assert.ok(TODAY_EVENT_TYPES.includes("message") && TODAY_REMINDER_KINDS.includes("message"));
  // After what blocks others and what is late; before what only came in.
  assert.ok(TODAY_TIERS.indexOf("review") < TODAY_TIERS.indexOf("message") && TODAY_TIERS.indexOf("message") < TODAY_TIERS.indexOf("new"));
  assert.ok(TODAY_BRIEFING_SECTIONS.includes("messages"));
});

test("Teams is read once a day by itself, and one stream of it: what happens in between it says", () => {
  assert.equal(TODAY_TEAMS_MINUTES, 24 * 60);
  const teams = TODAY_SOURCE_KINDS.filter((k) => PROVIDER_OF_SOURCE[k] === "microsoft_teams");
  assert.deepEqual(teams, ["teams_chats", "teams_channel"]);
  for (const kind of teams) assert.deepEqual(STREAMS_OF[kind], ["messages"]);
  assert.ok(TODAY_TALK_LIMITS.shown <= TODAY_TALK_LIMITS.counted && TODAY_TALK_DONE_HOURS <= 24);
});
