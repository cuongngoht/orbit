import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { systemClock } from "../../core/clock.js";
import { json, routedHttp, scriptedHttp, type ScriptedHttp } from "../../testing/scripted-http.js";
import type { HttpPort } from "../egress/https.js";
import { EgressError } from "../egress/pinned-request.js";
import { ProviderError, RequestMeter } from "../providers/transport.js";
import { GRAPH, GraphTransport } from "./graph.transport.js";
import { parseTeamsChat, parseTeamsMessage, TeamsApi } from "./teams.api.js";

const T = "11111111-2222-3333-4444-555555555555";
const LAN = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const TOKEN = "secret-token";
const refusal = (status: number, code: string, message: string, headers = {}) => json(status, { error: { code, message, innerError: { "request-id": "1" } } }, headers);
const where = { host: "graph.microsoft.com", port: 443, address: null, code: null };

function graphOver(port: HttpPort): { graph: GraphTransport; tokens: boolean[] } {
  const tokens: boolean[] = [];
  return { graph: new GraphTransport(port, { accessToken: (_, { fresh }) => Promise.resolve(tokens.push(fresh) === 1 ? TOKEN : `${TOKEN}-${tokens.length}`) }, systemClock), tokens };
}
async function failure(work: Promise<unknown>): Promise<ProviderError> {
  try {
    await work;
  } catch (err) {
    assert.ok(err instanceof ProviderError, String(err));
    assert.ok(!JSON.stringify([err.message, err.hint]).includes(TOKEN), "the token is in no error");
    return err;
  }
  throw new Error("it was answered");
}

describe("a request to Microsoft Graph", () => {
  const ask = (http: ScriptedHttp, o = {}) => graphOver(http.port).graph.send("h", { target: "me/chats", ...o });

  it("goes to Graph with the person's token, and its answer is what Graph said", async () => {
    const http = scriptedHttp(json(200, { value: [] }));
    const meter = new RequestMeter("microsoft_teams");
    assert.deepEqual((await ask(http, { meter })).body, { value: [] });
    const [r] = http.asked;
    assert.deepEqual([r?.method, r?.url, r?.headers?.authorization, r?.headers?.prefer, r?.body, meter.calls], ["GET", "https://graph.microsoft.com/v1.0/me/chats", `Bearer ${TOKEN}`, "include-unknown-enum-members", undefined, 1]);
  });

  it("is made again once with a new token when Graph takes the old one no more, and never a third time", async () => {
    const http = scriptedHttp(refusal(401, "InvalidAuthenticationToken", "Lifetime validation failed"), json(200, { ok: true }));
    const { graph, tokens } = graphOver(http.port);
    assert.deepEqual((await graph.send("h", { target: "me/chats" })).body, { ok: true });
    assert.deepEqual([tokens, http.asked.map((r) => r.headers?.authorization)], [[false, true], [`Bearer ${TOKEN}`, `Bearer ${TOKEN}-2`]]);
    const twice = scriptedHttp(refusal(401, "x", "No"), refusal(401, "x", "No"));
    assert.equal((await failure(ask(twice))).problem, "unauthorized");
    assert.equal(twice.asked.length, 2);
  });

  it("says what kind of no it was, in Microsoft's words, and how long it asks to wait", async () => {
    const kinds: [Parameters<typeof refusal>, string][] = [
      [[403, "Forbidden", "Missing scope permissions on the request."], "forbidden"],
      [[404, "NotFound", "NotFound"], "not_found"],
      [[400, "BadRequest", "Bad filter"], "refused"],
      [[503, "ServiceUnavailable", "Busy"], "unavailable"],
    ];
    for (const [r, problem] of kinds) assert.equal((await failure(ask(scriptedHttp(refusal(...r))))).problem, problem, String(r[0]));
    assert.match((await failure(ask(scriptedHttp(refusal(...(kinds[0] as (typeof kinds)[number])[0]))))).message, /Missing scope permissions/);
    const limited = await failure(ask(scriptedHttp(refusal(429, "TooManyRequests", "Slow down", { "retry-after": "17" }))));
    assert.deepEqual([limited.problem, limited.retryAfterMs], ["rate_limited", 17_000]);
  });

  it("that got no answer may have had its effect, unless it was never sent", async () => {
    const post = { method: "POST", target: "subscriptions", body: { a: 1 } };
    const lost = await failure(ask(scriptedHttp(new EgressError("cut_off", "gone", true, where)), post));
    const never = await failure(ask(scriptedHttp(new EgressError("unreachable", "nobody", false, where)), post));
    const read = await failure(ask(scriptedHttp(new EgressError("timeout", "slow", true, where))));
    assert.deepEqual([lost, never, read].map((e) => [e.problem, e.mayHaveHappened]), [["unavailable", true], ["unavailable", false], ["unavailable", false]]);
    assert.equal((await failure(ask(scriptedHttp(new EgressError("too_large", "big", true, where))))).problem, "invalid_answer");
  });

  it("stops when nobody waits for it any more, and that is no failure of Microsoft's", async () => {
    const stop = new AbortController();
    const http = scriptedHttp(() => {
      stop.abort();
      return json(200, { value: [] });
    });
    assert.equal((await failure(ask(http, { signal: stop.signal }))).problem, "stopped");
  });

  it("of something with nothing to say has no body", async () => {
    assert.equal((await ask(scriptedHttp({ status: 204, headers: {}, body: Buffer.alloc(0) }), { method: "DELETE", target: "subscriptions/x" })).body, null);
  });
});

