// WHEN A PERSON IS REMINDED, AND OF WHAT (0.9.0, P05, F4), through HTTP, against real PostgreSQL and the providers' fakes,
// on a clock the tests move:
//   - a time they chose comes on the server, whether a page is open or not; each thing is told once, by however many
//     servers, across a restart;
//   - what is told was looked at again first: what was closed a few minutes earlier is not told, and what cannot be looked
//     at is said to be so instead of being told or dropped;
//   - what Orbit reminds of by itself -- a due date, a review that waits, a change that matters -- waits for an hour that is
//     not quiet, and is no news when it was so before;
//   - nothing leaves Orbit Web for it: no mission, no model, no write to a provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { TodayBoard, TodayConnectionView, TodayItemDetail, TodayItemView, TodayNotices, TodayReminderView, TodaySourceView } from "@orbit-web/contracts";
import { DecisionRepository } from "../../src/contexts/work/infrastructure/decisions.js";
import type { GitHubPerson, GitHubRepo } from "../../src/testing/fake-github.js";
import { eventually, type Browser, type Harness } from "../../src/testing/harness.js";
import { ifMatch, ok, TodayKit } from "../../src/testing/today-kit.js";

const HCM = "Asia/Ho_Chi_Minh";
const kit = new TodayKit();
const { github } = kit;
const cara = github.person("cara-codes", { name: "Cara" });
const PEOPLE = Array.from({ length: 16 }, (_, i) => github.person(`person-${i + 1}`, { name: `Person ${i + 1}` }));
let places = 0;
const repository = (...readers: GitHubPerson[]): GitHubRepo => github.repository(`acme/repo-${++places}`, { readers: [cara, ...readers] });

interface Someone {
  name: string;
  b: Browser;
  gh: GitHubPerson;
  repo: GitHubRepo;
  source: TodaySourceView;
}

