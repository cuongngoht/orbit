// NOTHING TWICE, AND NOTHING IN A CIRCLE (0.9.1, ADR 0069), on the whole application and PostgreSQL. Two pieces of work are one
// where they are about the same thing, in the same round of it, for the same purpose -- whoever told of it, whoever found it,
// and on whichever server it is begun:
//   - one thing told twice, late, out of order, or by a webhook and by Orbit Today is one piece of work;
//   - of two employees who would do the same, one does, and the other leaves it to them and is let into nothing by that; who
//     looks into it, who checks it and who reviews it do three things;
//   - what a person or a rule gave somebody stands for it, and where only its words say so a person is asked;
//   - another commit and another life of an issue are work of their own, and what was done before says that it is about before;
//   - what came of somebody's own work is no work of theirs again, and whatever goes round all the same comes to an end.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import {
  noResources,
  type AutomationGrantView,
  type AutonomyOccurrenceView,
  type EventSourceWithSecret,
  type MissionTemplateView,
  type ResponsibilityDocument,
  type ResponsibilityEvent,
  type ResponsibilityKind,
  type ResponsibilityPreview,
  type ResponsibilitySource,
  type ResponsibilityView,
  type TodayLinkChanged,
  type TriggerRuleView,
} from "@orbit-web/contracts";
import { HCM } from "../../src/testing/acceptance-office.js";
import { AutonomyOffice, fresh, timed } from "../../src/testing/autonomy-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import { program } from "../../src/testing/fake-process.js";
import type { AzureWorkItem } from "../../src/testing/fake-azure-work.js";
import type { GitHubPullThread, GitHubThread } from "../../src/testing/fake-github-work.js";
import { AZURE, type Harness, type Reply } from "../../src/testing/harness.js";
import { ofCheck, ofIssue, ofItem, ofNewItem, ofPull } from "../../src/testing/provider-events.js";
import { ifMatch, ok } from "../../src/testing/today-kit.js";

const MANY = { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 };
const FREE = { concurrentRuns: 1, hourlyRuns: 60, dailyRuns: 200, dailyMinutes: 1440, retryAttempts: 3, revisionCycles: 2 };
// That time of a day of March 2038 in Ho Chi Minh City (the 1st is a Monday; the 32nd is the 1st of April, a Thursday).
const at = (day: number, time = "09:00"): string => {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  return new Date(Date.UTC(2038, 2, day, hours - 7, minutes, 5)).toISOString();
};
const sha = (c: string): string => c.repeat(40);
// Each test begins on the morning of a working day of its own, and may go on into the day after.
const DAYS = [2, 4, 8, 10, 12, 16, 18, 22, 24, 26, 30, 32, 36, 38, 40, 43, 45, 47, 50, 52];
const EVERYBODY = ["Tam", "Vy", "Binh", "Mai"];

