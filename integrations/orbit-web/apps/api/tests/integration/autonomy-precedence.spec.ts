// WHAT GOES FIRST (0.9.1, ADR 0069), on the whole application and PostgreSQL: what an employee has in hand and can go on with
// goes before anything it finds by itself, by one order of steps --
//   - what its team handed in, then what was sent back to it, then what it is at or was given, before what it found;
//   - what only waits for a person holds nothing back, and neither does what waits for a team;
//   - what a person set to be critical goes before everything that does not run yet, and interrupts nothing that does;
//   - what nobody waits for is not put off for ever, and what weighs the same stays in the order it was found;
// and a person reads that order with its reasons, and says otherwise: another place, not now, never, or somebody else. What
// they put off in their own Orbit Today no employee does for them, and nobody judges work they had a part in.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import {
  noResources,
  type AssignmentView,
  type AutonomyOccurrenceDetail,
  type AutonomyOccurrenceView,
  type AutonomyQueueView,
  type EventSourceWithSecret,
  type MissionDetail,
  type ResponsibilityDocument,
  type ResponsibilityView,
  type TodayItemView,
} from "@orbit-web/contracts";
import { HCM } from "../../src/testing/acceptance-office.js";
import { atWork, AutonomyOffice, fresh, timed } from "../../src/testing/autonomy-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import type { GitHubThread } from "../../src/testing/fake-github-work.js";
import { eventually, type Harness, type Reply } from "../../src/testing/harness.js";
import { ofIssue } from "../../src/testing/provider-events.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const MANY = { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 };
const FREE = { concurrentRuns: 1, hourlyRuns: 60, dailyRuns: 200, dailyMinutes: 1440, retryAttempts: 3, revisionCycles: 2 };
// That time of a day of May 2038 in Ho Chi Minh City (the 3rd is a Monday; the 32nd is the 1st of June).
const at = (day: number, time = "09:00"): string => {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  return new Date(Date.UTC(2038, 4, day, hours - 7, minutes, 5)).toISOString();
};
// Each test begins on a Monday morning of its own, and has the week to itself.
const MONDAYS = Array.from({ length: 24 }, (_, n) => 10 + 7 * n);
const COUNTS = { title: "Count", goal: "Count what is there.", file: "summary.md" };
const EVERYBODY = ["Tam", "Vy", "Binh", "Mai"];

