// WHAT WAITS FOR A PERSON, IN ONE LIST (0.9.0, P04, F3), through HTTP, against real PostgreSQL and the providers' fakes:
//   - each thing is there once, in the group of whose move it is, with why it stands where it does; the counts are of all
//     of it, whatever is shown;
//   - a page goes on from the moment of the first, so nothing is skipped or shown twice, whatever happens meanwhile;
//   - what Orbit cannot prove the person may still see is not shown, and that it is not shown is said: a list that is
//     short never looks like a day that is done;
//   - a mission made from an item and the item are two things with two states;
//   - looking at it changes nothing: no mission, no model, no request to a provider.
// Who decides what inside Orbit -- the person, or a lead -- is today-orbit-work.spec.ts's, with a real team.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { TODAY_GROUPS, type TodayBoard, type TodayConnectionView, type TodayGroup, type TodayItemDetail, type TodayItemPage, type TodayItemView, type TodaySeen, type TodaySourceView } from "@orbit-web/contracts";
import { DecisionRepository } from "../../src/contexts/work/infrastructure/decisions.js";
import { DUE_DATE } from "../../src/testing/fake-azure-work.js";
import type { AzurePerson } from "../../src/testing/fake-azure-devops.js";
import type { GitHubPerson, GitHubRepo } from "../../src/testing/fake-github.js";
import type { Browser, Harness } from "../../src/testing/harness.js";
import { codeOf, ok, TodayKit } from "../../src/testing/today-kit.js";

const kit = new TodayKit();
const { github, azure } = kit;
const cara = github.person("cara-codes", { name: "Cara" });
const tenant = randomUUID();
const PEOPLE = Array.from({ length: 12 }, (_, i) => ({ gh: github.person(`person-${i + 1}`, { name: `Person ${i + 1}` }), az: azure.person(`person-${i + 1}@fabrikam.example`, `Person ${i + 1}`, { tenant }) }));
const fabrikam = azure.organization("fabrikam", { tenant, members: PEOPLE.map((p) => p.az) });

let places = 0;
const repository = (...readers: GitHubPerson[]): GitHubRepo => github.repository(`acme/repo-${++places}`, { readers: [cara, ...readers] });
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);
const inDays = (n: number): string => `${dayOf(kit.now().getTime() + n * 86_400_000)}T08:00:00Z`;

interface Someone {
  b: Browser;
  gh: GitHubPerson;
  az: AzurePerson;
  github: TodayConnectionView;
}