describe("nothing is done twice, and nothing goes round in a circle", () => {
  const office = new AutonomyOffice();
  const { github, azure, an, cara, fabrikam, fiber } = office;
  const tools = office.tools.there;
  const tam = github.person("tam-at-acme");
  let h: Harness;
  const of = { github: null as unknown as EventSourceWithSecret, azure: null as unknown as EventSourceWithSecret };
  const ids = { tools: "", web: "" };
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);

  const from = (kind: "github" | "azure" | "today", place: keyof typeof ids = "tools"): ResponsibilitySource =>
    kind === "today" ? { kind, repositories: [ids[place]] } : { kind: "event_source", sourceId: of[kind].source.id, repositories: [ids[place]] };
  // Somebody does this about what they find in acme/tools. (`words`: what its work is known by.)
  const does = (kind: ResponsibilityKind, words: string, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument => {
    const sources = over.sources ?? [from("github")];
    return document({
      name: words, objective: "Nothing there is left lying.", kind, trigger: { kind: "event", events: ["github.issue_opened"] }, sources, workTypes: [], actions: ["workspace.execute", "repository.read"],
      resources: { ...noResources(), repositories: [...new Set(sources.flatMap((s) => ("repositories" in s ? s.repositories : [])))] },
      work: { instructions: `${words}, please.`, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, limits: MANY, ...over,
    });
  };
  const waitsFor = (...events: ResponsibilityEvent[]): Pick<ResponsibilityDocument, "trigger"> => ({ trigger: { kind: "event", events } });
  // Of everything that is there, and was told in the tests before: what is called so.
  const called = (words: string): Pick<ResponsibilityDocument, "conditions"> => ({ conditions: { all: [{ field: "title", op: "contains", value: words }] } });

  const found = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView[]> => (await office.activity(r.id)).reverse();
  const only = async (r: ResponsibilityView, title?: string): Promise<AutonomyOccurrenceView> => {
    const all = (await found(r)).filter((o) => title === undefined || o.title === title);
    assert.equal(all.length, 1, JSON.stringify(all.map((o) => [o.title, o.state, o.reason?.code])));
    return all[0] as AutonomyOccurrenceView;
  };
  const stands = (o: AutonomyOccurrenceView): unknown[] => [o.state, o.decision, o.reason?.code, o.began];
  // Looked at again and again, each time once whoever is at work is through with it.
  const settles = async (times: number, ...responsibilities: ResponsibilityView[]): Promise<void> => {
    for (let i = 0; i < times; i += 1) {
      await office.sweep();
      for (const r of responsibilities) await office.quiet(...(await found(r)).flatMap((o) => (o.began ? [o.missionId as string] : [])));
    }
  };
  // The missions that were begun for these, whatever became of them.
  const begunFor = async (...responsibilities: ResponsibilityView[]): Promise<string[]> =>
    (await sql("SELECT id FROM workforce.missions WHERE origin_kind = 'responsibility' AND origin_ref = ANY($1) ORDER BY created_at, id", [responsibilities.map((r) => r.id)])).map((m) => String(m.id));
  const opens = async (title: string, over: Parameters<typeof github.work.issue>[2] = {}): Promise<GitHubThread> => {
    const t = github.work.issue(tools, title, { by: cara, ...over });
    await office.tells(of.github, ofIssue("opened", t));
    return t;
  };
  const reopens = async (t: GitHubThread): Promise<void> => {
    github.work.close(t);
    await office.tells(of.github, ofIssue("closed", t));
    office.later(1);
    github.work.reopen(t);
    await office.tells(of.github, ofIssue("reopened", t));
  };
  const pushes = async (t: GitHubPullThread, to: string): Promise<void> => {
    github.work.push(t, to);
    await office.tells(of.github, ofPull("synchronize", t));
  };

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    const made = await office.registers(tools);
    [ids.tools, ids.web] = made.map((r) => r.id) as [string, string];
    of.github = await office.hook("GitHub", "github");
    of.azure = await office.hook("Azure DevOps", "azure_devops");
    office.goTo(at(1));
    await office.watches(an, [office.repo(tools)], [office.project(fabrikam, fiber)]);
    await office.reads();
    for (const name of EVERYBODY) await office.autonomous(name, { mode: "governed_external", readsToday: true, limits: FREE });
  });
  beforeEach(() => office.goTo(at(DAYS.shift() as number)));
  afterEach(() => office.clears());
  after(() => office.shut());

  // ---- one thing, however it is told ------------------------------------------------------------------------------------------

  test("the same delivery again, the same words under another one, another word of it: one piece of work each (A051)", async () => {
    const r = await office.looksAfter("Tam", does("investigate", "Look into what comes", { ...waitsFor("github.issue_opened", "azure.work_item_created"), sources: [from("github"), from("azure", "web")] }));
    await office.sweep();
    const issue = github.work.issue(tools, "Parcels are counted twice", { by: cara });
    const item = azure.work.item(fabrikam, fiber, "Labels fade in the sun", { type: "Bug", by: an.az });
    const [atGitHub, atAzure] = [ofIssue("opened", issue), ofNewItem(item, office.now())];
    const answers: number[] = [];
    for (const id of ["d-1", "d-1", "d-2"]) answers.push((await office.tells(of.github, atGitHub, id)).status);
    for (const id of ["e-1", "e-1"]) answers.push((await office.tells(of.azure, atAzure, id)).status);
    assert.deepEqual(answers, [202, 200, 200, 202, 200], "what is taken already is said to be");
    await office.tells(of.github, ofIssue("edited", issue, { text: "Now with a photo." }));
    await settles(3, r);
    await office.tells(of.github, ofIssue("opened", issue, { labels: ["bug"] }));
    await settles(3, r);
    assert.deepEqual((await found(r)).map((o) => [o.title, ...stands(o)]).sort(), [["Labels fade in the sun", "LINKED", "CREATE_NEW_WORK", "started", true], ["Parcels are counted twice", "LINKED", "CREATE_NEW_WORK", "started", true]]);
    assert.equal((await begunFor(r)).length, 2);
  });

  test("told out of order: what is older than what is known begins nothing (A053)", async () => {
    const r = await office.looksAfter("Tam", does("investigate", "Look into what comes", waitsFor("github.issue_opened", "github.review_requested")));
    await office.sweep();
    const pull = github.work.pullRequest(tools, "Count parcels once", { by: cara, reviewers: [tam], head: sha("a") });
    const issue = github.work.issue(tools, "Over before anybody knew", { by: cara });
    const [asked, opened] = [ofPull("review_requested", pull), ofIssue("opened", issue)];
    office.later(1);
    // The commit after it, and that it was closed, are told first.
    await pushes(pull, sha("b"));
    github.work.close(issue);
    await office.tells(of.github, ofIssue("closed", issue));
    await settles(2, r);
    for (const late of [asked, opened]) await office.tells(of.github, late);
    await settles(2, r);
    const one = await only(r);
    assert.deepEqual([one.title, one.round, ...stands(one), one.outdated], ["Count parcels once", sha("b"), "LINKED", "CREATE_NEW_WORK", "started", true, false]);
    assert.equal((await begunFor(r)).length, 1);
  });

  test("told by a webhook and read on Orbit Today, by two employees: one piece of work, whoever hears of it first (A052)", async () => {
    await office.reads();
    const hears = await office.looksAfter("Tam", does("investigate", "Look into what is told", waitsFor("github.issue_assigned")));
    const reads = await office.looksAfter("Vy", does("investigate", "Look into what is read", { ...waitsFor("github.issue_assigned"), sources: [from("today")] }));
    await office.sweep();
    office.later(1);
    // (Where a webhook tells of something, Orbit Today is read at once: the two hear of it at the same moment.)
    const go = ["Look into what is told", "Look into what is read"].map((words) => office.heldBack(words));
    const told = github.work.issue(tools, "Told and read at once", { by: cara, assignees: [an.gh] });
    await office.tells(of.github, ofIssue("assigned", told));
    await office.sweep();
    await office.sweep();
    const both = [await only(hears), await only(reads)];
    const [does1, leaves] = (both[0]?.began ? both : both.toReversed()) as [AutonomyOccurrenceView, AutonomyOccurrenceView];
    assert.deepEqual([stands(does1), stands(leaves), leaves.missionId], [["LINKED", "CREATE_NEW_WORK", "started", true], ["LINKED", "LINK_EXISTING_WORK", "linked", false], does1.missionId]);
    for (const let_go of go) let_go();
    await office.quiet(does1.missionId as string);
    // And where its provider tells of it only after it was read.
    const read = github.work.issue(tools, "Read before it was told", { by: cara, assignees: [an.gh] });
    office.later(31);
    await office.reads();
    await settles(1, reads);
    await office.tells(of.github, ofIssue("assigned", read));
    await office.sweep();
    const [first, second] = [await only(reads, "Read before it was told"), await only(hears, "Read before it was told")];
    assert.deepEqual([stands(first), stands(second), second.missionId], [["LINKED", "CREATE_NEW_WORK", "started", true], ["LINKED", "REQUEST_REVIEW", "handed_in", false], first.missionId]);
    assert.equal((await begunFor(hears, reads)).length, 2, "two issues, two pieces of work");
  });

  // ---- one thing, and several employees ----------------------------------------------------------------------------------------

  test("two employees who would do the same: one of them does, the other leaves it to them, and is let into nothing by that (A054)", async () => {
    const access = async (name: string): Promise<unknown> => ok(await office.b.get(`/api/employees/${office.who[name]}/access`));
    const before = await access("Vy");
    const go = ["Find out what is behind it", "Nothing stays broken"].map((words) => office.heldBack(words));
    const tams = await office.looksAfter("Tam", does("investigate", "Find out what is behind it"));
    // (By another name, for another objective, with another result: it is the same that is done.)
    const vys = await office.looksAfter("Vy", does("investigate", "Nothing stays broken", { objective: "Customers never notice.", work: { instructions: "Nothing stays broken, please.", deliverables: [{ name: "cause.md", required: true }], acceptanceCriteria: ["It names the cause"] } }));
    await office.sweep();
    const issue = await opens("The scanner reads nothing");
    await office.sweep();
    await office.sweep();
    const both = { Tam: await only(tams), Vy: await only(vys) };
    const [does1, leaves] = both.Tam.began ? (["Tam", "Vy"] as const) : (["Vy", "Tam"] as const);
    assert.deepEqual([stands(both[does1]), stands(both[leaves])], [["LINKED", "CREATE_NEW_WORK", "started", true], ["LINKED", "LINK_EXISTING_WORK", "linked", false]]);
    const missionId = both[does1].missionId as string;
    assert.deepEqual([both[leaves].missionId, both[leaves].url, await begunFor(tams, vys)], [missionId, `https://github.com/acme/tools/issues/${issue.number}`, [missionId]]);
    for (const let_go of go) let_go();
    await office.quiet(missionId);
    // Whoever left it to somebody else has no part in it, no run of it, and nothing of what it was given.
    const inIt = async (q: string): Promise<unknown[]> => (await sql(q, [missionId])).map((x) => x.who);
    assert.deepEqual(await inIt("SELECT DISTINCT employee_id::text AS who FROM workforce.assignments WHERE mission_id = $1"), [office.who[does1]]);
    assert.deepEqual(await inIt("SELECT DISTINCT resource_id AS who FROM governance.run_bindings WHERE mission_id::text = $1"), [office.who[does1]]);
    assert.deepEqual(await inIt("SELECT DISTINCT employee_id::text AS who FROM autonomy.claims WHERE mission_id = $1"), [office.who[does1]]);
    assert.deepEqual(await access("Vy"), before);
    await settles(2, tams, vys);
    assert.deepEqual([await office.stands(tams.id), await office.stands(vys.id), (await begunFor(tams, vys)).length], [[`LINKED ${both.Tam.reason?.code}`], [`LINKED ${both.Vy.reason?.code}`], 1], "and that stays so");
  });

  test("handed in, it waits for its owner and is not begun again; taken, it is done -- until the thing is another", async () => {
    const first = await office.looksAfter("Tam", does("investigate", "Look into it at once", waitsFor("github.issue_opened", "github.issue_reopened")));
    const open = (hours: number): Partial<ResponsibilityDocument> => ({ ...called("Returns"), trigger: { kind: "condition", condition: { kind: "unresolved", hours }, everyMinutes: 30 } });
    const soon = await office.looksAfter("Vy", does("investigate", "Look into what stays open", open(1)));
    const late = await office.looksAfter("Binh", does("investigate", "Look into what stays open for long", open(3)));
    await office.sweep();
    const issue = await opens("Returns are never counted");
    await settles(1, first);
    const { missionId } = await only(first);
    office.later(70);
    for (let i = 0; i < 2; i += 1) {
      office.later(6);
      await office.sweep();
    }
    const handedIn = await only(soon);
    assert.deepEqual([...stands(handedIn), handedIn.missionId], ["LINKED", "REQUEST_REVIEW", "handed_in", false, missionId]);
    await office.accepts(missionId as string);
    for (const minutes of [110, 20, 20]) {
      office.later(minutes);
      await office.sweep();
    }
    const done = await only(late);
    assert.deepEqual([...stands(done), done.missionId], ["NO_ACTION", "IGNORE_DUPLICATE", "done_already", false, missionId]);
    // Opened again, it is another matter: whoever looks at what is opened is at it again.
    await reopens(issue);
    await settles(2, first);
    assert.deepEqual((await found(first)).map((o) => [...stands(o), o.outdated]), [["LINKED", "CREATE_NEW_WORK", "started", true, true], ["LINKED", "CREATE_NEW_WORK", "started", true, false]]);
  });

  test("who looks into it, who checks it and who reviews it do three things about one (A055); twice the same of one employee is one", async () => {
    const go = ["Look into it", "Check what was done", "Review what came of it", "Look into it as well"].map((words) => office.heldBack(words));
    const looks = await office.looksAfter("Tam", does("investigate", "Look into it"));
    const checks = await office.looksAfter("Vy", does("verify", "Check what was done"));
    const reviews = await office.looksAfter("Mai", does("review", "Review what came of it"));
    await office.sweep();
    const issue = await opens("Totals are off by one");
    await office.sweep();
    await office.sweep();
    for (const r of [looks, checks, reviews]) assert.deepEqual(stands(await only(r)), ["LINKED", "CREATE_NEW_WORK", "started", true], r.document.name);
    assert.equal(new Set(await begunFor(looks, checks, reviews)).size, 3);
    const claims = await sql("SELECT purpose, state, count(DISTINCT subject)::int AS things FROM autonomy.claims WHERE responsibility_id = ANY($1::uuid[]) GROUP BY 1, 2 ORDER BY 1", [[looks.id, checks.id, reviews.id]]);
    assert.deepEqual(claims.map((c) => [c.purpose, c.state, c.things]), [["investigate", "held", 1], ["review", "held", 1], ["verify", "held", 1]]);
    // Tam looks into it under another heading, too: that is what Tam is at.
    const again = await office.looksAfter("Tam", does("investigate", "Look into it as well", waitsFor("github.issue_labelled")));
    await office.sweep();
    await office.tells(of.github, ofIssue("labeled", issue, { labels: ["bug"] }));
    await office.sweep();
    const joined = await only(again);
    assert.deepEqual([...stands(joined), joined.missionId], ["LINKED", "JOIN_EXISTING_WORK", "joined", false, (await only(looks)).missionId]);
    for (const let_go of go) let_go();
  });

  test("where its owner wants it looked at independently, both do; and a preview says who would leave it to whom", async () => {
    const tams = await office.looksAfter("Tam", does("investigate", "Look into it"));
    const shown = async (d: ResponsibilityDocument): Promise<(string | undefined)[]> =>
      ok<ResponsibilityPreview>(await office.b.send("POST", `/api/employees/${office.who.Vy}/responsibilities/preview`, { document: d })).warnings.filter((w) => w.code === "shared_purpose").map((w) => w.words);
    const same = does("investigate", "Look into it, too");
    assert.deepEqual(await shown(same), ['"Look into it" of Tam would do the same with the same things: what one of them has begun, the others leave to it. Make it independent where you want both.']);
    for (const other of [{ ...same, independent: true }, does("verify", "Check it"), does("investigate", "Look into the web's", { ...waitsFor("azure.work_item_created"), sources: [from("azure", "web")] })]) assert.deepEqual(await shown(other), [], other.name);
    const vys = await office.looksAfter("Vy", { ...same, independent: true });
    await office.sweep();
    await opens("Nobody trusts the scale");
    await settles(2, tams, vys);
    const both = [await only(tams), await only(vys)];
    assert.deepEqual(both.map(stands), [["LINKED", "CREATE_NEW_WORK", "started", true], ["LINKED", "CREATE_NEW_WORK", "started", true]]);
    assert.equal((await begunFor(tams, vys)).length, 2);
  });

  test("what waits for its owner's approval is somebody's: the same waits behind it, and is begun where that is declined", async () => {
    const asks = await office.looksAfter("Tam", does("investigate", "Ask, then look into it", { askBeforeStart: true }));
    const vys = await office.looksAfter("Vy", does("investigate", "Look into it", waitsFor("github.issue_labelled")));
    await office.sweep();
    const [no, yes] = [await opens("Dust on the lens"), await opens("Rust on the frame")];
    await settles(3, asks);
    const asked = new Map((await found(asks)).map((o) => [o.title, o]));
    assert.deepEqual([...asked.values()].map((o) => [o.state, o.reason?.code]), [["WAITING_APPROVAL", "asks_first"], ["WAITING_APPROVAL", "asks_first"]]);
    for (const t of [no, yes]) await office.tells(of.github, ofIssue("labeled", t, { labels: ["hardware"] }));
    await settles(2, vys);
    assert.deepEqual((await found(vys)).map((o) => [...stands(o), o.missionId]), [["DEFERRED", "DEFER", "asked_already", false, null], ["DEFERRED", "DEFER", "asked_already", false, null]]);
    ok(await office.decides(asked.get("Dust on the lens")?.approvalId as string, "reject"));
    ok(await office.decides(asked.get("Rust on the frame")?.approvalId as string, "grant"));
    await settles(1, asks);
    office.later(16);
    await settles(3, asks, vys);
    const came = Object.fromEntries((await found(vys)).map((o) => [o.title, [...stands(o), o.missionId === null]]));
    assert.deepEqual(came, { "Dust on the lens": ["LINKED", "CREATE_NEW_WORK", "started", true, false], "Rust on the frame": ["LINKED", "REQUEST_REVIEW", "handed_in", false, false] });
    assert.deepEqual([(await office.stands(asks.id)).sort(), (await begunFor(asks, vys)).length], [["LINKED started", "NO_ACTION declined"], 2]);
  });

  test("given everything there is to do about, nobody is given what somebody is at; a report is of all of it", async () => {
    const go = office.heldBack("Look into what is opened");
    const tams = await office.looksAfter("Tam", does("investigate", "Look into what is opened", waitsFor("github.issue_reopened")));
    const byTheClock = await office.looksAfter("Mai", does("investigate", "Look into it every half hour", { ...called("at this"), trigger: timed({ kind: "every", minutes: 30 }) }));
    await office.sweep();
    const taken = await opens("Somebody is at this");
    await opens("Nobody is at this");
    office.later(1);
    await reopens(taken);
    await office.sweep();
    assert.equal((await only(tams)).began, true);
    const runs = async (r: ResponsibilityView): Promise<Reply> => office.b.send("POST", `/api/responsibilities/${r.id}/run`, { digest: r.digest }, fresh());
    const ran = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView> => ok(await runs(r), 201);
    const given = async (o: AutonomyOccurrenceView): Promise<string[]> => ((await office.request(o.missionId as string)) as { found: { title: string }[] }).found.map((f) => f.title).sort();
    const byHand = await office.drafted("Vy", does("investigate", "Look into all of it", { ...called("at this"), trigger: { kind: "manual" } }));
    const report = await office.drafted("Binh", does("report", "Say what there is", { ...called("at this"), trigger: { kind: "manual" } }));
    const [all, told] = [await ran(byHand), await ran(report)];
    assert.deepEqual([all.state, await given(all), told.state, await given(told)], ["LINKED", ["Nobody is at this"], "LINKED", ["Nobody is at this", "Somebody is at this"]]);
    // With somebody at all of it there is nothing left to give: that is said as what it is.
    const mai = await office.drafted("Mai", does("investigate", "Look into the rest", { ...called("at this"), trigger: { kind: "manual" } }));
    const nothing = await ran(mai);
    assert.deepEqual([...stands(nothing), nothing.missionId], ["NO_ACTION", "IGNORE_DUPLICATE", "all_at_work", false, null]);
    // And by the clock it comes to the same.
    office.later(31);
    await office.sweep();
    assert.deepEqual(stands(await only(byTheClock)), ["NO_ACTION", "IGNORE_DUPLICATE", "all_at_work", false]);
    go();
  });

  // ---- what a person or a rule gave somebody ----------------------------------------------------------------------------------

  test("work its owner tied to it on Orbit Today stands for it: nothing else is begun while that goes on (A056)", async () => {
    await office.reads();
    const go = office.heldBack("The count is An's to have right");
    const r = await office.looksAfter("Tam", does("investigate", "Look into it", waitsFor("github.issue_labelled")));
    await office.sweep();
    const issue = await opens("The count is wrong on Mondays", { assignees: [an.gh] });
    office.later(31);
    await office.reads();
    const given = await office.gives("Binh", "Mondays", "The count is An's to have right.");
    const { key } = await office.on(an, "The count is wrong on Mondays");
    ok<TodayLinkChanged>(await an.b.send("POST", `/api/today/items/${key}/link`, { missionId: given }));
    await office.tells(of.github, ofIssue("labeled", issue, { labels: ["bug"] }));
    await office.sweep();
    const o = await only(r);
    assert.deepEqual([...stands(o), o.missionId, await begunFor(r)], ["LINKED", "LINK_EXISTING_WORK", "linked", false, given, []]);
    const [told] = await sql("SELECT evidence FROM autonomy.decisions WHERE occurrence_id = $1 AND to_state = 'LINKED'", [o.id]);
    assert.deepEqual(told?.evidence, { mission: given }, "what it was decided by is kept with the decision");
    go();
  });

  test("what an automation rule began about it stands for it, too (A056)", async () => {
    const go = office.heldBack("Look at it because a rule says so");
    const work = { title: "By a rule", goal: "Look at it because a rule says so.", target: { kind: "employee", employeeId: office.who.Binh }, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] };
    const template = ok<MissionTemplateView>(await office.b.send("POST", "/api/automation/templates", { name: "By a rule", document: work }), 201);
    const scope = { sourceIds: [of.github.source.id], templateIds: [template.id], departmentIds: [office.dept.Operations], limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null } };
    const grant = ok<AutomationGrantView>(await office.b.send("POST", "/api/automation/grants", { name: "Issues", description: "", scope, expiresInDays: null }), 201);
    const says = { sourceId: of.github.source.id, eventTypes: ["issues"], conditions: { all: [{ field: "action", op: "eq", value: "opened" }] }, templateId: template.id, templateRevision: template.revision, input: {}, grantId: grant.id, cooldownSeconds: 0, review: null };
    const rule = ok<TriggerRuleView>(await office.b.send("POST", "/api/automation/rules", { name: "Issues", description: "", state: "enabled", document: says }), 201);
    const [same, later] = [await office.looksAfter("Tam", does("investigate", "Look into it")), await office.looksAfter("Vy", does("investigate", "Look into it", waitsFor("github.issue_labelled")))];
    const checks = await office.looksAfter("Mai", does("verify", "Check what was done"));
    await office.sweep();
    const issue = await opens("A rule looks at this");
    await office.sweep();
    await office.tells(of.github, ofIssue("labeled", issue, { labels: ["bug"] }));
    await office.sweep();
    const [started] = await sql("SELECT mission_id::text AS id FROM automation.trigger_executions WHERE rule_id = $1", [rule.id]);
    for (const r of [same, later]) {
      const o = await only(r);
      assert.deepEqual([...stands(o), o.missionId], ["LINKED", "LINK_EXISTING_WORK", "linked", false, started?.id]);
    }
    // (Whoever checks what was done does something else with it.)
    assert.deepEqual([(await only(checks)).began, (await begunFor(same, later)).length], [true, 0]);
    ok(await office.b.send("PATCH", `/api/automation/rules/${rule.id}`, { state: "disabled" }, ifMatch(rule.version)));
    go();
  });

  test("a mission that only names it may be about it, or not: its owner is asked, and nothing is begun before they say (A056)", async () => {
    const go = office.heldBack("Somebody has to have a look at");
    const r = await office.looksAfter("Tam", does("investigate", "Look into it"));
    await office.sweep();
    const [byUrl, byNumber, like] = ["Named by its address", "Named by its number", "Nobody named this"].map((title) => github.work.issue(tools, title, { by: cara })) as [GitHubThread, GitHubThread, GitHubThread];
    const first = await office.gives("Binh", "The address", `Somebody has to have a look at https://github.com/acme/tools/issues/${byUrl.number} today.`);
    const second = await office.gives("Vy", "The number", `Somebody has to have a look at acme/tools#${byNumber.number}, and at acme/tools#${like.number}0.`);
    for (const t of [byUrl, byNumber, like]) await office.tells(of.github, ofIssue("opened", t));
    await settles(4, r);
    const now = async (): Promise<Record<string, AutonomyOccurrenceView>> => Object.fromEntries((await found(r)).map((o) => [o.title, o]));
    const asked = await now();
    assert.deepEqual(stands(asked["Nobody named this"] as AutonomyOccurrenceView), ["LINKED", "CREATE_NEW_WORK", "started", true], "a number is not part of a longer one");
    const [one, two] = [asked["Named by its address"], asked["Named by its number"]] as [AutonomyOccurrenceView, AutonomyOccurrenceView];
    assert.deepEqual([one, two].map((o) => [...stands(o), o.missionId]), [first, second].map((missionId) => ["WAITING_APPROVAL", "ESCALATE_CONFLICT", "seems_at_work", false, missionId]));
    const approval = await office.approval(one.approvalId as string);
    assert.match(approval.summary, new RegExp(`: acme/tools#${byUrl.number}\\. The mission "The address" names it, and may be about it already\\.$`));
    assert.equal((await begunFor(r)).length, 1);
    ok(await office.decides(one.approvalId as string, "reject"));
    ok(await office.decides(two.approvalId as string, "grant"));
    await settles(3, r);
    const after = await now();
    assert.deepEqual([one, two].map((o) => stands(after[o.title] as AutonomyOccurrenceView)), [["NO_ACTION", null, "declined", false], ["LINKED", "CREATE_NEW_WORK", "started", true]], "(that is its owner's word, and no decision of anybody's here)");
    assert.equal((await begunFor(r)).length, 2);
    go();
  });

  // ---- another round of it ------------------------------------------------------------------------------------------------------

  test("another commit is another thing to review: what was said of the one before is kept, and says that it is about that one (A057)", async () => {
    const r = await office.looksAfter("Tam", does("review", "Review it", waitsFor("github.review_requested")));
    await office.sweep();
    const pull = github.work.pullRequest(tools, "Count what comes back", { by: cara, reviewers: [tam], head: sha("a") });
    await office.tells(of.github, ofPull("review_requested", pull));
    await settles(1, r);
    const first = await only(r);
    assert.deepEqual([first.round, first.outdated], [sha("a"), false]);
    await office.accepts(first.missionId as string);
    const go = office.heldBack("Review it");
    office.later(1);
    await pushes(pull, sha("b"));
    await office.sweep();
    office.later(1);
    await pushes(pull, sha("c"));
    await office.sweep();
    const stand = async (): Promise<unknown[]> => (await found(r)).map((o) => [o.round[0], o.state, o.reason?.code, o.outdated]);
    assert.deepEqual(await stand(), [["a", "LINKED", "started", true], ["b", "LINKED", "started", true], ["c", "DEFERRED", "earlier_at_work", false]], "whoever reviews the one before finishes that first");
    const [, second, third] = (await found(r)) as [AutonomyOccurrenceView, AutonomyOccurrenceView, AutonomyOccurrenceView];
    assert.equal(third.missionId, second.missionId);
    go();
    await office.quiet(second.missionId as string);
    await settles(2, r);
    assert.deepEqual(await stand(), [["a", "LINKED", "started", true], ["b", "LINKED", "started", true], ["c", "LINKED", "started", false]]);
    const all = await found(r);
    assert.equal(new Set(all.map((o) => o.missionId)).size, 3, "three reviews, each of its own commit");
    // What the first came to is there as it was, and is no word on what is there now.
    const before = await office.mission(first.missionId as string);
    assert.deepEqual([before.state, before.handoffs.map((x) => x.status)], ["completed", ["accepted"]]);
    const told = (await office.request(all[2]?.missionId as string)) as { facts?: Record<string, unknown> };
    assert.ok(JSON.stringify(told).includes(sha("c")) && !JSON.stringify(told).includes(sha("a")), JSON.stringify(told));
  });

  test("opened again while somebody is at it: that is looked at once they are through, as work of its own (A058)", async () => {
    const go = office.heldBack("Look into it");
    const r = await office.looksAfter("Tam", does("investigate", "Look into it", waitsFor("github.issue_opened", "github.issue_reopened")));
    await office.sweep();
    const issue = await opens("The belt stops");
    await office.sweep();
    office.later(30);
    await reopens(issue);
    await office.sweep();
    const [first, again] = (await found(r)) as [AutonomyOccurrenceView, AutonomyOccurrenceView];
    assert.deepEqual([stands(first), stands(again), again.missionId === first.missionId], [["LINKED", "CREATE_NEW_WORK", "started", true], ["DEFERRED", "DEFER", "earlier_at_work", false], true]);
    assert.ok(first.round === "opened" && again.round.startsWith("reopened-"), `${first.round} ${again.round}`);
    go();
    await office.quiet(first.missionId as string);
    // (That it was handed in wakes it: nobody waits for the next time it is looked at anyway.)
    await office.sweep();
    await office.sweep();
    const [, now] = (await found(r)) as [AutonomyOccurrenceView, AutonomyOccurrenceView];
    assert.deepEqual([...stands(now), now.missionId !== first.missionId, (await begunFor(r)).length], ["LINKED", "CREATE_NEW_WORK", "started", true, true, 2]);
  });

  // ---- nothing in a circle --------------------------------------------------------------------------------------------------------

  // What the connector's own sign-in writes there, as GitHub and Azure DevOps answer it.
  const pulls: GitHubPullThread[] = [];
  const connected = (...items: AzureWorkItem[]): void => {
    const isClone = (file: string, args: string[]): boolean => program("gh", "repo", "clone")(file, args) && args[2] === "https://github.com/acme/tools.git";
    office.fake.on(isClone, { run: ({ cwd, args }) => ({ stdout: execFileSync("git", ["clone", "--quiet", "--branch", office.tools.base, office.tools.git.url, join(cwd, args[3] as string)], { encoding: "utf8" }) }) });
    const isPull = (file: string, args: string[]): boolean => program("gh", "api")(file, args) && args.includes("POST") && args.includes("repos/acme/tools/pulls");
    office.fake.on(isPull, {
      run: ({ args }) => {
        const [title, head] = ["title=", "head="].map((k) => args.find((a) => a.startsWith(k))?.slice(k.length) as string) as [string, string];
        const t = github.work.pullRequest(tools, title, { by: an.gh, head: office.tools.tip(head) as string });
        t.pull.head.ref = head;
        pulls.push(t);
        return { stdout: JSON.stringify({ number: t.number, html_url: `https://github.com/acme/tools/pull/${t.number}` }) };
      },
    });
    const isItem = (file: string, args: string[]): boolean => program("az", "rest")(file, args) && args.some((a) => /\/_apis\/wit\/workitems\/\d+\?/.test(a));
    office.fake.on(isItem, {
      run: ({ args }) => {
        const [, id] = /\/workitems\/(\d+)\?/.exec(args.find((a) => a.includes("/workitems/")) as string) as unknown as [string, string];
        const item = items.find((w) => w.id === Number(id)) ?? assert.fail(`no work item ${id}`);
        if (args.includes("patch")) azure.work.change(item, { state: (JSON.parse(args[args.indexOf("--body") + 1] as string) as { value: string }[])[0]?.value as string });
        return { stdout: JSON.stringify({ id: item.id, fields: { "System.TeamProject": item.project.name, "System.State": item.state } }) };
      },
    });
  };
  const depthOf = async (missionId: string | null | undefined): Promise<number> => Number((await sql("SELECT causal_depth FROM workforce.missions WHERE id = $1", [missionId ?? null]))[0]?.causal_depth);

  test("whoever mends what failed is not set to work by what their own change breaks; a colleague is, one step further on (A059)", async () => {
    connected();
    const mends = (words: string): ResponsibilityDocument => does("maintenance", words, { ...waitsFor("github.check_failed"), actions: ["workspace.execute", "repository.read", "connector.write"] });
    const branch = (n: number): string => `orbit/count-once-${n}`;
    const answers: string[] = [];
    const writes = async (t: Parameters<Parameters<typeof office.does.set>[1]>[0]): Promise<void> => {
      const patch = `diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n # tools\n+Counted once.\n`;
      const headBranch = branch(answers.length + 1);
      answers.push((await t.call("github_create_pull_request", { repository: "acme/tools", headBranch, title: "Count once", body: "It counts once.", patch })).text);
      await office.handsIn(t);
    };
    for (const words of ["Mend what failed", "Mend it as well"]) office.does.set(words, writes);
    const tams = await office.looksAfter("Tam", mends("Mend what failed"));
    await office.sweep();
    const fails = (name: string, commit: string, on: string, id: number) => office.tells(of.github, ofCheck(tools, { name, conclusion: "failure", sha: commit, branch: on, at: office.now(), id }));
    await fails("unit", office.tools.tip(office.tools.base) as string, office.tools.base, 501);
    await settles(1, tams);
    const mended = await only(tams);
    const [opened] = pulls as [GitHubPullThread];
    assert.equal(pulls.length, 1, answers.join("\n"));
    assert.deepEqual([mended.began, opened.pull.head.ref, await depthOf(mended.missionId)], [true, branch(1), 0]);
    // GitHub tells of it like of anybody's: nothing there says whose it is.
    const vys = await office.looksAfter("Vy", mends("Mend it as well"));
    await office.sweep();
    office.later(5);
    await office.tells(of.github, ofPull("opened", opened));
    await fails("unit", opened.pull.head.sha, branch(1), 502);
    await settles(2, vys);
    const [, own] = (await found(tams)) as [AutonomyOccurrenceView, AutonomyOccurrenceView];
    assert.deepEqual([stands(own), own.reason?.words], [["NO_ACTION", "NO_ACTION", "own_work", false], "It came of this responsibility's own work, or of its employee's other work of the same kind."]);
    const theirs = await only(vys);
    assert.deepEqual([...stands(theirs), await depthOf(theirs.missionId)], ["LINKED", "CREATE_NEW_WORK", "started", true, 1]);
    // And that one's own change breaks as well: it is Tam's to look at, one step further -- and so to the end.
    for (const [depth, i] of [[2, 1], [3, 2]] as const) {
      office.later(5);
      await fails("unit", (pulls[i] as GitHubPullThread).pull.head.sha, branch(i + 1), 503 + i);
      await settles(3, tams, vys);
      const whose = i % 2 === 1 ? tams : vys;
      const last = (await found(whose)).at(-1) as AutonomyOccurrenceView;
      assert.deepEqual([...stands(last), await depthOf(last.missionId)], ["LINKED", "CREATE_NEW_WORK", "started", true, depth]);
    }
    office.later(5);
    await fails("unit", (pulls[3] as GitHubPullThread).pull.head.sha, branch(4), 510);
    await settles(2, tams, vys);
    const ends = [...(await found(tams)), ...(await found(vys))].filter((o) => !o.began).map((o) => o.reason?.code).sort();
    assert.deepEqual([ends.filter((c) => c === "too_deep").length, pulls.length], [1, 4], `four times by themselves, and there it ends: ${JSON.stringify(ends)}`);
  });

  test("a state its own work set is no news to it; what somebody does with the thing afterwards is (A059)", async () => {
    const item = azure.work.item(fabrikam, fiber, "The printer is out of paper", { type: "Bug", by: an.az, state: "New" });
    connected(item);
    office.does.set("Take it up", async (t) => {
      const r = await t.call("azure_devops_set_state", { url: `https://dev.azure.com/${AZURE.organization}/${AZURE.project}/_workitems/edit/${item.id}`, state: "Active" });
      assert.equal(r.isError, false, r.text);
      await office.handsIn(t);
    });
    const r = await office.looksAfter("Tam", does("maintenance", "Take it up", { ...waitsFor("azure.work_item_created", "azure.work_item_changed"), sources: [from("azure", "web")], actions: ["workspace.execute", "repository.read", "connector.write"] }));
    await office.sweep();
    await office.tells(of.azure, ofNewItem(item, office.now()));
    await settles(1, r);
    assert.deepEqual([(await only(r)).began, item.state], [true, "Active"]);
    await office.tells(of.azure, ofItem(item, office.now(), { "System.State": "New" }));
    await settles(2, r);
    assert.deepEqual(await office.stands(r.id), ["LINKED started", "NO_ACTION own_work"]);
    office.later(90);
    azure.work.change(item, { state: "Resolved" });
    await office.tells(of.azure, ofItem(item, office.now(), { "System.State": "Active" }));
    await settles(2, r);
    assert.deepEqual(await office.stands(r.id), ["LINKED started", "NO_ACTION own_work", "LINKED started"]);
  });

  test("the same thing again and again in one day: after a few times it waits for the next (A059)", async () => {
    const r = await office.looksAfter("Tam", does("investigate", "Look into it", waitsFor("github.issue_opened", "github.issue_reopened")));
    await office.sweep();
    const issue = await opens("It comes and goes");
    await settles(1, r);
    for (let i = 0; i < 5; i += 1) {
      office.later(20);
      await reopens(issue);
      await settles(2, r);
    }
    const all = await found(r);
    const last = all.at(-1) as AutonomyOccurrenceView;
    assert.deepEqual([all.map((o) => o.reason?.code), last.state, last.decision], [["started", "started", "started", "started", "started", "often"], "DEFERRED", "DEFER"]);
    // (Not before a day after the first of them.)
    const began = Date.parse(String((await sql("SELECT began_at FROM autonomy.occurrences WHERE id = $1", [all[0]?.id]))[0]?.began_at));
    assert.equal(Date.parse(last.notBefore as string), began + 86_400_000);
    office.goTo(new Date(began + 86_400_000 + 60_000).toISOString());
    await settles(2, r);
    assert.deepEqual([(await found(r)).at(-1)?.reason?.code, (await begunFor(r)).length], ["started", 6]);
  });

  test("an outside system that passes on what it was told says how far that came: past the end of the chain nothing begins (A059)", async () => {
    const shop = await office.hook("The shop's system");
    const r = await office.looksAfter("Tam", document({ name: "Look into what it says", trigger: { kind: "event", events: ["webhook.received"] }, sources: [{ kind: "event_source", sourceId: shop.source.id, repositories: [] }], workTypes: [], limits: MANY }));
    await office.sweep();
    const passes = async (id: string, depth: number, chain: string): Promise<void> => {
      const body = JSON.stringify({ order: id });
      const t = Math.floor(Date.now() / 1000);
      const signature = createHmac("sha256", shop.secret as string).update([t, id, "order.late", depth, chain, body].join("\n")).digest("hex");
      const headers = { "content-type": "application/json", "orbit-event-id": id, "orbit-event-type": "order.late", "orbit-causal-depth": String(depth), "orbit-correlation-id": chain, "orbit-signature": `t=${t},v1=${signature}` };
      const a = await fetch(`${h.url}${shop.source.hookPath}`, { method: "POST", headers, body });
      assert.equal(a.status, 202, await a.text());
    };
    await passes("o-3", 3, "chain-1");
    await passes("o-4", 4, "chain-1");
    await settles(3, r);
    const rows = await sql("SELECT state, reason_code, causal_depth, correlation_id, mission_id FROM autonomy.occurrences WHERE responsibility_id = $1", [r.id]);
    assert.deepEqual(rows.map((x) => [x.state, x.reason_code, x.causal_depth, x.correlation_id]), [["LINKED", "started", 3, "chain-1"]]);
    assert.equal(await depthOf(String(rows[0]?.mission_id)), 3, "its mission is as far on as what it is about");
    // (What is past the end is written down as that, and is nobody's work.)
    assert.deepEqual(await sql("SELECT state, ignored_reason FROM automation.incoming_events WHERE source_id = $1 AND external_event_id = 'o-4'", [shop.source.id]), [{ state: "ignored", ignored_reason: "too_deep" }]);
  });

  // ---- at the same moment ---------------------------------------------------------------------------------------------------------

  test("four employees and two servers at the same moment: each thing is begun once, and everybody else is told by whom (A060)", async () => {
    const all: ResponsibilityView[] = [];
    for (const name of EVERYBODY) all.push(await office.looksAfter(name, does("investigate", `Look into it (${name})`)));
    await office.sweep();
    const other = await office.beside();
    try {
      for (let i = 1; i <= 6; i += 1) await opens(`Together ${i}`);
      for (let i = 0; i < 12; i += 1) {
        await office.sweep(h, other);
        await office.quiet(...(await begunFor(...all)));
      }
      const begun = await begunFor(...all);
      assert.equal(begun.length, 6, "six issues, six pieces of work");
      const seen = (await Promise.all(all.map(found))).flat();
      assert.equal(seen.length, 24);
      for (let i = 1; i <= 6; i += 1) {
        const about = seen.filter((o) => o.title === `Together ${i}`);
        const did = about.filter((o) => o.began);
        assert.deepEqual([about.length, did.length, new Set(about.map((o) => `${o.state} ${o.missionId}`)).size], [4, 1, 1], JSON.stringify(about.map((o) => [o.employeeName, o.state, o.reason?.code, o.missionId])));
        for (const o of about.filter((x) => !x.began)) assert.ok(["linked", "handed_in"].includes(o.reason?.code as string), o.reason?.code);
      }
      assert.deepEqual(await sql("SELECT subject, count(*)::int AS n FROM autonomy.claims WHERE responsibility_id = ANY($1::uuid[]) GROUP BY subject HAVING count(*) > 1", [all.map((r) => r.id)]), []);
    } finally {
      await other.close(true);
    }
  });

  test("and the same by a person at the very moment: one of the two begins", async () => {
    const tams = await office.looksAfter("Tam", does("investigate", "Look into it (Tam)"));
    const byHand = await office.drafted("Vy", does("investigate", "Look into all of it", { ...called("Who is first"), trigger: { kind: "manual" } }));
    await office.sweep();
    await opens("Who is first?");
    await office.delivered();
    office.later(0.1);
    const run = async (): Promise<Reply> => office.b.send("POST", `/api/responsibilities/${byHand.id}/run`, { digest: byHand.digest }, fresh());
    const answers = await Promise.all([run(), office.sweep()]);
    const ran = ok<AutonomyOccurrenceView>(answers[0], 201);
    await settles(3, tams);
    const mine = await only(tams);
    const begun = await begunFor(tams, byHand);
    assert.equal(begun.length, 1, JSON.stringify([stands(ran), stands(mine)]));
    assert.ok(ran.began ? mine.missionId === ran.missionId : ran.reason?.code === "all_at_work", JSON.stringify([stands(ran), stands(mine)]));
  });
});
