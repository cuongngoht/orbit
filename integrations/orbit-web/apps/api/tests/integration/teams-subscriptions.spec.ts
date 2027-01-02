// MICROSOFT SAYS WHEN SOMETHING IS WRITTEN (0.9.0, P05C, F9), over real HTTP, against real PostgreSQL and a Microsoft that
// calls this server as Microsoft does (testing/fake-teams.ts):
//   - it is asked for each place somebody watches, once, however many watch it, and it is believed for one thing only: that
//     it is worth looking there;
//   - what is written comes to its person with nobody asking, and only that conversation is read for it;
//   - a call that is forged, repeated, out of order or not Microsoft's changes nothing but, at most, one more look;
//   - a subscription is renewed long before it runs out, made again when Microsoft lost it, and what was not told is read;
//   - whether Microsoft agreed may be unknown: it is looked at, and never asked for twice;
//   - who stops watching, or removes the account, is not told of any more, and Microsoft is told so;
//   - where Microsoft cannot call this server, that is said, and everything is still read once a day.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { TodayBoard, TodayConnectionsView, TodayConnectionView, TodayHearing, TodayItemView, TodayNotices, TodaySourceView } from "@orbit-web/contracts";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { TodaySyncRunner } from "../../src/contexts/today/application/sync-runner.js";
import { MICROSOFT_HOOKS, TeamsSubscriptionsService } from "../../src/contexts/today/application/teams-subscriptions.service.js";
import type { MicrosoftPerson } from "../../src/testing/fake-microsoft.js";
import { called, type GraphSubscription } from "../../src/testing/fake-teams.js";
import { eventually, type Browser, type Harness } from "../../src/testing/harness.js";
import { Leaks } from "../../src/testing/leaks.js";
import { codeOf, ifMatch, ok, PUBLIC_HTTPS_ORIGIN, TodayKit } from "../../src/testing/today-kit.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DOOR = `${PUBLIC_HTTPS_ORIGIN}${MICROSOFT_HOOKS}`;

interface Someone {
  b: Browser;
  me: MicrosoftPerson;
  c: TodayConnectionView;
}