describe("Orbit Today: what waits for a person, in one list", () => {
  let h: Harness;
  let people = 0;

  // A person nothing is known of yet, signed in at GitHub: what each test counts is its own.
  async function someone(): Promise<Someone> {
    const n = people++;
    const { gh, az } = PEOPLE[n] as (typeof PEOPLE)[number];
    const b = await h.as(`person-${n + 1}`, { connect: false });
    await kit.prefer(b, { discoveryOn: false, timezone: "UTC" });
    return { b, gh, az, github: await kit.connect(b, gh) };
  }
  const watch = async (p: Someone, r: GitHubRepo): Promise<TodaySourceView> => (await kit.watch(p.b, p.github, kit.repo(r)))[0] as TodaySourceView;
  const board = async (b: Browser, q = ""): Promise<TodayBoard> => ok(await b.get(`/api/today${q}`));
  const page = async (b: Browser, q: string): Promise<TodayItemPage> => ok(await b.get(`/api/today/items?${q}`));
  const labels = (items: readonly TodayItemView[]): (string | null)[] => items.map((i) => i.label);
  const everything = (x: TodayBoard): TodayItemView[] => TODAY_GROUPS.flatMap((g) => x.groups[g].items);
  const find = (x: TodayBoard, title: string): TodayItemView => {
    const found = everything(x).filter((i) => i.title === title);
    assert.equal(found.length, 1, `"${title}" is on the list once`);
    return found[0] as TodayItemView;
  };
  const placeOf = (x: TodayBoard, title: string): string => ((i) => `${i.group}/${i.tier}`)(find(x, title));
  const counts = (x: TodayBoard): number[] => TODAY_GROUPS.map((g) => x.counts[g]);

  async function mission(b: Browser, title: string, state = "open"): Promise<string> {
    const id = randomUUID();
    await h.sql(
      "INSERT INTO workforce.missions (id, account_id, title, goal, state, created_by, acceptance_mode, acceptance_criteria, deliverables, source_revision_ids, created_at, updated_at) VALUES ($1, $2, $3, $3, $4, 'a-test', 'owner_review', '[]', '[]', '[]', now(), now())",
      [id, b.accountId, title, state],
    );
    return id;
  }
  const decide = (b: Browser, kind: "information" | "report" | "delivery_channel", missionId: string, title: string) =>
    h.app.get(DecisionRepository).open({ orbitId: b.accountId as string, kind, missionId, assignmentId: null, title, reason: "A reason.", waiting: null, deadline: null, pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null }, dedupKey: `test:${title}` });
  const link = (b: Browser, item: TodayItemView, missionId: string, purpose = "delegation") =>
    h.sql("INSERT INTO today.links (id, account_id, item_id, round, purpose, mission_id, item_revision, state, created_at, created_by) SELECT gen_random_uuid(), account_id, id, round, $3, $4, revision, 'active', now(), 'a-test' FROM today.items WHERE account_id = $1 AND id = $2", [b.accountId, item.key.slice("item:".length), purpose, missionId]);

  before(async () => {
    // A morning, whatever the hour is here: no day ends while a test runs.
    const now = Date.now();
    kit.later((86_400_000 - (now % 86_400_000)) / 60_000 + 8 * 60);
    h = await kit.start();
  });
  after(async () => kit.h.close());

  test("each thing once, in the group of whose move it is, with why, who waits and how fresh it is", async () => {
    const [p, other] = [await someone(), await someone()];
    const r = repository(p.gh, other.gh);
    const [boards, repos] = [azure.project(fabrikam, "Orders", {}), azure.project(fabrikam, "Portal", { repositories: ["web"] })];
    azure.work.process(boards, [{ name: "Bug", states: { New: "Proposed", Active: "InProgress", Closed: "Completed" }, fields: { [DUE_DATE]: "Due Date" } }]);
    github.work.issue(r, "Totals are wrong", { by: cara, assignees: [p.gh], milestone: { title: "v2", dueOn: inDays(0) } });
    github.work.issue(r, "Somebody else's", { by: cara, assignees: [other.gh] });
    const pull = github.work.pullRequest(r, "Round half up", { by: cara, reviewers: [p.gh], draft: true });
    azure.work.item(fabrikam, boards, "Refund twice", { type: "Bug", state: "Active", assignedTo: p.az, by: other.az, dates: { [DUE_DATE]: `${dayOf(kit.now().getTime() - 86_400_000)}T00:00:00Z` } });
    azure.work.pullRequest(fabrikam, repos, "web", "Show the refund", { by: other.az, reviewers: [p.az] });
    const s = await watch(p, r);
    const az = await kit.connect(p.b, p.az);
    const [sb, sr] = (await kit.watch(p.b, az, kit.project(fabrikam, boards), kit.azureRepo(fabrikam, repos, "web"))) as [TodaySourceView, TodaySourceView];
    await kit.read(p.b, s);
    await kit.read(p.b, sb, sr);
    const price = await mission(p.b, "Price the product");
    await decide(p.b, "information", price, "Which price point?");
    await decide(p.b, "report", price, "The weekly report");

    const x = await board(p.b);
    assert.deepEqual([x.day, x.timezone], [dayOf(kit.now().getTime()), "UTC"]);
    // Five things are theirs: an issue, a review, a work item, a review at the other provider, and one decision. What was
    // delivered to be read is there too, and is no thing to do.
    assert.equal(x.needsYou, 5);
    assert.deepEqual(counts(x), [1, 5, 0, 0, 0]);
    assert.deepEqual(x.groups.today.items.map((i) => [i.title, i.tier]), [["Refund twice", "overdue"], ["Totals are wrong", "due_today"], ["Round half up", "review"], ["Show the refund", "review"], ["The weekly report", "follow_up"]]);
    assert.deepEqual(x.pressing, { blocking: 1, overdue: 1, due_today: 1, review: 2, message: 0, new: 0, follow_up: 0 });

    const issue = find(x, "Totals are wrong");
    assert.deepEqual([issue.origin, issue.kind, issue.label, issue.place, issue.state, issue.reason, issue.assignee, issue.author], ["github", "issue", "#1", `acme/${r.name}`, "open", "assigned", p.gh.login, "cara-codes"]);
    assert.deepEqual(issue.due, { day: x.day, at: null, from: "Milestone v2" });
    assert.deepEqual([issue.since.basis, issue.waiting, issue.turn, issue.unsure, issue.mission, issue.look], ["found", null, null, false, null, { seen: false, changes: 0 }], "nobody said since when, and nobody said who waits");
    assert.ok(Math.abs(Date.parse(issue.checkedAt as string) - kit.now().getTime()) < 60_000);
    const review = find(x, "Round half up");
    assert.deepEqual([review.url, review.draft, review.reason, review.waiting, review.since], [`https://github.com/acme/${r.name}/pull/${pull.number}`, true, "review_requested", { name: "cara-codes", employeeId: null }, { at: new Date(pull.updatedAt).toISOString(), basis: "provider" }]);
    assert.deepEqual([find(x, "Refund twice").type, find(x, "Refund twice").due?.from], ["Bug", "Due Date"]);

    const [question] = x.groups.decide.items as [TodayItemView];
    assert.deepEqual([question.origin, question.kind, question.type, question.title, question.said, question.tier, question.url, question.checkedAt], ["orbit", "decision", "information", "Which price point?", "A reason.", "blocking", null, null]);
    assert.deepEqual(question.mission, { id: price, title: "Price the product", state: "open", purpose: null });
    assert.equal(find(x, "The weekly report").notice, true);
    assert.deepEqual(x.waitingForYou, [{ name: "cara-codes", employeeId: null, origin: "github", items: 1 }, { name: other.az.name, employeeId: null, origin: "azure_devops", items: 1 }]);
    assert.deepEqual([x.coverage.sources, x.coverage.updated, x.coverage.behind, x.coverage.hidden, x.coverage.complete, x.coverage.readingOn], [3, 3, [], 0, true, false]);

    // The other person's list is their own: nothing of this one's, by name or by key.
    assert.deepEqual(counts(await board(other.b)), [0, 0, 0, 0, 0]);
    for (const key of [issue.key, question.key]) assert.deepEqual([(await other.b.get(`/api/today/items/${key}`)).status, (await other.b.send("POST", `/api/today/items/${key}/seen`, { upTo: 1 })).status], [404, 404], key);
    assert.deepEqual([...github.writes(), ...azure.writes()], []);
  });

  test("a page goes on from the moment of the first: nothing twice and nothing skipped, whatever happens meanwhile", async () => {
    const p = await someone();
    const r = repository(p.gh);
    const issues = Array.from({ length: 25 }, (_, i) => github.work.issue(r, `Issue ${i + 1}`, { assignees: [p.gh], ...(i % 5 === 0 ? { milestone: { title: "v2", dueOn: inDays(1) } } : {}) }));
    const s = await watch(p, r);
    await kit.read(p.b, s);
    const first = await board(p.b, "?limit=10");
    assert.deepEqual([first.groups.today.items.length, first.groups.today.total, first.counts.today, first.groups.decide.nextCursor], [10, 25, 25, null]);
    const all = (await page(p.b, "group=today&limit=100")).items.map((i) => i.key);
    assert.equal(all.length, 25);

    // A day later: what was due tomorrow is due now, one more is theirs, and one is not any more.
    kit.later(24 * 60);
    github.work.issue(r, "The newest", { assignees: [p.gh] });
    await kit.read(p.b, s);
    const rest: TodayItemView[] = [];
    let cursor = first.groups.today.nextCursor;
    while (cursor !== null) {
      const next = await page(p.b, `group=today&limit=10&cursor=${encodeURIComponent(cursor)}`);
      assert.equal(next.asOf, first.asOf, "still the first page's moment");
      rest.push(...next.items);
      cursor = next.nextCursor;
    }
    assert.deepEqual([...first.groups.today.items, ...rest].map((i) => i.key).filter((k) => all.includes(k)), all, "every one that was there, in the order of then");
    assert.equal(new Set([...first.groups.today.items, ...rest].map((i) => i.key)).size, first.groups.today.items.length + rest.length);
    // Asked for anew, it is today's order.
    const now = await board(p.b, "?limit=10");
    assert.deepEqual([now.groups.today.items.slice(0, 5).map((i) => i.tier), find(now, "The newest").tier], [Array(5).fill("due_today"), "new"]);
    assert.equal(issues.length, 25);

    for (const bad of ["x", Buffer.from('["2099-01-01T00:00:00.000Z","1|a"]').toString("base64url"), Buffer.from("{}").toString("base64url")]) assert.equal((await p.b.get(`/api/today/items?cursor=${bad}`)).status, 400, bad);
    assert.equal((await p.b.get("/api/today/items?limit=0")).status, 400);
  });

  test("a filter narrows what is shown and none of the counts, and offers only what leads somewhere", async () => {
    const p = await someone();
    const [one, two, empty] = [repository(p.gh), repository(p.gh), repository(p.gh)];
    github.work.issue(one, "In one", { assignees: [p.gh] });
    github.work.pullRequest(one, "A review in one", { by: cara, reviewers: [p.gh] });
    github.work.issue(two, "In two", { assignees: [p.gh] });
    const [s1, s2, s3] = [await watch(p, one), await watch(p, two), await watch(p, empty)];
    await kit.read(p.b, s1, s2, s3);
    await decide(p.b, "delivery_channel", await mission(p.b, "Report weekly"), "Set up delivery");

    const all = await board(p.b);
    assert.deepEqual(all.choices, { origins: ["github", "orbit"], sources: [s1, s2].map((s) => ({ id: s.id, provider: "github", title: `acme/${s.name}` })), kinds: ["issue", "pull_request", "decision"], states: ["open"] });
    const shown = async (q: string): Promise<string[]> => everything(await board(p.b, `?${q}`)).map((i) => i.title).sort();
    assert.deepEqual(await shown(`source=${s1.id}`), ["A review in one", "In one"]);
    assert.deepEqual(await shown("kind=issue"), ["In one", "In two"]);
    assert.deepEqual(await shown("origin=orbit"), ["Set up delivery"]);
    assert.deepEqual(await shown(`source=${s1.id}&kind=issue&state=open`), ["In one"]);
    const narrowed = await board(p.b, `?source=${s3.id}`);
    assert.deepEqual([everything(narrowed), counts(narrowed), narrowed.needsYou], [[], counts(all), 4], "what is counted is all of it");
    assert.equal(narrowed.choices.sources.some((s) => s.id === s3.id), true, "what was chosen is still named");
    assert.deepEqual((await page(p.b, "kind=issue")).items.map((i) => i.title).sort(), ["In one", "In two"]);
    assert.equal((await p.b.get("/api/today?origin=gitlab")).status, 400);
  });

  test("one of them has its own address: what became of it, and what happened since the person last looked", async () => {
    const p = await someone();
    const r = repository(p.gh);
    const issue = github.work.issue(r, "Old title", { by: cara, assignees: [p.gh] });
    const s = await watch(p, r);
    await kit.read(p.b, s);
    const { key } = find(await board(p.b), "Old title");
    const detail = async (): Promise<TodayItemDetail> => ok(await p.b.get(`/api/today/items/${key}`));
    const rows = async (): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM today.personal_states WHERE account_id = $1", [p.b.accountId]))[0]?.n);

    const never = await detail();
    assert.deepEqual([never.item.key, never.item.look, never.lookedAt, never.foundIn, never.history.map((e) => [e.type, e.unseen])], [key, { seen: false, changes: 0 }, null, [{ sourceId: s.id, title: `acme/${r.name}` }], [["found", true]]]);
    assert.deepEqual(never.rounds.map((x) => [x.number, x.reason, x.since.basis, x.ended]), [[1, "assigned", "found", null]]);
    assert.equal(await rows(), 0, "looking at it says nothing");
    const saw = ok<TodaySeen>(await p.b.send("POST", `/api/today/items/${key}/seen`, { upTo: never.upTo }));
    assert.equal(saw.upTo, never.upTo);
    assert.deepEqual((await detail()).item.look, { seen: true, changes: 0 });

    kit.later(10);
    github.work.edit(issue, { title: "New title", milestone: { title: "v3", dueOn: inDays(3) } });
    await kit.read(p.b, s);
    const moved = await detail();
    assert.deepEqual([moved.item.title, moved.item.look, find(await board(p.b), "New title").look], ["New title", { seen: true, changes: 2 }, { seen: true, changes: 2 }]);
    assert.deepEqual(moved.history.filter((e) => e.unseen).map((e) => [e.type, e.detail]), [["title", { from: "Old title", to: "New title" }], ["due", { from: null, to: inDays(3).slice(0, 10) }]]);

    // Said again with less, or with more than there is: what was seen stays, and nothing is seen before it happened.
    ok(await p.b.send("POST", `/api/today/items/${key}/seen`, { upTo: moved.upTo + 1000 }));
    assert.equal(ok<TodaySeen>(await p.b.send("POST", `/api/today/items/${key}/seen`, { upTo: 0 })).upTo, moved.upTo);
    assert.deepEqual((await detail()).item.look, { seen: true, changes: 0 });
    assert.equal((await p.b.send("POST", `/api/today/items/${key}/seen`, {})).status, 400);
    for (const none of [`item:${randomUUID()}`, "item:x", "orbit:decision:x", "anything"]) assert.equal((await p.b.get(`/api/today/items/${none}`)).status, 404, none);
  });

  test("what ended is there for a week with how it ended, and a new round is work again", async () => {
    const p = await someone();
    const r = repository(p.gh);
    const [closed, reviewed] = [github.work.issue(r, "To close", { assignees: [p.gh] }), github.work.pullRequest(r, "To review", { by: cara, reviewers: [p.gh] })];
    const s = await watch(p, r);
    await kit.read(p.b, s);
    kit.later(10);
    github.work.close(closed);
    await kit.read(p.b, s);
    kit.later(10);
    github.work.review(reviewed, p.gh);
    await kit.read(p.b, s);
    const over = await board(p.b);
    assert.deepEqual([counts(over), over.groups.done.items.map((i) => [i.title, i.done?.how, i.waiting])], [[0, 0, 0, 0, 2], [["To review", "reviewed", null], ["To close", "closed", null]]]);
    assert.equal(over.needsYou, 0);

    github.work.request(reviewed, p.gh, cara);
    await kit.read(p.b, s);
    const again = await board(p.b);
    assert.deepEqual([placeOf(again, "To review"), counts(again)], ["today/review", [0, 1, 0, 0, 1]]);
    const detail = ok<TodayItemDetail>(await p.b.get(`/api/today/items/${find(again, "To review").key}`));
    assert.deepEqual(detail.rounds.map((x) => [x.number, x.ended]), [[2, null], [1, "reviewed"]]);

    // A week on, what was handled has gone; the source is read all along.
    for (let day = 0; day < 4; day += 1) {
      kit.later(2 * 24 * 60);
      await kit.read(p.b, s);
    }
    const later = await board(p.b);
    assert.deepEqual(counts(later), [0, 1, 0, 0, 0]);
    assert.equal((await p.b.get(`/api/today/items/${over.groups.done.items[1]?.key}`)).status, 404);
  });

  test("a mission made from an item is another thing, with its own state: the item is delegated while it works, and the person's again after", async () => {
    const p = await someone();
    const r = repository(p.gh);
    github.work.issue(r, "Analyse the outage", { assignees: [p.gh] });
    const s = await watch(p, r);
    await kit.read(p.b, s);
    const item = find(await board(p.b), "Analyse the outage");
    const [old, now] = [await mission(p.b, "An older look", "cancelled"), await mission(p.b, "Analyse it")];
    await link(p.b, item, now);
    await link(p.b, item, old, "mission");

    const given = await board(p.b);
    assert.deepEqual([placeOf(given, "Analyse the outage"), given.needsYou, counts(given)], ["delegated/follow_up", 0, [0, 0, 0, 1, 0]]);
    const at = find(given, "Analyse the outage");
    assert.deepEqual([at.state, at.mission], ["open", { id: now, title: "Analyse it", state: "open", purpose: "delegation" }], "two states, each its own");
    const detail = ok<TodayItemDetail>(await p.b.get(`/api/today/items/${item.key}`));
    assert.deepEqual(detail.links.map((l) => [l.purpose, l.mission?.title, l.mission?.state, l.changedSince]).sort(), [["delegation", "Analyse it", "open", false], ["mission", "An older look", "cancelled", false]]);

    // Accepted here, the item is as open at GitHub as it was -- and theirs.
    await h.sql("UPDATE workforce.missions SET state = 'completed' WHERE id = $1", [now]);
    const back = await board(p.b);
    assert.deepEqual([placeOf(back, "Analyse the outage"), find(back, "Analyse the outage").state, find(back, "Analyse the outage").mission?.state], ["today/follow_up", "open", "completed"]);
  });

  test("a source that fails takes nothing away for a while, and says so; past what its last reading proves, nothing of it is shown", async () => {
    const p = await someone();
    const [good, bad] = [repository(p.gh), repository(p.gh)];
    github.work.issue(good, "Read every time", { assignees: [p.gh] });
    github.work.issue(bad, "Read once", { assignees: [p.gh] });
    const [sg, sb] = [await watch(p, good), await watch(p, bad)];
    const unread = await board(p.b);
    assert.deepEqual([unread.coverage.updated, unread.coverage.complete, unread.coverage.behind.map((x) => x.standing), unread.coverage.lastReadAt], [0, false, ["reading", "reading"], null]);
    await kit.read(p.b, sg, sb);
    github.fault(new RegExp(`/repos/acme/${bad.name}/issues`), "drop", 50);
    try {
      await kit.read(p.b, sg, sb);
      const partly = await board(p.b);
      assert.deepEqual([partly.coverage.sources, partly.coverage.updated, partly.coverage.complete, partly.coverage.hidden], [2, 1, false, 0]);
      assert.deepEqual(partly.coverage.behind.map((x) => [x.sourceId, x.title, x.standing, x.trouble?.code]), [[sb.id, `acme/${bad.name}`, "failing", "provider_unavailable"]]);
      assert.deepEqual(everything(partly).map((i) => i.title).sort(), ["Read every time", "Read once"], "each with when it was last read");
      const { key } = find(partly, "Read once");

      kit.later(73 * 60);
      await kit.read(p.b, sg, sb);
      const later = await board(p.b);
      assert.deepEqual([everything(later).map((i) => i.title), later.coverage.hidden, later.coverage.complete], [["Read every time"], 1, false]);
      assert.equal((await p.b.get(`/api/today/items/${key}`)).status, 404, "nor by its address");
      assert.equal((await p.b.send("POST", `/api/today/items/${key}/seen`, { upTo: 1 })).status, 404);
    } finally {
      github.clearFaults();
    }
    kit.later(60);
    await kit.read(p.b, sg, sb);
    const again = await board(p.b);
    assert.deepEqual([counts(again), again.coverage.hidden, again.coverage.complete], [[0, 2, 0, 0, 0], 0, true], "the same two, once each");
  });

  test("a right that ends while the page is open: the next read shows nothing of it, and says what is missing", async () => {
    const p = await someone();
    const [kept, lost, paused] = [repository(p.gh), repository(p.gh), repository(p.gh)];
    for (const [r, title] of [[kept, "Kept"], [lost, "Lost"], [paused, "Paused"]] as const) github.work.issue(r, title, { assignees: [p.gh] });
    const [sk, sl, sp] = [await watch(p, kept), await watch(p, lost), await watch(p, paused)];
    await kit.read(p.b, sk, sl, sp);
    const { key } = find(await board(p.b), "Lost");
    lost.readers.clear();
    await kit.read(p.b, sl);
    ok(await kit.move(p.b, sp, "pause"));
    const x = await board(p.b);
    assert.deepEqual([everything(x).map((i) => i.title), x.coverage.behind.map((b) => [b.title, b.standing]), x.coverage.paused, x.coverage.hidden, x.coverage.complete], [["Kept"], [[`acme/${lost.name}`, "access_lost"]], 1, 1, false]);
    assert.equal((await p.b.get(`/api/today/items/${key}`)).status, 404);

    // The account's own rules say no: nothing is read of it, and that is said as what it is.
    const undo = await kit.policy(p.b, "today.read", "deny");
    for (const path of ["/api/today", "/api/today/items", `/api/today/items/${find(x, "Kept").key}`]) assert.deepEqual([(await p.b.get(path)).status, codeOf(await p.b.get(path))], [403, "policy_denied"], path);
    await undo();
    assert.equal(everything(await board(p.b)).length, 1);

    // Signed out at the provider, and then disconnected.
    const c = (await kit.connection(p.b, "github")) as TodayConnectionView;
    await h.sql("UPDATE today.connections SET state = 'reauth_required', profile = NULL WHERE id = $1", [c.id]);
    const out = await board(p.b);
    assert.deepEqual([everything(out), out.coverage.behind.map((b) => b.standing), out.coverage.hidden], [[], ["signed_out", "signed_out"], 2]);
    ok(await p.b.send("POST", `/api/today/connections/${c.id}/disconnect`, undefined, { "if-match": `"${c.version}"` }));
    const gone = await board(p.b);
    assert.deepEqual([everything(gone), gone.coverage.sources, gone.coverage.hidden, gone.coverage.complete, gone.setup.connections], [[], 0, 0, false, 0]);
  });

  test("before anything is set up: nothing is waiting, nothing is claimed, and what is missing is said", async () => {
    const b = await h.as("newcomer", { connect: false });
    const x = await board(b);
    assert.deepEqual([counts(x), x.needsYou, x.setup, x.coverage.complete, x.coverage.sources], [[0, 0, 0, 0, 0], 0, { company: false, connections: 0, day: false, certificateRunsOutAt: null }, false, 0]);
    assert.deepEqual(x.choices, { origins: [], sources: [], kinds: [], states: [] });
    // Reading it made nothing: no preferences, no company, no state of anything.
    for (const table of ["today.preferences", "workforce.offices", "today.personal_states"]) assert.equal(Number((await h.sql(`SELECT count(*) AS n FROM ${table} WHERE account_id = $1`, [b.accountId]))[0]?.n), 0, table);
  });

  test("the groups are in one order, and a list of everything is each of them in turn", async () => {
    const p = await someone();
    const r = repository(p.gh);
    github.work.issue(r, "Open", { assignees: [p.gh] });
    const over = github.work.issue(r, "Over", { assignees: [p.gh] });
    const s = await watch(p, r);
    await kit.read(p.b, s);
    github.work.close(over);
    kit.later(5);
    await kit.read(p.b, s);
    await decide(p.b, "information", await mission(p.b, "Ask"), "A question");
    const all = await page(p.b, "");
    assert.deepEqual([all.total, all.items.map((i) => i.group)], [3, ["decide", "today", "done"] satisfies TodayGroup[]]);
    assert.deepEqual(labels(all.items), [null, "#1", "#2"]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const next: TodayItemPage = await page(p.b, `limit=1${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...next.items.map((i) => i.key));
      cursor = next.nextCursor;
    } while (cursor !== null);
    assert.deepEqual(seen, all.items.map((i) => i.key));
  });
});