describe("what goes first", () => {
  const office = new AutonomyOffice();
  const { github, an, cara } = office;
  const tools = office.tools.there;
  let h: Harness;
  let hook: EventSourceWithSecret;
  let repository = "";
  let monday = 0;
  // Puts back what a test had the account's policy say.
  let policy: () => Promise<unknown> = () => Promise.resolve();
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);

  // Somebody looks into every issue of acme/tools that is called so, from now on.
  const looksInto = (called: string, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    document({
      name: `Look into ${called}`, objective: "Nothing there is left lying.", kind: "investigate", trigger: { kind: "event", events: ["github.issue_opened"] }, sources: [{ kind: "event_source", sourceId: hook.source.id, repositories: [repository] }],
      workTypes: [], conditions: { all: [{ field: "title", op: "contains", value: called }] }, actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [repository] },
      work: { instructions: `Look into ${called}, please.`, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, limits: MANY, ...over,
    });
  const opens = async (title: string, over: Parameters<typeof github.work.issue>[2] = {}): Promise<GitHubThread> => {
    const t = github.work.issue(tools, title, { by: cara, ...over });
    await office.tells(hook, ofIssue("opened", t));
    return t;
  };
  // What its mission is called.
  const about = (called: string, t: GitHubThread): string => `Look into ${called}: acme/tools#${t.number}`;
  const found = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView[]> => (await office.activity(r.id)).reverse();
  const only = async (r: ResponsibilityView, title?: string): Promise<AutonomyOccurrenceView> => {
    const all = (await found(r)).filter((o) => title === undefined || o.title === title);
    assert.equal(all.length, 1, JSON.stringify(all.map((o) => [o.title, o.state, o.reason?.code])));
    return all[0] as AutonomyOccurrenceView;
  };
  const stands = (o: AutonomyOccurrenceView): unknown[] => [o.state, o.reason?.code, o.began];
  // Looked at again and again, each time once whoever is at what it began is through with it.
  const settles = async (times: number, ...responsibilities: ResponsibilityView[]): Promise<void> => {
    for (let i = 0; i < times; i += 1) {
      await office.sweep();
      for (const r of responsibilities) await office.quiet(...(await found(r)).flatMap((o) => (o.began ? [o.missionId as string] : [])));
    }
  };
  const queue = async (name: string): Promise<AutonomyQueueView> => ok(await office.b.get(`/api/employees/${office.who[name]}/autonomy/queue`));
  const detail = async (id: string): Promise<AutonomyOccurrenceDetail> => ok(await office.b.get(`/api/autonomy/occurrences/${id}`));
  // What a person says of one thing found (`version`: as they read it; now, when they do not say).
  const says = async (o: { id: string }, verb: string, body?: unknown, version?: number): Promise<Reply> =>
    office.b.send("POST", `/api/autonomy/occurrences/${o.id}/${verb}`, body, ifMatch(version ?? (await detail(o.id)).occurrence.version));
  const said = async (o: { id: string }, verb: string, body?: unknown, version?: number): Promise<AutonomyOccurrenceDetail> => ok(await says(o, verb, body, version));
  // Everything of somebody's that ran, in the order it began: what it was of, and what for.
  const ran = async (name: string, ...missionIds: string[]): Promise<string[]> =>
    (await sql("SELECT m.title, r.purpose FROM workforce.runs r JOIN workforce.assignments a ON a.id = r.assignment_id JOIN workforce.missions m ON m.id = a.mission_id WHERE r.employee_id = $1 AND m.id = ANY($2) AND r.started_at IS NOT NULL ORDER BY r.started_at, r.id", [office.who[name], missionIds])).map((r) => `${r.title}: ${r.purpose}`);
  const partOf = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId !== null) as AssignmentView;
  const partWhen = (missionId: string, state: string): Promise<MissionDetail> => eventually(() => office.mission(missionId), (m) => partOf(m)?.state === state, 30_000);
  const until = (): { over: () => Promise<void>; go: () => void } => {
    let go = (): void => undefined;
    const over = new Promise<void>((resolve) => (go = resolve));
    return { over: () => over, go: () => go() };
  };
  const sendsBack = async (missionId: string): Promise<void> => {
    const m = await office.rootWhen(missionId, "AWAITING_ACCEPTANCE");
    const root = office.root(m);
    ok(await office.b.send("POST", `/api/assignments/${root.id}/request-revision`, { handoffDigest: m.handoffs.find((x) => x.assignmentId === root.id && x.status === "submitted")?.digest, criteria: "Say who was there." }, ifMatch(root.version)));
  };

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    repository = (await office.registers(tools))[0]?.id as string;
    hook = await office.hook("GitHub", "github");
    office.goTo(at(3));
    await office.watches(an, [office.repo(tools)], [office.project(office.fabrikam, office.fiber)]);
    await office.reads();
  });
  // Everybody works by themselves alike, whatever the test before had them do.
  beforeEach(async () => {
    monday = MONDAYS.shift() as number;
    office.goTo(at(monday));
    for (const name of EVERYBODY) {
      const { enabled } = await office.sets(name, atWork({ limits: FREE, readsToday: true }));
      if (!enabled) await office.switches(name, "enable");
    }
  });
  afterEach(async () => {
    await policy();
    policy = () => Promise.resolve();
    await office.clears();
  });
  after(() => office.shut());

  // ---- what it has in hand ------------------------------------------------------------------------------------------------------

  test("what its team handed in goes before what it found; while it waits for its team, or for its owner, it goes on (A076, A080)", async () => {
    const r = await office.looksAfter("Mai", looksInto("a leak"));
    await office.sweep();
    const decides = until();
    office.leads("Take stock", { to: office.who.Tam as string, ...COUNTS }, decides.over);
    const counts = office.heldBack("Count what is there");
    const given = await office.gives("Mai", "Stock", "Take stock.");
    await partWhen(given, "RUNNING");
    // Its team is at work: that is no reason to do nothing.
    const roof = about("a leak", await opens("a leak in the roof"));
    await settles(2, r);
    assert.deepEqual(stands(await only(r)), ["LINKED", "started", true]);
    // Its team hands in: it has to decide, and nothing of its own begins before it did.
    counts();
    await partWhen(given, "AWAITING_ACCEPTANCE");
    const cellar = about("a leak", await opens("a leak in the cellar"));
    await office.sweep();
    await office.sweep();
    const waiting = await only(r, "a leak in the cellar");
    assert.deepEqual([...stands(waiting), waiting.reason?.words], ["READY", "other_work_first", false, "1 review of what its team handed in goes first."]);
    const q = await queue("Mai");
    assert.deepEqual(q.commitments.map((c) => [c.title, c.step, c.goesFirst]), [["Stock", "review", true], [roof, "under_way", false]]);
    assert.deepEqual(q.findings.map((f) => [f.place, f.occurrence.title, f.step, f.standsAs, f.waits?.code]), [[1, "a leak in the cellar", "found", "found", "other_work_first"]]);
    // It decides and hands the whole in: now its owner has to, and that holds nobody back.
    decides.go();
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    await settles(2, r);
    assert.deepEqual(stands(await only(r, "a leak in the cellar")), ["LINKED", "started", true]);
    assert.deepEqual((await queue("Mai")).commitments.map((c) => [c.title, c.goesFirst, c.words]).sort(), [
      [roof, false, "It is handed in, and waits for your decision."],
      [cellar, false, "It is handed in, and waits for your decision."],
      ["Stock", false, "It is handed in, and waits for your decision."],
    ]);
  });

  test("with something of its team's left to do it goes back to waiting, and on with what it found -- at once, not some time later", async () => {
    const r = await office.looksAfter("Mai", looksInto("a stain"));
    await office.sweep();
    const decides = until();
    const second = office.heldBack("Count what is left");
    office.does.set("Take stock of both", async (t) => {
      if (!t.prompt.includes("The parts you gave your team")) {
        const given = await t.call("delegate", { parts: [{ key: "a", employee: office.who.Tam, title: "First", goal: "Count the first.", deliverables: ["summary.md"] }, { key: "b", employee: office.who.Vy, title: "Second", goal: "Count what is left.", deliverables: ["summary.md"] }] });
        assert.equal(given.isError, false, given.text);
        return;
      }
      await decides.over();
      await t.call("review_unit", { part: "a", decision: "accept" });
    });
    const given = await office.gives("Mai", "Both", "Take stock of both.");
    await eventually(() => office.mission(given), (m) => m.assignments.some((a) => a.unitKey === "a" && a.state === "AWAITING_ACCEPTANCE") && m.assignments.some((a) => a.unitKey === "b" && a.state === "RUNNING"), 30_000);
    await opens("a stain on the wall");
    await office.sweep();
    await office.sweep();
    assert.deepEqual(stands(await only(r)), ["READY", "other_work_first", false]);
    decides.go();
    await eventually(() => office.mission(given), (m) => m.assignments.some((a) => a.unitKey === "a" && a.state === "COMPLETED") && office.root(m).state === "WAITING_FOR_SUBORDINATES", 30_000);
    await settles(2, r);
    assert.deepEqual([...stands(await only(r)), office.root(await office.mission(given)).state], ["LINKED", "started", true, "WAITING_FOR_SUBORDINATES"]);
    second();
    await eventually(() => office.mission(given), (m) => m.assignments.some((a) => a.unitKey === "b" && a.state === "AWAITING_ACCEPTANCE"), 30_000);
  });

  test("what was sent back to it goes before what can be done another day as well (A077)", async () => {
    const r = await office.looksAfter("Binh", looksInto("dust", { kind: "maintenance" }));
    await office.sweep();
    const given = await office.gives("Binh", "Minutes", "Write the minutes.");
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    const writes = office.heldBack("Write the minutes");
    await sendsBack(given);
    await opens("dust on the shelf");
    await office.sweep();
    await office.sweep();
    const waiting = await only(r);
    assert.deepEqual([...stands(waiting), waiting.reason?.words], ["READY", "other_work_first", false, "1 piece of work that was sent back goes first."]);
    const q = await queue("Binh");
    assert.deepEqual([q.reviewFirst, q.standing.state, q.more], [true, "on", { commitments: 0, findings: 0 }]);
    assert.deepEqual(q.commitments.map((c) => [c.step, c.assignmentId, c.own, c.goesFirst, c.words]), [["revision", office.root(await office.mission(given)).id, false, true, "It was sent back, and is done again."]]);
    assert.deepEqual(q.findings.map((f) => [f.step, f.why, f.waits?.words]), [["maintenance", ["priority 5 (50)"], waiting.reason?.words]]);
    writes();
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    await settles(2, r);
    assert.deepEqual(stands(await only(r)), ["LINKED", "started", true]);
  });

  test("what who leads it gives it goes before what it found, though that was there first (A078)", async () => {
    const r = await office.looksAfter("Tam", looksInto("a typo"));
    await office.sweep();
    const first = office.heldBack("Look into a typo");
    const title = about("a typo", await opens("a typo in the title"));
    await office.sweep();
    await office.rootWhen((await only(r)).missionId as string, "RUNNING");
    const footer = about("a typo", await opens("a typo in the footer"));
    await office.sweep();
    assert.deepEqual(stands(await only(r, "a typo in the footer")), ["READY", "busy", false]);
    // While it is at the first, its manager gives it something.
    office.leads("Take stock", { to: office.who.Tam as string, ...COUNTS });
    const counts = office.heldBack("Count what is there");
    const given = await office.gives("Mai", "Stock", "Take stock.");
    const part = partOf(await partWhen(given, "ASSIGNED"));
    first();
    await partWhen(given, "RUNNING");
    await office.sweep();
    await office.sweep();
    const waiting = await only(r, "a typo in the footer");
    assert.deepEqual([...stands(waiting), waiting.reason?.words, part.employeeId], ["READY", "other_work_first", false, "1 piece of work it is at goes first.", office.who.Tam]);
    counts();
    await partWhen(given, "COMPLETED");
    await settles(2, r);
    assert.deepEqual(await ran("Tam", given, ...(await office.begun(r.id))), [`${title}: work`, "Stock: work", `${footer}: work`]);
  });

  test("where its owner does not have it so, what it found does not wait for what it was given", async () => {
    await office.sets("Tam", { reviewFirst: false });
    const r = await office.looksAfter("Tam", looksInto("a crack"));
    await office.sweep();
    const counts = office.heldBack("Count the cracks");
    const given = await office.gives("Tam", "Cracks", "Count the cracks.");
    await office.rootWhen(given, "RUNNING");
    await opens("a crack in the glass");
    await office.sweep();
    const o = await only(r);
    const q = await queue("Tam");
    assert.deepEqual([...stands(o), q.reviewFirst, q.commitments.some((c) => c.goesFirst)], ["LINKED", "started", true, false, false]);
    // (One attempt of an employee runs at a time all the same.)
    assert.equal(office.root(await office.mission(o.missionId as string)).state, "ASSIGNED");
    counts();
    await office.quiet(o.missionId as string);
  });

  // ---- what is critical, and what nobody waits for ------------------------------------------------------------------------------

  test("what its owner set to be critical goes before a review too, and interrupts nothing (A079)", async () => {
    await office.sets("Mai", { limits: { ...FREE, concurrentRuns: 3 } });
    const [usual, outages] = [await office.looksAfter("Mai", looksInto("a question")), await office.looksAfter("Mai", looksInto("an outage", { critical: true }))];
    await office.sweep();
    const reads = office.heldBack("Look into a question");
    const decides = until();
    office.leads("Take stock", { to: office.who.Tam as string, ...COUNTS }, decides.over);
    const counts = office.heldBack("Count what is there");
    const given = await office.gives("Mai", "Stock", "Take stock.");
    await partWhen(given, "RUNNING");
    const day = about("a question", await opens("a question of the day"));
    await office.sweep();
    const first = (await only(usual, "a question of the day")).missionId as string;
    await office.rootWhen(first, "RUNNING");
    // It is at something of its own. Its team hands in, and then something breaks -- and something else is asked.
    counts();
    await partWhen(given, "AWAITING_ACCEPTANCE");
    const taste = about("a question", await opens("a question of taste"));
    const east = about("an outage", await opens("an outage in the east"));
    await office.sweep();
    await office.sweep();
    const broken = await only(outages, "an outage in the east");
    assert.deepEqual([stands(broken), stands(await only(usual, "a question of taste"))], [["LINKED", "started", true], ["READY", "other_work_first", false]]);
    assert.equal(office.root(await office.mission(first)).state, "RUNNING", "what runs goes on");
    assert.deepEqual(await sql("SELECT r.scheduling_class, r.state, m.critical FROM workforce.runs r JOIN workforce.assignments a ON a.id = r.assignment_id JOIN workforce.missions m ON m.id = a.mission_id WHERE m.id = $1", [broken.missionId]), [{ scheduling_class: "CRITICAL_INCIDENT", state: "waiting_for_resources", critical: true }]);
    reads();
    await office.quiet(broken.missionId as string);
    decides.go();
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    await settles(2, usual);
    const all = await ran("Mai", given, broken.missionId as string, ...(await office.begun(usual.id)));
    assert.deepEqual(all.slice(1), [`${day}: work`, `${east}: work`, "Stock: review", `${taste}: work`], JSON.stringify(all));
    assert.deepEqual((await sql("SELECT count(*)::int AS n FROM workforce.runs r JOIN workforce.assignments a ON a.id = r.assignment_id WHERE a.mission_id = $1", [first]))[0]?.n, 1, "in one go");
  });

  test("what nobody waits for is done all the same: each working day it waits it comes before more", async () => {
    await office.sets("Binh", { limits: { ...FREE, hourlyRuns: 1, dailyRuns: 1 } });
    const [daily, sometime] = [await office.looksAfter("Binh", looksInto("a parcel", { priority: 9 })), await office.looksAfter("Binh", looksInto("the archive", { kind: "maintenance", priority: 0 }))];
    await office.sweep();
    await opens("the archive is full");
    const begun: string[] = [];
    for (const day of [0, 1, 2]) {
      office.goTo(at(monday + day));
      await opens(`a parcel of day ${day + 1}`);
      await settles(3, daily, sometime);
      const today = [...(await found(daily)), ...(await found(sometime))].filter((o) => o.began && !begun.includes(o.title)).map((o) => o.title);
      begun.push(...today);
    }
    // One a day: on the third day it came before what came that morning, and what weighs more.
    assert.deepEqual(begun, ["a parcel of day 1", "a parcel of day 2", "the archive is full"]);
    const o = await only(sometime, "the archive is full");
    assert.equal(o.reason?.words, "Work on it was begun. It goes before 1 other thing its employee found: priority 0 (0). It had waited for 2 working days.");
    assert.deepEqual((await detail(o.id)).decisions.map((d) => [d.to, d.reason?.code, d.by]), [["DISCOVERED", undefined, "system"], ["READY", undefined, "system"], ["LINKED", "started", "system"]]);
  });

  test("with its autonomy off it does what it is given, in the order its owner says, and nothing else", async () => {
    const r = await office.looksAfter("Vy", looksInto("a noise"));
    await office.sweep();
    await office.switches("Vy", "disable");
    const sorts = office.heldBack("Sort the mail");
    const mail = await office.gives("Vy", "Mail", "Sort the mail.");
    await office.rootWhen(mail, "RUNNING");
    const [plants, windows] = [await office.gives("Vy", "Plants", "Water the plants."), await office.gives("Vy", "Windows", "Open the windows.")];
    await opens("a noise at night");
    await office.sweep();
    // The one given last is wanted first.
    const waiting = office.root(await office.mission(windows));
    assert.deepEqual([waiting.state, waiting.priority, waiting.actions.includes("prioritize")], ["QUEUED", 5, true]);
    const put = (priority: unknown, version = waiting.version): Promise<Reply> => office.b.send("POST", `/api/assignments/${waiting.id}/priority`, { priority }, ifMatch(version));
    assert.equal((await put(10)).status, 400);
    ok(await put(7));
    assert.deepEqual([office.root(await office.mission(windows)).priority, (await put(3)).status], [7, 412]);
    const at_work = office.root(await office.mission(mail));
    const late = await office.b.send("POST", `/api/assignments/${at_work.id}/priority`, { priority: 9 }, ifMatch(at_work.version));
    assert.deepEqual([late.status, codeOf(late)], [409, "invalid_transition"]);
    sorts();
    for (const id of [mail, windows, plants]) await office.accepts(id);
    assert.deepEqual(await ran("Vy", mail, plants, windows), ["Mail: work", "Windows: work", "Plants: work"]);
    assert.deepEqual([await found(r), (await queue("Vy")).standing.state], [[], "off"]);
  });

  // ---- what its owner says ------------------------------------------------------------------------------------------------------

  test("what weighs the same begins in the order it was found; a person's word moves one of them, and is no work by itself", async () => {
    const r = await office.looksAfter("Vy", looksInto("a lamp"));
    await office.sweep();
    const sorts = office.heldBack("Sort the mail");
    const mail = await office.gives("Vy", "Mail", "Sort the mail.");
    await office.rootWhen(mail, "RUNNING");
    const called: Record<string, string> = {};
    for (const room of ["one", "two", "three"]) {
      called[room] = about("a lamp", await opens(`a lamp in room ${room}`));
      await office.sweep();
      office.later(1);
    }
    await office.sweep();
    const line = async (): Promise<unknown[]> => (await queue("Vy")).findings.map((f) => [f.place, f.occurrence.title, f.points, f.waits?.code]);
    const asFound = ["one", "two", "three"].map((room, n) => [n + 1, `a lamp in room ${room}`, 50, "other_work_first"]);
    assert.deepEqual([await line(), await line()], [asFound, asFound]);
    const third = await only(r, "a lamp in room three");
    const moved = await said(third, "priority", { priority: 7 }, third.version);
    assert.deepEqual([moved.occurrence.priority, moved.occurrence.state, moved.occurrence.updatedAt, moved.queued?.place, moved.queued?.why], [7, "READY", third.updatedAt, 1, ["priority 7, as you said (70)"]]);
    assert.deepEqual(moved.decisions.slice(-1).map((d) => [d.from, d.to, d.reason?.code, d.by]), [["READY", "READY", "prioritized", "person"]]);
    assert.deepEqual(await line(), [[1, "a lamp in room three", 70, "other_work_first"], [2, "a lamp in room one", 50, "other_work_first"], [3, "a lamp in room two", 50, "other_work_first"]]);
    // Said again it changes nothing; read before somebody else moved it, it is not taken.
    assert.equal((await said(third, "priority", { priority: 7 })).occurrence.version, moved.occurrence.version);
    const late = await says(third, "priority", { priority: 9 }, third.version);
    assert.deepEqual([late.status, (await says(third, "priority", { priority: 10 })).status, (await says(third, "priority", {})).status], [412, 400, 400]);
    sorts();
    await office.rootWhen(mail, "AWAITING_ACCEPTANCE");
    await settles(4, r);
    assert.deepEqual(await ran("Vy", ...(await office.begun(r.id))), ["three", "one", "two"].map((room) => `${called[room]}: work`));
    // (Begun, it is a mission, and a person does with that what they do with any.)
    const over = await says(third, "cancel");
    assert.deepEqual([over.status, codeOf(over), (await detail(third.id)).queued], [409, "already_settled", null]);
  });

  test("put off, taken up again and called off: whoever was asked is asked no more, and nothing begins meanwhile", async () => {
    const r = await office.looksAfter("Tam", looksInto("a smell", { askBeforeStart: true }));
    await office.sweep();
    await opens("a smell in the lift");
    await office.sweep();
    await office.sweep();
    const asked = await only(r);
    assert.deepEqual(stands(asked), ["WAITING_APPROVAL", "asks_first", false]);
    const no = await says(asked, "resume");
    assert.deepEqual([no.status, codeOf(no)], [409, "invalid_transition"]);
    // Until tomorrow at ten.
    const off = await said(asked, "put-off", { until: at(monday + 1, "10:00") });
    assert.deepEqual([...stands(off.occurrence), off.occurrence.putOff, off.queued?.waits?.until], ["DEFERRED", "put_off", false, { until: at(monday + 1, "10:00") }, at(monday + 1, "10:00")]);
    await office.delivered();
    assert.notEqual((await office.approval(asked.approvalId as string)).state, "pending");
    office.goTo(at(monday + 1, "09:30"));
    await office.sweep();
    assert.deepEqual(stands(await only(r)), ["DEFERRED", "put_off", false]);
    office.goTo(at(monday + 1, "10:01"));
    await office.sweep();
    await office.sweep();
    const again = await only(r);
    assert.deepEqual([...stands(again), again.putOff, again.approvalId === asked.approvalId], ["WAITING_APPROVAL", "asks_first", false, null, false]);
    // Until they say otherwise: days later it waits just so, and what they read of it then still holds.
    const waits = await said(again, "put-off", { until: null });
    for (const day of [2, 3]) {
      office.goTo(at(monday + day));
      await office.sweep();
      office.later(61);
      await office.sweep();
    }
    const still = await only(r);
    assert.deepEqual([...stands(still), still.version, still.putOff], ["DEFERRED", "put_off", false, waits.occurrence.version, { until: null }]);
    const up = await said(still, "resume", undefined, waits.occurrence.version);
    assert.deepEqual([...stands(up.occurrence), up.occurrence.putOff, up.decisions.at(-1)?.by], ["DEFERRED", "taken_up", false, null, "person"]);
    await office.sweep();
    await office.sweep();
    const third = await only(r);
    assert.deepEqual(stands(third), ["WAITING_APPROVAL", "asks_first", false]);
    const never = await said(third, "cancel");
    await office.delivered();
    assert.deepEqual([...stands(never.occurrence), never.queued, (await office.approval(third.approvalId as string)).state === "pending"], ["CANCELLED", "called_off", false, null, false]);
    await settles(2, r);
    assert.deepEqual([await office.begun(r.id), (await found(r)).length], [[], 1]);
    // What nobody found, what is in the past, and what was read by nobody.
    const past = await says(third, "put-off", { until: at(monday) });
    assert.deepEqual([(await office.b.get(`/api/autonomy/occurrences/${randomUUID()}`)).status, past.status, (await office.b.send("POST", `/api/autonomy/occurrences/${third.id}/cancel`)).status], [404, 400, 428]);
    const words = (await office.record(an, "office.command")).filter((x) => String(x.command).startsWith("finding.")).map((x) => x.command);
    assert.deepEqual(words.slice(-4), ["finding.put_off", "finding.put_off", "finding.take_up", "finding.call_off"]);
  });

  test("what it found is given to somebody else: an ordinary mission about exactly that, and nobody does it twice", async () => {
    const r = await office.looksAfter("Tam", looksInto("a bill", { priority: 4, work: { instructions: "Find out who pays.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] } }));
    await office.sweep();
    const counts = office.heldBack("Count the cracks");
    await office.rootWhen(await office.gives("Tam", "Cracks", "Count the cracks."), "RUNNING");
    const bill = about("a bill", await opens("a bill of last year"));
    await office.sweep();
    await office.sweep();
    const waiting = await only(r);
    assert.deepEqual(stands(waiting), ["READY", "other_work_first", false]);
    const own = await says(waiting, "reassign", { employeeId: office.who.Tam });
    await office.may("Binh", "repository", repository, "NO_ACCESS");
    const blind = await says(waiting, "reassign", { employeeId: office.who.Binh });
    assert.deepEqual([own.status, codeOf(own), blind.status, codeOf(blind), (await says(waiting, "reassign", { employeeId: randomUUID() })).status], [422, "same_employee", 403, "not_theirs_to_read", 404]);
    await office.may("Binh", "repository", repository, "INHERIT");
    // Vy does it, before Tam comes to it.
    const given = await said(waiting, "reassign", { employeeId: office.who.Vy }, waiting.version);
    const missionId = given.occurrence.missionId as string;
    assert.deepEqual([...stands(given.occurrence), given.queued, given.decisions.at(-1)?.by], ["LINKED", "reassigned", false, null, "person"]);
    const m = await office.rootWhen(missionId, "AWAITING_ACCEPTANCE");
    assert.deepEqual([m.title, m.origin.kind, office.root(m).employeeId, office.root(m).priority, m.goal.includes("Find out who pays.")], [bill, "person", office.who.Vy, 4, true]);
    assert.ok(JSON.stringify(await office.request(missionId)).includes("a bill of last year"));
    // Nobody else does the same beside it.
    const beside = await office.looksAfter("Binh", looksInto("a bill", { name: "Bills as well" }));
    counts();
    await settles(2, r, beside);
    assert.deepEqual([(await office.begun(r.id)).length, await ran("Tam", missionId)], [1, []]);
    assert.deepEqual(await sql("SELECT employee_id, state FROM autonomy.claims WHERE mission_id = $1", [missionId]), [{ employee_id: office.who.Vy, state: "held" }]);
    const again = await says(waiting, "reassign", { employeeId: office.who.Binh });
    assert.deepEqual([again.status, codeOf(again)], [409, "already_settled"]);
  });

  test("whatever a time came for is given away with what there is to do about then", async () => {
    const r = await office.looksAfter("Tam", looksInto("a shelf", { name: "Go round the shelves", kind: "report", trigger: timed({ kind: "daily", at: "09:30" }), askBeforeStart: true }));
    await office.sweep();
    await opens("a shelf too low");
    await office.sweptAt(at(monday, "09:31"));
    await office.sweep();
    const asked = await only(r);
    assert.deepEqual(stands(asked), ["WAITING_APPROVAL", "asks_first", false]);
    const given = await said(asked, "reassign", { employeeId: office.who.Vy });
    await office.delivered();
    const missionId = given.occurrence.missionId as string;
    assert.deepEqual([...stands(given.occurrence), (await office.approval(asked.approvalId as string)).state === "pending"], ["LINKED", "reassigned", false, false]);
    assert.ok(JSON.stringify(await office.request(missionId)).includes("a shelf too low"));
    await office.rootWhen(missionId, "AWAITING_ACCEPTANCE");
  });

  test("what a person had run stands in no line: it waits for its yes, or is called off", async () => {
    policy = await office.policy(office.b, "autonomy.execute", "require_approval");
    const draft = await office.drafted("Tam", looksInto("a door", { trigger: { kind: "manual" } }));
    await opens("a door that sticks");
    const run = ok<AutonomyOccurrenceView>(await office.b.send("POST", `/api/responsibilities/${draft.id}/run`, { digest: draft.digest }, fresh()), 201);
    assert.deepEqual([run.state, (await detail(run.id)).queued, (await queue("Tam")).findings], ["WAITING_APPROVAL", null, []]);
    const no = await says(run, "put-off", { until: null });
    assert.deepEqual([no.status, codeOf(no)], [409, "run_by_hand"]);
    assert.deepEqual(stands((await said(run, "cancel")).occurrence), ["CANCELLED", "called_off", false]);
  });

  // ---- what its owner keeps for themselves ------------------------------------------------------------------------------------------

  describe("what the owner put off in their own Orbit Today", () => {
    const ofToday = (called: string, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument => looksInto(called, { trigger: { kind: "event", events: ["github.issue_assigned"] }, sources: [{ kind: "today", repositories: [repository] }], ...over });
    // An's own, from now on, as Orbit Today read it.
    const mine = async (title: string): Promise<TodayItemView> => {
      github.work.issue(tools, title, { by: cara, assignees: [an.gh] });
      office.later(31);
      await office.reads();
      return office.on(an, title);
    };
    beforeEach(() => office.reads());

    test("waits for as long as they said, and goes on at once when they take that back", async () => {
      const r = await office.looksAfter("Tam", ofToday("a form"));
      await office.sweep();
      const item = await mine("a form to fill in");
      await office.plan(an.b, item.key, { snooze: { minutes: 180 } });
      await office.sweep();
      await office.sweep();
      const waiting = await only(r);
      assert.deepEqual(stands(waiting), ["DEFERRED", "snoozed", false]);
      const { version } = waiting;
      office.later(61);
      await office.reads();
      await office.sweep();
      assert.deepEqual([...stands(await only(r)), (await only(r)).version], ["DEFERRED", "snoozed", false, version]);
      await office.plan(an.b, item.key, { snooze: null });
      await settles(2, r);
      assert.deepEqual(stands(await only(r)), ["LINKED", "started", true]);
    });

    test("and where they wait for somebody; what they approved goes on, and so does what a source of the company's tells", async () => {
      const [asks, told] = [await office.looksAfter("Tam", ofToday("a contract", { askBeforeStart: true })), await office.looksAfter("Vy", looksInto("a contract of the company", { name: "Contracts that are told", kind: "research" }))];
      await office.sweep();
      const item = await mine("a contract to sign");
      await office.sweep();
      await office.sweep();
      const asked = await only(asks);
      assert.deepEqual(stands(asked), ["WAITING_APPROVAL", "asks_first", false]);
      await office.plan(an.b, item.key, { waitingOn: "The lawyer" });
      // GitHub tells the company of the same one: that one of its employees looks after on the company's own authority.
      await office.tells(hook, ofIssue("opened", github.work.issue(tools, "a contract of the company", { by: cara })));
      await settles(2, told);
      assert.deepEqual(stands(await only(told)), ["LINKED", "started", true]);
      ok(await office.decides(asked.approvalId as string, "grant"));
      await settles(2, asks);
      assert.deepEqual(stands(await only(asks)), ["LINKED", "started", true], "they said yes to exactly this");
      const second = await mine("a contract to read");
      await office.plan(an.b, second.key, { waitingOn: "The lawyer" });
      await office.sweep();
      await office.sweep();
      assert.deepEqual(stands(await only(asks, "a contract to read")), ["DEFERRED", "waiting_on", false]);
    });

    test("is left out of what a time gives somebody to do about", async () => {
      const item = await mine("a receipt to keep");
      await mine("a receipt to file");
      await office.plan(an.b, item.key, { snooze: { minutes: 600 } });
      const r = await office.looksAfter("Tam", ofToday("a receipt", { name: "Go through receipts", trigger: timed({ kind: "daily", at: "11:00" }) }));
      await office.sweptAt(at(monday, "11:01"));
      await office.reads();
      await settles(2, r);
      const o = await only(r);
      assert.deepEqual(stands(o), ["LINKED", "started", true]);
      const request = JSON.stringify(await office.request(o.missionId as string));
      assert.deepEqual([request.includes("a receipt to file"), request.includes("a receipt to keep")], [true, false]);
    });
  });

  // ---- who judges what --------------------------------------------------------------------------------------------------------------

  test("nobody judges what they had a part in; what others did they may", async () => {
    const reviews = document({
      name: "Review results", objective: "Nothing goes out unseen.", kind: "review", trigger: { kind: "event", events: ["orbit.result_submitted"] }, sources: [{ kind: "orbit", reach: "department" }], workTypes: [], resources: noResources(),
      work: { instructions: "Say what is wrong with it.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, limits: MANY,
    });
    const r = await office.looksAfter("Mai", reviews);
    await office.sweep();
    office.leads("Take stock", { to: office.who.Tam as string, ...COUNTS });
    const [led, alone] = [await office.gives("Mai", "Stock", "Take stock."), await office.gives("Vy", "Alone", "Water the plants.")];
    await office.rootWhen(led, "AWAITING_ACCEPTANCE");
    await office.rootWhen(alone, "AWAITING_ACCEPTANCE");
    await settles(4, r);
    const all = (await found(r)).map((o) => [o.title, o.state, o.reason?.code]);
    assert.ok(all.filter(([title]) => title !== "Alone").every(([, state, code]) => state === "NO_ACTION" && (code === "not_independent" || code === "own_work")), JSON.stringify(all));
    assert.ok(all.some(([, , code]) => code === "not_independent"), JSON.stringify(all));
    assert.deepEqual(all.filter(([title]) => title === "Alone"), [["Alone", "LINKED", "started"]]);
  });
});