describe("what Microsoft Teams answers", () => {
  const user = (id: string, displayName: string | null) => ({ application: null, device: null, user: { id, displayName, userIdentityType: "aadUser" } });
  const message = (o = {}) => ({ id: "1700000000001", messageType: "message", createdDateTime: "2026-11-20T09:00:00.123Z", deletedDateTime: null, subject: null, from: user(LAN.toUpperCase(), " Lan\u202e "), body: { contentType: "html", content: "<p>Hi</p>" }, mentions: [], attachments: [], ...o });
  const unread = (work: () => unknown): boolean => {
    try {
      work();
      return false;
    } catch (err) {
      return err instanceof ProviderError && err.problem === "invalid_answer";
    }
  };

  it("a message is a person's words, with whom it names; an app's and Teams' own are nobody's", () => {
    const named = { id: 0, mentionText: "Ann", mentioned: user(T, "Ann") };
    const all = { id: 1, mentionText: "Everyone", mentioned: { ...user(T, null), user: null, conversation: { id: "x", displayName: "Everyone" } } };
    const m = parseTeamsMessage(message({ subject: "Ticket\n88", mentions: [named, named, all], attachments: [{ contentType: "reference" }, { contentType: "messageReference" }, { contentType: "forwardedMessageReference" }] }));
    assert.deepEqual(m, { id: "1700000000001", at: "2026-11-20T09:00:00.123Z", by: { id: LAN, name: "Lan" }, subject: "Ticket 88", text: "Hi", mentions: [T], deleted: false, attachments: 2 });
    assert.equal(parseTeamsMessage(message({ from: { application: { id: "b", displayName: "Bot" }, user: null } })).by, null);
    assert.equal(parseTeamsMessage(message({ messageType: "systemEventMessage" })).by, null, "whoever Teams says did it: nobody wrote it");
    assert.equal(parseTeamsMessage(message({ from: null })).by, null);
    assert.equal(parseTeamsMessage(message({ deletedDateTime: "2026-11-20T09:05:00Z", body: { contentType: "html", content: "" } })).deleted, true);
    for (const o of [{ id: 5 }, { id: "a/b" }, { createdDateTime: "yesterday" }, { createdDateTime: null }]) assert.ok(unread(() => parseTeamsMessage(message(o))), JSON.stringify(o));
    assert.ok(unread(() => parseTeamsMessage(null)));
  });

  it("a chat says how its person has it, and who wrote last in it", () => {
    const chat = (o = {}) => ({ id: "19:x@thread.v2", chatType: "group", topic: "Release\u0000 4", viewpoint: { isHidden: false, lastMessageReadDateTime: "2026-11-20T08:00:00Z" }, lastMessagePreview: { id: "1", createdDateTime: "2026-11-20T09:00:00Z", isDeleted: false, messageType: "message", from: user(LAN, "Lan") }, ...o });
    assert.deepEqual(parseTeamsChat(chat()), { id: "19:x@thread.v2", type: "group", topic: "Release 4", viewpoint: { hidden: false, readAt: "2026-11-20T08:00:00.000Z" }, last: { at: "2026-11-20T09:00:00.000Z", by: LAN } });
    // Never read; a kind of chat that is not known here; nothing in it.
    const never = parseTeamsChat(chat({ chatType: "unknownFutureValue", topic: "", viewpoint: { isHidden: true, lastMessageReadDateTime: "0001-01-01T00:00:00Z" }, lastMessagePreview: null }));
    assert.deepEqual([never.type, never.topic, never.viewpoint, never.last], ["group", null, { hidden: true, readAt: null }, null]);
    // A channel is never one of a person's chats, whatever an answer says.
    assert.equal(parseTeamsChat(chat({ chatType: "channel" })).type, "group");
    // The last thing is Teams' own, or was deleted: nobody wrote it. When it was is known all the same.
    assert.equal(parseTeamsChat(chat({ lastMessagePreview: { messageType: "systemEventMessage", createdDateTime: "2026-11-20T09:00:00Z", from: user(LAN, "Lan") } })).last?.by, null);
    assert.deepEqual(parseTeamsChat(chat({ lastUpdatedDateTime: "2026-11-20T07:00:00Z", lastMessagePreview: { messageType: "message", isDeleted: true, from: user(LAN, "Lan") } })).last, { at: "2026-11-20T07:00:00.000Z", by: null });
    assert.equal(parseTeamsChat(chat({ viewpoint: undefined })).viewpoint, null);
    assert.ok(unread(() => parseTeamsChat(chat({ id: "../users" }))));
  });

  it("the next page is asked for at the address Graph gave, and nowhere else", async () => {
    const next = `${GRAPH}me/chats?$skiptoken=a%2Fb&$top=50`;
    const http = scriptedHttp(json(200, { value: [], "@odata.nextLink": next }), json(200, { value: [] }));
    const api = new TeamsApi(graphOver(http.port).graph);
    const first = await api.chats("h", null);
    assert.deepEqual(await api.chats("h", first.next), { values: [], next: null });
    assert.equal(http.asked[1]?.url, next);
    for (const away of ["https://evil.example/v1.0/me/chats", "https://graph.microsoft.com.evil.example/v1.0/x", "http://graph.microsoft.com/v1.0/x", 7, `${next}${"x".repeat(5000)}`]) {
      assert.equal((await failure(new TeamsApi(graphOver(scriptedHttp(json(200, { value: [], "@odata.nextLink": away })).port).graph).chats("h", null))).problem, "invalid_answer", String(away).slice(0, 40));
    }
    assert.equal((await failure(new TeamsApi(graphOver(scriptedHttp(json(200, { chats: [] })).port).graph).chats("h", null))).problem, "invalid_answer");
  });

  it("an id that would leave its place in an address is asked of nobody", async () => {
    const http = scriptedHttp();
    const api = new TeamsApi(graphOver(http.port).graph);
    for (const id of ["../me", "a/b", "", "19:x@thread.v2?$expand=members", "x".repeat(200)]) assert.equal((await failure(api.chat("h", id))).problem, "refused", id);
    assert.equal((await failure(api.channel("h", T, "a b"))).problem, "refused");
    assert.equal(http.asked.length, 0);
  });

  it("teams, channels, people and threads hold what is used of them, each checked", async () => {
    const CHANNEL = "19:c@thread.tacv2";
    const at = `teams/${T}/channels/${encodeURIComponent(CHANNEL)}`;
    const { port, asked } = routedHttp([
      [`${GRAPH}me/joinedTeams?$select=id,displayName`, json(200, { value: [{ id: T.toUpperCase(), displayName: "Platform" }] })],
      [`${GRAPH}teams/${T}/channels`, json(200, { value: [{ id: CHANNEL, displayName: "Support", isArchived: true }] })],
      [/\/members$/, json(200, { value: [{ id: "a", displayName: "Lan", userId: LAN.toUpperCase() }], "@odata.nextLink": `${GRAPH}chats/x/members?$skiptoken=2` })],
      [`${GRAPH}chats/x/members?$skiptoken=2`, json(200, { value: [{ id: "b", displayName: "Guest", userId: null }] })],
      [/expand=replies/, json(200, { value: [{ ...message(), replies: [message({ id: "2" })] }] })],
      [`${GRAPH}${at}/messages/1/replies?$top=50`, json(200, { value: [message({ id: "3" })] })],
    ]);
    const api = new TeamsApi(graphOver(port).graph);
    assert.deepEqual(await api.teams("h"), [{ id: T, name: "Platform" }]);
    assert.deepEqual(await api.channels("h", T), [{ id: CHANNEL, name: "Support", archived: true }]);
    // Everybody, over every page; and somebody Microsoft Entra does not know by their place in the chat.
    assert.deepEqual(await api.chatMembers("h", "19:x@thread.v2"), [{ id: LAN, name: "Lan" }, { id: "member:b", name: "Guest" }]);
    assert.deepEqual((await api.threads("h", T, CHANNEL, null)).values.map((t) => [t.root.id, t.replies.map((r) => r.id)]), [["1700000000001", ["2"]]]);
    assert.deepEqual((await api.replies("h", T, CHANNEL, "1", null)).values.map((r) => r.id), ["3"]);
    assert.ok(asked.every((r) => r.method === "GET"));
  });

  it("a chat comes with who is in it only where that was asked for, and nobody in it is left unnamed", async () => {
    const chat = (o = {}) => ({ id: "19:x@thread.v2", chatType: "group", topic: null, lastMessagePreview: null, members: [{ id: "a", displayName: "Lan", userId: LAN }], ...o });
    const http = scriptedHttp(json(200, { value: [chat()] }), json(200, chat()), json(200, chat({ members: undefined })), json(200, chat({ members: [{ displayName: "?" }] })));
    const api = new TeamsApi(graphOver(http.port).graph);
    assert.deepEqual((await api.peopledChats("h", null)).values.map((c) => [c.id, c.people]), [["19:x@thread.v2", [{ id: LAN, name: "Lan" }]]]);
    assert.deepEqual((await api.peopledChat("h", "19:x@thread.v2")).people.length, 1);
    // Who is in it is what a person's word about it rests on: an answer without it is no answer.
    for (const _ of [1, 2]) assert.equal((await failure(api.peopledChat("h", "19:x@thread.v2"))).problem, "invalid_answer");
    const at = `${GRAPH}chats/${encodeURIComponent("19:x@thread.v2")}?$expand=members`;
    assert.deepEqual(http.asked.map((r) => r.url), [`${GRAPH}me/chats?$expand=members%2ClastMessagePreview&$orderby=lastMessagePreview%2FcreatedDateTime%20desc&$top=25`, at, at, at]);
  });

  it("what was written before a moment is asked for in the one order Graph takes that in", async () => {
    const http = scriptedHttp(json(200, { value: [message()] }), json(200, { value: [] }));
    const api = new TeamsApi(graphOver(http.port).graph);
    await api.chatMessages("h", "19:x@thread.v2");
    await api.chatMessages("h", "19:x@thread.v2", {}, "2026-11-20T09:00:00.123Z");
    const asked = http.asked.map((r) => new URL(r.url).searchParams);
    assert.deepEqual(asked.map((q) => [q.get("$orderby"), q.get("$filter"), q.get("$top")]), [["createdDateTime desc", null, "50"], ["createdDateTime desc", "createdDateTime lt 2026-11-20T09:00:00.123Z", "50"]]);
  });

  it("a message is written once, as plain text, and an answer that is none leaves open whether it is there", async () => {
    const said = "Hi <b>Lan</b>\nsee you";
    const http = scriptedHttp(json(201, message({ body: { contentType: "text", content: said } })));
    const written = await new TeamsApi(graphOver(http.port).graph).say("h", "19:x@thread.v2", said);
    assert.deepEqual([written.id, written.text, written.by?.id], ["1700000000001", said, LAN]);
    assert.deepEqual(http.asked.map((r) => [r.method, r.url.slice(GRAPH.length), JSON.parse(String(r.body))]), [["POST", "chats/19%3Ax%40thread.v2/messages", { body: { contentType: "text", content: said } }]]);
    const lost = scriptedHttp(new EgressError("cut_off", "gone", true, where));
    assert.equal((await failure(new TeamsApi(graphOver(lost.port).graph).say("h", "19:x@thread.v2", said))).mayHaveHappened, true);
    assert.equal(lost.asked.length, 1, "asked once, whatever became of it");
  });

  it("a subscription is asked for without what is written, with an end, a secret and one address for everything", async () => {
    const s = { id: "7f105c7d-2dc5-4530-97cd-4e7ae6534c07", resource: "/users/x/chats/getAllMessages", notificationUrl: "https://o.example/h", expirationDateTime: "2026-11-23T08:00:00.0000000Z", clientState: null };
    const http = scriptedHttp(json(201, s), json(200, s), { status: 204, headers: {}, body: Buffer.alloc(0) });
    const api = new TeamsApi(graphOver(http.port).graph);
    const made = await api.subscribe("h", { resource: "/users/x/chats/getAllMessages", address: "https://o.example/h", secret: "s", expiresAt: "2026-11-23T08:00:00.000Z" });
    assert.deepEqual(made, { id: s.id, resource: s.resource, address: s.notificationUrl, expiresAt: "2026-11-23T08:00:00.000Z" });
    await api.prolong("h", s.id, "2026-11-24T08:00:00.000Z");
    await api.unsubscribe("h", s.id);
    assert.deepEqual(http.asked.map((r) => [r.method, r.url.slice(GRAPH.length), r.body === undefined ? null : JSON.parse(r.body)]), [
      ["POST", "subscriptions", { changeType: "created,deleted", resource: "/users/x/chats/getAllMessages", notificationUrl: "https://o.example/h", lifecycleNotificationUrl: "https://o.example/h", expirationDateTime: "2026-11-23T08:00:00.000Z", clientState: "s", includeResourceData: false }],
      ["PATCH", `subscriptions/${s.id}`, { expirationDateTime: "2026-11-24T08:00:00.000Z" }],
      ["DELETE", `subscriptions/${s.id}`, null],
    ]);
  });
});
