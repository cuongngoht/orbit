import assert from "node:assert/strict";
import { test } from "node:test";
import { TEAMS_LIMITS } from "@orbit-web/contracts";
import { foundAmong, lookLater, newcomers, nextLook, othersIn, peopleKey, sendParams, type Seen } from "./outbound.js";

const p = (id: string, name: string | null = id) => ({ id, name });

test("who else is in a chat: each once, without the account itself, and only the first by name", () => {
  assert.deepEqual(othersIn([p("me"), p("lan"), p("binh"), p("lan", "Lan N.")], "me"), [p("lan", "Lan N."), p("binh")]);
  const many = othersIn([p("me"), ...Array.from({ length: 30 }, (_, i) => p(`p${i}`))], "me");
  assert.equal(many.length, 30);
  assert.deepEqual([many[TEAMS_LIMITS.peopleNamed - 1]?.name, many[TEAMS_LIMITS.peopleNamed]], [`p${TEAMS_LIMITS.peopleNamed - 1}`, { id: `p${TEAMS_LIMITS.peopleNamed}`, name: null }]);
  assert.deepEqual(othersIn([p("me")], "me"), [], "a chat with nobody else in it");
});

test("whoever came since is new; whoever left is not missed, and an order or a name changes nothing", () => {
  assert.deepEqual(newcomers([p("a"), p("b")], [p("b"), p("c"), p("a")]), [p("c")]);
  assert.deepEqual(newcomers([p("a"), p("b")], [p("b")]), []);
  assert.equal(peopleKey([p("b", "B"), p("a")]), peopleKey([p("a", "Somebody"), p("b", null)]));
  assert.notEqual(peopleKey([p("a")]), peopleKey([p("a"), p("b")]));
  // Two lists that would read the same when joined are two lists.
  assert.notEqual(peopleKey([p("a,b")]), peopleKey([p("a"), p("b")]));
});

test("an approval binds the message, the account, the chat, its people and its text", () => {
  const s = { id: "m", connectionId: "c", conversationKey: "k", peopleDigest: "1", textDigest: "2" };
  assert.deepEqual(sendParams(s), { outboundId: "m", connection: "c", conversation: "k", people: "1", textDigest: "2" });
});

test("a message is known again by its writer, its time and its words", () => {
  const handedAt = "2027-01-05T08:00:00.000Z";
  const seen = (id: string, over: Partial<Seen> = {}): Seen => ({ id, at: "2027-01-05T08:00:01.000Z", by: { id: "me" }, deleted: false, text: "Build 4.2 is ready.\nPlease check.", ...over });
  const find = (list: Seen[], taken: string[] = []) => foundAmong(list, { own: "me", handedAt, text: "Build 4.2 is ready.\r\n\r\nPlease  check. ", taken: new Set(taken) })?.id ?? null;
  assert.equal(find([seen("1")]), "1", "Teams keeps the words, and not the white space");
  assert.equal(find([seen("2", { at: "2027-01-05T08:00:09.000Z" }), seen("1")]), "1", "the first of them");
  assert.equal(find([seen("1", { at: "2027-01-05T07:58:30.000Z" })]), "1", "two clocks differ a little");
  for (const [why, over] of Object.entries<Partial<Seen>>({
    "somebody else's": { by: { id: "lan" } },
    "an app's": { by: null },
    "written long before": { at: "2027-01-05T07:57:59.000Z" },
    "written long after": { at: "2027-01-05T08:10:00.000Z" },
    "other words": { text: "Build 4.2 is ready." },
    deleted: { deleted: true },
  })) assert.equal(find([seen("1", over)]), null, why);
  assert.equal(find([seen("1"), seen("2")], ["1"]), "2", "one message there is one of Orbit Web's");
  assert.equal(find([]), null);
});

test("it is looked for twice, and for a day when nobody can look", () => {
  const now = Date.parse("2027-01-05T08:01:00.000Z");
  assert.deepEqual([nextLook(now, false), nextLook(now, true)], [now + 4 * 60_000, null]);
  assert.equal(lookLater(now, "2027-01-05T08:00:00.000Z", null), now + 5 * 60_000);
  assert.equal(lookLater(now, "2027-01-05T08:00:00.000Z", 20 * 60_000), now + 20 * 60_000, "not before Microsoft lets it");
  assert.equal(lookLater(now, "2027-01-04T08:05:00.000Z", null), null);
});
