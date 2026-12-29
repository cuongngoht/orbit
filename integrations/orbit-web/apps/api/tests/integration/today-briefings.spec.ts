// THE BRIEFING OF A WORKING DAY (0.9.0, P05, F4), through HTTP, against real PostgreSQL and the providers' fakes, on a clock
// the tests move:
//   - one for each working day, at the person's own hour: by however many servers, after the power went, with its job
//     cleared away, and through a change of the hour, the zone or the clock;
//   - the first says how things stand; the next say what happened since each source could last be shown, so what happened
//     while one was away is said when it is back, once;
//   - it keeps references: read later, it names only what the person may see then;
//   - it asks no model, makes no mission and writes to no provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { TodayBoard, TodayBriefingPage, TodayBriefingSection, TodayBriefingView, TodayConnectionView, TodayNotices, TodayPreferencesView, TodaySourceView } from "@orbit-web/contracts";
import { TODAY_BRIEFING_JOB, TodayBriefingMaker } from "../../src/contexts/today/application/briefing-maker.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { DecisionRepository } from "../../src/contexts/work/infrastructure/decisions.js";
import type { GitHubPerson, GitHubRepo } from "../../src/testing/fake-github.js";
import type { Browser, Harness } from "../../src/testing/harness.js";
import { ifMatch, ok, TodayKit } from "../../src/testing/today-kit.js";

const HCM = "Asia/Ho_Chi_Minh";
const kit = new TodayKit();
const { github } = kit;
const cara = github.person("cara-codes", { name: "Cara" });
const PEOPLE = Array.from({ length: 12 }, (_, i) => github.person(`person-${i + 1}`, { name: `Person ${i + 1}` }));
let places = 0;
const repository = (...readers: GitHubPerson[]): GitHubRepo => github.repository(`acme/repo-${++places}`, { readers: [cara, ...readers] });

interface Someone {
  name: string;
  b: Browser;
  gh: GitHubPerson;
  connection: TodayConnectionView;
}

