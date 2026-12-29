// WHAT IS WRITTEN IN A TEAMS CONVERSATION, AS THE START OF WORK (0.9.0, ADR 0067 F9), through HTTP on real PostgreSQL, with a
// Microsoft that calls this server as Microsoft does (testing/fake-teams.ts) and employees who do what a test tells them:
//   - a person chooses the one conversation an event source listens to, among those their account has; it is heard from then
//     on, and nothing written before is;
//   - what is written one message right after another is one event: who, where, when and how much, and never a word of it;
//   - a message is of one event at most, however often Microsoft says it, whoever looks, and whatever stops in between; one
//     that Microsoft did not say is found when the conversation is looked through;
//   - what the person writes themselves, what an app or Teams puts there and what is taken back start nothing;
//   - the work goes only to somebody who is let read that conversation: asked when the rule is written, and again each time;
//   - nothing is heard while its person has the account paused, or its sign-in ended, and it is heard once that is over;
//   - nothing is written to Teams.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { EventSourceView, IncomingEventView, SourceConversationView, TodayConnectionsView, TodayConnectionView, TodaySourceView, TriggerRuleView } from "@orbit-web/contracts";
import { TeamsSubscriptionsService } from "../../src/contexts/today/application/teams-subscriptions.service.js";
import type { MicrosoftPerson } from "../../src/testing/fake-microsoft.js";
import type { GraphSubscription, TeamsChannelOf, TeamsChatRoom, TeamsWritten } from "../../src/testing/fake-teams.js";
import { eventually, type Browser, type Harness } from "../../src/testing/harness.js";
import { Leaks } from "../../src/testing/leaks.js";
import { channelKey, chatKey, department, employee, fenced, TeamsOffice } from "../../src/testing/teams-office.js";
import { codeOf, ifMatch, ok, PUBLIC_HTTPS_ORIGIN, PUBLIC_ORIGIN } from "../../src/testing/today-kit.js";

const DAY = 24 * 60;
// A word that is in every message: nothing that is kept or sent of an event may hold it.
const SAID = "osprey-nine";

