// WHAT SOMEBODY WRITES TO A PERSON IN MICROSOFT TEAMS, IN THEIR TODAY (0.9.0, P05C, F9), through HTTP, against real
// PostgreSQL and a Teams with people in it (testing/fake-teams.ts):
//   - an account that is added brings what was written to its person and not read yet, and nothing they saw, wrote or put
//     away themselves;
//   - a conversation is one thing, however much is written in it, until they answer it, read it, or say here that they are
//     done with it; what is written after that is the next time;
//   - they are told once when somebody writes, and again when a message names them;
//   - it is read as they open it, with their own sign-in; of what was written Orbit Web keeps no more than the beginning of
//     the message that says why, for as long as it waits;
//   - every account of the person's is theirs, and nobody else sees any of it;
//   - nothing is written to Teams, not even that something was read, and no model is asked.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { TodayBoard, TodayConnectionView, TodayConversationView, TodayItemDetail, TodayItemView, TodayNotices, TodayScopePage, TodaySourceView, TodayVisited } from "@orbit-web/contracts";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import type { MicrosoftPerson } from "../../src/testing/fake-microsoft.js";
import type { TeamsChatRoom } from "../../src/testing/fake-teams.js";
import { eventually, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { Leaks } from "../../src/testing/leaks.js";
import { codeOf, ifMatch, ok, TodayKit } from "../../src/testing/today-kit.js";

const HCM = "Asia/Ho_Chi_Minh";
const DAY = 24 * 60;

interface Someone {
  name: string;
  b: Browser;
  me: MicrosoftPerson;
}

describe("what somebody writes to a person in Teams, in their Today", () => {
  const kit = new TodayKit();
  const { microsoft: teams } = kit;
  const leaks = new Leaks();
  const contoso = teams.directory("Contoso");
  const fabrikam = teams.directory("Fabrikam");
  const lan = teams.person(contoso, "lan@contoso.example", "Lan Nguyễn");
  const binh = teams.person(contoso, "binh@contoso.example", "Bình Trần");
  let h: Harness;
  let people = 0;

  // An Orbit Web account, and its person at Contoso: nothing is connected yet.
  async function someone(): Promise<Someone> {
    const name = `person-${++people}`;
    return { name, b: await h.as(name, { connect: false }), me: teams.person(contoso, `${name}@contoso.example`, `Person ${people}`) };
  }
  // ... who added their Teams account, and what was read then.
  async function connected(): Promise<Someone & { c: TodayConnectionView }> {
    const p = await someone();
    return { ...p, c: await add(p.b, p.me) };
  }
  async function add(b: Browser, person: MicrosoftPerson): Promise<TodayConnectionView> {
    const c = await kit.teams(b, person);
    await quiet(b);
    return c;
  }

  // Until nothing of the account is being read, and nothing is asked to be.
  const under = async (b: Browser): Promise<number> =>
    Number((await h.sql("SELECT (SELECT count(*) FROM today.sync_runs WHERE account_id = $1 AND state IN ('queued', 'running')) + (SELECT count(*) FROM today.source_wakes WHERE account_id = $1 AND due_at <= $2) AS n", [b.accountId, kit.now().toISOString()]))[0]?.n);
  async function quiet(b: Browser): Promise<void> {
    await eventually(() => under(b), (n) => n === 0, 20_000);
    // What a reading changed is told of as the last thing of it.
    await h.app.get(JobQueue).drained(20_000);
  }
  // Everything the person watches is read now.
  async function read(p: { b: Browser }): Promise<void> {
    ok(await p.b.send("POST", "/api/today/sync", {}), 202);
    await quiet(p.b);
  }
  const board = async (b: Browser): Promise<TodayBoard> => ok(await b.get("/api/today?limit=100"));
  const waiting = async (b: Browser): Promise<TodayItemView[]> => (await board(b)).groups.today.items;
  const done = async (b: Browser): Promise<(string | undefined)[][]> => (await board(b)).groups.done.items.map((i) => [i.title, i.done?.how]);
  async function only(b: Browser): Promise<TodayItemView> {
    const on = await waiting(b);
    assert.equal(on.length, 1, JSON.stringify(on.map((i) => i.title)));
    return on[0] as TodayItemView;
  }
  const notices = async (b: Browser): Promise<TodayNotices> => ok(await b.get("/api/today/reminders"));
  const told = async (b: Browser): Promise<(string | null)[][]> => (await notices(b)).reminders.map((r) => [r.kind, r.title, String(r.change?.detail.by), r.change?.detail.mention === true ? "names them" : ""]);
  const open = async (b: Browser, key: string): Promise<TodayConversationView> => ok(await b.get(`/api/today/items/${key}/messages`));
  const finish = (b: Browser, key: string, upTo: string | null): Promise<Reply> => b.send("POST", `/api/today/items/${key}/handled`, { upTo });
  const visit = async (b: Browser): Promise<number> => ok<TodayVisited>(await b.send("POST", "/api/today/visit"), 202).looking;
  const chats = async (b: Browser): Promise<TodaySourceView[]> => ok<TodaySourceView[]>(await b.get("/api/today/sources")).filter((s) => s.provider === "microsoft_teams");
  const asked = (of: string): number => teams.asked(new RegExp(`^GET graph\\.microsoft\\.com/v1\\.0/${of}`)).length;

  before(async () => {
    kit.goTo("2027-01-05T02:00:00Z"); // Tuesday, 09:00 in Ho Chi Minh City
    h = await kit.start();
    leaks.listen();
    await kit.setUp(h.owner as Browser, contoso);
  });
  after(async () => {
    leaks.close();
    await h.close();
  });

  test("an account is added: what was written to its person and not read is there, and nothing of the rest", async () => {
    const { b, me } = await someone();
    const lanAlone = teams.chat("oneOnOne", [lan, me]);
    const group = teams.chat("group", [lan, binh, me], { topic: "Release 4.2" });
    const unnamed = teams.chat("group", [lan, binh, me, teams.person(contoso, "cuc@contoso.example", "Cúc"), teams.person(contoso, "dung@contoso.example", "Dũng")]);
    const old = teams.chat("oneOnOne", [binh, me]);
    teams.say(old, binh, "From three weeks ago");
    kit.later(20 * DAY);
    // Read to its end; answered; put away; an empty one; one in which somebody only joined.
    const [seen, answered, hidden, , joined] = [teams.chat("meeting", [lan, me], { topic: "Weekly" }), teams.chat("group", [lan, me], { topic: "Answered" }), teams.chat("group", [binh, me], { topic: "Hidden" }), teams.chat("group", [lan, me], { topic: "Empty" }), teams.chat("group", [lan, me], { topic: "Joined" })];
    teams.say(seen, lan, "Notes are up");
    teams.read(seen, me);
    teams.say(answered, lan, "Is it done?");
    teams.say(answered, me, "Yes");
    teams.say(hidden, binh, "Lunch?");
    teams.hide(hidden, me);
    teams.notes(joined);
    kit.later(1);
    const first = teams.say(lanAlone, lan, "Hi!");
    kit.later(1);
    teams.say(lanAlone, lan, "Could you look at the <quote> & the totals?");
    teams.say(group, binh, "please check the rollout", { mentions: [me] });
    teams.say(group, lan, "Thanks");
    teams.say(unnamed, lan, "Who is in?");

    await add(b, me);
    const x = await board(b);
    assert.deepEqual([x.counts, x.needsYou, x.pressing.message], [{ decide: 0, today: 3, waiting: 0, delegated: 0, done: 0 }, 3, 3]);
    const one = x.groups.today.items.find((i) => i.title === "Lan Nguyễn") as TodayItemView;
    assert.deepEqual(
      { ...one, key: "", talk: null, since: null, checkedAt: null, plan: null },
      {
        key: "", group: "today", tier: "message", origin: "microsoft_teams", kind: "conversation", type: null, label: null, title: "Lan Nguyễn", place: null,
        url: `https://teams.microsoft.com/l/chat/${encodeURIComponent(lanAlone.id)}/0?tenantId=${contoso.id}`,
        state: null, draft: false, reason: "messaged", said: null, author: "Lan Nguyễn", assignee: null, turn: null, waiting: { name: "Lan Nguyễn", employeeId: null }, needs: [], due: null,
        since: null, talk: null, checkedAt: null, unsure: false, mission: null, prepared: null, look: { seen: false, changes: 0 }, notice: false, plan: null, done: null,
      },
    );
    assert.deepEqual(one.talk, { type: "oneOnOne", account: null, messages: 2, lastAt: lanAlone.messages[1]?.at, excerpt: "Could you look at the <quote> & the totals?", mention: false });
    assert.deepEqual(one.since, { at: first.at, basis: "provider" }, "waiting since the first of them");
    const release = x.groups.today.items.find((i) => i.title === "Release 4.2") as TodayItemView;
    // The one that names them says why, though others were written after it.
    assert.deepEqual([release.waiting?.name, release.talk], ["Bình Trần", { type: "group", account: null, messages: 2, lastAt: group.messages[1]?.at, excerpt: "@Person 1 please check the rollout", mention: true }]);
    assert.ok(x.groups.today.items.some((i) => i.title === "Lan Nguyễn, Bình Trần, Cúc +1"), "a group nobody named is called by its people");
    // It was there before they said they want to be told: it waits on the list, and rings no bell.
    assert.deepEqual([(await notices(b)).unread, await told(b)], [0, []]);
    const [source] = await chats(b);
    assert.deepEqual([source?.kind, source?.organization, source?.name, source?.state, source?.syncMinutes, source?.complete], ["teams_chats", me.username, "Chats", "active", DAY, true]);
    assert.ok(Date.parse(source?.nextSyncAt ?? "") - kit.now().getTime() > (DAY - 5) * 60_000, "looked at once a day");
    // Only those in which something may wait were opened.
    assert.deepEqual([seen, answered, hidden, old].map((c) => asked(`chats/${encodeURIComponent(c.id)}`)), [0, 0, 0, 0]);
    await kit.assertOnlyRead();
  });

  test("a conversation is one thing however much is written; its person is told once, and again when a message names them", async () => {
    const p = await connected();
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Hello");
    await read(p);
    const { key } = await only(p.b);
    assert.deepEqual(await told(p.b), [["message", "Lan Nguyễn", "Lan Nguyễn", ""]]);
    for (const text of ["one more", "and one more"]) teams.say(c, lan, text);
    await read(p);
    const again = await only(p.b);
    assert.deepEqual([again.key, again.talk?.messages, again.talk?.excerpt], [key, 3, "and one more"]);
    assert.equal((await told(p.b)).length, 1, "somebody goes on writing: that was told");
    teams.say(c, lan, "are you there?", { mentions: [p.me] });
    await read(p);
    assert.deepEqual(await told(p.b), [["message", "Lan Nguyễn", "Lan Nguyễn", "names them"], ["message", "Lan Nguyễn", "Lan Nguyễn", ""]]);
    assert.equal((await notices(p.b)).unread, 1, "of one thing");
    // Whoever opens it knows.
    const detail = ok<TodayItemDetail>(await p.b.get(`/api/today/items/${key}`));
    assert.deepEqual(detail.history.map((e) => e.type), ["message", "found"]);
    ok(await p.b.send("POST", `/api/today/items/${key}/seen`, { upTo: detail.upTo }));
    assert.equal((await notices(p.b)).unread, 0);
  });

  test("answered or read in Teams it is over, for a day among what was done; what is written next is the next time", async () => {
    const p = await connected();
    const [a, r] = [teams.chat("oneOnOne", [lan, p.me]), teams.chat("oneOnOne", [binh, p.me])];
    teams.say(a, lan, "Can you?");
    teams.say(r, binh, "FYI");
    await read(p);
    const key = (await waiting(p.b)).find((i) => i.title === "Lan Nguyễn")?.key as string;
    kit.later(5);
    teams.say(a, p.me, "Sure");
    teams.read(r, p.me);
    await read(p);
    assert.deepEqual([await waiting(p.b), await done(p.b), (await notices(p.b)).unread], [[], [["Lan Nguyễn", "answered"]], 0], "what was only read is no work done");
    kit.later(5);
    teams.say(a, lan, "One more thing");
    await read(p);
    const next = await only(p.b);
    assert.deepEqual([next.key, next.talk?.messages, next.talk?.excerpt], [key, 1, "One more thing"]);
    assert.deepEqual(ok<TodayItemDetail>(await p.b.get(`/api/today/items/${key}`)).rounds.map((x) => [x.number, x.ended]), [[2, null], [1, "answered"]]);
    // In the middle of a talk they were in five minutes ago: not rung at once.
    assert.equal((await told(p.b)).length, 0);
    kit.later(3.5);
    await kit.minute();
    assert.equal((await told(p.b)).length, 0);
    kit.later(2);
    await kit.minute();
    assert.equal((await told(p.b)).length, 1, "they had not come back to it");
    teams.say(a, p.me, "Done");
    await read(p);
    assert.equal((await done(p.b)).length, 1);
    kit.later(DAY + 1);
    assert.deepEqual(await done(p.b), [], "a day later it is not told of any more");
  });

  test("'Done' ends it here, as far as they were shown it; Teams is told nothing", async () => {
    const p = await connected();
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "The invoice is attached", { attachments: [{ contentType: "reference", name: "invoice.pdf" }] });
    await read(p);
    const { key } = await only(p.b);
    const shown = await open(p.b, key);
    kit.later(1);
    teams.say(c, lan, "And the second one");
    await read(p);
    const unseen = await finish(p.b, key, shown.upTo);
    assert.deepEqual([unseen.status, codeOf(unseen)], [409, "more_was_written"]);
    assert.equal((await waiting(p.b)).length, 1);
    const all = await open(p.b, key);
    const answers = [ok(await finish(p.b, key, all.upTo)), ok(await finish(p.b, key, all.upTo))];
    assert.deepEqual(answers, [{ key, upTo: all.upTo }, { key, upTo: all.upTo }], "said twice, done once");
    assert.deepEqual([await waiting(p.b), await done(p.b), (await notices(p.b)).unread], [[], [["Lan Nguyễn", "handled"]], 0]);
    assert.equal(teams.writes().length, 0);
    // It is still unread in Teams, and stays done here -- also for the next whole reading.
    kit.later(DAY);
    await read(p);
    assert.deepEqual(await waiting(p.b), []);
    kit.later(1);
    teams.say(c, lan, "A new question");
    await read(p);
    const next = await only(p.b);
    assert.deepEqual([next.talk?.messages, next.talk?.excerpt], [1, "A new question"], "what they were done with does not wait again");
  });

  test("only a conversation of theirs is done here, and only as far as time has come", async () => {
    const [p, other] = [await connected(), await connected()];
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Hello");
    await read(p);
    const { key } = await only(p.b);
    const code = async (r: Promise<Reply>): Promise<unknown[]> => ((x) => [x.status, codeOf(x)])(await r);
    const now = kit.now().toISOString();
    assert.deepEqual(await code(finish(other.b, key, now)), [404, "not_found"]);
    assert.deepEqual(await code(other.b.get(`/api/today/items/${key}/messages`)), [404, "not_found"]);
    assert.deepEqual(await code(finish(p.b, `item:${randomUUID()}`, now)), [404, "not_found"]);
    assert.deepEqual(await code(finish(p.b, "orbit:decision:x", now)), [404, "not_found"]);
    assert.deepEqual(await code(finish(p.b, key, "2099-01-01T00:00:00.000Z")), [400, "invalid_request"]);
    assert.deepEqual(await code(p.b.send("POST", `/api/today/items/${key}/handled`, {})), [400, "invalid_request"]);
    assert.deepEqual(await code(p.b.send("POST", `/api/today/items/${key}/handled`, { upTo: now, all: true })), [400, "invalid_request"]);
    assert.equal((await h.anonymous.get(`/api/today/items/${key}/messages`)).status, 401);
    // What is at another provider ends there.
    const gh = kit.github.person(`${p.name}-gh`);
    const repo = kit.github.repository(`acme/${p.name}`, { readers: [gh] });
    kit.github.work.issue(repo, "An issue", { by: gh, assignees: [gh] });
    const [source] = await kit.watch(p.b, await kit.connect(p.b, gh), kit.repo(repo));
    await kit.read(p.b, source as TodaySourceView);
    const issue = (await waiting(p.b)).find((i) => i.kind === "issue")?.key as string;
    assert.deepEqual(await code(finish(p.b, issue, now)), [422, "not_a_conversation"]);
    assert.deepEqual(await code(p.b.get(`/api/today/items/${issue}/messages`)), [422, "not_a_conversation"]);
  });

  test("it is read as it is opened: whose each message is, what waits, and nothing Teams' own words would do", async () => {
    const p = await connected();
    const c = teams.chat("group", [lan, binh, p.me], { topic: "Budget" });
    for (let i = 1; i <= 33; i += 1) teams.say(c, lan, `earlier ${i}`);
    teams.say(c, p.me, "My answer");
    const gone = teams.say(c, binh, "A mistake");
    teams.delete(c, gone);
    teams.notes(c);
    teams.notes(c, "Build bot", "build 7 passed");
    kit.later(1);
    teams.say(c, binh, "", { html: `<p>See <a href="javascript:alert(1)">this</a></p><script>steal()</script><p><img src="https://x.example/p.png"><emoji alt="👍"></emoji></p><ul><li>one</li><li>two</li></ul>`, attachments: [{ contentType: "reference", name: "plan.docx" }, { contentType: "messageReference", name: "" }] });
    teams.say(c, lan, `${"long ".repeat(2000)}end`, { mentions: [p.me] });
    await read(p);
    const { key } = await only(p.b);
    const x = await open(p.b, key);
    assert.deepEqual([x.key, x.messages.length, x.more, x.upTo], [key, 30, true, c.messages.at(-1)?.at]);
    const last = x.messages.slice(-5).map((m) => [m.by, m.mine, m.waits, m.mention, m.text?.slice(0, 40) ?? null, m.cut, m.attachments]);
    assert.deepEqual(last, [
      [p.me.name, true, false, false, "My answer", false, 0],
      ["Bình Trần", false, false, false, null, false, 0],
      [null, false, false, false, "build 7 passed", false, 0],
      ["Bình Trần", false, true, false, "See this\n[picture]👍\n- one\n- two", false, 1],
      ["Lan Nguyễn", false, true, true, `@${p.me.name} ${"long ".repeat(9)}`.slice(0, 40), true, 0],
    ]);
    assert.ok(!JSON.stringify(x).includes("steal"));
    // Kept: the beginning of the one that says why, and nothing of the others, in no table and no log.
    await leaks.assertNowhere(h, ["earlier 33", "My answer", "A mistake", "build 7 passed", "- one", `${"long ".repeat(60)}`]);
    assert.equal((await h.sql("SELECT talk_excerpt FROM today.items WHERE id = $1", [key.slice("item:".length)]))[0]?.talk_excerpt?.toString().length, 200);
    // Over, and nothing is left of it.
    ok(await finish(p.b, key, x.upTo));
    await leaks.assertNowhere(h, [`@${p.me.name} long`]);
  });

  test("a conversation that cannot be read now says why: the sign-in, a chat they left, Microsoft itself", async () => {
    const p = await connected();
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Hello");
    await read(p);
    const { key } = await only(p.b);
    const at = async (): Promise<unknown[]> => ((r) => [r.status, codeOf(r)])(await p.b.get(`/api/today/items/${key}/messages`));
    teams.fault(/GET graph\.microsoft\.com\/v1\.0\/chats\//, { status: 503, body: { error: { code: "ServiceUnavailable", message: "Try later" } } });
    assert.deepEqual(await at(), [503, "provider_unavailable"]);
    teams.fault(/GET graph\.microsoft\.com\/v1\.0\/chats\//, "drop");
    assert.deepEqual(await at(), [503, "provider_unavailable"]);
    teams.leave(c, p.me);
    assert.deepEqual(await at(), [403, "provider_forbidden"]);
    await read(p);
    assert.deepEqual([await waiting(p.b), await done(p.b)], [[], []], "they are not in it any more: it is over, and no work of theirs");
    const d = teams.chat("oneOnOne", [binh, p.me]);
    teams.say(d, binh, "Hi");
    await read(p);
    const other = (await only(p.b)).key;
    teams.revoke(p.me);
    const r = await p.b.get(`/api/today/items/${other}/messages`);
    assert.deepEqual([r.status, codeOf(r)], [409, "connection_reauth_required"]);
  });

  test("every account of a person's is theirs: each conversation says which it came to, and what they write as another is theirs", async () => {
    const p = await connected();
    const elsewhere = teams.person(fabrikam, `${p.name}@fabrikam.example`, "Their other name");
    const both = teams.chat("group", [lan, p.me, elsewhere], { topic: "Both" });
    teams.say(both, elsewhere, "I am in here twice");
    const there = teams.chat("oneOnOne", [teams.person(fabrikam, "mia@fabrikam.example", "Mia"), elsewhere]);
    teams.say(there, there.members[0]?.person as MicrosoftPerson, "Hi from Fabrikam");
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Hello");
    await add(p.b, elsewhere);
    await read(p);
    assert.deepEqual((await waiting(p.b)).map((i) => [i.title, i.talk?.account]).sort(), [["Lan Nguyễn", p.me.username], ["Mia", elsewhere.username]], "what they wrote as the other does not wait for them");
    teams.say(both, lan, "which one of you?", { mentions: [elsewhere] });
    await read(p);
    const twice = (await waiting(p.b)).filter((i) => i.title === "Both");
    assert.deepEqual(twice.map((i) => [i.talk?.account, i.talk?.mention]).sort(), [[p.me.username, true], [elsewhere.username, true]].sort(), "it waits in each, and names them in both");
    assert.deepEqual((await waiting(p.b)).filter((i) => i.title === "Mia").map((i) => i.url?.split("tenantId=")[1]), [fabrikam.id]);
  });

  test("two people in one chat: each has their own, and sees nothing of the other's", async () => {
    const [p, q] = [await connected(), await connected()];
    const c = teams.chat("group", [lan, p.me, q.me], { topic: "Us" });
    teams.say(c, lan, "Who takes it?");
    await Promise.all([read(p), read(q)]);
    const [mine, theirs] = [await only(p.b), await only(q.b)];
    assert.notEqual(mine.key, theirs.key);
    teams.say(c, p.me, "Me");
    await Promise.all([read(p), read(q)]);
    assert.deepEqual(await waiting(p.b), []);
    const left = await only(q.b);
    assert.deepEqual([left.talk?.messages, left.talk?.excerpt], [2, "Me"], "for the other one it is one more message");
  });

  test("one the person planned something with stays after it was read, until nothing is planned with it", async () => {
    const p = await connected();
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Can you send the report by Friday?");
    await read(p);
    const { key } = await only(p.b);
    await kit.plan(p.b, key, { pinned: true });
    teams.read(c, p.me);
    kit.later(3);
    assert.equal(await visit(p.b), 1);
    await quiet(p.b);
    const kept = await only(p.b);
    assert.deepEqual([kept.key, kept.talk, kept.waiting], [key, { type: "oneOnOne", account: null, messages: 0, lastAt: null, excerpt: null, mention: false }, null]);
    kit.later(30);
    teams.say(c, lan, "Or Thursday?");
    await read(p);
    assert.deepEqual([(await only(p.b)).talk?.messages, (await told(p.b)).length], [1, 1], "what was told before they pinned it is read; this is news");
    teams.read(c, p.me);
    kit.later(3);
    await kit.plan(p.b, key, { pinned: false });
    await quiet(p.b);
    assert.deepEqual(await waiting(p.b), [], "nothing is planned with it any more, and they read it");
  });

  test("when they come back, what is on their list is looked at again, each by itself, and not every time", async () => {
    const p = await connected();
    const [a, z] = [teams.chat("oneOnOne", [lan, p.me]), teams.chat("oneOnOne", [binh, p.me])];
    teams.say(a, lan, "Hello");
    teams.say(z, binh, "Hello");
    await read(p);
    teams.read(a, p.me);
    assert.equal(await visit(p.b), 0, "it was looked at a moment ago");
    kit.later(3);
    const lists = asked("me/chats");
    assert.equal(await visit(p.b), 2);
    await quiet(p.b);
    assert.equal((await only(p.b)).title, "Bình Trần");
    assert.equal(asked("me/chats"), lists, "the whole list is not asked for");
    assert.equal(await visit(p.b), 0);
    await kit.prefer(p.b, { discoveryOn: false });
    kit.later(3);
    assert.equal(await visit(p.b), 0, "nothing is read by itself");
  });

  test("a time to come back to it: it is looked at again first, and told only if it still waits", async () => {
    kit.goTo("2027-02-02T02:00:00Z"); // 09:00
    const p = await connected();
    await kit.prefer(p.b, { timezone: HCM });
    const [a, z] = [teams.chat("oneOnOne", [lan, p.me]), teams.chat("oneOnOne", [binh, p.me])];
    teams.say(a, lan, "Hello");
    teams.say(z, binh, "Hello");
    await read(p);
    for (const i of await waiting(p.b)) await kit.plan(p.b, i.key, { snooze: { day: "2027-02-02", time: "13:30" } });
    assert.deepEqual((await board(p.b)).counts, { decide: 0, today: 0, waiting: 2, delegated: 0, done: 0 });
    kit.goTo("2027-02-02T06:20:00Z");
    teams.say(a, p.me, "Answered at 13:20");
    kit.goTo("2027-02-02T06:28:30Z");
    await kit.minute();
    kit.goTo("2027-02-02T06:30:05Z");
    await kit.minute();
    assert.deepEqual((await notices(p.b)).reminders.filter((r) => r.kind === "snooze").map((r) => r.title), ["Bình Trần"]);
  });

  test("at night it waits for the morning; before the person said when their day is, it is told at once", async () => {
    kit.goTo("2027-02-03T15:00:00Z"); // 22:00
    const [p, q] = [await connected(), await connected()];
    await kit.prefer(p.b, { timezone: HCM });
    for (const x of [p, q]) teams.say(teams.chat("oneOnOne", [lan, x.me]), lan, "Are you awake?");
    await Promise.all([read(p), read(q)]);
    assert.deepEqual([(await waiting(p.b)).length, await told(p.b), (await told(q.b)).length], [1, [], 1]);
    kit.goTo("2027-02-04T00:29:00Z"); // 07:29
    await kit.minute();
    kit.goTo("2027-02-04T00:30:30Z");
    await kit.minute();
    assert.equal((await told(p.b)).length, 1);
  });

  test("a message that is taken back does not wait; nobody answered it either", async () => {
    const p = await connected();
    const c = teams.chat("oneOnOne", [lan, p.me]);
    const m = teams.say(c, lan, "Wrong person");
    await read(p);
    teams.delete(c, m);
    await read(p);
    assert.deepEqual([await waiting(p.b), await done(p.b)], [[], []]);
    assert.equal((await kit.items(p.b))[0]?.status, "request_withdrawn");
    await leaks.assertNowhere(h, ["Wrong person"]);
  });

  test("a long list is read a page at a time; when the last page fails, what was found stays and nothing is concluded of the rest", async () => {
    const p = await someone();
    const rooms: TeamsChatRoom[] = [];
    for (let i = 1; i <= 120; i += 1) {
      const c = teams.chat("group", [lan, p.me], { topic: `Room ${String(i).padStart(3, "0")}` });
      teams.say(c, lan, `Message ${i}`);
      rooms.push(c);
    }
    const c = await add(p.b, p.me);
    assert.equal((await board(p.b)).counts.today, 120);
    teams.read(rooms[0] as TeamsChatRoom, p.me);
    teams.say(teams.chat("group", [binh, p.me], { topic: "Newest" }), binh, "Hi");
    const [source] = await chats(p.b);
    teams.fault((a) => a.url.pathname.endsWith("/me/chats") && a.url.searchParams.get("$skiptoken") === "100", { status: 503, body: { error: { code: "ServiceUnavailable", message: "Try later" } } }, 9);
    await read(p);
    const x = await board(p.b);
    assert.deepEqual([x.counts.today, x.coverage.complete, x.coverage.behind.map((s) => s.standing)], [121, false, ["failing"]], "the one that was read is not concluded of yet");
    teams.clearFaults();
    kit.later(60);
    await read(p);
    assert.deepEqual([(await board(p.b)).counts.today, (await board(p.b)).coverage.complete], [120, true]);
    assert.equal((await kit.source(p.b, (source as TodaySourceView).id)).failures, 0);
    ok(await p.b.send("POST", `/api/today/connections/${c.id}/disconnect`, undefined, ifMatch(c.version)));
  });

  test("an account that is removed takes all of it along, also what was being read just then", async () => {
    const p = await connected();
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Something private 4711");
    await read(p);
    const { key } = await only(p.b);
    teams.say(c, lan, "Something private 4712");
    const held = teams.hold(new RegExp(`GET graph\\.microsoft\\.com/v1\\.0/chats/${encodeURIComponent(c.id)}/messages`));
    try {
      ok(await p.b.send("POST", "/api/today/sync", {}), 202);
      await held.reached;
      ok(await p.b.send("POST", `/api/today/connections/${p.c.id}/disconnect`, undefined, ifMatch(p.c.version)));
    } finally {
      held.release();
    }
    await quiet(p.b);
    assert.deepEqual([(await board(p.b)).counts, await chats(p.b), (await notices(p.b)).reminders.map((r) => r.title)], [{ decide: 0, today: 0, waiting: 0, delegated: 0, done: 0 }, [], []]);
    assert.equal((await p.b.get(`/api/today/items/${key}/messages`)).status, 404);
    await leaks.assertNowhere(h, ["Something private 4711", "Something private 4712"]);
    assert.equal(await visit(p.b), 0);
  });

  test("a policy that lets nothing be read is kept to: no look, no visit, no message is opened", async () => {
    const p = await connected();
    const c = teams.chat("oneOnOne", [lan, p.me]);
    teams.say(c, lan, "Hello");
    await read(p);
    const { key } = await only(p.b);
    const back = await kit.policy(p.b, "today.sync", "deny");
    kit.later(3);
    const before = teams.exchanges.length;
    assert.deepEqual([codeOf(await p.b.send("POST", "/api/today/visit")), codeOf(await p.b.send("POST", "/api/today/sync", {}))], ["policy_denied", "policy_denied"]);
    assert.equal(teams.exchanges.length, before);
    await back();
    const again = await kit.policy(p.b, "today.read", "deny");
    assert.equal(codeOf(await p.b.get(`/api/today/items/${key}/messages`)), "policy_denied");
    assert.equal(teams.exchanges.length, before);
    await again();
  });

  // ---- channels --------------------------------------------------------------------------------------------------------------

  test("a channel is watched once Microsoft allows it: what names its person there is theirs until they answer or are done", async () => {
    const p = await connected();
    const team = teams.team(contoso, "Platform", [lan, binh, p.me]);
    const [general, support, closed] = [teams.channel(team, "General"), teams.channel(team, "Support"), teams.channel(team, "Closed", { archived: true })];
    teams.channel(teams.team(contoso, "Not theirs", [lan]), "Secret");
    const scopes = (of = ""): Promise<Reply> => p.b.get(`/api/today/connections/${p.c.id}/scopes${of}`);
    const refused = await scopes();
    assert.deepEqual([refused.status, codeOf(refused), (refused.body as { error: { details: unknown } }).error.details], [403, "provider_forbidden", { reason: "channels_not_allowed" }]);
    const blind = await p.b.send("POST", "/api/today/sources", { connectionId: p.c.id, scopes: [kit.teamsChannel(support)] });
    assert.deepEqual((ok<{ refused: { code: string }[] }>(blind)).refused.map((r) => r.code), ["channels_not_allowed"]);
    // The person allows it at Microsoft, with the same account.
    await kit.teams(p.b, p.me, p.c.id, true);
    await quiet(p.b);
    const top = ok<TodayScopePage>(await scopes());
    assert.deepEqual([top.organizations, top.scopes], [[{ id: team.id, name: "Platform" }], []]);
    const inside = ok<TodayScopePage>(await scopes(`?organization=${team.id}`));
    assert.deepEqual(inside.scopes.map((s) => [s.kind, s.organization, s.name, s.archived]), [["teams_channel", "Platform", "General", false], ["teams_channel", "Platform", "Support", false], ["teams_channel", "Platform", "Closed", true]]);
    void [general, closed];

    const named = teams.post(support, lan, "can you take this ticket?", { subject: "Ticket 88", mentions: [p.me] });
    teams.reply(support, named, binh, "I can help");
    const talk = teams.post(support, lan, "Lunch is at noon", { mentions: ["everyone"] });
    teams.reply(support, talk, p.me, "ok");
    const [source] = await kit.watch(p.b, p.c, kit.teamsChannel(support));
    await quiet(p.b);
    const x = await only(p.b);
    assert.deepEqual([x.title, x.place, x.reason, x.waiting?.name, x.talk], ["Ticket 88", "Platform/Support", "mentioned", "Lan Nguyễn", { type: "channel", account: null, messages: 1, lastAt: named.root.at, excerpt: `@${p.me.name} can you take this ticket?`, mention: true }]);
    assert.equal(x.url, `https://teams.microsoft.com/l/message/${encodeURIComponent(support.id)}/${named.root.id}?tenantId=${contoso.id}&groupId=${team.id}&parentMessageId=${named.root.id}`);
    assert.deepEqual((await open(p.b, x.key)).messages.map((m) => [m.by, m.waits]), [["Lan Nguyễn", true], ["Bình Trần", false]]);
    // Microsoft says of no channel how far somebody read it: it stays until they answer, or say here that they are done.
    kit.later(3);
    await visit(p.b);
    await quiet(p.b);
    assert.equal((await waiting(p.b)).length, 1);
    teams.reply(support, named, p.me, "Taken");
    await kit.read(p.b, source as TodaySourceView);
    assert.deepEqual([await waiting(p.b), await done(p.b)], [[], [["Ticket 88", "answered"]]]);
    kit.later(1);
    teams.reply(support, named, lan, "thank you!");
    await kit.read(p.b, source as TodaySourceView);
    assert.deepEqual(await waiting(p.b), [], "nobody is named");
    kit.later(1);
    teams.reply(support, named, lan, "one more", { mentions: [p.me] });
    await kit.read(p.b, source as TodaySourceView);
    const next = await only(p.b);
    ok(await finish(p.b, next.key, (await open(p.b, next.key)).upTo));
    await kit.read(p.b, source as TodaySourceView);
    assert.deepEqual(await waiting(p.b), []);
    await kit.assertOnlyRead();
  });

  test("a channel they may not see any more says so, and shows nothing of it; the chats go on", async () => {
    const p = await connected();
    await kit.teams(p.b, p.me, p.c.id, true);
    const team = teams.team(contoso, "Project X", [lan, p.me]);
    const channel = teams.channel(team, "Plans");
    teams.post(channel, lan, "look at this", { mentions: [p.me] });
    const [source] = await kit.watch(p.b, p.c, kit.teamsChannel(channel));
    await quiet(p.b);
    assert.equal((await waiting(p.b)).length, 1);
    team.members.delete(p.me);
    const run = await kit.read(p.b, source as TodaySourceView);
    assert.equal(run.state, "failed");
    const lost = await kit.source(p.b, (source as TodaySourceView).id);
    assert.deepEqual([lost.state, (await waiting(p.b)).length], ["access_lost", 0]);
    teams.say(teams.chat("oneOnOne", [lan, p.me]), lan, "Still here");
    await read(p);
    assert.equal((await waiting(p.b)).length, 1);
    // Their chats come with the account: they are not removed by themselves, and are looked at once a day.
    const [own] = (await chats(p.b)).filter((s) => s.kind === "teams_chats");
    const removed = await kit.move(p.b, own as TodaySourceView, "remove");
    assert.deepEqual([removed.status, codeOf(removed)], [409, "comes_with_account"]);
    const paced = await p.b.send("PATCH", `/api/today/sources/${(own as TodaySourceView).id}`, { syncMinutes: 5 }, ifMatch((own as TodaySourceView).version));
    assert.deepEqual([paced.status, codeOf(paced)], [409, "once_a_day"]);
    const paused = ok<TodaySourceView>(await kit.move(p.b, own as TodaySourceView, "pause"));
    assert.equal(paused.state, "paused");
    ok(await kit.move(p.b, own as TodaySourceView, "resume"));
    await quiet(p.b);
  });

  test("nothing anybody wrote, and no sign-in of theirs, is in a log or a stream", async () => {
    await leaks.assertNowhere(h, teams.secrets);
    const wrote = teams.chats.flatMap((c) => c.messages.map((m) => m.html.replace(/<[^>]+>/g, "").trim())).filter((t) => t.length > 12);
    assert.deepEqual(wrote.filter((t) => leaks.logged.join("\n").includes(t)), []);
    await kit.assertOnlyRead();
  });
});