describe("Orbit Today: when a person is reminded, and of what", () => {
  let h: Harness;
  let people = 0;

  // A person of a working day in Ho Chi Minh City (quiet from 19:00 to 07:30), who watches one repository of their own.
  async function someone(): Promise<Someone> {
    const n = people++;
    const gh = PEOPLE[n] as GitHubPerson;
    const name = `person-${n + 1}`;
    const b = await h.as(name, { connect: false });
    await kit.prefer(b, { discoveryOn: false, timezone: HCM });
    const repo = repository(gh);
    const [source] = await kit.watch(b, (await kit.connect(b, gh)) as TodayConnectionView, kit.repo(repo));
    return { name, b, gh, repo, source: source as TodaySourceView };
  }
  const read = (p: Someone): Promise<unknown> => kit.read(p.b, p.source);
  const notices = async (b: Browser): Promise<TodayNotices> => ok(await b.get("/api/today/reminders"));
  const told = async (b: Browser): Promise<string[]> => (await notices(b)).reminders.map((r) => `${r.kind} ${r.title}`).sort();
  const items = async (b: Browser): Promise<TodayItemView[]> => ((x: TodayBoard) => Object.values(x.groups).flatMap((g) => g.items))(ok(await b.get("/api/today?limit=100")));
  const keyOf = async (b: Browser, title: string): Promise<string> => ((await items(b)).find((i) => i.title === title) as TodayItemView).key;
  // The reminders of an account as they are kept.
  const kept = async (b: Browser): Promise<string[]> =>
    (await h.sql("SELECT r.kind, r.state, r.settled_reason, r.round, i.title FROM today.reminders r LEFT JOIN today.items i ON i.id = r.item_id WHERE r.account_id = $1 ORDER BY r.created_at, r.kind, i.title, r.round", [b.accountId])).map((r) => [r.kind, r.title, r.state, ...(r.settled_reason === null ? [] : [`(${r.settled_reason})`])].join(" "));
  const askedFor = async (b: Browser): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM today.sync_runs WHERE account_id = $1 AND reason = 'reminder'", [b.accountId]))[0]?.n);

  before(async () => {
    kit.goTo("2038-01-04T02:00:00Z");
    h = await kit.start();
  });
  after(async () => kit.h.close());

  // ---- the times a person chose --------------------------------------------------------------------------------------------

  test("put off until 13:30 and closed at 13:20: it is looked at again before the time, and only what is still open is told", async () => {
    kit.goTo("2038-01-04T02:00:00Z"); // Monday, 09:00
    const p = await someone();
    const pull = github.work.pullRequest(p.repo, "Closed in time", { by: cara, reviewers: [p.gh] });
    github.work.pullRequest(p.repo, "Still open", { by: cara, reviewers: [p.gh] });
    await read(p);
    for (const title of ["Closed in time", "Still open"]) await kit.plan(p.b, await keyOf(p.b, title), { snooze: { day: "2038-01-04", time: "13:30" } });
    kit.goTo("2038-01-04T06:20:00Z");
    github.work.close(pull);
    kit.goTo("2038-01-04T06:27:00Z");
    await kit.minute();
    assert.deepEqual([await askedFor(p.b), await told(p.b)], [0, []], "there is time");
    // Two minutes before, its source is read: discovery is off, and what is about to be said is asked for all the same.
    kit.goTo("2038-01-04T06:28:30Z");
    await kit.minute();
    assert.equal(await askedFor(p.b), 1);
    assert.deepEqual(await told(p.b), [], "not before its time");
    kit.goTo("2038-01-04T06:30:05Z");
    await kit.minute();
    const now = await notices(p.b);
    assert.deepEqual([now.day, now.timezone], ["2038-01-04", "Asia/Ho_Chi_Minh"]);
    assert.deepEqual([now.unread, now.unchecked, now.reminders.map((r) => [r.kind, r.title, r.label, r.origin, r.place, r.at])], [1, [], [["snooze", "Still open", "#2", "github", `acme/${p.repo.name}`, "2038-01-04T06:30:00.000Z"]]]);
    // The review that waited is not told of a second time by its wait: the person had planned it.
    assert.deepEqual((await kept(p.b)).filter((r) => r.startsWith("snooze")), ["snooze Closed in time cancelled (it ended)", "snooze Still open told"]);
    assert.equal(await askedFor(p.b), 1, "read once for both");
    kit.goTo("2038-01-04T07:30:00Z");
    await kit.minute();
    assert.equal((await notices(p.b)).unread, 1, "and told once");
  });

  test("told once, by two servers at once, and by the one that starts after both", async () => {
    kit.goTo("2038-01-04T08:00:00Z");
    const p = await someone();
    github.work.issue(p.repo, "Call the bank", { by: cara, assignees: [p.gh] });
    await read(p);
    await kit.plan(p.b, await keyOf(p.b, "Call the bank"), { snooze: { minutes: 30 } });
    const second = await kit.another({ dataDir: h.dataDir, database: h.database, signIn: false });
    try {
      kit.goTo("2038-01-04T08:29:00Z");
      await kit.minute(h, second);
      kit.goTo("2038-01-04T08:30:30Z");
      await kit.minute(h, second);
    } finally {
      await second.close(true);
    }
    const [r] = (await notices(p.b)).reminders as [TodayReminderView];
    assert.deepEqual(await told(p.b), ["snooze Call the bank"]);
    h = await kit.restart();
    kit.later(1);
    await kit.minute();
    const b = await h.signIn(p.name);
    const again = await notices(b);
    assert.deepEqual([again.unread, again.reminders.map((x) => [x.id, x.toldAt])], [1, [[r.id, r.toldAt]]]);
    // Read, it is gone; and it does not come back.
    assert.equal(ok<TodayNotices>(await b.send("POST", "/api/today/reminders/read", { ids: [r.id] })).unread, 0);
    kit.later(1);
    await kit.minute();
    assert.equal((await notices(b)).unread, 0);
  });

  test("a time that came while no server ran is told by the next one that starts, once it knows it still holds", async () => {
    kit.goTo("2038-01-04T08:40:00Z");
    const p = await someone();
    github.work.issue(p.repo, "Send the draft", { by: cara, assignees: [p.gh] });
    const gone = github.work.issue(p.repo, "Handled meanwhile", { by: cara, assignees: [p.gh] });
    await read(p);
    for (const title of ["Send the draft", "Handled meanwhile"]) await kit.plan(p.b, await keyOf(p.b, title), { snooze: { minutes: 20 } });
    const { dataDir, database } = h;
    await h.close(true);
    kit.goTo("2038-01-05T02:00:00Z");
    github.work.close(gone);
    // What had been kept of any job is no part of it.
    h = await kit.start({ dataDir, database });
    await h.sql("DELETE FROM workforce.jobs WHERE state = 'done'");
    await kit.minute();
    kit.later(1);
    await kit.minute();
    const b = await h.signIn(p.name);
    assert.deepEqual(await told(b), ["snooze Send the draft"]);
  });

  test("planned otherwise before its time: the first time says nothing, the new one is told", async () => {
    kit.goTo("2038-01-05T03:00:00Z");
    const p = await someone();
    github.work.issue(p.repo, "Write the report", { by: cara, assignees: [p.gh] });
    await read(p);
    const key = await keyOf(p.b, "Write the report");
    await kit.plan(p.b, key, { snooze: { minutes: 30 } });
    await kit.plan(p.b, key, { snooze: null, slot: { day: "2038-01-05", from: "11:00", until: "12:00" } });
    kit.goTo("2038-01-05T03:31:00Z");
    await kit.minute();
    assert.deepEqual(await told(p.b), []);
    kit.goTo("2038-01-05T03:59:00Z");
    await kit.minute();
    kit.goTo("2038-01-05T04:00:30Z");
    await kit.minute();
    assert.deepEqual(await told(p.b), ["slot Write the report"]);
    assert.deepEqual(await kept(p.b), ["snooze Write the report cancelled (planned otherwise)", "slot Write the report told"]);
  });

  test("a decision inside Orbit is not asked for anywhere: told on its minute, and never once it is settled", async () => {
    kit.goTo("2038-01-05T04:30:00Z");
    const p = await someone();
    const decisions = h.app.get(DecisionRepository);
    const missionId = randomUUID();
    await h.sql(
      "INSERT INTO workforce.missions (id, account_id, title, goal, state, created_by, acceptance_mode, acceptance_criteria, deliverables, source_revision_ids, created_at, updated_at) VALUES ($1, $2, 'A mission', 'A mission', 'open', 'a-test', 'owner_review', '[]', '[]', '[]', now(), now())",
      [missionId, p.b.accountId],
    );
    for (const title of ["Which price?", "Which name?"]) {
      await decisions.open({ orbitId: p.b.accountId as string, kind: "information", missionId, assignmentId: null, title, reason: "A reason.", waiting: null, deadline: null, pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null }, dedupKey: `test:${title}` });
      await kit.plan(p.b, await keyOf(p.b, title), { snooze: { minutes: 15 } });
    }
    await decisions.close(p.b.accountId as string, "test:Which name?", "resolved", "Orbit", "owner");
    kit.later(15.5);
    await kit.minute();
    const x = await notices(p.b);
    assert.deepEqual(x.reminders.map((r) => [r.kind, r.title, r.origin, r.place]), [["snooze", "Which price?", "orbit", null]]);
    assert.deepEqual([await askedFor(p.b), (await kept(p.b)).map((r) => r.split(" ").slice(2).join(" "))], [0, ["told", "cancelled (it was settled)"]]);
    // Told, and settled before it was read: there is nothing to say of it any more.
    await decisions.close(p.b.accountId as string, "test:Which price?", "resolved", "49", "owner");
    assert.deepEqual([(await notices(p.b)).unread, await told(p.b)], [0, []]);
  });

  // ---- what cannot be looked at ----------------------------------------------------------------------------------------------

  test("its source does not answer: it is held, and said to be so; told once it is known to hold, or let go of", async () => {
    kit.goTo("2038-01-05T06:00:00Z");
    const p = await someone();
    github.work.issue(p.repo, "Pay the invoice", { by: cara, assignees: [p.gh] });
    await read(p);
    const key = await keyOf(p.b, "Pay the invoice");
    await kit.plan(p.b, key, { snooze: { minutes: 30 } });
    github.fault(new RegExp(`/repos/acme/${p.repo.name}`), { status: 502, body: { message: "Server Error" } }, 50);
    try {
      kit.goTo("2038-01-05T06:28:30Z");
      await kit.minute();
      kit.goTo("2038-01-05T06:30:30Z");
      await kit.minute();
      const x = await notices(p.b);
      assert.deepEqual([x.unread, x.reminders, x.unchecked.map((r) => [r.kind, r.title, r.toldAt, r.behind?.standing, r.behind?.trouble?.code])], [0, [], [["snooze", "Pay the invoice", null, "failing", "provider_unavailable"]]]);
      assert.equal(await askedFor(p.b), 1);
      kit.later(5);
      await kit.minute();
      assert.equal(await askedFor(p.b), 1, "it is not asked for every minute");
      kit.later(12);
      await kit.minute();
      assert.equal(await askedFor(p.b), 2);
    } finally {
      github.clearFaults();
    }
    kit.later(16);
    await kit.minute();
    await kit.minute();
    assert.deepEqual([await told(p.b), (await notices(p.b)).unchecked], [["snooze Pay the invoice"], []]);
  });

  test("what the person may no longer see is held without its name; disconnected, it is over", async () => {
    kit.goTo("2038-01-05T08:00:00Z");
    const p = await someone();
    github.work.issue(p.repo, "The secret title", { by: cara, assignees: [p.gh] });
    await read(p);
    await kit.plan(p.b, await keyOf(p.b, "The secret title"), { snooze: { minutes: 30 } });
    p.repo.readers.delete(p.gh.id);
    kit.goTo("2038-01-05T08:29:00Z");
    await kit.minute();
    kit.goTo("2038-01-05T08:30:30Z");
    await kit.minute();
    const x = await notices(p.b);
    assert.deepEqual([x.unread, x.unchecked.map((r) => [r.title, r.label, r.place, r.behind?.standing])], [0, [[null, null, `acme/${p.repo.name}`, "access_lost"]]]);
    assert.ok(!JSON.stringify(x).includes("secret"));
    const c = (await kit.connection(p.b, "github")) as TodayConnectionView;
    ok(await p.b.send("POST", `/api/today/connections/${c.id}/disconnect`, undefined, ifMatch(c.version)));
    assert.deepEqual([(await notices(p.b)).unchecked, (await kept(p.b)).map((r) => r.split(" (")[1])], [[], ["its connection ended)"]]);
    kit.later(30);
    await kit.minute();
    assert.equal((await notices(p.b)).unread, 0);
  });

  // ---- what Orbit reminds of by itself ------------------------------------------------------------------------------------------

  test("a due date near and past, each once, at an hour that is not quiet; moved, it is another", async () => {
    kit.goTo("2038-01-05T09:00:00Z"); // Tuesday, 16:00
    const p = await someone();
    const issue = github.work.issue(p.repo, "Ship it", { by: cara, assignees: [p.gh], milestone: { title: "v2", dueOn: "2038-01-07T08:00:00Z" } });
    await read(p);
    await kit.minute();
    // Due on Thursday the 7th: near from midnight of the 6th on, which is told at 07:30.
    kit.goTo("2038-01-05T18:00:00Z");
    await kit.minute();
    assert.deepEqual(await told(p.b), [], "01:00 in the night");
    kit.goTo("2038-01-06T00:29:00Z");
    await kit.minute();
    kit.goTo("2038-01-06T00:30:30Z");
    await kit.minute();
    const [r] = (await notices(p.b)).reminders as [TodayReminderView];
    assert.deepEqual([r.kind, r.title, r.due, r.dueAt], ["due_soon", "Ship it", { day: "2038-01-07", at: null, from: "Milestone v2" }, "2038-01-06T00:30:00.000Z"]);
    // The day moves by a week: that is said, the old day is not said to be over, and the new one has its own.
    kit.goTo("2038-01-06T03:00:00Z");
    github.work.edit(issue, { milestone: { title: "v2", dueOn: "2038-01-14T08:00:00Z" } });
    await read(p);
    await kit.minute();
    const moved = (await notices(p.b)).reminders.find((x) => x.kind === "changed") as TodayReminderView;
    assert.deepEqual([moved.title, moved.change?.type, moved.change?.detail], ["Ship it", "due", { from: "2038-01-07", to: "2038-01-14" }]);
    kit.goTo("2038-01-08T00:29:00Z");
    await kit.minute();
    kit.goTo("2038-01-08T00:31:00Z");
    await kit.minute();
    assert.deepEqual((await kept(p.b)).filter((x) => x.startsWith("overdue")), ["overdue Ship it cancelled (not wanted any more)", "overdue Ship it scheduled"]);
    assert.deepEqual(await told(p.b), ["changed Ship it", "due_soon Ship it"]);
  });

  test("a review that waits as long as the person said is told once; reviewed in time, it is not; asked for again, it waits anew", async () => {
    kit.goTo("2038-01-08T02:00:00Z"); // Friday, 09:00
    const p = await someone();
    await read(p);
    kit.later(1);
    const [slow, done] = [github.work.pullRequest(p.repo, "Slow", { by: cara, reviewers: [p.gh] }), github.work.pullRequest(p.repo, "Done in time", { by: cara, reviewers: [p.gh] })];
    kit.later(1);
    await read(p);
    await kit.minute();
    kit.goTo("2038-01-08T05:00:00Z");
    github.work.review(done, p.gh);
    kit.goTo("2038-01-08T05:59:30Z");
    await kit.minute();
    assert.deepEqual(await told(p.b), [], "not four hours yet");
    kit.goTo("2038-01-08T06:01:30Z");
    await kit.minute();
    assert.deepEqual(await told(p.b), ["review_wait Slow"]);
    // Reviewed, and asked for again in the evening: another wait, told on Monday morning.
    kit.goTo("2038-01-08T10:00:00Z");
    github.work.review(slow, p.gh, "CHANGES_REQUESTED");
    await read(p);
    await kit.minute();
    assert.equal((await notices(p.b)).unread, 0, "what was told of the review that is done says nothing any more");
    kit.goTo("2038-01-08T11:00:00Z");
    github.work.request(slow, p.gh, cara);
    await read(p);
    await kit.minute();
    // That it is theirs again is a change that matters; it is 18:00.
    assert.deepEqual(await told(p.b), ["changed Slow"]);
    kit.goTo("2038-01-10T03:00:00Z"); // Sunday
    await kit.minute();
    assert.deepEqual(await told(p.b), ["changed Slow"]);
    kit.goTo("2038-01-11T00:29:00Z");
    await kit.minute();
    kit.goTo("2038-01-11T00:31:00Z");
    await kit.minute();
    assert.deepEqual(await told(p.b), ["changed Slow", "review_wait Slow"]);
  });

  test("what the person waits for moves: they hear of it; so do they not of a new title, nor of what they saw themselves", async () => {
    kit.goTo("2038-01-11T02:00:00Z"); // Monday, 09:00
    const p = await someone();
    const pull = github.work.pullRequest(p.repo, "Waits for Cara", { by: cara, reviewers: [p.gh] });
    const seen = github.work.pullRequest(p.repo, "Looked at", { by: cara, reviewers: [p.gh] });
    await read(p);
    for (const title of ["Waits for Cara", "Looked at"]) await kit.plan(p.b, await keyOf(p.b, title), { waitingOn: "Cara" });
    kit.later(30);
    github.work.edit(pull, { title: "Waits for Cara, renamed" });
    await read(p);
    await kit.minute();
    assert.deepEqual(await told(p.b), []);
    kit.later(30);
    for (const t of [pull, seen]) github.work.push(t);
    await read(p);
    const key = await keyOf(p.b, "Looked at");
    const { upTo } = ok<TodayItemDetail>(await p.b.get(`/api/today/items/${key}`));
    ok(await p.b.send("POST", `/api/today/items/${key}/seen`, { upTo }));
    await kit.minute();
    assert.deepEqual((await notices(p.b)).reminders.map((r) => [r.kind, r.title, r.change?.type]), [["changed", "Waits for Cara, renamed", "head"]]);
    // Opened on its own page, it is read here too.
    const other = await keyOf(p.b, "Waits for Cara, renamed");
    ok(await p.b.send("POST", `/api/today/items/${other}/seen`, { upTo: ok<TodayItemDetail>(await p.b.get(`/api/today/items/${other}`)).upTo }));
    assert.equal((await notices(p.b)).unread, 0);
  });

  test("before a first save, and with reminders turned off, nothing is told but the times the person chose; on again, only what comes", async () => {
    kit.goTo("2038-01-11T04:00:00Z"); // Monday, 11:00
    const n = people++;
    const gh = PEOPLE[n] as GitHubPerson;
    const b = await h.as(`person-${n + 1}`, { connect: false });
    const repo = repository(gh);
    const [source] = (await kit.watch(b, await kit.connect(b, gh), kit.repo(repo))) as [TodaySourceView];
    github.work.issue(repo, "Late already", { by: cara, assignees: [gh], milestone: { title: "v1", dueOn: "2038-01-08T08:00:00Z" } });
    github.work.issue(repo, "Due tomorrow", { by: cara, assignees: [gh], milestone: { title: "v2", dueOn: "2038-01-12T08:00:00Z" } });
    await kit.read(b, source);
    await kit.minute();
    assert.deepEqual(await kept(b), [], "nobody asked for any");
    await kit.plan(b, await keyOf(b, "Late already"), { snooze: { minutes: 30 } });
    kit.later(29);
    await kit.minute();
    kit.later(1.5);
    await kit.minute();
    assert.deepEqual(await told(b), ["snooze Late already"]);

    await kit.prefer(b, { discoveryOn: false, timezone: HCM, remindersOn: false });
    await kit.plan(b, await keyOf(b, "Due tomorrow"), { snooze: { minutes: 30 } });
    kit.later(29);
    await kit.minute();
    kit.later(1.5);
    await kit.minute();
    assert.deepEqual(await told(b), ["snooze Due tomorrow", "snooze Late already"]);
    // On again at 12:01: near since midnight, and over since Saturday, are both no news.
    await kit.prefer(b, { remindersOn: true });
    await kit.minute();
    kit.goTo("2038-01-13T00:29:00Z");
    await kit.minute();
    kit.goTo("2038-01-13T00:31:00Z");
    await kit.minute();
    assert.deepEqual(await told(b), ["overdue Due tomorrow", "snooze Due tomorrow", "snooze Late already"]);
  });

  test("a reminder is one person's: nobody else reads it, or marks it read", async () => {
    kit.goTo("2038-01-13T02:00:00Z");
    const [p, other] = [await someone(), await someone()];
    github.work.issue(p.repo, "Theirs alone", { by: cara, assignees: [p.gh] });
    await read(p);
    await kit.plan(p.b, await keyOf(p.b, "Theirs alone"), { snooze: { minutes: 1 } });
    kit.later(1.1);
    await kit.minute();
    const [r] = (await notices(p.b)).reminders as [TodayReminderView];
    assert.deepEqual((await notices(other.b)).reminders, []);
    ok(await other.b.send("POST", "/api/today/reminders/read", { ids: [r.id] }));
    assert.equal((await notices(p.b)).unread, 1);
    assert.equal((await other.b.send("POST", "/api/today/reminders/read", {})).status, 400);
    const undo = await kit.policy(p.b, "today.read", "deny");
    assert.equal((await p.b.get("/api/today/reminders")).status, 403);
    await undo();
    // A page that is open hears that there is something, and nothing of what it is.
    const stream = await p.b.stream("/api/events");
    await kit.plan(p.b, r.key, { snooze: { minutes: 1 } });
    kit.later(1.1);
    await kit.minute();
    // Put off again, what was told before is read; and it is told anew.
    await eventually(() => notices(p.b), (x) => x.reminders.some((y) => y.id !== r.id));
    assert.deepEqual([(await notices(p.b)).unread, (await notices(p.b)).reminders.length], [1, 1]);
    assert.ok(!JSON.stringify(stream.events).includes("Theirs alone"));
    stream.close();
    // Nothing of it all asked a model, or wrote anywhere.
    for (const table of ["workforce.runs", "workforce.conversation_runs", "executive.turns"]) assert.equal(Number((await h.sql(`SELECT count(*) AS n FROM ${table}`))[0]?.n), 0, table);
    assert.deepEqual(github.writes(), []);
  });
});