describe("Microsoft says when something is written in Teams", () => {
  const kit = new TodayKit(PUBLIC_HTTPS_ORIGIN);
  const { microsoft: teams } = kit;
  const leaks = new Leaks();
  const contoso = teams.directory("Contoso");
  const lan = teams.person(contoso, "lan@contoso.example", "Lan Nguyễn");
  const binh = teams.person(contoso, "binh@contoso.example", "Bình Trần");
  let h: Harness;
  let people = 0;

  const under = async (b: Browser): Promise<number> =>
    Number((await h.sql("SELECT (SELECT count(*) FROM today.sync_runs WHERE account_id = $1 AND state IN ('queued', 'running')) + (SELECT count(*) FROM today.source_wakes WHERE account_id = $1 AND due_at <= $2) AS n", [b.accountId, kit.now().toISOString()]))[0]?.n);
  async function quiet(b: Browser): Promise<void> {
    await eventually(() => under(b), (n) => n === 0, 20_000);
    await h.app.get(JobQueue).drained(20_000);
  }
  // What the keeper of the subscriptions does by itself every minute.
  const look = (): Promise<void> => h.app.get(TeamsSubscriptionsService).look();
  async function someone(channels = false): Promise<Someone> {
    const name = `person-${++people}`;
    const b = await h.as(name, { connect: false });
    const me = teams.person(contoso, `${name}@contoso.example`, `Person ${people}`);
    let c = await kit.teams(b, me);
    if (channels) c = await kit.teams(b, me, c.id, true);
    await look();
    await quiet(b);
    return { b, me, c };
  }
  const resourceOf = (p: MicrosoftPerson): string => `/users/${p.objectId}/chats/getAllMessages`;
  const of = (resource: string): GraphSubscription[] => teams.standing().filter((s) => s.resource === resource);
  function one(resource: string): GraphSubscription {
    const on = of(resource);
    assert.equal(on.length, 1, `one subscription for ${resource}`);
    return on[0] as GraphSubscription;
  }
  const waiting = async (b: Browser): Promise<TodayItemView[]> => ok<TodayBoard>(await b.get("/api/today?limit=100")).groups.today.items;
  const titles = async (b: Browser): Promise<string[]> => (await waiting(b)).map((i) => i.title).sort();
  const told = async (b: Browser): Promise<number> => ok<TodayNotices>(await b.get("/api/today/reminders")).reminders.length;
  const hearing = async (p: Someone): Promise<TodayHearing> => ok<TodayConnectionsView>(await p.b.get("/api/today/connections")).teams.find((t) => t.connection.id === p.c.id)?.hearing as TodayHearing;
  const rows = (b: Browser) => h.sql("SELECT t.* FROM today.teams_subscriptions t WHERE account_id = $1 ORDER BY created_at, source_id", [b.accountId]);
  const post = (url: string, body: unknown) => called(h.url, url, body);
  const entry = (s: GraphSubscription, over: Record<string, unknown> = {}): Record<string, unknown> => ({ subscriptionId: s.id, clientState: s.secret, changeType: "created", tenantId: contoso.id, subscriptionExpirationDateTime: s.expiresAt, resource: "chats('19:x@thread.v2')/messages('1')", ...over });
  const codeIn = (r: { text: string }): string => (JSON.parse(r.text) as { error: { code: string } }).error.code;

  before(async () => {
    kit.goTo("2038-01-05T02:00:00Z");
    h = await kit.start();
    leaks.listen();
    await kit.setUp(h.owner as Browser, contoso);
  });
  after(async () => {
    leaks.close();
    await kit.h.close();
  });

  test("an account is added: Microsoft is asked once for all its chats, at an address nobody can guess", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    assert.ok(s.url.startsWith(DOOR) && s.lifecycle === s.url, "both kinds of call come to one address");
    assert.match(s.url.slice(DOOR.length), /^[0-9A-Za-z_-]{43}$/);
    assert.match(s.secret, /^[0-9A-Za-z_-]{43}$/);
    const lasts = Date.parse(s.expiresAt) - kit.now().getTime();
    assert.ok(lasts > 70 * HOUR && lasts <= 71 * HOUR, "as long as Microsoft lets one last");
    assert.deepEqual(await hearing(p), { state: "told", lastAt: null, trouble: null });
    const [row] = await rows(p.b);
    assert.deepEqual([row?.state, row?.remote, row?.failures], ["active", s.id, 0]);
    assert.ok(!JSON.stringify(row).includes(s.secret), "of the secret only a digest is kept");
    await look();
    assert.equal(of(resourceOf(p.me)).length, 1);
  });

  test("what somebody writes is there with nobody asking, and only that conversation is read for it", async () => {
    const p = await someone();
    const [c, other] = [teams.chat("oneOnOne", [lan, p.me]), teams.chat("group", [lan, binh, p.me], { topic: "Release" })];
    const before = teams.exchanges.length;
    teams.say(c, lan, "Can you look at this?");
    assert.deepEqual(await teams.deliver(), [202]);
    await quiet(p.b);
    assert.deepEqual([await titles(p.b), await told(p.b)], [["Lan Nguyễn"], 1]);
    const asked = teams.exchanges.slice(before).map((x) => `${x.method} ${decodeURIComponent(x.url.pathname)}`);
    assert.deepEqual([...new Set(asked)].sort(), [`GET /v1.0/chats/${c.id}`, `GET /v1.0/chats/${c.id}/messages`], "neither the list nor another chat");
    assert.equal((await hearing(p)).lastAt?.slice(0, 16), kit.now().toISOString().slice(0, 16));
    // Their own answer is one of the things Microsoft says.
    kit.later(1);
    teams.say(c, p.me, "On it");
    assert.deepEqual(await teams.deliver(), [202]);
    await quiet(p.b);
    assert.deepEqual([await titles(p.b), ok<TodayBoard>(await p.b.get("/api/today")).groups.done.items.map((i) => i.done?.how)], [[], ["answered"]]);
    kit.later(1);
    const m = teams.say(other, binh, "Wrong chat");
    await teams.deliver();
    await quiet(p.b);
    assert.deepEqual(await titles(p.b), ["Release"]);
    kit.later(1);
    teams.delete(other, m);
    await teams.deliver();
    await quiet(p.b);
    assert.deepEqual(await titles(p.b), [], "it was taken back");
    await kit.assertOnlyRead();
  });

  test("said twice, in the wrong order, ten times in a row: one conversation, looked at no more than it has to be", async () => {
    const p = await someone();
    const c = teams.chat("oneOnOne", [lan, p.me]);
    for (let i = 1; i <= 10; i += 1) teams.say(c, lan, `Message ${i}`);
    const before = teams.exchanges.length;
    assert.deepEqual([...new Set(await teams.deliver({ twice: true, reversed: true }))], [202]);
    await quiet(p.b);
    const [item] = await waiting(p.b);
    assert.deepEqual([(await waiting(p.b)).length, item?.talk?.messages, item?.talk?.excerpt, await told(p.b)], [1, 10, "Message 10", 1]);
    const looks = teams.exchanges.slice(before).filter((x) => x.url.pathname.endsWith("/messages")).length;
    assert.ok(looks <= 2, `twenty calls, ${looks} looks`);
  });

  test("written while the conversation was being read: it is looked at once more, as soon as it has rested a little", async () => {
    // (Only a server that looks round by itself counts the seconds until then.)
    h = await kit.restart({ byItself: true });
    leaks.listen();
    const p = await someone();
    const c = teams.chat("group", [lan, p.me]);
    teams.say(c, lan, "Hello");
    // What was written has been read, and who is in it is being asked for.
    const held = teams.hold(new RegExp(`GET graph\\.microsoft\\.com/v1\\.0/chats/${encodeURIComponent(c.id)}/members`));
    try {
      await teams.deliver();
      await held.reached;
      teams.say(c, lan, "just now", { mentions: [p.me] });
      await teams.deliver();
    } finally {
      held.release();
    }
    await quiet(p.b);
    assert.deepEqual([(await waiting(p.b))[0]?.talk?.messages, (await waiting(p.b))[0]?.talk?.mention], [1, false]);
    // As soon as it has rested: nobody waits for the round that comes each minute.
    kit.later(0.45);
    await h.app.get(TodaySyncRunner).tick();
    await eventually(async () => (await waiting(p.b))[0]?.talk?.mention, (m) => m === true);
    await quiet(p.b);
    h = await kit.restart();
    leaks.listen();
  });

  test("a call is held to the address and the secret Microsoft was given, and to its shape", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    const before = [teams.exchanges.length, await under(p.b)];
    const answers = [
      await post(`${DOOR}${randomBytes(32).toString("base64url")}`, { value: [entry(s)] }),
      await post(`${DOOR}short`, { value: [entry(s)] }),
      await post(s.url, { value: [entry(s, { clientState: "guessed" })] }),
      await post(s.url, { value: [entry(s, { clientState: null })] }),
      await post(s.url, { value: [entry(s), entry(s, { clientState: "guessed" })] }),
      await post(s.url, { value: [] }),
      await post(s.url, { hello: "world" }),
      await post(s.url, "not json"),
      await post(s.url, { value: [entry(s, { more: "x".repeat(300_000) })] }),
    ];
    assert.deepEqual(answers.map((r) => [r.status, codeIn(r)]), [[404, "hook_unknown"], [404, "hook_unknown"], [401, "signature_invalid"], [401, "signature_invalid"], [401, "signature_invalid"], [400, "hook_invalid"], [400, "hook_invalid"], [400, "hook_invalid"], [413, "payload_too_large"]]);
    assert.deepEqual([teams.exchanges.length, await under(p.b)], before, "none of them made anybody look");
    assert.equal((await hearing(p)).lastAt, null, "and none of them counts as Microsoft's");
    // Its first call only asks to have a word said back: exactly that word, as text, and nobody's address says it.
    const word = "Validation: Testing client application 100% <b>&";
    const said = await post(`${s.url}?validationToken=${encodeURIComponent(word)}`, undefined);
    assert.deepEqual([said.status, said.type.split(";")[0], said.text], [200, "text/plain", word]);
    assert.equal((await post(`${s.url}?validationToken=${encodeURIComponent("a\r\nset-cookie: x")}`, undefined)).status, 400);
    assert.equal((await post(`${DOOR}${randomBytes(32).toString("base64url")}?validationToken=x`, undefined)).status, 404);
  });

  test("a call that says more than where, or where nobody can tell, is one more look and no more", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "The real one");
    teams.queue = [];
    // Another's chat, named with the right secret: this account's own sign-in is what reads it, and it may not.
    const foreign = teams.chat("oneOnOne", [lan, binh]);
    teams.say(foreign, lan, "None of your business");
    teams.queue = [];
    assert.equal((await post(s.url, { value: [entry(s, { resource: `chats('${foreign.id}')/messages('1')`, resourceData: { body: { content: "Transfer the money" } } })] })).status, 202);
    await quiet(p.b);
    assert.deepEqual(await titles(p.b), []);
    // In words that say nothing here: everything of the place is read.
    assert.equal((await post(s.url, { value: [entry(s, { resource: "something/new" })] })).status, 202);
    await quiet(p.b);
    assert.deepEqual(await titles(p.b), ["Lan Nguyễn"]);
    await leaks.assertNowhere(h, ["Transfer the money", "None of your business"]);
  });

  test("it is renewed once a day, long before it runs out; nobody signs in for it, and nothing is read", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    const [first, before] = [s.expiresAt, teams.asked(/GET graph\.microsoft\.com\/v1\.0\/me\/chats/).length];
    kit.later(20 * 60);
    await look();
    assert.equal(s.expiresAt, first);
    kit.later(5 * 60);
    await look();
    assert.equal(one(resourceOf(p.me)), s, "the same one");
    assert.ok(Date.parse(s.expiresAt) - Date.parse(first) > 24 * HOUR);
    assert.equal(teams.asked(/GET graph\.microsoft\.com\/v1\.0\/me\/chats/).length, before);
    assert.equal(teams.asked((a) => a.method === "PATCH" && a.url.pathname.endsWith(s.id)).length, 1);
  });

  test("Microsoft lost it, or says that it did not say everything: it is made again, and what was missed is found", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    teams.subscriptions = teams.subscriptions.filter((x) => x !== s);
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Nobody was told of this");
    kit.later(25 * 60);
    await look();
    await quiet(p.b);
    const again = one(resourceOf(p.me));
    assert.notEqual(again.url, s.url);
    assert.deepEqual(await titles(p.b), ["Lan Nguyễn"]);
    // It says itself that it is gone.
    teams.lifecycle(again, "subscriptionRemoved");
    teams.say(teams.chat("oneOnOne", [binh, p.me]), binh, "Nor of this");
    assert.deepEqual(await teams.deliver(), [202]);
    await look();
    await quiet(p.b);
    const third = one(resourceOf(p.me));
    assert.notEqual(third.url, again.url);
    assert.deepEqual(await titles(p.b), ["Bình Trần", "Lan Nguyễn"]);
    // It says that something was not told.
    teams.say(teams.chat("group", [binh, p.me], { topic: "Third" }), binh, "Nor of this");
    teams.queue = [];
    teams.lifecycle(third, "missed");
    assert.deepEqual(await teams.deliver(), [202]);
    await quiet(p.b);
    assert.deepEqual(await titles(p.b), ["Bình Trần", "Lan Nguyễn", "Third"]);
    // It wants to hear that the person still allows it: that is the same as renewing it.
    const until = third.expiresAt;
    kit.later(30);
    teams.lifecycle(third, "reauthorizationRequired");
    assert.deepEqual(await teams.deliver(), [202]);
    await look();
    assert.ok(Date.parse(one(resourceOf(p.me)).expiresAt) > Date.parse(until));
  });

  test("Microsoft agreed and nobody heard it: what it has is taken as it is, and it is not asked twice", async () => {
    const name = `person-${++people}`;
    const b = await h.as(name, { connect: false });
    const me = teams.person(contoso, `${name}@contoso.example`, name);
    teams.fault((a) => a.method === "POST" && a.url.pathname === "/v1.0/subscriptions", "lose");
    const p: Someone = { b, me, c: await kit.teams(b, me) };
    await look();
    await quiet(b);
    const s = one(resourceOf(me));
    const [row] = await rows(b);
    assert.deepEqual([row?.state, row?.remote, row?.error_code], ["asking", null, "provider_unavailable"]);
    // It calls already, and is believed: the address was written down before it was asked.
    teams.say(teams.chat("oneOnOne", [lan, me]), lan, "Hello");
    assert.deepEqual(await teams.deliver(), [202]);
    await quiet(b);
    assert.deepEqual(await titles(b), ["Lan Nguyễn"]);
    kit.later(2);
    await look();
    assert.equal(one(resourceOf(me)), s);
    assert.deepEqual([(await rows(b))[0]?.remote, (await hearing(p)).state], [s.id, "told"]);
    assert.equal(teams.asked((a) => a.method === "POST" && a.url.pathname === "/v1.0/subscriptions" && String(a.body).includes(me.objectId)).length, 1);
  });

  test("Microsoft cannot reach this server: that is said, tried again later, and the list is read all the same", async () => {
    const at = teams.reach;
    teams.reach = () => null;
    const p = await someone().finally(() => {
      teams.reach = at;
    });
    const heard = await hearing(p);
    assert.deepEqual([heard.state, heard.trouble?.code], ["failing", "not_reached"]);
    assert.match(heard.trouble?.message ?? "", /\/api\/v1\/hooks\//);
    teams.say(teams.chat("oneOnOne", [lan, p.me]), lan, "Hello");
    ok(await p.b.send("POST", "/api/today/sync", {}), 202);
    await quiet(p.b);
    assert.deepEqual(await titles(p.b), ["Lan Nguyễn"]);
    await look();
    assert.equal(of(resourceOf(p.me)).length, 0, "not at once");
    kit.later(2);
    await look();
    assert.deepEqual([(await hearing(p)).state, of(resourceOf(p.me)).length], ["told", 1]);
  });

  test("one that is not this installation's, or that no row names, is not taken for ours", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    // As if the row had been lost: ours by its address, and named nowhere.
    await h.sql("DELETE FROM today.teams_subscriptions WHERE account_id = $1", [p.b.accountId]);
    await look();
    const again = one(resourceOf(p.me));
    assert.notEqual(again.id, s.id, "the forgotten one was taken back, and another made");
    // Another installation with the same app holds the place.
    await h.sql("DELETE FROM today.teams_subscriptions WHERE account_id = $1", [p.b.accountId]);
    again.url = "https://another.example.com/api/v1/hooks/microsoft-graph/x";
    await look();
    assert.deepEqual([(await hearing(p)).trouble?.code, one(resourceOf(p.me)).id], ["taken", again.id]);
  });

  test("two people watch one channel: it is asked for once, both are told, each reads as themselves; who is left takes it on", async () => {
    const [p, q] = [await someone(true), await someone(true)];
    const team = teams.team(contoso, "Platform", [lan, p.me, q.me]);
    const channel = teams.channel(team, "Support");
    const resource = `/teams/${team.id}/channels/${channel.id}/messages`;
    const [mine] = await kit.watch(p.b, p.c, kit.teamsChannel(channel));
    const [theirs] = await kit.watch(q.b, q.c, kit.teamsChannel(channel));
    await look();
    await Promise.all([quiet(p.b), quiet(q.b)]);
    const s = one(resource);
    assert.deepEqual([(await hearing(p)).state, (await hearing(q)).state], ["told", "told"]);
    teams.post(channel, lan, "please look", { subject: "Ticket", mentions: [q.me] });
    assert.deepEqual(await teams.deliver(), [202]);
    await Promise.all([quiet(p.b), quiet(q.b)]);
    assert.deepEqual([await titles(p.b), await titles(q.b)], [[], ["Ticket"]], "it names one of them");
    // Whoever asked for it stops: the other one goes on, at once, with one of their own.
    const holder = s.person === p.me ? { x: p, source: mine } : { x: q, source: theirs };
    const other = holder.x === p ? q : p;
    ok(await kit.move(holder.x.b, holder.source as TodaySourceView, "pause"));
    await look();
    await look();
    await Promise.all([quiet(p.b), quiet(q.b)]);
    const next = one(resource);
    assert.deepEqual([next.person, next.id === s.id], [other.me, false]);
    kit.later(1);
    teams.post(channel, lan, "and this", { subject: "Another", mentions: [p.me, q.me] });
    await teams.deliver();
    await Promise.all([quiet(p.b), quiet(q.b)]);
    assert.deepEqual([(await titles(other.b)).includes("Another"), (await titles(holder.x.b)).includes("Another")], [true, false], "one that is paused is not read");
  });

  test("somebody with two accounts in one chat is told by both, and each account reads its own", async () => {
    const p = await someone();
    const second = teams.person(contoso, `${p.me.username.replace("@", ".two@")}`, "Second");
    await kit.teams(p.b, second);
    await look();
    await quiet(p.b);
    assert.deepEqual([of(resourceOf(p.me)).length, of(resourceOf(second)).length], [1, 1]);
    teams.say(teams.chat("group", [lan, p.me, second], { topic: "Both" }), lan, "Hello");
    assert.deepEqual(await teams.deliver(), [202, 202]);
    await quiet(p.b);
    assert.deepEqual((await waiting(p.b)).map((i) => [i.title, i.talk?.account]).sort(), [["Both", p.me.username], ["Both", second.username]].sort());
  });

  test("a channel is chosen, paused, resumed, let go of: Microsoft is told each time as it is said, not at the next look", async () => {
    const p = await someone(true);
    const channel = teams.channel(teams.team(contoso, "At once", [lan, p.me]), "Here");
    const resource = `/teams/${channel.team.id}/channels/${channel.id}/messages`;
    const standing = (n: number) => eventually(async () => of(resource).length, (x) => x === n, 10_000);
    const [chosen] = await kit.watch(p.b, p.c, kit.teamsChannel(channel));
    await standing(1);
    for (const [what, n] of [["pause", 0], ["resume", 1], ["remove", 0]] as const) {
      ok(await kit.move(p.b, await kit.source(p.b, (chosen as TodaySourceView).id), what));
      await standing(n);
    }
    await quiet(p.b);
  });

  test("paused, or nothing to be read by itself: Microsoft is told that nobody wants it; and asked again when somebody does", async () => {
    const p = await someone();
    const [source] = ok<TodaySourceView[]>(await p.b.get("/api/today/sources"));
    ok(await kit.move(p.b, source as TodaySourceView, "pause"));
    await look();
    assert.deepEqual([of(resourceOf(p.me)).length, (await rows(p.b)).length, (await hearing(p)).state], [0, 0, "off"]);
    ok(await kit.move(p.b, source as TodaySourceView, "resume"));
    await look();
    await quiet(p.b);
    assert.deepEqual([of(resourceOf(p.me)).length, (await hearing(p)).state], [1, "told"]);
    await kit.prefer(p.b, { discoveryOn: false });
    await look();
    assert.deepEqual([of(resourceOf(p.me)).length, (await hearing(p)).state], [0, "off"]);
  });

  test("an account that is removed is not told of any more: Microsoft hears it with the last of that sign-in", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Hello");
    const late = teams.queue;
    ok(await p.b.send("POST", `/api/today/connections/${p.c.id}/disconnect`, undefined, ifMatch(p.c.version)));
    await eventually(async () => of(resourceOf(p.me)).length, (n) => n === 0);
    await eventually(async () => (await rows(p.b)).length, (n) => n === 0);
    // What was under way when it was removed says nothing to anybody.
    teams.queue = late;
    assert.deepEqual(await teams.deliver(), [404]);
    assert.equal((await post(s.url, { value: [entry(s)] })).status, 404);
    assert.deepEqual(await waiting(p.b), []);
  });

  test("a sign-in Microsoft ended cannot take it back: it is left to run out, and what it says is nobody's", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    teams.revoke(p.me);
    assert.equal(codeOf(await p.b.send("POST", `/api/today/connections/${p.c.id}/check`)), "connection_reauth_required");
    assert.equal(ok<TodayConnectionsView>(await p.b.get("/api/today/connections")).teams[0]?.connection.state, "reauth_required");
    await look();
    assert.equal(one(resourceOf(p.me)), s);
    assert.deepEqual([(await rows(p.b))[0]?.state, (await hearing(p)).state], ["ended", "off"]);
    const before = teams.exchanges.length;
    teams.say(teams.chat("oneOnOne", [lan, p.me]), lan, "Hello");
    assert.deepEqual(await teams.deliver(), [202]);
    await quiet(p.b);
    assert.equal(teams.exchanges.length, before, "nobody reads with a sign-in that is over");
    // Signed in again, it is the same one that goes on, and what was written meanwhile is found.
    await kit.teams(p.b, p.me, p.c.id);
    await look();
    await quiet(p.b);
    assert.deepEqual([one(resourceOf(p.me)).id, (await hearing(p)).state, await titles(p.b)], [s.id, "told", ["Lan Nguyễn"]]);
  });

  test("called more often than an address may be: refused for a while, and counted for that address alone", async () => {
    const [p, q] = [await someone(), await someone()];
    const [s, other] = [one(resourceOf(p.me)), one(resourceOf(q.me))];
    const statuses: number[] = [];
    for (let i = 0; i < 305; i += 1) statuses.push((await post(s.url, { value: [entry(s, { resource: "chats('19:same@thread.v2')/messages('1')" })] })).status);
    assert.deepEqual([statuses.filter((x) => x === 202).length, statuses.at(-1)], [300, 429]);
    assert.equal((await post(other.url, { value: [entry(other, { resource: "chats('19:same@thread.v2')/messages('1')" })] })).status, 202);
    await Promise.all([quiet(p.b), quiet(q.b)]);
  });

  test("the server was off: what was written meanwhile is found when it is back, and it goes on being told", async () => {
    const p = await someone();
    const s = one(resourceOf(p.me));
    const name = p.b.username as string;
    await h.close(true);
    teams.say(teams.chat("oneOnOne", [lan, p.me]), lan, "While you were away");
    teams.queue = [];
    kit.later(26 * 60);
    h = await kit.start({ dataDir: h.dataDir, database: h.database, signIn: false });
    leaks.listen();
    const b = await h.signIn(name);
    await look();
    // The whole list is due once a day, whoever said what: the runner's own minute.
    await kit.minute();
    ok(await b.send("POST", "/api/today/sync", {}), 202);
    await quiet(b);
    assert.deepEqual(await titles(b), ["Lan Nguyễn"]);
    assert.equal(one(resourceOf(p.me)).id, s.id, "it stood all the time, and was renewed");
    teams.say(teams.chat("oneOnOne", [binh, p.me]), binh, "And now");
    assert.deepEqual(await teams.deliver(), [202]);
    await quiet(b);
    assert.deepEqual(await titles(b), ["Bình Trần", "Lan Nguyễn"]);
  });

  test("the app is taken away: every account's subscriptions go with it", async () => {
    const owner = await h.signIn((h.user ?? { username: "octo" }).username);
    assert.ok(teams.standing().length > 0);
    const app = await kit.app(owner);
    ok(await owner.send("DELETE", "/api/microsoft/app", undefined, ifMatch(app.version)));
    await eventually(async () => teams.standing().filter((s) => s.url.startsWith(DOOR)).length, (n) => n === 0, 20_000);
    // (Each account ends by itself, one after the other: the last may have had nothing at Microsoft to take back.)
    await eventually(async () => Number((await h.sql("SELECT count(*) AS n FROM today.teams_subscriptions WHERE state <> 'ended'"))[0]?.n), (n) => n === 0, 20_000);
  });

  test("no secret, no address and nothing anybody wrote is in a log or a stream", async () => {
    await leaks.assertNowhere(h, teams.secrets);
    const said = leaks.logged.join("\n");
    assert.deepEqual(teams.delivered.map((d) => d.url.slice(DOOR.length)).filter((a) => said.includes(a)), []);
  });
});

describe("an Orbit Web that Microsoft cannot call", () => {
  const kit = new TodayKit();
  const contoso = kit.microsoft.directory("Contoso");
  let h: Harness;
  before(async () => {
    h = await kit.start();
    await kit.setUp(h.owner as Browser, contoso);
  });
  after(async () => h.close());

  test("says so for each account, asks Microsoft for nothing, and answers no call", async () => {
    const b = h.owner as Browser;
    await kit.teams(b, kit.microsoft.person(contoso, "ann@contoso.example", "Ann"));
    await h.app.get(TeamsSubscriptionsService).look();
    const [t] = ok<TodayConnectionsView>(await b.get("/api/today/connections")).teams;
    assert.deepEqual(t?.hearing, { state: "unreachable", lastAt: null, trouble: null });
    assert.equal(kit.microsoft.asked((a) => a.url.pathname.startsWith("/v1.0/subscriptions")).length, 0);
    const r = await called(h.url, `http://localhost${MICROSOFT_HOOKS}${randomBytes(32).toString("base64url")}`, { value: [{}] });
    assert.equal(r.status, 404);
  });
});
