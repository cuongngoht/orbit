// FINDING A PERSON'S WORK AT GITHUB AND AZURE DEVOPS (0.9.0, P03, F2), through HTTP, against real PostgreSQL and providers
// that keep their state and answer as their CLIs print them (testing/fake-github-work.ts, fake-azure-work.ts):
//   - what is theirs is found by who the provider says they are, with why, since when and who says so;
//   - every page is kept with the place of the next one: a limit, a failure at the last page or a server that stops costs
//     what was not read yet, closes nothing, and reads nothing twice into two;
//   - what is on no page is asked for by its id, and each way it ended is said as what it was;
//   - one thing is one thing however it is found, and each time it becomes the person's is a round of its own;
//   - a provider's event only wakes a reading; two servers read a connection once;
//   - nothing found makes a mission, asks a model or writes at a provider.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { EventSourceWithSecret, TodayConnectionView, TodayScopePreview, TodaySourceRetried, TodaySourceView, TodaySyncAccepted, TodaySyncRunPage, TodaySyncRunView } from "@orbit-web/contracts";
import { TodaySyncRunner } from "../../src/contexts/today/application/sync-runner.js";
import { DUE_DATE } from "../../src/testing/fake-azure-work.js";
import type { GitHubRepo } from "../../src/testing/fake-github.js";
import { eventually, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { codeOf, ifMatch, ok, TodayKit } from "../../src/testing/today-kit.js";

const kit = new TodayKit();
const { github, azure } = kit;

// Ann and Bob, at both providers, and the people they work with.
const annGh = github.person("ann-codes", { name: "An Nguyen" });
const bobGh = github.person("bob-codes", { name: "An Nguyen" });
const caraGh = github.person("cara-codes", { name: "Cara" });
const tenant = randomUUID();
const annAz = azure.person("ann@fabrikam.example", "An Nguyen", { tenant });
const bobAz = azure.person("bob@fabrikam.example", "An Nguyen", { tenant });
const fabrikam = azure.organization("fabrikam", { tenant, members: [annAz, bobAz] });

// Repositories of the tests' own, so that no test reads what another one left.
let repositories = 0;
const repository = (o: { readers?: (typeof annGh)[] } = {}): GitHubRepo => github.repository(`acme/repo-${++repositories}`, { readers: o.readers ?? [annGh, bobGh, caraGh] });
const project = (repos: string[] = []) => azure.project(fabrikam, `Project ${++repositories}`, { repositories: repos });

const outcome = (r: TodaySyncRunView): unknown[] => [r.state, ...r.sources.map((s) => [s.state, s.trouble?.code ?? null])];

describe("Work Discovery: what is a person's at each provider", () => {
  let h: Harness;
  let ann: Browser;
  let bob: Browser;
  let gh: TodayConnectionView;
  let az: TodayConnectionView;

  const begin = async (): Promise<void> => {
    ann = h.owner as Browser;
    bob = await h.as("bob", { connect: false });
  };
  // Watches a repository nothing was read of yet.
  const watch = async (r: GitHubRepo, b = ann): Promise<TodaySourceView> => (await kit.watch(b, b === ann ? gh : ((await kit.connection(b, "github")) as TodayConnectionView), kit.repo(r)))[0] as TodaySourceView;
  // What GitHub was asked after its first `n` requests, in order.
  const askedSince = (n: number): string[] => github.exchanges.slice(n).map((x) => `${x.url.pathname}${x.url.search}`);

  // A webhook of Ann's: GitHub's own, signed with the secret of the source she made for it.
  let hook: EventSourceWithSecret | null = null;
  async function deliver(event: string, body: Record<string, unknown>, id = randomUUID()): Promise<Reply> {
    if (hook === null) {
      await h.connect(ann);
      ok(await ann.send("POST", "/api/office/setup", { name: "Ann's office" }));
      hook = ok<EventSourceWithSecret>(await ann.send("POST", "/api/automation/sources", { name: "GitHub: acme", kind: "github" }), 201);
    }
    const text = JSON.stringify(body);
    const headers = { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", hook.secret as string).update(text).digest("hex")}`, "x-github-delivery": id, "x-github-event": event };
    const r = await fetch(`${h.url}${hook.source.hookPath}`, { method: "POST", headers, body: text });
    return { status: r.status, body: await r.json(), headers: r.headers };
  }

  before(async () => {
    h = await kit.start();
    await begin();
    for (const b of [ann, bob]) await kit.prefer(b, { discoveryOn: false });
    gh = await kit.connect(ann, annGh);
    az = await kit.connect(ann, annAz);
    await kit.connect(bob, bobGh);
    await kit.connect(bob, bobAz);
  });
  after(async () => kit.h.close());

  // ---- what is found -------------------------------------------------------------------------------------------------

  test("at GitHub: an issue assigned to them and a review asked of them by name, with why, since when and by whom -- a pull request is no issue, and a team's request names nobody", async () => {
    const r = repository();
    const issue = github.work.issue(r, "Totals\r\nare wrong", { by: caraGh, assignees: [annGh, bobGh], milestone: { title: "v2", dueOn: "2031-03-04T08:00:00Z" }, type: "Bug" });
    github.work.issue(r, "Bob's alone", { assignees: [bobGh] });
    github.work.issue(r, "Nobody's");
    github.work.pullRequest(r, "She writes it, and is assigned to it", { by: annGh, assignees: [annGh] });
    github.work.pullRequest(r, "Asks her team", { teams: ["platform"] });
    kit.later(90);
    const review = github.work.pullRequest(r, "Round half up", { by: caraGh, reviewers: [annGh, bobGh], fork: repository(), draft: true });
    const askedAt = review.updatedAt;
    kit.later(30);
    const s = await watch(r);

    const run = await kit.read(ann, s);
    assert.deepEqual(outcome(run), ["completed", ["completed", null]]);
    assert.deepEqual([run.reason, run.requestedBy, run.sources[0]?.title, run.sources[0]?.seen, run.sources[0]?.changed], ["manual", `owner:${ann.accountId}`, `acme/${r.name}`, 2, 2]);
    const [a, b] = await kit.items(ann, s);
    assert.deepEqual([a?.object_key, a?.kind, a?.label, a?.title, a?.url, a?.place], [`github:issue:${r.id}:${issue.number}`, "issue", `#${issue.number}`, "Totals are wrong", `https://github.com/acme/${r.name}/issues/${issue.number}`, `acme/${r.name}`]);
    assert.deepEqual([a?.reason, a?.author, a?.assignee, a?.item_type, a?.due_at, a?.due_from, a?.status], ["assigned", "cara-codes", "ann-codes, bob-codes", "Bug", "2031-03-04T08:00:00.000Z", "Milestone v2", "open"]);
    assert.deepEqual([a?.started_basis, a?.requested_by], ["found", null], "GitHub does not say when an issue was assigned: it was theirs at the first look, no more");
    assert.deepEqual([b?.object_key, b?.reason, b?.started_basis, b?.started_at, b?.requested_by], [`github:pull:${r.id}:${review.number}`, "review_requested", "provider", new Date(askedAt).toISOString(), "cara-codes"]);
    assert.deepEqual([b?.head_sha, b?.base_ref, b?.base_sha, b?.is_draft, b?.is_fork], [review.pull.head.sha, "main", review.pull.base.sha, true, true]);
    assert.deepEqual(await kit.items(bob), [], "what Ann's connection found is Ann's");
    await kit.assertOnlyRead();
  });

  test("at Azure DevOps: a work item by what its own process calls open, in its project only, and a review by the reviewer's own vote", async () => {
    const payments = project(["ledger", "gateway"]);
    azure.work.process(payments, [{ name: "Ticket", states: { "Chờ xử lý": "Proposed", "Đang làm": "InProgress", "Waiting for customer's word": "Resolved", Xong: "Completed" }, fields: { [DUE_DATE]: "Hạn chót" } }]);
    const mine = azure.work.item(fabrikam, payments, "Reconcile", { state: "Đang làm", assignedTo: annAz, by: bobAz, dates: { [DUE_DATE]: "2031-05-06T00:00:00Z" } });
    const waits = azure.work.item(fabrikam, payments, "Answer them", { state: "Waiting for customer's word", assignedTo: annAz });
    azure.work.item(fabrikam, payments, "Done", { state: "Xong", assignedTo: annAz });
    azure.work.item(fabrikam, payments, "Bob's", { assignedTo: bobAz });
    azure.work.item(fabrikam, project(), "Elsewhere", { assignedTo: annAz });
    const asked = azure.work.pullRequest(fabrikam, payments, "ledger", "Post twice, count once", { by: bobAz, reviewers: [annAz, bobAz], fork: true });
    const voted = azure.work.pullRequest(fabrikam, payments, "ledger", "She approved it", { reviewers: [annAz] });
    azure.work.vote(voted, annAz, 10);
    azure.work.pullRequest(fabrikam, payments, "ledger", "Asks a group", { groups: 1 });
    azure.work.pullRequest(fabrikam, payments, "gateway", "In another repository", { reviewers: [annAz] });

    const [boards, repo] = (await kit.watch(ann, az, kit.project(fabrikam, payments), kit.azureRepo(fabrikam, payments, "ledger"))) as [TodaySourceView, TodaySourceView];
    assert.deepEqual(outcome(await kit.read(ann, boards, repo)), ["completed", ["completed", null], ["completed", null]]);
    const items = await kit.items(ann, boards);
    assert.deepEqual(items.map((i) => [i.object_key, i.label, i.provider_state, i.item_type]), [mine, waits].map((w) => [`azure:work_item:${fabrikam.id}:${w.id}`, `#${w.id}`, w.state, "Ticket"]));
    const [w] = items;
    assert.deepEqual([w?.author, w?.assignee, w?.due_at, w?.due_from, w?.place, w?.url], ["An Nguyen", "An Nguyen", "2031-05-06T00:00:00.000Z", "Hạn chót", `fabrikam/${payments.name}`, `https://dev.azure.com/fabrikam/${encodeURIComponent(payments.name)}/_workitems/edit/${mine.id}`]);
    const reviews = await kit.items(ann, repo);
    assert.deepEqual(reviews.map((i) => [i.object_key, i.label, i.reason, i.is_fork, i.head_sha, i.started_basis]), [[`azure:pull:${fabrikam.id}:${payments.repositories[0]?.id}:${asked.id}`, `!${asked.id}`, "review_requested", true, asked.head.sha, "found"]]);
    await kit.assertOnlyRead();
  });

  test("two repositories with one number, and two providers with one title, stay as many things", async () => {
    const [x, y] = [repository(), repository()];
    for (const r of [x, y]) github.work.pullRequest(r, "Bump the version", { reviewers: [annGh] });
    const p = project();
    azure.work.item(fabrikam, p, "Bump the version", { assignedTo: annAz });
    const [sx, sy] = [await watch(x), await watch(y)];
    const [sp] = (await kit.watch(ann, az, kit.project(fabrikam, p))) as [TodaySourceView];
    await kit.read(ann, sx, sy);
    await kit.read(ann, sp);
    const all = await kit.items(ann, sx, sy, sp);
    assert.deepEqual(all.map((i) => i.title), ["Bump the version", "Bump the version", "Bump the version"]);
    assert.equal(new Set(all.map((i) => i.object_key)).size, 3);
    assert.deepEqual(all.filter((i) => i.provider === "github").map((i) => i.label), ["#1", "#1"]);
  });

  test("a look at a scope before it is chosen shows what is theirs there, and keeps nothing of it", async () => {
    const r = repository();
    github.work.issue(r, "Look at me", { assignees: [annGh], milestone: { title: "v2", dueOn: "2031-03-04T08:00:00Z" } });
    for (let i = 0; i < 22; i += 1) github.work.pullRequest(r, `Change ${i}`, { reviewers: [annGh] });
    const q = `kind=github_repository&organization=acme&name=${r.name}`;
    const before = await kit.items(ann);
    const seen = ok<TodayScopePreview>(await ann.get(`/api/today/connections/${gh.id}/preview?${q}`));
    assert.deepEqual([seen.scope.scopeKey, seen.scope.sourceId, seen.items.length, seen.more], [`github:repo:${r.id}`, null, 21, true]);
    assert.deepEqual([seen.items[0]?.label, seen.items[0]?.reason, seen.items[0]?.due?.from, seen.items[1]?.reason], ["#1", "assigned", "Milestone v2", "review_requested"]);
    assert.deepEqual([await kit.items(ann), (await h.sql("SELECT count(*) AS n FROM today.sources WHERE scope_key = $1", [`github:repo:${r.id}`]))[0]?.n], [before, 0]);

    // One she cannot read is one that is not there, and says nothing more.
    const hidden = repository({ readers: [bobGh] });
    const no = await ann.get(`/api/today/connections/${gh.id}/preview?kind=github_repository&organization=acme&name=${hidden.name}`);
    assert.deepEqual([no.status, codeOf(no), (no.body as { error: { details: unknown } }).error.details], [403, "provider_forbidden", { reason: "not_found" }]);
    assert.equal((await ann.get(`/api/today/connections/${gh.id}/preview?kind=azure_project&organization=fabrikam&name=x`)).status, 400, "not at GitHub");
    assert.equal((await ann.get(`/api/today/connections/${gh.id}/preview?kind=github_repository`)).status, 400);
  });

  // ---- pages, limits, failures -------------------------------------------------------------------------------------------

  test("many pages: a failure at the last keeps what was read, closes nothing, and the next reading goes on there", async () => {
    const r = repository();
    const issues = Array.from({ length: 250 }, (_, i) => github.work.issue(r, `Issue ${i + 1}`, { assignees: [annGh] }));
    const s = await watch(r);
    await kit.read(ann, s);
    assert.equal((await kit.items(ann, s)).length, 250);

    // One in the middle was closed, and one at the end is new; the last page cannot be read.
    kit.later(5);
    github.work.close(issues[100] as (typeof issues)[number]);
    github.work.issue(r, "The newest", { assignees: [annGh] });
    github.fault(/\/issues\?.*page=3$/, { status: 502, body: { message: "Server Error" } });
    const failed = await kit.read(ann, s);
    assert.deepEqual(outcome(failed), ["failed", ["failed", "provider_unavailable"]]);
    assert.deepEqual([failed.sources[0]?.pages, failed.sources[0]?.seen], [2, 200]);
    const after = await kit.source(ann, s.id);
    assert.deepEqual([after.complete, after.failures, after.trouble?.code, after.state], [false, 1, "provider_unavailable", "active"]);
    assert.equal((await kit.items(ann, s)).filter((i) => i.status !== "open").length, 0, "nothing is closed for being on no page that was read");

    const asked = github.exchanges.length;
    assert.deepEqual(outcome(await kit.read(ann, s)), ["completed", ["completed", null]]);
    assert.equal(askedSince(asked).some((p) => /issues\?.*page=[12]$/.test(p)), false, "the pages that were read are not asked for again");
    const items = await kit.items(ann, s);
    assert.deepEqual([items.length, items.filter((i) => i.status === "open").length], [251, 250]);
    assert.deepEqual([items.find((i) => i.label === "#101")?.status, items.find((i) => i.label === "#101")?.ended_reason], ["closed", "closed"]);
    const now = await kit.source(ann, s.id);
    assert.deepEqual([now.complete, now.failures, now.trouble], [true, 0, null]);
  });

  test("a limit is waited out: nothing is asked before the provider said, and what was left is read then", async () => {
    const r = repository();
    for (let i = 0; i < 120; i += 1) github.work.issue(r, `Issue ${i + 1}`, { assignees: [annGh] });
    const s = await watch(r);
    github.fault(/\/issues\?.*page=2$/, { status: 403, headers: { "Retry-After": "300" }, body: { message: "You have exceeded a secondary rate limit." } });
    const cut = await kit.read(ann, s);
    assert.deepEqual([cut.state, cut.trouble?.code, cut.sources[0]?.state], ["failed", "rate_limited", "skipped"]);
    const waiting = (await kit.connection(ann, "github")) as TodayConnectionView;
    assert.deepEqual([waiting.state, waiting.trouble?.code], ["connected", "rate_limited"]);

    const asked = github.exchanges.length;
    const no = await ann.send("POST", "/api/today/sync", { sourceIds: [s.id] });
    assert.deepEqual([no.status, codeOf(no), Number(no.headers.get("retry-after")) > 200], [429, "provider_throttled", true]);
    assert.equal(github.exchanges.length, asked);
    kit.later(6);
    assert.equal((await kit.read(ann, s)).state, "completed");
    assert.equal(askedSince(asked).filter((p) => /\/issues\?.*&page=1$/.test(p)).length, 0, "the page that was read is not asked for again");
    assert.equal((await kit.items(ann, s)).length, 120);
    assert.equal((await kit.connection(ann, "github"))?.trouble, null);
  });

  test("one source that cannot be read says so and is tried again later each time; the others are read", async () => {
    const [good, bad] = [repository(), repository()];
    for (const r of [good, bad]) github.work.issue(r, "Mine", { assignees: [annGh] });
    const [sg, sb] = [await watch(good), await watch(bad)];
    github.fault(new RegExp(`/repos/acme/${bad.name}/pulls`), "drop", 3);
    const run = await kit.read(ann, sg, sb);
    assert.deepEqual([run.state, new Map(run.sources.map((s) => [s.sourceId, s.state]))], ["partial", new Map([[sg.id, "completed"], [sb.id, "failed"]])]);
    const waits: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const s = await kit.source(ann, sb.id);
      waits.push(Math.round((Date.parse(s.nextSyncAt as string) - kit.now().getTime()) / 60_000));
      assert.equal(s.failures, i + 1);
      await kit.read(ann, sb);
    }
    assert.deepEqual([waits[0] !== undefined && waits[0] <= 2, (waits[2] ?? 0) >= 3, (waits[2] ?? 0) <= 5], [true, true, true], `minutes until the next try: ${waits.join(", ")}`);
    const back = await kit.source(ann, sb.id);
    assert.deepEqual([back.failures, back.trouble, (await kit.items(ann, sb)).length], [0, null, 1]);
    const page = ok<TodaySyncRunPage>(await ann.get(`/api/today/sync-runs?connectionId=${gh.id}&limit=2`));
    assert.deepEqual([page.runs.length, page.runs[0]?.sources.map((s) => s.sourceId), page.nextCursor !== null], [2, [sb.id], true]);
    const next = ok<TodaySyncRunPage>(await ann.get(`/api/today/sync-runs?connectionId=${gh.id}&limit=2&cursor=${encodeURIComponent(page.nextCursor as string)}`));
    assert.equal(next.runs.some((r) => page.runs.some((p) => p.id === r.id)), false);
    assert.deepEqual(ok<TodaySyncRunPage>(await bob.get(`/api/today/sync-runs?connectionId=${gh.id}`)).runs, [], "another account's");
    assert.equal((await bob.get(`/api/today/sync-runs/${run.id}`)).status, 404);
  });

  test("a list that did not change is asked for as such, and after a day whole again", async () => {
    const r = repository();
    github.work.issue(r, "Mine", { assignees: [annGh] });
    const review = github.work.pullRequest(r, "Hers", { reviewers: [annGh] });
    const s = await watch(r);
    await kit.read(ann, s);
    const verified = async (label: string): Promise<number> => Date.parse(String((await kit.item(ann, s, label)).verified_at));
    kit.later(30);
    const asked = github.exchanges.length;
    const same = await kit.read(ann, s);
    assert.deepEqual([same.sources[0]?.pages, same.sources[0]?.seen, same.sources[0]?.changed], [2, 2, 0]);
    assert.equal(github.exchanges.length - asked, 4, "who it is, the repository and its two lists: nothing of each issue");
    assert.equal(same.providerCalls, 4);
    for (const label of ["#1", `#${review.number}`]) assert.ok((await verified(label)) > kit.now().getTime() - 60_000, `${label} was seen again just now`);
    assert.deepEqual([(await kit.told(await kit.item(ann, s, "#1"))).length, Number((await kit.item(ann, s, "#1")).version)], [1, 1], "and nothing is written of it but that");
    kit.later(24 * 60);
    await kit.read(ann, s);
    const [issues, pulls] = github.exchanges.slice(-2);
    assert.deepEqual([issues?.headers.get("if-none-match"), pulls?.headers.get("if-none-match")], [undefined, undefined]);
  });

  test("an Azure DevOps that has a resource only in preview is asked for that, once", async () => {
    const p = project();
    azure.work.item(fabrikam, p, "Mine", { assignedTo: annAz });
    const [s] = (await kit.watch(ann, az, kit.project(fabrikam, p))) as [TodaySourceView];
    azure.work.previews.add("wiql").add("workitemsbatch");
    try {
      assert.equal((await kit.read(ann, s)).state, "completed");
      const asked = azure.exchanges.length;
      assert.equal((await kit.read(ann, s)).state, "completed");
      assert.equal(azure.exchanges.slice(asked).some((x) => x.status === 400), false);
    } finally {
      azure.work.previews.clear();
    }
    assert.equal((await kit.items(ann, s)).length, 1);
  });

  // ---- how it stops being theirs, and becomes theirs again ----------------------------------------------------------------

  test("at GitHub each way it ends is said as what it was, by what the thing itself says", async () => {
    const [r, other] = [repository(), repository()];
    const w = github.work;
    const all = { closed: w.issue(r, "Closed", { assignees: [annGh] }), given: w.issue(r, "Given to Bob", { assignees: [annGh] }), deleted: w.issue(r, "Deleted", { assignees: [annGh] }), moved: w.issue(r, "Transferred", { assignees: [annGh] }) };
    const pulls = { reviewed: w.pullRequest(r, "Reviewed", { reviewers: [annGh] }), withdrawn: w.pullRequest(r, "Withdrawn", { reviewers: [annGh] }), merged: w.pullRequest(r, "Merged", { reviewers: [annGh] }), kept: w.pullRequest(r, "Still asks", { reviewers: [annGh] }) };
    const s = await watch(r);
    await kit.read(ann, s);
    kit.later(10);
    w.close(all.closed);
    w.unassign(all.given, annGh);
    w.assign(all.given, bobGh);
    w.remove(all.deleted);
    const there = w.transfer(all.moved, other);
    w.review(pulls.reviewed, annGh, "CHANGES_REQUESTED");
    w.withdraw(pulls.withdrawn, annGh);
    w.close(pulls.merged, true);
    assert.equal((await kit.read(ann, s)).state, "completed");
    const items = new Map((await kit.items(ann, s)).map((i) => [String(i.object_key), i]));
    const kept = (t: { number: number }) => items.get(`github:issue:${r.id}:${t.number}`) ?? items.get(`github:pull:${r.id}:${t.number}`);
    const said = (t: { number: number }): unknown[] => [kept(t)?.status, kept(t)?.ended_reason, kept(t)?.provider_state];
    assert.deepEqual(said(all.closed), ["closed", "closed", "closed"]);
    assert.deepEqual(said(all.given), ["unassigned", "unassigned", "open"]);
    assert.deepEqual(said(all.deleted), ["closed", "closed", "open"], "nothing newer is known of it");
    assert.deepEqual(said(all.moved), ["moved", "moved", "open"]);
    assert.deepEqual([kept(all.moved)?.label, kept(all.moved)?.place, kept(all.moved)?.url], [`#${there.number}`, `acme/${other.name}`, `https://github.com/acme/${other.name}/issues/${there.number}`]);
    assert.deepEqual(said(pulls.reviewed), ["reviewed", "reviewed", "open"]);
    assert.deepEqual(said(pulls.withdrawn), ["request_withdrawn", "request_withdrawn", "open"]);
    assert.deepEqual(said(pulls.merged), ["closed", "closed", "merged"]);
    assert.deepEqual(said(pulls.kept), ["open", null, "open"]);
    assert.deepEqual(await kit.told(kept(all.given) as never), ["found", "assignee", "round_ended"]);

    // In a repository that is watched too, the issue that was transferred is found as the one it is there.
    const so = await watch(other);
    await kit.read(ann, so);
    assert.deepEqual((await kit.items(ann, so)).map((i) => [i.object_key, i.status]), [[`github:issue:${other.id}:${there.number}`, "open"]]);
  });

  test("at Azure DevOps too: by its state's meaning, its assignee, its project, and the reviewer's own vote", async () => {
    const [p, watched, unwatched] = [project(["app"]), project(), project()];
    const w = azure.work;
    const item = (title: string) => w.item(fabrikam, p, title, { assignedTo: annAz });
    const all = { closed: item("Closed"), given: item("Given to Bob"), nobody: item("Nobody's now"), removed: item("Deleted"), toWatched: item("To a watched project"), away: item("To another project"), resolved: item("Resolved") };
    const pull = (title: string) => w.pullRequest(fabrikam, p, "app", title, { reviewers: [annAz] });
    const pulls = { approved: pull("Approved"), declined: pull("Declined"), withdrawn: pull("Withdrawn"), abandoned: pull("Abandoned"), waits: pull("Waits") };
    const [s, sw, sr] = (await kit.watch(ann, az, kit.project(fabrikam, p), kit.project(fabrikam, watched), kit.azureRepo(fabrikam, p, "app"))) as [TodaySourceView, TodaySourceView, TodaySourceView];
    await kit.read(ann, s, sw, sr);
    kit.later(10);
    w.change(all.closed, { state: "Closed" });
    w.change(all.given, { assignedTo: bobAz });
    w.change(all.nobody, { assignedTo: null });
    w.remove(all.removed);
    w.change(all.toWatched, { project: watched });
    w.change(all.away, { project: unwatched });
    w.change(all.resolved, { type: "Bug", state: "Resolved" });
    w.vote(pulls.approved, annAz, 5);
    w.decline(pulls.declined, annAz);
    w.withdraw(pulls.withdrawn, annAz);
    pulls.abandoned.status = "abandoned";
    await kit.read(ann, s, sr);
    const items = new Map((await kit.items(ann, s, sr)).map((i) => [i.label, i]));
    const status = (label: string): unknown[] => [items.get(label)?.status, items.get(label)?.ended_reason];
    assert.deepEqual(status(`#${all.closed.id}`), ["closed", "closed"]);
    assert.deepEqual(status(`#${all.given.id}`), ["unassigned", "unassigned"]);
    assert.deepEqual(status(`#${all.nobody.id}`), ["unassigned", "unassigned"]);
    assert.deepEqual(status(`#${all.removed.id}`), ["access_lost", null], "Azure DevOps does not say whether it is gone or may not be seen: hidden, and not ended");
    assert.deepEqual(status(`#${all.resolved.id}`), ["open", null]);
    assert.deepEqual(status(`#${all.away.id}`), ["moved", "moved"]);
    assert.deepEqual(status(`#${all.toWatched.id}`), ["open", null], "the watched project's to follow now, in the same round");
    assert.deepEqual(status(`!${pulls.approved.id}`), ["reviewed", "reviewed"]);
    for (const x of [pulls.declined, pulls.withdrawn]) assert.deepEqual(status(`!${x.id}`), ["request_withdrawn", "request_withdrawn"]);
    assert.deepEqual(status(`!${pulls.abandoned.id}`), ["closed", "closed"]);
    assert.deepEqual(status(`!${pulls.waits.id}`), ["open", null]);
    await kit.read(ann, sw);
    const moved = (await kit.items(ann, sw)).filter((i) => i.status === "open");
    assert.deepEqual(moved.map((i) => [i.label, i.place, Number(i.round)]), [[`#${all.toWatched.id}`, `fabrikam/${watched.name}`, 1]]);
    // A vote taken back asks again.
    kit.later(10);
    w.vote(pulls.approved, annAz, 0);
    await kit.read(ann, sr);
    const again = await kit.item(ann, sr, `!${pulls.approved.id}`);
    assert.deepEqual([again.status, Number(again.round), again.started_basis], ["open", 2, "observed"]);
  });

  test("reopened, assigned again and asked again each begin the next round, and the one before stays ended as it ended", async () => {
    const r = repository();
    const w = github.work;
    const [issue, asked, between] = [w.issue(r, "Comes and goes", { assignees: [annGh] }), w.pullRequest(r, "Asked again later", { by: caraGh, reviewers: [annGh] }), w.pullRequest(r, "Asked again at once", { by: caraGh, reviewers: [annGh] })];
    const s = await watch(r);
    await kit.read(ann, s);
    kit.later(10);
    w.close(issue);
    w.review(asked, annGh);
    // Reviewed and asked for again between two readings: no reading ever saw it reviewed.
    w.review(between, annGh, "CHANGES_REQUESTED");
    kit.later(10);
    w.push(between);
    w.request(between, annGh, bobGh);
    await kit.read(ann, s);
    kit.later(10);
    w.reopen(issue);
    w.request(asked, annGh, caraGh);
    await kit.read(ann, s);
    const rounds = async (label: string): Promise<unknown[]> => {
      const { id } = await kit.item(ann, s, label);
      return (await h.sql("SELECT number, ended_reason, started_basis, requested_by FROM today.rounds WHERE item_id = $1 ORDER BY number", [String(id)])).map((x) => [Number(x.number), x.ended_reason, x.started_basis, x.requested_by]);
    };
    assert.deepEqual(await rounds(`#${issue.number}`), [[1, "closed", "found", null], [2, null, "observed", null]]);
    assert.deepEqual(await rounds(`#${asked.number}`), [[1, "reviewed", "provider", "cara-codes"], [2, null, "provider", "cara-codes"]]);
    assert.deepEqual(await rounds(`#${between.number}`), [[1, "reviewed", "provider", "cara-codes"], [2, null, "provider", "bob-codes"]]);
    assert.deepEqual(await kit.told(await kit.item(ann, s, `#${issue.number}`)), ["found", "state", "round_ended", "state", "round_started"]);
    assert.equal((await kit.items(ann, s)).length, 3, "one thing each, however often it comes back");
  });

  test("a repository renamed is read under its new name; one whose name passed to another is not the one that was chosen", async () => {
    const r = repository();
    github.work.issue(r, "Mine", { assignees: [annGh] });
    const s = await watch(r);
    await kit.read(ann, s);
    const before = r.name;
    github.rename(r, `${before}-now`);
    assert.equal((await kit.read(ann, s)).state, "completed");
    assert.equal((await kit.source(ann, s.id)).name, `${before}-now`);
    github.rename(r, `${before}-then`);
    github.work.issue(github.repository(`acme/${before}-now`, { readers: [annGh] }), "Not the one she chose", { assignees: [annGh] });
    const run = await kit.read(ann, s);
    assert.deepEqual(outcome(run), ["failed", ["failed", "scope_moved"]]);
    assert.deepEqual([(await kit.source(ann, s.id)).state, (await kit.items(ann, s)).map((i) => [i.title, i.status])], ["access_lost", [["Mine", "access_lost"]]]);
  });

  // ---- access ---------------------------------------------------------------------------------------------------------------

  test("access lost hides what only that source found and ends nothing; given back, it is the same round", async () => {
    const r = repository();
    const issue = github.work.issue(r, "Mine", { assignees: [annGh] });
    const s = await watch(r);
    await kit.read(ann, s);
    r.readers.delete(annGh.id);
    assert.deepEqual(outcome(await kit.read(ann, s)), ["failed", ["failed", "not_found"]]);
    const hidden = await kit.item(ann, s, `#${issue.number}`);
    assert.deepEqual([hidden.status, hidden.ended_reason, Number(hidden.round)], ["access_lost", null, 1]);
    const lost = await kit.source(ann, s.id);
    assert.deepEqual([lost.state, lost.trouble?.code, lost.nextSyncAt], ["access_lost", "not_found", null]);
    assert.equal(codeOf(await ann.send("POST", "/api/today/sync", { sourceIds: [s.id] })), "source_state");

    // Tried again, it is asked for first: refused still, it stays as it was.
    const asked = github.exchanges.length;
    const no = await kit.move(ann, s, "retry");
    assert.deepEqual([no.status, codeOf(no)], [403, "provider_forbidden"]);
    assert.equal(github.exchanges.length > asked, true);
    assert.deepEqual(await kit.source(ann, s.id), lost);
    r.readers.add(annGh.id);
    kit.later(10);
    github.work.edit(issue, { title: "Mine, still" });
    const back = ok<TodaySourceRetried>(await kit.move(ann, s, "retry"), 202);
    assert.deepEqual([back.source.state, back.run.reason], ["active", "retry"]);
    await kit.over(ann, back.run.id);
    const again = await kit.item(ann, s, `#${issue.number}`);
    assert.deepEqual([again.status, again.title, Number(again.round)], ["open", "Mine, still", 1]);
    assert.deepEqual(await kit.told(again), ["found", "access_lost", "title", "access_back"]);
    assert.equal(codeOf(await ann.send("POST", `/api/today/sources/${s.id}/retry`, undefined, ifMatch(lost.version))), "stale_version");
  });

  test("paused, removed or taken by another reading while it is read: nothing more of it is written", async () => {
    const r = repository();
    for (let i = 0; i < 150; i += 1) github.work.issue(r, `Issue ${i + 1}`, { assignees: [annGh] });
    const s = await watch(r);
    const held = github.hold(new RegExp(`${r.name}/issues\\?.*page=2$`));
    const run = await kit.ask(ann, s);
    await held.reached;
    ok(await kit.move(ann, s, "pause"));
    held.release();
    assert.deepEqual(outcome(await kit.over(ann, run.id)), ["completed", ["skipped", null]]);
    assert.equal((await kit.items(ann, s)).length, 100);
    // Resumed, it is read from the start: what happened meanwhile is on any page.
    ok(await kit.move(ann, s, "resume"));
    const asked = github.exchanges.length;
    await kit.read(ann, s);
    assert.equal(askedSince(asked).some((p) => p.endsWith("page=1") && p.includes("/issues?")), true);
    assert.equal((await kit.items(ann, s)).length, 150);
  });

  // ---- who asks, and when -------------------------------------------------------------------------------------------------

  test("read now: each connection by itself, and nothing at all is its own answer", async () => {
    const [mine, theirs] = [repository(), repository()];
    const s = await watch(mine);
    const other = await watch(theirs, bob);
    const all = ok<TodaySyncAccepted>(await ann.send("POST", "/api/today/sync", {}), 202);
    assert.deepEqual([all.runs.map((r) => r.provider).sort(), all.refused], [["azure_devops", "github"], []]);
    for (const r of all.runs) await kit.over(ann, r.id);
    for (const [body, status, why] of [
      [{ sourceIds: [other.id] }, 404, "not_found"],
      [{ connectionId: other.connectionId }, 404, "not_found"],
      [{ sourceIds: ["not-an-id"] }, 400, "invalid_request"],
      [{ orbitId: bob.accountId }, 400, "invalid_request"],
    ] as const) {
      const r = await ann.send("POST", "/api/today/sync", body);
      assert.deepEqual([r.status, codeOf(r)], [status, why], JSON.stringify(body));
    }

    // GitHub no longer honours her sign-in: Azure DevOps is read, and GitHub says why it is not.
    github.revoke(annGh);
    const first = ok<TodaySyncAccepted>(await ann.send("POST", "/api/today/sync", {}), 202);
    const over = await Promise.all(first.runs.map((r) => kit.over(ann, r.id)));
    assert.deepEqual(new Map(over.map((r) => [r.provider, r.trouble?.code ?? r.state])), new Map([["github", "sign_in_ended"], ["azure_devops", "completed"]]));
    const next = ok<TodaySyncAccepted>(await ann.send("POST", "/api/today/sync", {}), 202);
    assert.deepEqual([next.runs.map((r) => r.provider), next.refused.map((x) => [x.provider, x.code])], [["azure_devops"], [["github", "connection_reauth_required"]]]);
    for (const r of next.runs) await kit.over(ann, r.id);
    const alone = await ann.send("POST", "/api/today/sync", { sourceIds: [s.id] });
    assert.deepEqual([alone.status, codeOf(alone)], [409, "connection_reauth_required"]);
    const back = await kit.connect(ann, annGh);
    assert.equal(back.id, gh.id);
    assert.equal((await kit.read(ann, s)).state, "completed");
    const nobody = await h.as("cleo", { connect: false });
    assert.deepEqual([(await nobody.send("POST", "/api/today/sync", {})).status, codeOf(await nobody.send("POST", "/api/today/sync", {}))], [409, "nothing_to_read"]);
  });

  test("the schedule reads what is due, whatever nobody is looking at; turned off, nothing is read", async () => {
    const r = repository();
    const s = await watch(r, bob);
    const tick = (): Promise<void> => h.app.get(TodaySyncRunner).tick();
    const runs = async (): Promise<TodaySyncRunView[]> => ok<TodaySyncRunPage>(await bob.get("/api/today/sync-runs")).runs.filter((x) => x.sources.some((q) => q.sourceId === s.id));
    await tick();
    assert.deepEqual(await runs(), [], "discovery is off");
    github.work.issue(r, "Bob's", { assignees: [bobGh] });
    await kit.prefer(bob, { discoveryOn: true, syncMinutes: 60 });
    try {
      await tick();
      const [first] = await eventually(runs, (list) => list[0]?.finishedAt !== null && list[0] !== undefined);
      assert.deepEqual([first?.reason, first?.requestedBy, first?.state], ["schedule", "system:today", "completed"]);
      assert.deepEqual((await kit.items(bob, s)).map((i) => i.title), ["Bob's"]);
      kit.later(30);
      await tick();
      assert.equal((await runs()).length, 1, "not yet");
      // The account reads sooner from now on, and so does each source that goes by its pace.
      await kit.prefer(bob, { syncMinutes: 15 });
      kit.later(16);
      await tick();
      assert.equal((await eventually(runs, (list) => list.length === 2 && list[0]?.finishedAt !== null)).length, 2);
      await kit.assertOnlyRead();
    } finally {
      await kit.prefer(bob, { discoveryOn: false });
    }
  });

  test("a policy that forbids it stops the readings, a person's and the schedule's", async () => {
    const s = await watch(repository());
    const allowAgain = await kit.policy(ann, "today.sync", "deny");
    try {
      const no = await ann.send("POST", "/api/today/sync", { sourceIds: [s.id] });
      assert.deepEqual([no.status, codeOf(no)], [403, "policy_denied"]);
      const asked = github.exchanges.length;
      await kit.prefer(ann, { discoveryOn: true });
      kit.later(60);
      await h.app.get(TodaySyncRunner).tick();
      const run = await eventually(async () => ok<TodaySyncRunPage>(await ann.get(`/api/today/sync-runs?connectionId=${gh.id}&limit=1`)).runs[0] as TodaySyncRunView, (r) => r.reason === "schedule" && r.finishedAt !== null);
      assert.deepEqual([run.state, run.trouble?.code], ["failed", "policy_denied"]);
      assert.equal(github.exchanges.length, asked, "the provider was not asked at all");
      assert.ok(Date.parse((await kit.source(ann, s.id)).nextSyncAt as string) > kit.now().getTime() + 20 * 60_000, "and is not tried again every minute");
    } finally {
      await kit.prefer(ann, { discoveryOn: false });
      await allowAgain();
    }
    assert.equal((await kit.read(ann, s)).state, "completed");
  });

  // ---- a provider's events --------------------------------------------------------------------------------------------------

  test("a webhook wakes a reading, once however often it comes; one that is late or out of order changes nothing", async () => {
    const r = repository();
    const s = await watch(r);
    // A pull request's event says more of it than is kept of an event, before it names the repository.
    const said = (n: number): Record<string, unknown> => ({ action: "review_requested", number: n, pull_request: { id: n, ...Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`field_${i}`, i])) }, repository: { id: r.id, full_name: `acme/${r.name}` } });
    const runs = async (): Promise<TodaySyncRunView[]> => ok<TodaySyncRunPage>(await ann.get(`/api/today/sync-runs?connectionId=${gh.id}&limit=20`)).runs.filter((x) => x.reason === "webhook");
    const reads = (): number => github.asked(new RegExp(`GET api\\.github\\.com/repos/acme/${r.name}$`)).length;

    // Nothing is read by itself while discovery is off, whatever a provider says.
    assert.equal((await deliver("pull_request", { ...said(1), early: true })).status, 202);
    assert.deepEqual(await runs(), []);
    await kit.prefer(ann, { discoveryOn: true });
    try {
      kit.later(5);
      const pull = github.work.pullRequest(r, "Look, quickly", { by: caraGh, reviewers: [annGh] });
      const before = reads();
      const id = randomUUID();
      assert.equal((await deliver("pull_request", said(pull.number), id)).status, 202);
      const [woken] = await eventually(runs, (list) => list.length === 1 && list[0]?.finishedAt !== null);
      assert.deepEqual([woken?.requestedBy, woken?.sources.map((x) => x.sourceId).includes(s.id)], ["system:today", true]);
      assert.equal((await kit.item(ann, s, `#${pull.number}`)).status, "open");
      // Sent again, and others of the same moment: read a moment ago, it is read once more after a rest, not now.
      assert.equal((await deliver("pull_request", said(pull.number), id)).status, 200);
      for (const event of ["pull_request_review", "issues"]) assert.equal((await deliver(event, { ...said(pull.number), action: event })).status, 202);
      assert.equal((await deliver("push", { ref: "refs/heads/main", repository: { id: r.id } })).status, 202, "nothing of a push is a person's work");
      assert.equal((await deliver("issues", { action: "opened", repository: { id: 999_999 } })).status, 202, "nobody watches that one");
      assert.deepEqual([(await runs()).length, reads() - before], [1, 1]);

      // She reviewed it; the event of an earlier request comes after that. What is read is how it is now.
      kit.later(2);
      github.work.review(pull, annGh);
      assert.equal((await deliver("pull_request", { ...said(pull.number), late: true })).status, 202);
      await eventually(async () => (await kit.item(ann, s, `#${pull.number}`)).status, (st) => st === "reviewed");
      assert.equal(reads() - before, 2);
    } finally {
      await kit.prefer(ann, { discoveryOn: false });
    }
  });

  test("an event that comes while its repository is read is not lost: it is read once more", async () => {
    const r = repository();
    const issue = github.work.issue(r, "Being read", { assignees: [annGh] });
    const s = await watch(r);
    await kit.prefer(ann, { discoveryOn: true });
    const held = github.hold(new RegExp(`/repos/acme/${r.name}/pulls`));
    try {
      const run = await kit.ask(ann, s);
      await held.reached;
      // Its issues were read already: this one is closed behind the reading's back, more than a rest after it began.
      kit.later(2);
      github.work.close(issue);
      assert.equal((await deliver("issues", { action: "closed", repository: { id: r.id } })).status, 202);
      held.release();
      await kit.over(ann, run.id);
      assert.equal((await kit.item(ann, s, `#${issue.number}`)).status, "closed");
    } finally {
      held.release();
      await kit.prefer(ann, { discoveryOn: false });
    }
  });

  test("one thing asked for by itself is read as what it is: a pull request keeps its branch and its commit, and a review given meanwhile ended it", async () => {
    const r = repository();
    const issue = github.work.issue(r, "Beside it", { assignees: [annGh] });
    const [stays, given] = [github.work.pullRequest(r, "Still asked", { reviewers: [annGh], assignees: [caraGh] }), github.work.pullRequest(r, "Answered", { reviewers: [annGh] })];
    const s = await watch(r);
    await kit.read(ann, s);
    kit.later(5);
    const head = github.work.push(stays);
    github.work.review(given, annGh);
    const asked = github.exchanges.length;
    const all = [`github:issue:${r.id}:${issue.number}`, ...[stays, given].map((t) => `github:pull:${r.id}:${t.number}`)];
    await h.app.get(TodaySyncRunner).wake({ orbitId: ann.accountId as string, connectionId: gh.id, sourceId: s.id, objectKeys: all, reason: "review", by: "system:a-test", correlationId: randomUUID() });
    const pull = await eventually(() => kit.item(ann, s, `#${stays.number}`), (i) => i.head_sha === head);
    assert.deepEqual([pull.status, pull.base_ref, pull.base_sha, pull.is_draft, pull.is_fork, pull.assignee], ["open", "main", stays.pull.base.sha, false, false, "ann-codes"]);
    assert.deepEqual(await kit.told(pull), ["found", "head"]);
    assert.equal((await kit.item(ann, s, `#${given.number}`)).status, "reviewed");
    assert.equal((await kit.item(ann, s, `#${issue.number}`)).status, "open");
    assert.deepEqual(askedSince(asked).filter((p) => /\/(issues|pulls)\/\d+$/.test(p)).sort(), [`/repos/acme/${r.name}/issues/${issue.number}`, `/repos/acme/${r.name}/pulls/${given.number}`, `/repos/acme/${r.name}/pulls/${stays.number}`].sort());
  });

  // ---- several servers, and one that stops -----------------------------------------------------------------------------------

  test("two servers, two browsers: a connection is read once, and what one reading found is kept once", async () => {
    const r = repository();
    for (let i = 0; i < 130; i += 1) github.work.issue(r, `Issue ${i + 1}`, { assignees: [annGh] });
    const s = await watch(r);
    const second = await kit.another({ dataDir: h.dataDir, database: h.database, signIn: false });
    try {
      const tab = await second.signIn("octo");
      const held = github.hold(new RegExp(`${r.name}/issues`));
      const asked = await Promise.all([kit.ask(ann, s), kit.ask(tab, s), kit.ask(ann, s), kit.ask(tab, s)]);
      assert.equal(new Set(asked.map((x) => x.id)).size, 1, "one run is everybody's");
      await held.reached;
      await Promise.all([h, second].map((x) => x.app.get(TodaySyncRunner).tick()));
      held.release();
      const run = await kit.over(ann, (asked[0] as TodaySyncRunView).id);
      assert.deepEqual([run.state, run.retries], ["completed", 0]);
      assert.equal(github.asked(new RegExp(`${r.name}/issues\\?.*page=1$`)).length, 1);
    } finally {
      await second.close(true);
    }
    const items = await kit.items(ann, s);
    assert.deepEqual([items.length, new Set(items.map((i) => i.object_key)).size], [130, 130]);
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM today.item_events e JOIN today.item_matches m ON m.item_id = e.item_id WHERE m.source_id = $1", [s.id]))[0]?.n), 130);
  });

  test("stopped in the middle of a reading: the next server takes it up where it stood", async () => {
    const r = repository();
    for (let i = 0; i < 230; i += 1) github.work.issue(r, `Issue ${i + 1}`, { assignees: [annGh] });
    const s = await watch(r);
    const held = github.hold(new RegExp(`${r.name}/issues\\?.*page=3$`));
    const run = await kit.ask(ann, s);
    await held.reached;
    assert.equal((await kit.items(ann, s)).length, 200);
    const asked = github.exchanges.length;
    h = await kit.restart();
    held.release();
    await begin();
    const over = await kit.over(ann, run.id);
    assert.deepEqual([over.state, over.retries, over.sources.map((x) => x.state)], ["completed", 1, ["completed"]]);
    assert.equal(askedSince(asked).filter((p) => /issues\?.*page=[12]$/.test(p)).length, 0, "the pages that were kept are not read again");
    const items = await kit.items(ann, s);
    assert.deepEqual([items.length, new Set(items.map((i) => i.object_key)).size], [230, 230]);
    // Its job, removed by the daily maintenance or not, is no part of what keeps a run from being made twice.
    await h.sql("DELETE FROM workforce.jobs WHERE kind = 'today.sync' AND state = 'done'");
    await h.app.get(TodaySyncRunner).tick();
    assert.equal((await kit.run(ann, run.id)).state, "completed");
  });

  test("a run nobody will finish is ended, and does not hold its connection for ever", async () => {
    const r = repository();
    github.work.issue(r, "Mine", { assignees: [annGh] });
    const s = await watch(r);
    const id = randomUUID();
    await h.sql("INSERT INTO today.sync_runs (id, account_id, connection_id, reason, state, requested_by, correlation_id, requested_at, started_at) VALUES ($1, $2, $3, 'manual', 'running', 'test', 'c', $4, $4)", [id, ann.accountId, gh.id, kit.now().toISOString()]);
    // A round that began before the run was there answers for itself alone: the next one sees it.
    await h.app.get(TodaySyncRunner).tick();
    await h.app.get(TodaySyncRunner).tick();
    const ended = await kit.run(ann, id);
    assert.deepEqual([ended.state, ended.trouble?.code], ["failed", "stopped"]);
    assert.equal((await kit.read(ann, s)).state, "completed");
  });

  test("disconnected while it is read: the run ends there, and what it had found is let go of", async () => {
    const r = repository();
    for (let i = 0; i < 150; i += 1) github.work.issue(r, `Secret ${i + 1}`, { assignees: [bobGh] });
    const s = await watch(r, bob);
    const c = (await kit.connection(bob, "github")) as TodayConnectionView;
    const held = github.hold(new RegExp(`${r.name}/issues\\?.*page=2$`));
    const run = await kit.ask(bob, s);
    await held.reached;
    ok(await bob.send("POST", `/api/today/connections/${c.id}/disconnect`, undefined, ifMatch(c.version)));
    held.release();
    const over = await kit.over(bob, run.id);
    assert.deepEqual([over.state, over.sources.map((x) => x.state)], ["cancelled", ["skipped"]]);
    const items = await kit.items(bob, s);
    assert.deepEqual([items.length, new Set(items.map((i) => i.title)), new Set(items.map((i) => i.ended_reason))], [100, new Set([""]), new Set(["connection_ended"])]);
    assert.equal((await kit.connection(ann, "github"))?.state, "connected");
    await kit.assertOnlyRead();
  });
});