describe("Orbit Today: the briefing of a working day", () => {
  let h: Harness;
  let people = 0;

  // A person whose day begins at 08:00 in Ho Chi Minh City (01:00 UTC), signed in at GitHub.
  async function someone(o: Parameters<TodayKit["prefer"]>[1] = {}): Promise<Someone> {
    const n = people++;
    const gh = PEOPLE[n] as GitHubPerson;
    const name = `person-${n + 1}`;
    const b = await h.as(name, { connect: false });
    await kit.prefer(b, { discoveryOn: false, timezone: HCM, ...o });
    return { name, b, gh, connection: await kit.connect(b, gh) };
  }
  const watch = async (p: Someone, r: GitHubRepo): Promise<TodaySourceView> => (await kit.watch(p.b, p.connection, kit.repo(r)))[0] as TodaySourceView;
  const issue = (r: GitHubRepo, title: string, p: Someone, dueOn?: string) => github.work.issue(r, title, { by: cara, assignees: [p.gh], ...(dueOn === undefined ? {} : { milestone: { title: "v2", dueOn } }) });
  const periods = async (b: Browser): Promise<string[]> => ok<TodayBriefingPage>(await b.get("/api/today/briefings")).briefings.map((x) => x.period);
  const briefing = async (b: Browser, period: string): Promise<TodayBriefingView> => ok(await b.get(`/api/today/briefings/${period}`));
  const named = (x: TodayBriefingView, section: TodayBriefingSection): (string | null)[] => x.parts.find((s) => s.section === section)?.lines.map((l) => l.item?.title ?? l.title) ?? [];
  const next = async (b: Browser): Promise<TodayPreferencesView["nextBriefing"]> => ok<TodayPreferencesView>(await b.get("/api/today/preferences")).nextBriefing;
  // The minute a day's briefing is due in Ho Chi Minh City, and what is done in it.
  const at = async (day: string, ...servers: Harness[]): Promise<void> => {
    kit.goTo(`${day}T01:00:10Z`);
    await kit.minute(...servers);
  };

  async function decide(b: Browser, title: string): Promise<void> {
    const missionId = randomUUID();
    await h.sql(
      "INSERT INTO workforce.missions (id, account_id, title, goal, state, created_by, acceptance_mode, acceptance_criteria, deliverables, source_revision_ids, created_at, updated_at) VALUES ($1, $2, 'A mission', 'A mission', 'open', 'a-test', 'owner_review', '[]', '[]', '[]', now(), now())",
      [missionId, b.accountId],
    );
    await h.app.get(DecisionRepository).open({ orbitId: b.accountId as string, kind: "information", missionId, assignmentId: null, title, reason: "A reason.", waiting: null, deadline: null, pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null }, dedupKey: `test:${title}` });
  }

  before(async () => {
    kit.goTo("2038-01-04T02:00:00Z");
    h = await kit.start();
  });
  after(async () => kit.h.close());

  test("at the person's hour, once, by two servers: the first says how things stand", async () => {
    kit.goTo("2038-01-04T02:00:00Z"); // Monday, 09:00
    const p = await someone();
    const r = repository(p.gh);
    issue(r, "Late", p, "2038-01-04T08:00:00Z");
    issue(r, "Due today", p, "2038-01-05T08:00:00Z");
    issue(r, "Some time", p);
    github.work.pullRequest(r, "Round half up", { by: cara, reviewers: [p.gh] });
    const s = await watch(p, r);
    await kit.read(p.b, s);
    await decide(p.b, "Which price point?");
    await kit.minute();
    assert.deepEqual([await periods(p.b), await next(p.b)], [[], { at: "2038-01-05T01:00:00.000Z", period: "2038-01-05" }], "today's hour was over when they turned it on");
    kit.goTo("2038-01-05T00:59:30Z");
    await kit.read(p.b, s);
    await kit.minute();
    assert.deepEqual(await periods(p.b), []);

    const second = await kit.another({ dataDir: h.dataDir, database: h.database, signIn: false });
    try {
      await at("2038-01-05", h, second);
    } finally {
      await second.close(true);
    }
    assert.deepEqual([await periods(p.b), await next(p.b)], [["2038-01-05"], { at: "2038-01-06T01:00:00.000Z", period: "2038-01-06" }]);
    const x = await briefing(p.b, "2038-01-05");
    assert.deepEqual([x.first, x.since, x.timezone, x.dueAt, x.needsYou, x.news, x.complete, x.readAt], [true, null, HCM, "2038-01-05T01:00:00.000Z", 5, { new: 0, changed: 0, done: 0 }, true, null]);
    assert.equal(x.day, "2038-01-05");
    assert.deepEqual(x.top.map((l) => [l.item?.title ?? l.title, l.tier]), [["Which price point?", "blocking"], ["Late", "overdue"], ["Due today", "due_today"]]);
    assert.deepEqual(x.parts.map((s) => [s.section, s.total]), [["decide", 1], ["overdue", 1], ["due_today", 1], ["review", 1]]);
    assert.deepEqual([x.sources.watched, x.sources.updated, x.sources.behind], [1, 1, []]);
    // It is announced until it is read, on the list and beside the reminders.
    assert.deepEqual(ok<TodayNotices>(await p.b.get("/api/today/reminders")).briefing, { id: x.id, period: "2038-01-05" });
    assert.equal(ok<TodayBoard>(await p.b.get("/api/today")).briefing?.id, x.id);
    const read = ok<{ readAt: string | null }>(await p.b.send("POST", "/api/today/briefings/2038-01-05/read"));
    assert.ok(read.readAt !== null);
    assert.equal(ok<TodayNotices>(await p.b.get("/api/today/reminders")).briefing, null);
    assert.equal(ok<{ readAt: string }>(await p.b.send("POST", "/api/today/briefings/2038-01-05/read")).readAt, read.readAt, "read once");
    // Nothing of a provider's is in what is kept.
    const [row] = await h.sql("SELECT document FROM today.briefings WHERE account_id = $1", [p.b.accountId]);
    assert.ok(!/Late|Round half up|acme/.test(JSON.stringify(row?.document)));
  });

  test("the next ones say what became theirs, what changed and what ended since, each once", async () => {
    kit.goTo("2038-01-05T02:00:00Z"); // Tuesday
    const p = await someone();
    const r = repository(p.gh);
    const [changes, ends] = [issue(r, "Changes", p), issue(r, "Ends", p)];
    issue(r, "Stays", p);
    const s = await watch(p, r);
    await kit.read(p.b, s);
    kit.goTo("2038-01-06T00:59:00Z");
    await kit.read(p.b, s);
    await at("2038-01-06");
    assert.deepEqual((await briefing(p.b, "2038-01-06")).news, { new: 0, changed: 0, done: 0 });

    kit.goTo("2038-01-06T05:00:00Z");
    github.work.edit(changes, { title: "Changes a lot" });
    github.work.close(ends);
    issue(r, "New since", p);
    const passing = issue(r, "Came and went", p);
    await kit.read(p.b, s);
    kit.later(10);
    github.work.close(passing);
    kit.goTo("2038-01-07T00:59:00Z");
    await kit.read(p.b, s);
    await at("2038-01-07");
    const x = await briefing(p.b, "2038-01-07");
    assert.deepEqual([x.first, x.news], [false, { new: 1, changed: 1, done: 2 }]);
    assert.ok(x.since !== null && x.since.startsWith("2038-01-06T01:00"));
    assert.deepEqual([named(x, "new"), named(x, "changed"), named(x, "done").sort()], [["New since"], ["Changes a lot"], ["Came and went", "Ends"]]);
    const changed = x.parts.find((s) => s.section === "changed")?.lines[0];
    assert.deepEqual(changed?.changes.map((c) => [c.type, c.detail]), [["title", { from: "Changes", to: "Changes a lot" }]]);
    assert.deepEqual(x.parts.find((s) => s.section === "done")?.lines.map((l) => l.ended?.how), ["closed", "closed"]);
    // Nothing happened after it: the one after says none of that again.
    kit.goTo("2038-01-08T00:59:00Z");
    await kit.read(p.b, s);
    await at("2038-01-08");
    assert.deepEqual((await briefing(p.b, "2038-01-08")).news, { new: 0, changed: 0, done: 0 });
  });

  test("a source that was away: it is named, nothing of it is guessed, and what happened there is said the day it is back", async () => {
    kit.goTo("2038-01-10T02:00:00Z"); // Sunday
    const p = await someone();
    const [near, far] = [repository(p.gh), repository(p.gh)];
    issue(near, "Near", p);
    const closed = issue(far, "Closed while away", p);
    const [sn, sf] = [await watch(p, near), await watch(p, far)];
    await kit.read(p.b, sn, sf);
    kit.goTo("2038-01-11T00:59:00Z");
    await kit.read(p.b, sn, sf);
    await at("2038-01-11");
    // From then on the far one does not answer, for longer than what was known of it is shown.
    github.fault(new RegExp(`/repos/acme/${far.name}`), { status: 502, body: { message: "Server Error" } }, 200);
    try {
      kit.goTo("2038-01-11T05:00:00Z");
      github.work.close(closed);
      issue(far, "New while away", p);
      for (const day of ["2038-01-12", "2038-01-13", "2038-01-14", "2038-01-15"]) {
        kit.goTo(`${day}T00:59:00Z`);
        await kit.read(p.b, sn, sf);
        await at(day);
      }
    } finally {
      github.clearFaults();
    }
    const away = await briefing(p.b, "2038-01-15");
    assert.deepEqual([away.news, away.complete, away.sources.behind.map((x) => [x.title, x.standing, x.trouble?.code])], [{ new: 0, changed: 0, done: 0 }, false, [[`acme/${far.name}`, "failing", "provider_unavailable"]]]);
    assert.equal(away.needsYou, 1, "what may be over for days is not counted as theirs");
    kit.goTo("2038-01-18T00:59:00Z"); // Monday
    await kit.read(p.b, sn, sf);
    await at("2038-01-18");
    const back = await briefing(p.b, "2038-01-18");
    assert.deepEqual([back.complete, named(back, "new"), named(back, "done")], [true, ["New while away"], ["Closed while away"]]);
    kit.goTo("2038-01-19T00:59:00Z");
    await kit.read(p.b, sn, sf);
    await at("2038-01-19");
    assert.deepEqual((await briefing(p.b, "2038-01-19")).news, { new: 0, changed: 0, done: 0 }, "once");
  });

  test("the power goes right after it was kept: its job is taken up again, and there is still one; so with its job cleared away", async () => {
    kit.goTo("2038-01-19T02:00:00Z"); // Tuesday
    const p = await someone();
    await at("2038-01-20");
    const [made] = await h.sql("SELECT id, made_at FROM today.briefings WHERE account_id = $1", [p.b.accountId]);
    // The job as a server that stopped before it could say it was done would have left it.
    const again = "UPDATE workforce.jobs SET state = 'ready', run_at = now(), attempts = 1, finished_at = NULL WHERE account_id = $1 AND kind = $2 RETURNING id";
    assert.equal((await h.sql(again, [p.b.accountId, TODAY_BRIEFING_JOB])).length, 1);
    await h.app.get(JobQueue).drained(30_000);
    assert.deepEqual(await h.sql("SELECT id, made_at FROM today.briefings WHERE account_id = $1", [p.b.accountId]), [made]);
    // And were the schedule to say it is due once more, with no job left to tell: the day has had its briefing.
    await h.sql("DELETE FROM workforce.jobs WHERE account_id = $1 AND kind = $2", [p.b.accountId, TODAY_BRIEFING_JOB]);
    await h.sql("UPDATE today.preferences SET next_briefing_at = '2038-01-20T01:00:00Z', schedule_from = '2038-01-19T02:00:00Z' WHERE account_id = $1", [p.b.accountId]);
    await kit.minute();
    assert.deepEqual([await h.sql("SELECT id, made_at FROM today.briefings WHERE account_id = $1", [p.b.accountId]), await next(p.b)], [[made], { at: "2038-01-21T01:00:00.000Z", period: "2038-01-21" }]);
    // Cut off before it was kept, there is nothing of it: whoever comes next makes it.
    kit.goTo("2038-01-21T01:00:10Z");
    const maker = h.app.get(TodayBriefingMaker);
    await Promise.all([maker.make(p.b.accountId as string), maker.make(p.b.accountId as string), maker.make(p.b.accountId as string)]);
    assert.deepEqual(await periods(p.b), ["2038-01-21", "2038-01-20"]);
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.command' AND data->>'command' = 'today.briefing.make'", [p.b.accountId]))[0]?.n), 2);
  });

  test("away for days: only the newest is made, and it speaks of all that time", async () => {
    kit.goTo("2038-01-21T02:00:00Z"); // Thursday
    const p = await someone();
    const r = repository(p.gh);
    const s = await watch(p, r);
    await kit.read(p.b, s);
    kit.goTo("2038-01-22T00:59:00Z");
    await kit.read(p.b, s);
    await at("2038-01-22");
    const { dataDir, database } = h;
    await h.close(true);
    kit.goTo("2038-01-28T03:00:00Z"); // the Thursday after, 10:00
    issue(r, "Came while away", p);
    h = await kit.start({ dataDir, database });
    await kit.minute();
    const b = await h.signIn(p.name);
    assert.deepEqual([await periods(b), await next(b)], [["2038-01-28", "2038-01-22"], { at: "2038-01-29T01:00:00.000Z", period: "2038-01-29" }]);
    const x = await briefing(b, "2038-01-28");
    assert.deepEqual([x.dueAt, x.first, x.complete], ["2038-01-28T01:00:00.000Z", false, false], "nothing was read since, and it says so");
    kit.goTo("2038-01-29T00:59:00Z");
    await kit.read(b, s);
    await at("2038-01-29");
    assert.deepEqual(named(await briefing(b, "2038-01-29"), "new"), ["Came while away"]);
  });

  test("another hour or another zone moves what is to come, and repeats nothing", async () => {
    kit.goTo("2038-01-29T02:00:00Z"); // Friday, 09:00
    const p = await someone();
    await at("2038-02-01");
    assert.deepEqual(await periods(p.b), ["2038-02-01"]);
    // An hour later the same day: today has had its own.
    await kit.prefer(p.b, { briefingAt: "10:00" });
    assert.deepEqual(await next(p.b), { at: "2038-02-02T03:00:00.000Z", period: "2038-02-02" });
    kit.goTo("2038-02-01T03:00:10Z");
    await kit.minute();
    assert.deepEqual(await periods(p.b), ["2038-02-01"]);
    // To New York: it is still Sunday evening there, and Monday the 1st was made.
    await kit.prefer(p.b, { timezone: "America/New_York" });
    assert.deepEqual(await next(p.b), { at: "2038-02-02T15:00:00.000Z", period: "2038-02-02" });
    kit.goTo("2038-02-02T03:00:10Z");
    await kit.minute();
    assert.deepEqual(await periods(p.b), ["2038-02-01"], "ten o'clock where they no longer are");
    kit.goTo("2038-02-02T15:00:10Z");
    await kit.minute();
    const x = await briefing(p.b, "2038-02-02");
    assert.deepEqual([x.timezone, x.dueAt, (await briefing(p.b, "2038-02-01")).timezone], ["America/New_York", "2038-02-02T15:00:00.000Z", HCM]);
    // Changed after the hour of a day that has none yet: it is made at once.
    kit.goTo("2038-02-03T14:00:00Z");
    await kit.prefer(p.b, { briefingAt: "08:30" });
    await kit.minute();
    assert.deepEqual(await periods(p.b), ["2038-02-03", "2038-02-02", "2038-02-01"]);
  });

  test("what stands still is named by how long it was looked at: a list that says nothing new counts, a place that is silent does not", async () => {
    kit.goTo("2038-02-08T02:00:00Z"); // Monday, 09:00
    const p = await someone({ staleDays: 2 });
    const [near, far] = [repository(p.gh), repository(p.gh)];
    issue(near, "Left lying", p);
    issue(far, "Not looked at", p);
    const [sn, sf] = [await watch(p, near), await watch(p, far)];
    await kit.read(p.b, sn, sf);
    const morning = async (day: string): Promise<TodayBriefingView> => {
      kit.goTo(`${day}T00:59:00Z`);
      await kit.read(p.b, sn, sf);
      await at(day);
      return briefing(p.b, day);
    };
    assert.deepEqual(named(await morning("2038-02-09"), "stale"), []);
    // From then on the far one does not answer.
    github.fault(new RegExp(`/repos/acme/${far.name}`), { status: 502, body: { message: "Server Error" } }, 200);
    try {
      assert.deepEqual(named(await morning("2038-02-10"), "stale"), []);
      const third = await morning("2038-02-11");
      assert.deepEqual([third.needsYou, third.complete, named(third, "stale")], [2, false, ["Left lying"]], "nobody knows what happened to the other one since Tuesday");
    } finally {
      github.clearFaults();
    }
    assert.deepEqual(named(await morning("2038-02-12"), "stale").sort(), ["Left lying", "Not looked at"], "it answers again, and nothing had happened there either");
  });

  test("the hour is the person's own when their clock is moved, and a day off has none", async () => {
    kit.goTo("2038-03-12T14:00:00Z"); // Friday, 09:00 in New York; the clock moves on Sunday the 14th
    const p = await someone({ timezone: "America/New_York", daysOff: ["2038-03-16"] });
    assert.deepEqual(await next(p.b), { at: "2038-03-15T12:00:00.000Z", period: "2038-03-15" }, "08:00 is 13:00 UTC in winter and 12:00 from then on");
    kit.goTo("2038-03-15T11:59:00Z");
    await kit.minute();
    assert.deepEqual(await periods(p.b), []);
    kit.goTo("2038-03-15T12:00:10Z");
    await kit.minute();
    assert.deepEqual([await periods(p.b), await next(p.b)], [["2038-03-15"], { at: "2038-03-17T12:00:00.000Z", period: "2038-03-17" }]);
    kit.goTo("2038-03-16T12:00:10Z");
    await kit.minute();
    assert.deepEqual(await periods(p.b), ["2038-03-15"], "Tuesday is off");
    // Turned off, none is made; turned on again, none for the time it was off.
    await kit.prefer(p.b, { briefingOn: false });
    assert.equal(await next(p.b), null);
    kit.goTo("2038-03-18T12:00:10Z");
    await kit.minute();
    await kit.prefer(p.b, { briefingOn: true });
    assert.deepEqual([await periods(p.b), await next(p.b)], [["2038-03-15"], { at: "2038-03-19T12:00:00.000Z", period: "2038-03-19" }]);
  });

  test("read later, it names only what the person may see then; and nobody else's", async () => {
    kit.goTo("2038-03-18T13:00:00Z");
    const [p, other] = [await someone(), await someone()];
    const r = repository(p.gh);
    issue(r, "The secret title", p, "2038-03-18T08:00:00Z");
    const s = await watch(p, r);
    await kit.read(p.b, s);
    await decide(p.b, "Which name?");
    kit.goTo("2038-03-19T00:59:00Z");
    await kit.read(p.b, s);
    await at("2038-03-19");
    const before = await briefing(p.b, "2038-03-19");
    assert.deepEqual([named(before, "overdue"), named(before, "decide")], [["The secret title"], ["Which name?"]]);
    assert.equal((await other.b.get("/api/today/briefings/2038-03-19")).status, 200, "the other person has one of their own");
    assert.deepEqual((await briefing(other.b, "2038-03-19")).parts, []);

    const c = (await kit.connection(p.b, "github")) as TodayConnectionView;
    ok(await p.b.send("POST", `/api/today/connections/${c.id}/disconnect`, undefined, ifMatch(c.version)));
    const x = await briefing(p.b, "2038-03-19");
    assert.deepEqual([x.needsYou, x.parts.map((part) => [part.section, part.total])], [2, [["decide", 1], ["overdue", 1]]], "how things stood is not rewritten");
    assert.deepEqual([x.parts[1]?.lines.map((l) => [l.item, l.title]), named(x, "decide")], [[[null, null]], ["Which name?"]]);
    assert.ok(!JSON.stringify(x).includes("secret"));
    const undo = await kit.policy(p.b, "today.read", "deny");
    for (const path of ["briefings", "briefings/2038-03-19"]) assert.equal((await p.b.get(`/api/today/${path}`)).status, 403, path);
    await undo();
    for (const period of ["2038-03-20", "yesterday", "2038-13-01"]) assert.equal((await p.b.get(`/api/today/briefings/${period}`)).status, 404, period);
    assert.equal((await p.b.get("/api/today/briefings?cursor=x")).status, 400);
  });

  test("a suspended account has none, and the list goes back page by page", async () => {
    kit.goTo("2038-04-05T02:00:00Z"); // Monday
    const p = await someone({ workDays: [1, 2, 3, 4, 5, 6, 7] });
    await h.sql("UPDATE app.accounts SET status = 'suspended' WHERE id = $1", [p.b.accountId]);
    await at("2038-04-06");
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM today.briefings WHERE account_id = $1", [p.b.accountId]))[0]?.n), 0);
    await h.sql("UPDATE app.accounts SET status = 'active' WHERE id = $1", [p.b.accountId]);
    for (let d = 7; d <= 29; d += 1) await at(`2038-04-${String(d).padStart(2, "0")}`);
    const first = ok<TodayBriefingPage>(await p.b.get("/api/today/briefings"));
    assert.deepEqual([first.briefings.length, first.nextCursor, first.briefings[0]?.period], [20, "2038-04-10", "2038-04-29"]);
    const rest = ok<TodayBriefingPage>(await p.b.get(`/api/today/briefings?cursor=${first.nextCursor}`));
    assert.deepEqual([rest.briefings.map((b) => b.period), rest.nextCursor], [["2038-04-09", "2038-04-08", "2038-04-07"], null]);
    for (const table of ["workforce.runs", "workforce.conversation_runs", "executive.turns"]) assert.equal(Number((await h.sql(`SELECT count(*) AS n FROM ${table}`))[0]?.n), 0, table);
    assert.deepEqual(github.writes(), []);
  });
});
