// WHAT A PERSON PLANS WITH WHAT WAITS FOR THEM (0.9.0, P05, F4), through HTTP, against real PostgreSQL and the providers'
// fakes:
//   - pinned, in an order of their own; a time set aside, and what it runs into; put off; waiting for somebody: the list
//     follows at once;
//   - it is theirs alone: no due date moves, nothing is said at a provider, and a decision that is put off is still asked
//     for where it is decided;
//   - a change is made against the plan that was read: of two tabs one saves and the other is told;
//   - a plan is for one round of a thing: what was closed and asked for again is planned anew.
// When a time that was planned comes is today-reminders.spec.ts's.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { TODAY_GROUPS, TODAY_PLAN_LIMITS, type TodayBoard, type TodayConnectionView, type TodayItemDetail, type TodayItemView, type TodayPlanChanged, type TodaySourceView } from "@orbit-web/contracts";
import { DecisionRepository } from "../../src/contexts/work/infrastructure/decisions.js";
import type { GitHubPerson, GitHubRepo } from "../../src/testing/fake-github.js";
import type { Browser, Harness, Reply } from "../../src/testing/harness.js";
import { codeOf, ifMatch, ok, TodayKit } from "../../src/testing/today-kit.js";

const HCM = "Asia/Ho_Chi_Minh";
// Wednesday 6 January 2038, 09:00 in Ho Chi Minh City.
const MORNING = "2038-01-06T02:00:00.000Z";

const kit = new TodayKit();
const { github } = kit;
const cara = github.person("cara-codes", { name: "Cara" });
const PEOPLE = Array.from({ length: 10 }, (_, i) => github.person(`person-${i + 1}`, { name: `Person ${i + 1}` }));
let places = 0;

interface Someone {
  b: Browser;
  gh: GitHubPerson;
  repo: GitHubRepo;
  source: TodaySourceView;
}