describe("what is written in a Teams conversation starts work", () => {
  const kit = new TeamsOffice(PUBLIC_HTTPS_ORIGIN);
  const { microsoft: teams } = kit;
  const leaks = new Leaks();
  const contoso = teams.directory("Contoso");
  const me = teams.person(contoso, "ann@contoso.example", "Ann Owner");
  const lan = teams.person(contoso, "lan@contoso.example", "Lan Nguyễn");
  const binh = teams.person(contoso, "binh@contoso.example", "Bình Trần");
  let h: Harness;
  let b: Browser;
  let account: TodayConnectionView;
  let support: TeamsChannelOf;
  let supportSource: TodaySourceView;
  let rooms = 0;

  const say = (c: TeamsChatRoom, by: MicrosoftPerson, o: { mentions?: MicrosoftPerson[] } = {}): TeamsWritten => teams.say(c, by, `${SAID} says it`, o);
  // Microsoft makes its calls, and the minute passes that a turn is waited for.
  async function heard(minutes = 1.1): Promise<void> {
    await teams.deliver();
    kit.later(minutes);
    await kit.minute();
  }
  // A group of its own, and a source that listens to it.
  async function room(...people: MicrosoftPerson[]): Promise<{ c: TeamsChatRoom; source: EventSourceView }> {
    const c = teams.chat("group", people.length === 0 ? [lan, binh, me] : people, { topic: `Room ${++rooms}` });
    return { c, source: await kit.listen(`Room ${rooms}`, account, chatKey(contoso, c)) };
  }
  const conversation = async (s: EventSourceView): Promise<SourceConversationView> => (await kit.eventSource(s.id)).conversation as SourceConversationView;
  const ids = (list: IncomingEventView[]): string[] => list.map((e) => e.externalEventId);
  // What Microsoft was asked of a chat since there were `before` exchanges with it.
  const askedOf = (c: TeamsChatRoom, before: number): string[] => teams.exchanges.slice(before).map((x) => decodeURIComponent(x.url.pathname)).filter((p) => p.includes(c.id));
  const connection = async (): Promise<TodayConnectionView> => ok<TodayConnectionsView>(await b.get("/api/today/connections")).teams.find((t) => t.connection.id === account.id)?.connection as TodayConnectionView;
  const move = async (s: TodaySourceView, what: "pause" | "resume"): Promise<void> => void ok(await kit.move(b, s, what));
  const chatsSource = async (): Promise<TodaySourceView> => ok<TodaySourceView[]>(await b.get("/api/today/sources")).find((s) => s.connectionId === account.id && s.kind === "teams_chats") as TodaySourceView;
  const told = (): Promise<GraphSubscription[]> => eventually(async () => teams.standing(), (s) => s.length === 2);

  before(async () => {
    kit.goTo("2038-01-05T02:00:00Z");
    h = await kit.open("Contoso");
    leaks.listen();
    b = kit.b;
    await kit.setUp(b, contoso);
    const platform = teams.team(contoso, "Platform", [me, lan, binh]);
    support = teams.channel(platform, "Support");
    account = await kit.teams(b, me);
    account = await kit.teams(b, me, account.id, true);
    [supportSource] = (await kit.watch(b, account, kit.teamsChannel(support))) as [TodaySourceView];
    await h.app.get(TeamsSubscriptionsService).look();
    await told();
    await kit.department("Engineering");
    await kit.department("Sales");
    await kit.hire("Mai", "Engineering", { manages: true });
    await kit.hire("Khoa", "Sales");
  });
  after(async () => {
    leaks.close();
    await h.close();
    kit.sandbox.disposeRepositories();
  });

  test("a person chooses one conversation their account has, and it is heard from then on", async () => {
    const c = teams.chat("group", [lan, binh, me], { topic: "Release 4" });
    say(c, lan);
    kit.later(1);
    const key = chatKey(contoso, c);
    const theirs = teams.chat("group", [lan, binh], { topic: "Without me" });
    const unread = teams.channel(support.team, "Nobody reads it here");
    for (const [name, body, status, code] of [
      ["no conversation", { kind: "microsoft_teams" }, 400, "invalid_request"],
      ["one of another kind", { kind: "github", conversation: { connectionId: account.id, key } }, 400, "invalid_request"],
      ["not a key", { kind: "microsoft_teams", conversation: { connectionId: account.id, key: "19:x@thread.v2" } }, 400, "invalid_request"],
      ["nobody's account", { kind: "microsoft_teams", conversation: { connectionId: randomUUID(), key } }, 404, "not_found"],
      ["a chat it is not in", { kind: "microsoft_teams", conversation: { connectionId: account.id, key: chatKey(contoso, theirs) } }, 422, "conversation_unknown"],
      ["a channel it does not read", { kind: "microsoft_teams", conversation: { connectionId: account.id, key: channelKey(unread) } }, 422, "conversation_unknown"],
    ] as const) {
      const r = await b.send("POST", "/api/automation/sources", { name, ...body });
      assert.deepEqual([r.status, codeOf(r)], [status, code], `${name}: ${JSON.stringify(r.body)}`);
    }
    const stranger = await h.as("events-stranger", { connect: false });
    assert.equal((await kit.makeSource("Not mine", account, key, stranger)).status, 404);

    const made = ok<{ source: EventSourceView; secret: string | null }>(await kit.makeSource("Release room", account, key), 201);
    assert.equal(made.secret, null);
    const { source } = made;
    assert.deepEqual([source.kind, source.hookPath, source.mailbox, source.settings.eventTypes], ["microsoft_teams", null, null, ["TeamsMessageReceived"]]);
    assert.deepEqual(source.conversation, { key, type: "group", name: "Release 4", connectionId: account.id, account: me.username, connectionState: "connected", hearing: { state: "told", lastAt: source.conversation?.hearing.lastAt ?? null, trouble: null }, lookedAt: null, lastError: null });
    const secret = await b.send("POST", `/api/automation/sources/${source.id}/secret`, { keepPreviousHours: 0 });
    assert.deepEqual([secret.status, codeOf(secret)], [409, "event_source_internal"]);
    assert.equal((await stranger.get(`/api/automation/sources/${source.id}`)).status, 404);
    // What was written before it was made is no event of it, however late Microsoft says it, and whatever looks.
    await heard();
    kit.later(DAY);
    await kit.minute();
    assert.deepEqual(await kit.events(source.id), []);
    assert.ok((await conversation(source)).lookedAt !== null, "it was looked through once a day");
  });

  test("three messages in a row are one event: who, where, when, and never what", async () => {
    const { c, source } = await room();
    const first = say(c, lan);
    await teams.deliver();
    await kit.minute();
    kit.later(0.6);
    say(c, binh, { mentions: [me] });
    kit.later(0.1);
    const last = say(c, lan);
    await teams.deliver({ twice: true, reversed: true });
    kit.later(0.8);
    await kit.minute();
    assert.deepEqual(await kit.events(source.id), [], "somebody may still be writing");
    kit.later(0.3);
    await kit.minute();
    const events = await kit.events(source.id);
    assert.equal(events.length, 1);
    const [e] = events as [IncomingEventView];
    assert.deepEqual([e.externalEventId, e.eventType, e.occurredAt, e.causalDepth, e.ignoredReason], [last.id, "TeamsMessageReceived", last.at, 0, null]);
    assert.deepEqual(e.projection, {
      "conversation.key": chatKey(contoso, c),
      "conversation.kind": "chat",
      "conversation.type": "group",
      "conversation.name": c.topic,
      thread: null,
      account: me.username,
      "from.id": lan.objectId,
      "from.name": lan.name,
      people: [lan.name, binh.name],
      messages: 3,
      more: false,
      namesYou: true,
      answered: false,
      firstAt: first.at,
      lastAt: last.at,
      message: last.id,
      url: `https://teams.microsoft.com/l/chat/${encodeURIComponent(c.id)}/0?tenantId=${contoso.id}`,
    });
    const kept = JSON.stringify([await h.sql("SELECT * FROM automation.incoming_events WHERE account_id = $1", [b.accountId]), await h.sql("SELECT * FROM workforce.jobs WHERE account_id = $1", [b.accountId]), await h.sql("SELECT * FROM teams.heard WHERE account_id = $1", [b.accountId])]);
    assert.ok(!kept.includes(SAID), "nothing of what was written is kept with it");
    await heard();
    assert.equal((await kit.events(source.id)).length, 1);
    assert.deepEqual([(await conversation(source)).lastError, (await kit.eventSource(source.id)).eventsLastDay], [null, 1]);
  });

  test("a talk that does not stop is heard after five minutes, and goes on as another event", async () => {
    const { c, source } = await room();
    const said: TeamsWritten[] = [];
    for (let i = 0; i < 9; i += 1) {
      said.push(say(c, i % 2 === 0 ? lan : binh));
      await teams.deliver();
      kit.later(0.7);
      await kit.minute();
    }
    // Written every 42 seconds: the eighth is written before five minutes are over, and the ninth after.
    assert.deepEqual(ids(await kit.events(source.id)), [said[7]?.id]);
    await heard();
    const events = await kit.events(source.id);
    assert.deepEqual([ids(events), events.map((e) => e.projection?.messages)], [[said[7]?.id, said[8]?.id], [8, 1]]);
  });

  test("what its person writes, an app or Teams puts there, or somebody takes back is no event; an answer is said", async () => {
    const { c, source } = await room();
    say(c, me);
    teams.notes(c, "Build bot", `${SAID} is green`);
    teams.join(c, teams.person(contoso, "cuc@contoso.example", "Cúc"));
    const taken = say(c, lan);
    teams.delete(c, taken);
    await heard();
    assert.deepEqual(await kit.events(source.id), []);
    // Another of their own accounts is theirs too.
    const second = teams.person(contoso, "ann.admin@contoso.example", "Ann (admin)");
    teams.join(c, second);
    const other = await kit.teams(b, second);
    say(c, second);
    await heard();
    assert.deepEqual(await kit.events(source.id), []);
    const asked = say(c, binh);
    kit.later(0.2);
    say(c, me);
    await heard();
    assert.deepEqual((await kit.events(source.id)).map((e) => [e.externalEventId, e.projection?.answered, e.projection?.messages]), [[asked.id, true, 1]]);
    ok(await b.send("POST", `/api/today/connections/${other.id}/disconnect`, undefined, ifMatch(other.version)));
  });

  test("in a channel every thread is a conversation of its own, and one that was deleted is nobody's trouble", async () => {
    const source = await kit.listen("Support", account, channelKey(support));
    assert.deepEqual([source.conversation?.type, source.conversation?.name], ["channel", "Platform › Support"]);
    const first = teams.post(support, lan, `${SAID}: the build is red`);
    const second = teams.post(support, binh, `${SAID}: who is on call?`);
    kit.later(0.1);
    const reply = teams.reply(support, first, binh, `${SAID}: looking`, { mentions: [me] });
    await heard();
    const events = await kit.events(source.id);
    assert.deepEqual(events.map((e) => [e.externalEventId, e.projection?.thread, e.projection?.messages, e.projection?.namesYou]).sort(), [
      [`${first.root.id}:${reply.id}`, first.root.id, 2, true],
      [`${second.root.id}:${second.root.id}`, second.root.id, 1, false],
    ].sort());
    const gone = teams.post(support, lan, `${SAID}: never mind`);
    await teams.deliver();
    support.threads = support.threads.filter((t) => t !== gone);
    await heard();
    const { lastError, lookedAt } = await conversation(source);
    assert.deepEqual([(await kit.events(source.id)).length, lastError, lookedAt !== null], [2, null, true]);
    // One that goes on is heard from where it was.
    kit.later(5);
    const more = teams.reply(support, second, lan, `${SAID}: I am`);
    await heard();
    assert.deepEqual((await kit.events(source.id)).slice(2).map((e) => [e.externalEventId, e.projection?.messages]), [[`${second.root.id}:${more.id}`, 1]]);
    await kit.turn(source.id, "retired");
  });

  test("one mission for it, whose worker is let read the conversation and is told where, and nothing else", async () => {
    const { c, source } = await room();
    await kit.give(department("Engineering"), account, [chatKey(contoso, c)]);
    let read = "";
    let input = "";
    kit.scripts.set("[answer it]", async (t) => {
      input = (await t.call("read_file", { path: "/input/request.json" })).text;
      const { conversation: key } = JSON.parse(input) as { conversation: string };
      read = (await t.call("teams_read", { conversation: key })).text;
    });
    const w = await kit.work(source, department("Engineering"), { goal: "[answer it] Read the conversation named in /input/request.json and prepare an answer." });
    const rule = ok<TriggerRuleView>(await kit.rule(kit.ruleDocument(source, w)), 201);
    const missions = async (): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM workforce.missions WHERE account_id = $1", [b.accountId]))[0]?.n);
    const before = await missions();
    for (let i = 0; i < 3; i += 1) say(c, lan);
    await heard();
    const [e] = (await kit.events(source.id)) as [IncomingEventView];
    const [x] = await kit.executions(e.id);
    assert.deepEqual([x?.state, x?.ruleId, x?.departmentId, x?.reason], ["started", rule.id, kit.dept.Engineering, null]);
    const m = await kit.accept(x?.missionId as string);
    assert.deepEqual([m.origin.kind, await missions()], ["trigger", before + 1]);
    assert.deepEqual(JSON.parse(input), { conversation: chatKey(contoso, c), writtenBy: lan.name });
    const { inside } = fenced(read);
    assert.equal(inside.split(SAID).length - 1, 3, "whoever is let read it reads what was written");
    assert.ok(!JSON.stringify(m).includes(SAID));

    // The grant is taken back: the next one starts nothing, and says why.
    await kit.takeBack(department("Engineering"), account);
    say(c, binh);
    await heard();
    const next = (await kit.events(source.id))[1] as IncomingEventView;
    const [refused] = await kit.executions(next.id);
    assert.deepEqual([refused?.state, refused?.reason?.code, refused?.missionId], ["refused", "conversation_not_granted", null]);
    assert.match(refused?.reason?.message ?? "", new RegExp(`Mai may not read "Room ${rooms}" of ann@contoso\\.example`));
    assert.equal(await missions(), before + 1);
    // Switched on again it is held to that at once.
    const off = ok<TriggerRuleView>(await b.send("PATCH", `/api/automation/rules/${rule.id}`, { state: "disabled" }, ifMatch(rule.version)));
    const on = await b.send("PATCH", `/api/automation/rules/${rule.id}`, { state: "enabled" }, ifMatch(off.version));
    assert.deepEqual([on.status, codeOf(on)], [422, "conversation_not_granted"]);
  });

  test("a rule is written only for somebody who is let read it, and a simulation says so", async () => {
    const { c, source } = await room();
    const key = chatKey(contoso, c);
    const sales = await kit.work(source, department("Sales"));
    const r = await kit.rule(kit.ruleDocument(source, sales));
    assert.deepEqual([r.status, codeOf(r)], [422, "conversation_not_granted"]);
    assert.match(JSON.stringify(r.body), new RegExp(`Messages of Room ${rooms} cannot start this work: Sales may not read`), "nobody leads it: the department itself");
    const sample = { type: "TeamsMessageReceived", payload: { conversation: { key }, thread: null, from: { name: "Lan" } } };
    const simulated = async () => ok<{ blockers: string[] }>(await b.send("POST", "/api/automation/rules/simulate", { document: kit.ruleDocument(source, sales), event: sample })).blockers;
    assert.deepEqual((await simulated()).length, 1);
    // One employee by name, let read it by a grant of their own; not another conversation's.
    await kit.give(employee("Khoa"), account, [chatKey(contoso, teams.chat("group", [lan, me], { topic: "Another" }))]);
    const khoa = await kit.work(source, employee("Khoa"), { department: "Sales" });
    assert.equal(codeOf(await kit.rule(kit.ruleDocument(source, khoa))), "conversation_not_granted");
    await kit.give(employee("Khoa"), account, [key]);
    ok(await kit.rule(kit.ruleDocument(source, khoa)), 201);
    assert.equal(codeOf(await kit.rule(kit.ruleDocument(source, sales))), "conversation_not_granted", "theirs is not their department's");
    await kit.give(department("Sales"), account, [key]);
    assert.deepEqual(await simulated(), []);
  });

  test("a rule may be about who wrote, whether they named you, or whether you answered already", async () => {
    const { c, source } = await room();
    await kit.give(department("Sales"), account, [chatKey(contoso, c)]);
    const w = await kit.work(source, department("Sales"));
    ok(await kit.rule(kit.ruleDocument(source, w, { all: [{ field: "from.id", op: "eq", value: lan.objectId }, { field: "answered", op: "eq", value: false }] })), 201);
    say(c, binh);
    await heard();
    say(c, lan);
    kit.later(0.1);
    say(c, me);
    await heard();
    say(c, lan);
    await heard();
    const events = await eventually(() => kit.events(source.id), (list) => list.length === 3 && list.every((e) => e.evaluatedAt !== null));
    assert.deepEqual(events.map((e) => e.matched), [0, 0, 1]);
  });

  test("what Microsoft did not say is found when it is looked through, once", async () => {
    const { c, source } = await room();
    const lost = say(c, lan);
    teams.queue = [];
    kit.later(3);
    await kit.minute();
    assert.deepEqual(await kit.events(source.id), []);
    const [s] = teams.standing().filter((x) => x.resource.startsWith("/users/")) as [GraphSubscription];
    teams.lifecycle(s, "missed");
    await heard(0);
    assert.deepEqual(ids(await kit.events(source.id)), [lost.id]);
    const later = say(c, binh);
    teams.queue = [];
    kit.later(DAY + 1);
    await kit.minute();
    await kit.minute();
    assert.deepEqual(ids(await kit.events(source.id)), [lost.id, later.id]);
  });

  test("a paused source keeps it and starts nothing; a retired one hears nothing", async () => {
    const { c, source } = await room();
    await kit.turn(source.id, "paused");
    const m = say(c, lan);
    await heard();
    assert.deepEqual((await kit.events(source.id)).map((e) => [e.externalEventId, e.state, e.ignoredReason]), [[m.id, "ignored", "source_paused"]]);
    await kit.turn(source.id, "retired");
    const looks = () => h.sql("SELECT object_key, read_to, asks, due_at FROM teams.heard WHERE source_id = $1", [source.id]);
    const before = await looks();
    assert.equal(before.length, 1);
    say(c, lan);
    await heard();
    assert.deepEqual([(await kit.events(source.id)).length, await looks()], [1, before], "nobody is asked to look there");
  });

  test("while its person has the account paused nothing is heard, and then it is", async () => {
    const { c, source } = await room();
    const chats = await chatsSource();
    await move(chats, "pause");
    await eventually(() => conversation(source), (v) => v.hearing.state === "off");
    const m = say(c, lan);
    await heard();
    kit.later(DAY);
    await kit.minute();
    assert.deepEqual(await kit.events(source.id), []);
    await move(chats, "resume");
    await h.app.get(TeamsSubscriptionsService).look();
    await heard();
    assert.deepEqual(ids(await kit.events(source.id)), [m.id]);
    assert.equal((await conversation(source)).hearing.state, "told");
  });

  test("a sign-in that ended costs nothing: what was written meanwhile is heard once it works again", async () => {
    const { c, source } = await room();
    teams.revoke(me);
    const m = say(c, lan);
    await heard();
    await eventually(() => conversation(source), (v) => v.connectionState === "reauth_required");
    await heard();
    assert.deepEqual([await kit.events(source.id), (await conversation(source)).lastError], [[], null]);
    account = await kit.teams(b, me, account.id);
    await h.app.get(TeamsSubscriptionsService).look();
    await heard();
    assert.deepEqual(ids(await kit.events(source.id)), [m.id]);
  });

  test("Microsoft out of reach is said on the source and tried again; a chat they left is asked for once a day", async () => {
    const { c, source } = await room();
    teams.fault((a) => a.method === "GET" && decodeURIComponent(a.url.pathname).includes(c.id), { status: 503, body: "" }, 50);
    const m = say(c, lan);
    await heard();
    assert.match((await conversation(source)).lastError ?? "", /Microsoft Teams/);
    teams.clearFaults();
    await heard(3);
    assert.deepEqual([ids(await kit.events(source.id)), (await conversation(source)).lastError], [[m.id], null]);

    teams.leave(c, me);
    kit.later(DAY + 1);
    await kit.minute();
    assert.ok((await conversation(source)).lastError !== null);
    const before = teams.exchanges.length;
    for (let i = 0; i < 5; i += 1) {
      kit.later(60);
      await kit.minute();
    }
    assert.deepEqual(askedOf(c, before), []);
  });

  test("two servers and a restart: a message is of one event", async () => {
    const { c, source } = await room();
    const second = await kit.another({ dataDir: h.dataDir, database: h.database, signIn: false });
    leaks.listen();
    try {
      const said: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        said.push(say(c, lan).id);
        await teams.deliver();
        kit.later(1.1);
        await kit.minute(h, second);
      }
      assert.deepEqual(ids(await kit.events(source.id)), said);
    } finally {
      await second.close(true);
    }
  });

  test("an account that is removed is heard no more, and its sources say so", async () => {
    const { c, source } = await room();
    say(c, lan);
    await teams.deliver();
    const { version } = await connection();
    ok(await b.send("POST", `/api/today/connections/${account.id}/disconnect`, undefined, ifMatch(version)));
    kit.later(DAY + 1);
    await kit.minute();
    const v = await conversation(source);
    assert.deepEqual([v.connectionState, v.hearing.state, await kit.events(source.id)], ["ended", "off", []]);
    assert.equal(supportSource.kind, "teams_channel");
    assert.equal(teams.asked(/POST .*\/messages/).length, 0, "nothing was written to Teams");
    await leaks.assertNowhere(h, teams.secrets);
  });
});