describe("Orbit Today: what a person plans with what waits for them", () => {
  let h: Harness;
  let people = 0;

  // A person of a working day in Ho Chi Minh City, who watches one repository of their own.
  async function someone(): Promise<Someone> {
    const n = people++;
    const gh = PEOPLE[n] as GitHubPerson;
    const b = await h.as(`person-${n + 1}`, { connect: false });
    await kit.prefer(b, { discoveryOn: false, timezone: HCM });
    const repo = github.repository(`acme/repo-${++places}`, { readers: [cara, gh] });
    const [source] = await kit.watch(b, (await kit.connect(b, gh)) as TodayConnectionView, kit.repo(repo));
    return { b, gh, repo, source: source as TodaySourceView };
  }
  const issues = async (p: Someone, ...titles: string[]): Promise<string[]> => {
    for (const title of titles) github.work.issue(p.repo, title, { by: cara, assignees: [p.gh] });
    await kit.read(p.b, p.source);
    return titles.map((title) => `item:${title}`);
  };
  const board = async (b: Browser): Promise<TodayBoard> => ok(await b.get("/api/today?limit=100"));
  const titles = (x: TodayBoard, group: (typeof TODAY_GROUPS)[number]): string[] => x.groups[group].items.map((i) => i.title);
  const find = async (b: Browser, title: string): Promise<TodayItemView> => {
    const x = await board(b);
    const found = TODAY_GROUPS.flatMap((g) => x.groups[g].items).filter((i) => i.title === title);
    assert.equal(found.length, 1, `"${title}" is on the list once`);
    return found[0] as TodayItemView;
  };
  const keyOf = async (b: Browser, title: string): Promise<string> => (await find(b, title)).key;
  const plan = async (b: Browser, title: string, change: Record<string, unknown>): Promise<TodayPlanChanged> => kit.plan(b, await keyOf(b, title), change);
  const patch = (b: Browser, key: string, change: unknown, version: number): Promise<Reply> => b.send("PATCH", `/api/today/items/${key}/plan`, change, ifMatch(version));

  async function decide(b: Browser, title: string, kind: "information" | "report" = "information"): Promise<string> {
    const missionId = randomUUID();
    await h.sql(
      "INSERT INTO workforce.missions (id, account_id, title, goal, state, created_by, acceptance_mode, acceptance_criteria, deliverables, source_revision_ids, created_at, updated_at) VALUES ($1, $2, 'A mission', 'A mission', 'open', 'a-test', 'owner_review', '[]', '[]', '[]', now(), now())",
      [missionId, b.accountId],
    );
    await h.app.get(DecisionRepository).open({ orbitId: b.accountId as string, kind, missionId, assignmentId: null, title, reason: "A reason.", waiting: null, deadline: null, pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null }, dedupKey: `test:${title}` });
    return missionId;
  }

  before(async () => {
    kit.goTo(MORNING);
    h = await kit.start();
  });
  after(async () => kit.h.close());

  test("pinned, put off, waiting, a time set aside: the list follows at once, and nothing outside hears of it", async () => {
    const p = await someone();
    const due = "2038-01-06T08:00:00Z";
    github.work.issue(p.repo, "Due today", { by: cara, assignees: [p.gh], milestone: { title: "v2", dueOn: due } });
    await issues(p, "Pin me", "Put me off", "Ask Cara");
    assert.deepEqual((await find(p.b, "Pin me")).plan, { pinned: false, slot: null, snoozedUntil: null, waitingOn: null, version: 0 });

    const pinned = await plan(p.b, "Pin me", { pinned: true });
    assert.deepEqual(pinned.plan, { pinned: true, slot: null, snoozedUntil: null, waitingOn: null, version: 1 });
    await plan(p.b, "Put me off", { snooze: { day: "2038-01-06", time: "13:30" } });
    await plan(p.b, "Ask Cara", { waitingOn: "Cara" });
    const slot = await plan(p.b, "Due today", { slot: { day: "2038-01-06", from: "10:00", until: "10:45" } });
    assert.deepEqual([slot.plan.slot, slot.overlaps], [{ start: "2038-01-06T03:00:00.000Z", end: "2038-01-06T03:45:00.000Z" }, []]);

    let x = await board(p.b);
    assert.deepEqual([titles(x, "today"), titles(x, "waiting").sort(), x.needsYou], [["Pin me", "Due today"], ["Ask Cara", "Put me off"], 2]);
    assert.deepEqual((await find(p.b, "Put me off")).plan.snoozedUntil, "2038-01-06T06:30:00.000Z");
    assert.equal((await find(p.b, "Ask Cara")).plan.waitingOn?.who, "Cara");
    assert.deepEqual(x.agenda.map((a) => [a.title, a.label, a.start, a.overlaps]), [["Due today", "#1", "2038-01-06T03:00:00.000Z", []]]);
    // The page of one thing says the same, and its due date is what its provider says.
    const one = ok<TodayItemDetail>(await p.b.get(`/api/today/items/${await keyOf(p.b, "Due today")}`));
    assert.deepEqual([one.item.plan, one.item.due?.day, one.item.group], [slot.plan, "2038-01-06", "today"]);
    assert.deepEqual([one.day, one.timezone, x.day, x.timezone, x.setup.day], ["2038-01-06", HCM, "2038-01-06", HCM, true], "every time of day is said in the person's own zone");

    // Taken back, one by one; and what is put off is back by itself when its time comes.
    await plan(p.b, "Ask Cara", { waitingOn: null });
    await plan(p.b, "Pin me", { pinned: false });
    await plan(p.b, "Due today", { slot: null });
    assert.deepEqual(titles(await board(p.b), "today").sort(), ["Ask Cara", "Due today", "Pin me"]);
    kit.goTo("2038-01-06T06:30:00.000Z");
    x = await board(p.b);
    assert.deepEqual([titles(x, "waiting"), x.agenda, (await find(p.b, "Put me off")).plan.snoozedUntil], [[], [], null]);
    await kit.assertOnlyRead();
  });

  test("the pinned stand in the order the person says, all of them named: another page's pin is not overruled", async () => {
    const p = await someone();
    await issues(p, "One", "Two", "Three", "Four");
    for (const title of ["One", "Two", "Three"]) await plan(p.b, title, { pinned: true });
    assert.deepEqual(titles(await board(p.b), "today"), ["One", "Two", "Three", "Four"], "as they were pinned");
    const [one, two, three, four] = (await Promise.all(["One", "Two", "Three", "Four"].map((t) => keyOf(p.b, t)))) as [string, string, string, string];
    assert.deepEqual((await board(p.b)).pins, [one, two, three]);
    assert.deepEqual(ok(await p.b.send("PUT", "/api/today/pins", { keys: [three, one, two] })), { keys: [three, one, two] });
    assert.deepEqual(titles(await board(p.b), "today"), ["Three", "One", "Two", "Four"]);
    assert.equal((await find(p.b, "Three")).plan.version, 1, "what is planned with each did not change by it");

    await plan(p.b, "Four", { pinned: true });
    for (const keys of [[one, two, three], [one, two, three, `item:${randomUUID()}`]]) {
      const r = await p.b.send("PUT", "/api/today/pins", { keys });
      assert.deepEqual([r.status, codeOf(r)], [409, "pins_changed"]);
    }
    const pinned = await board(p.b);
    assert.deepEqual([titles(pinned, "today"), pinned.pins], [["Three", "One", "Two", "Four"], [three, one, two, four]], "the last pinned comes after them");
    // One that ended is not among them any more, and holds nobody up.
    github.work.close(github.work.issue(p.repo, "Five", { by: cara }));
    await plan(p.b, "One", { pinned: false });
    ok(await p.b.send("PUT", "/api/today/pins", { keys: [four, three, two] }));
    assert.deepEqual(titles(await board(p.b), "today"), ["Four", "Three", "Two", "One"]);
  });

  test("two times that run into each other: it is said, and the person sorts it out", async () => {
    const p = await someone();
    await issues(p, "First", "Second", "Third");
    const day = "2038-01-07";
    await plan(p.b, "First", { slot: { day, from: "09:00", until: "10:00" } });
    const second = await plan(p.b, "Second", { slot: { day, from: "09:30", until: "11:00" } });
    assert.deepEqual(second.overlaps.map((o) => [o.title, o.start, o.end]), [["First", "2038-01-07T02:00:00.000Z", "2038-01-07T03:00:00.000Z"]]);
    assert.deepEqual((await plan(p.b, "Third", { slot: { day, from: "11:00", until: "11:30" } })).overlaps, [], "one that begins as another ends runs into nothing");
    const agenda = (await board(p.b)).agenda;
    assert.deepEqual(agenda.map((a) => [a.title, a.overlaps.length]), [["First", 1], ["Second", 1], ["Third", 0]]);
    await plan(p.b, "First", { slot: { day, from: "08:30", until: "09:30" } });
    assert.deepEqual((await board(p.b)).agenda.map((a) => [a.title, a.overlaps.length]), [["First", 0], ["Second", 0], ["Third", 0]]);
  });

  test("a time that is over, or nobody's, is refused with why; so is a change nobody read the plan for", async () => {
    const p = await someone();
    await issues(p, "Mine");
    const key = await keyOf(p.b, "Mine");
    const refused = async (change: unknown): Promise<unknown[]> => ((r) => [r.status, codeOf(r)])(await patch(p.b, key, change, 0));
    assert.deepEqual(await refused({ snooze: { day: "2038-01-06", time: "08:00" } }), [422, "time_is_over"]);
    assert.deepEqual(await refused({ slot: { day: "2038-01-05", from: "09:00", until: "10:00" } }), [422, "time_is_over"]);
    assert.deepEqual(await refused({ snooze: { day: "2040-01-06", time: "08:00" } }), [422, "time_too_far"]);
    assert.deepEqual(await refused({ dueAt: "2038-02-01" }), [400, "invalid_request"]);
    assert.deepEqual(await refused({}), [400, "invalid_request"]);
    const bare = await p.b.send("PATCH", `/api/today/items/${key}/plan`, { pinned: true });
    assert.deepEqual([bare.status, codeOf(bare)], [428, "if_match_required"]);
    assert.equal((await find(p.b, "Mine")).plan.version, 0);

    // Of two tabs that read the same plan, one saves.
    const both = await Promise.all([patch(p.b, key, { pinned: true }, 0), patch(p.b, key, { waitingOn: "Cara" }, 0)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 412]);
    assert.equal(codeOf(both.find((r) => r.status === 412) as Reply), "stale_version");
    assert.equal((await find(p.b, "Mine")).plan.version, 1);
  });

  test("nobody plans with what is another's, or over, or not there", async () => {
    const [p, other] = [await someone(), await someone()];
    const issue = github.work.issue(p.repo, "Theirs", { by: cara, assignees: [p.gh] });
    await kit.read(p.b, p.source);
    const key = await keyOf(p.b, "Theirs");
    for (const [b, k] of [[other.b, key], [p.b, `item:${randomUUID()}`], [p.b, `orbit:decision:${randomUUID()}`], [p.b, "nonsense"]] as const) assert.equal((await patch(b, k, { pinned: true }, 0)).status, 404, k);
    assert.deepEqual(await h.sql("SELECT subject FROM today.personal_states WHERE account_id = $1", [other.b.accountId]), []);
    github.work.close(issue);
    await kit.read(p.b, p.source);
    assert.equal((await patch(p.b, key, { pinned: true }, 0)).status, 404, "what is over is not planned");
  });

  test("closed and asked for again: what was planned for the last time is over with it", async () => {
    const p = await someone();
    const pull = github.work.pullRequest(p.repo, "Round half up", { by: cara, reviewers: [p.gh] });
    await kit.read(p.b, p.source);
    await plan(p.b, "Round half up", { pinned: true, waitingOn: "Cara", snooze: { minutes: 600 } });
    assert.deepEqual(titles(await board(p.b), "waiting"), ["Round half up"]);
    kit.later(5);
    github.work.review(pull, p.gh);
    await kit.read(p.b, p.source);
    assert.deepEqual(titles(await board(p.b), "done"), ["Round half up"]);
    kit.later(5);
    github.work.request(pull, p.gh, cara);
    await kit.read(p.b, p.source);
    const again = await find(p.b, "Round half up");
    assert.deepEqual([again.group, again.plan], ["today", { pinned: false, slot: null, snoozedUntil: null, waitingOn: null, version: 1 }]);
    // A page that still shows the plan of last time says its version, and a new plan is a new one.
    assert.deepEqual((await plan(p.b, "Round half up", { slot: { day: "2038-01-07", from: "09:00", until: "10:00" } })).plan, { pinned: false, slot: { start: "2038-01-07T02:00:00.000Z", end: "2038-01-07T03:00:00.000Z" }, snoozedUntil: null, waitingOn: null, version: 2 });
  });

  test("a decision that is put off is still asked for where it is decided, and work waits for it as before", async () => {
    const p = await someone();
    const missionId = await decide(p.b, "Which price point?");
    const key = await keyOf(p.b, "Which price point?");
    await kit.plan(p.b, key, { snooze: { next: "work_day" } });
    const x = await board(p.b);
    assert.deepEqual([x.needsYou, titles(x, "decide"), titles(x, "waiting")], [0, [], ["Which price point?"]]);
    assert.equal(x.groups.waiting.items[0]?.plan.snoozedUntil, "2038-01-07T01:00:00.000Z", "at 08:00 of the next working day");
    const inbox = ok<{ items: { title: string; missionId: string; state: string }[] }>(await p.b.get("/api/inbox?state=open"));
    assert.deepEqual(inbox.items.map((i) => [i.title, i.missionId, i.state]), [["Which price point?", missionId, "open"]]);
    // Settled where it is decided, it is over here too, whatever was planned with it.
    await h.app.get(DecisionRepository).close(p.b.accountId as string, "test:Which price point?", "resolved", "49 a month", "owner");
    // Work goes by this machine's clock, Today by the test's.
    await h.sql("UPDATE workforce.decisions SET resolved_at = $2 WHERE account_id = $1", [p.b.accountId, kit.now().toISOString()]);
    assert.deepEqual([titles(await board(p.b), "waiting"), titles(await board(p.b), "done")], [[], ["Which price point?"]]);
    assert.equal((await patch(p.b, key, { pinned: true }, 1)).status, 404);
  });

  test("the account's policy says whether anything is planned; what was planned is on the record without what it is called", async () => {
    const p = await someone();
    await issues(p, "The secret plan");
    const undo = await kit.policy(p.b, "today.plan.change", "deny");
    const key = await keyOf(p.b, "The secret plan");
    const r = await patch(p.b, key, { pinned: true }, 0);
    assert.deepEqual([r.status, codeOf(r)], [403, "policy_denied"]);
    assert.equal((await p.b.send("PUT", "/api/today/pins", { keys: [] })).status, 403);
    await undo();
    await kit.plan(p.b, key, { pinned: true, waitingOn: "Cara the secret" });
    const said = await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.command' AND data->>'command' = 'today.plan.change'", [p.b.accountId]);
    assert.deepEqual(said.map((e) => [(e.data as { aggregateId: string }).aggregateId, (e.data as { detail: string }).detail]), [[key, "pinned, waiting for somebody"]]);
    assert.ok(!JSON.stringify(await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1", [p.b.accountId])).includes("secret"));
  });

  test("so many things can be pinned, and not one more", async () => {
    const p = await someone();
    await issues(p, ...Array.from({ length: TODAY_PLAN_LIMITS.pins + 1 }, (_, i) => `Issue ${i + 1}`));
    const items = (await board(p.b)).groups.today.items;
    for (const i of items.slice(0, TODAY_PLAN_LIMITS.pins)) assert.equal((await patch(p.b, i.key, { pinned: true }, 0)).status, 200);
    const last = items.at(-1) as TodayItemView;
    const r = await patch(p.b, last.key, { pinned: true }, 0);
    assert.deepEqual([r.status, codeOf(r)], [422, "too_many_pins"]);
    assert.equal((await patch(p.b, last.key, { waitingOn: "Cara" }, 0)).status, 200, "it can be planned otherwise");
    await kit.plan(p.b, (items[0] as TodayItemView).key, { pinned: false });
    await kit.plan(p.b, last.key, { pinned: true });
  });
});