describe("where Microsoft cannot call this server", () => {
  const kit = new TeamsOffice(PUBLIC_ORIGIN);
  const { microsoft: teams } = kit;
  const contoso = teams.directory("Contoso");
  const me = teams.person(contoso, "ann@contoso.example", "Ann Owner");
  const lan = teams.person(contoso, "lan@contoso.example", "Lan Nguyễn");

  after(async () => {
    await kit.h.close();
    kit.sandbox.disposeRepositories();
  });

  test("a conversation is looked through once a day, and its source says that", async () => {
    kit.goTo("2038-01-05T02:00:00Z");
    await kit.open("Contoso");
    await kit.setUp(kit.b, contoso);
    const c = teams.chat("oneOnOne", [lan, me]);
    const account = await kit.teams(kit.b, me);
    const source = await kit.listen("Lan", account, chatKey(contoso, c));
    assert.deepEqual([source.conversation?.name, source.conversation?.hearing.state], ["Lan Nguyễn", "unreachable"]);
    const m = teams.say(c, lan, "Hi");
    kit.later(60);
    await kit.minute();
    assert.deepEqual(await kit.events(source.id), []);
    kit.later(DAY);
    await kit.minute();
    assert.deepEqual((await kit.events(source.id)).map((e) => e.externalEventId), [m.id]);
  });
});
