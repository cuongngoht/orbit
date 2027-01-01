// WHAT EMPLOYEES' OWN WORK MAY TAKE, AND A DESK OF ONE'S OWN (0.9.1, ADR 0069), on the whole application and PostgreSQL. Everybody
// works from one pool -- the company's budget, the server, the AI connections, the sandboxes runs answer in:
//   - everything anybody began by themselves holds no more of it together than its share, however many servers give places out,
//     and what a person gives, asks or chats about starts beside it;
//   - a day's minutes are never spent twice, and what ended -- done, failed, paused, called off, its employee away or gone --
//     holds nothing any more;
//   - whose provider has no more asks it for nothing by themselves until it has;
//   - what the company leaves them is a person's to set, for everybody and for a department;
//   - each works at a desk of their own, with their own copy of a repository: nobody reads another's, nothing is fetched twice,
//     and what somebody left there unfinished is there when they go on.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import {
  noResources,
  usualCompanyAutonomy,
  type AutonomyOccurrenceView,
  type CompanyAutonomySettings,
  type CompanyAutonomyView,
  type EventSourceWithSecret,
  type ExecutiveConversationDetail,
  type ExecutiveSent,
  type ExecutiveState,
  type ResourceSummary,
  type ResponsibilityDependencies,
  type ResponsibilityDocument,
  type ResponsibilityView,
  type SessionSummary,
  type UpdateBudgetRequest,
} from "@orbit-web/contracts";
import { WorkerSignals } from "../../src/contexts/execution/application/worker-signals.js";
import { SESSION_SANDBOXES } from "../../src/modules/session-sandbox/session-sandboxes.js";
import { HCM } from "../../src/testing/acceptance-office.js";
import { atWork, AutonomyOffice, fresh } from "../../src/testing/autonomy-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import type { GitHubThread } from "../../src/testing/fake-github-work.js";
import { executiveAnswer } from "../../src/testing/executive-fixtures.js";
import { FakeSessionSandboxes } from "../../src/testing/fake-session-sandboxes.js";
import { claudeRun, eventually, type Harness, type Reply } from "../../src/testing/harness.js";
import { ofIssue } from "../../src/testing/provider-events.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const MANY = { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 };
const FREE = { concurrentRuns: 1, hourlyRuns: 60, dailyRuns: 200, dailyMinutes: 1440, retryAttempts: 3, revisionCycles: 2 };
// What one attempt takes here: its employee's CPU and memory, and its AI CLI's beside them.
const ATTEMPT = { cpuMillis: 1500, memoryMiB: 3072 };
// That time of a day of May 2038 in Ho Chi Minh City (the 3rd is a Monday; the 32nd is the 1st of June).
const at = (day: number, time = "09:00"): string => {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  return new Date(Date.UTC(2038, 4, day, hours - 7, minutes, 5)).toISOString();
};
// Each test begins on a Monday morning of its own.
const MONDAYS = Array.from({ length: 24 }, (_, n) => 10 + 7 * n);
const EVERYBODY = ["Tam", "Vy", "Binh", "Mai", "Chi"];

describe("what own work may take, and a desk of one's own", () => {
  const office = new AutonomyOffice();
  const { github, an, cara } = office;
  const tools = office.tools.there;
  let h: Harness;
  let hook: EventSourceWithSecret;
  let repository = "";
  let monday = 0;
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);

  // ---- what everybody works from --------------------------------------------------------------------------------------------

  const resources = async (): Promise<ResourceSummary> => ok(await office.b.get("/api/office/resources"));
  const budget = async (set: UpdateBudgetRequest): Promise<void> => void ok(await office.b.send("PATCH", "/api/office/resources/budget", set, ifMatch((await resources()).budget.version)));
  const company = async (): Promise<CompanyAutonomyView> => ok(await office.b.get("/api/autonomy/company"));
  const leaves = async (over: Partial<CompanyAutonomySettings>): Promise<CompanyAutonomyView> =>
    ok(await office.b.send("PUT", "/api/autonomy/company", { ...usualCompanyAutonomy(), ...over }, ifMatch((await company()).version)));

  // ---- what they do by themselves ---------------------------------------------------------------------------------------------

  // Somebody looks into every issue of acme/tools that is called so, from now on.
  const looksInto = (called: string, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    document({
      name: `Look into ${called}`, objective: "Nothing there is left lying.", kind: "investigate", trigger: { kind: "event", events: ["github.issue_opened"] }, sources: [{ kind: "event_source", sourceId: hook.source.id, repositories: [repository] }],
      workTypes: [], conditions: { all: [{ field: "title", op: "contains", value: called }] }, actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [repository] },
      work: { instructions: `Look into ${called}, please.`, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, limits: MANY, ...over,
    });
  const opens = async (title: string): Promise<GitHubThread> => {
    const t = github.work.issue(tools, title, { by: cara });
    await office.tells(hook, ofIssue("opened", t));
    return t;
  };
  // (What is called otherwise is none of its business.)
  const found = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView[]> => (await office.activity(r.id)).filter((o) => o.reason?.code !== "not_matching").reverse();
  const only = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView> => {
    const all = await found(r);
    assert.equal(all.length, 1, JSON.stringify(all.map((o) => [o.title, o.state, o.reason?.code])));
    return all[0] as AutonomyOccurrenceView;
  };
  const stands = async (r: ResponsibilityView): Promise<string[]> => (await found(r)).map((o) => `${o.state} ${o.reason?.code}`);
  // Each of them begins one thing by themselves, called after them, once `ready` is done; it stays at it until `go`, and `another`
  // opens one more that is theirs to look into. Returns their missions. (A second time it is of another responsibility.)
  interface Begun {
    missions: Record<string, string>;
    go: (name: string) => void;
    another: (name: string) => Promise<unknown>;
  }
  let times = 0;
  const begin = async (names: string[], ready: () => Promise<unknown> = () => Promise.resolve()): Promise<Begun> => {
    const gates: Record<string, () => void> = {};
    const looked: [string, ResponsibilityView][] = [];
    const time = (times += 1);
    for (const name of names) {
      gates[name] = office.heldBack(`Look into what ${name} has (${time}), please.`);
      // (A CEO has words to work with, and no repository.)
      looked.push([name, await office.looksAfter(name, looksInto(`what ${name} has (${time})`, name === "Chi" ? { actions: ["workspace.execute"], resources: noResources() } : {}))]);
    }
    await office.sweep();
    await ready();
    for (const name of names) await opens(`This is what ${name} has (${time})`);
    await office.sweep();
    const missions = await Promise.all(looked.map(async ([name, r]) => {
      const o = await only(r);
      assert.equal(o.state, "LINKED", `${name}: ${JSON.stringify(o.reason)}`);
      return [name, o.missionId as string] as const;
    }));
    return { missions: Object.fromEntries(missions), go: (name) => gates[name]?.(), another: (name) => opens(`This is what ${name} has (${time}), and there is more`) };
  };

  // ---- the attempts of it ------------------------------------------------------------------------------------------------------

  // (Asked of the database: whoever shows one shows the newest.)
  const attempt = async (missionId: string): Promise<{ state: string; waits: string | null; why: string | null; minutes: number | null }> => {
    const [r] = await sql(
      "SELECT r.state, r.waiting_code, r.waiting_reason, r.resources->'requested'->>'timeoutMinutes' AS minutes FROM workforce.runs r JOIN workforce.assignments a ON a.id = r.assignment_id WHERE a.mission_id = $1 AND a.parent_id IS NULL ORDER BY r.attempt_no DESC LIMIT 1", [missionId]);
    return { state: String(r?.state), waits: (r?.waiting_code ?? null) as string | null, why: (r?.waiting_reason ?? null) as string | null, minutes: r?.minutes === null || r?.minutes === undefined ? null : Number(r.minutes) };
  };
  const runs = (missionId: string): Promise<unknown> => eventually(() => attempt(missionId), (r) => r.state === "running", 30_000);
  // What is given to work of these missions now, and was ever at one time.
  const held = async (...missions: string[]): Promise<number> =>
    Number((await sql("SELECT count(*) AS n FROM workforce.compute_reservations c JOIN workforce.runs r ON r.id = c.run_id JOIN workforce.assignments a ON a.id = r.assignment_id WHERE a.mission_id = ANY($1) AND c.released_at IS NULL", [missions]))[0]?.n);
  const givenBack = (...missions: string[]): Promise<unknown> => eventually(() => held(...missions), (n) => n === 0, 30_000);
  const atOnce = async (...missions: string[]): Promise<number> => {
    const rows = await sql("SELECT c.reserved_at, c.released_at FROM workforce.compute_reservations c JOIN workforce.runs r ON r.id = c.run_id JOIN workforce.assignments a ON a.id = r.assignment_id WHERE a.mission_id = ANY($1)", [missions]);
    const all = rows.map((r) => [Date.parse(String(r.reserved_at)), r.released_at === null ? Infinity : Date.parse(String(r.released_at))] as const);
    return Math.max(0, ...all.map(([from]) => all.filter(([f, t]) => f <= from && from < t).length));
  };
  const actsOn = async (missionId: string, what: string, body: unknown): Promise<void> => {
    const root = office.root(await office.mission(missionId));
    ok(await office.b.send("POST", `/api/assignments/${root.id}/${what}`, body, ifMatch(root.version)));
  };

  // The clone of its repository that an attempt works in.
  const cloneOf = (t: Parameters<typeof office.handsIn>[0]): string => {
    const spec = office.sandbox.attemptOfRun(t.bridge.token)?.spec;
    return office.sandbox.clonePath(spec?.assignmentId ?? "", spec?.repositories?.[0]?.leaf ?? "");
  };

  // ---- their CEO ------------------------------------------------------------------------------------------------------------------

  const asks = async (text: string): Promise<() => Promise<ExecutiveConversationDetail>> => {
    const { conversationId, turn } = (await office.b.send("POST", "/api/executive/conversations", { text }, fresh())).body as ExecutiveSent;
    return () => eventually(async () => ok<ExecutiveConversationDetail>(await office.b.get(`/api/executive/conversations/${conversationId}`)), (d) => d.turns.find((t) => t.id === turn.id)?.state === "completed", 30_000);
  };

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.appointed("Chi");
    // (Who looks after nothing, and is given things.)
    await office.hire("Nam", "Operations");
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    repository = (await office.registers(tools))[0]?.id as string;
    hook = await office.hook("GitHub", "github");
    office.mind = () => "We are.";
  });
  beforeEach(async () => {
    monday = MONDAYS.shift() as number;
    office.goTo(at(monday));
    for (const name of EVERYBODY) {
      const { enabled } = await office.sets(name, atWork({ limits: FREE }));
      if (!enabled) await office.switches(name, "enable");
    }
  });
  afterEach(async () => {
    const { authorized } = (await resources()).budget;
    await budget({ cpuMillis: authorized.cpuMillis, memoryMiB: authorized.memoryMiB, maxConcurrent: authorized.maxConcurrent });
    await leaves({});
    await sql("UPDATE app.ai_connections SET limited_since = NULL, limited_until = NULL, limit_hits = 0");
    await office.clears();
  });
  after(() => office.shut());

  // ---- an employee ------------------------------------------------------------------------------------------------------------------

  test("somebody is at work on as many things at once as they may be, and does one of them at a time (A081)", async () => {
    const go = office.heldBack("Look into a crack, please.");
    const r = await office.looksAfter("Tam", looksInto("a crack"));
    await office.sweep();
    for (const n of [1, 2, 3]) await opens(`Here is a crack, ${n}`);
    for (let i = 0; i < 4; i += 1) await office.sweep();
    assert.deepEqual((await stands(r)).sort(), ["LINKED started", "READY busy", "READY busy"]);
    // One more at once: it begins, and waits for its turn -- an employee has one desk and two hands.
    await office.sets("Tam", { limits: { ...FREE, concurrentRuns: 2 } });
    for (let i = 0; i < 4; i += 1) await office.sweep();
    assert.deepEqual((await stands(r)).sort(), ["LINKED started", "LINKED started", "READY busy"]);
    const two = await office.begun(r.id);
    const states = await eventually(() => Promise.all(two.map(attempt)), (all) => all.some((x) => x.state === "running") && all.some((x) => x.waits !== null), 30_000);
    assert.deepEqual(states.filter((x) => x.state !== "running").map((x) => [x.waits, x.why]), [["employee_running", "Its employee is running other work now: this attempt starts once that run ends."]]);
    assert.equal(await held(...two), 1);
    go();
    for (let i = 0; i < 6 && (await office.begun(r.id)).length < 3; i += 1) {
      await office.quiet(...(await office.begun(r.id)));
      await office.sweep();
    }
    const all = await office.begun(r.id);
    assert.equal(all.length, 3, "room again: the last one begins");
    await office.quiet(...all);
    assert.equal(await atOnce(...all), 1);
  });

  // ---- everybody together ------------------------------------------------------------------------------------------------------------

  test("everything they began holds no more than its share of the company's, and what somebody gives starts all the same (A083)", async () => {
    await budget({ cpuMillis: 6_000 });
    await leaves({ perConnection: null });
    const { missions, go } = await begin(["Tam", "Vy", "Binh"]);
    const [one, two, three] = ["Tam", "Vy", "Binh"].map((n) => missions[n] as string) as [string, string, string];
    // (Half of it is theirs: two attempts. Which two is nobody's to say: they were found at one moment.)
    const waiting = await eventually(async () => (await Promise.all([one, two, three].map(async (m) => ({ m, r: await attempt(m) })))).filter((x) => x.r.state !== "running"), (x) => x.length === 1 && x[0]?.r.waits === "own_share", 30_000);
    assert.equal(waiting[0]?.r.why, "What your employees began by themselves holds 3 vCPU of the 3 vCPU it may have together: this needs 1.50 vCPU.");
    const v = await company();
    assert.deepEqual([v.version > 0, v.capacity.most.cpuMillis, v.capacity.held.cpuMillis, v.capacity.held.memoryMiB, v.capacity.held.runs, v.use.atWork], [true, 3_000, 2 * ATTEMPT.cpuMillis, 2 * ATTEMPT.memoryMiB, 2, 3]);
    assert.ok(v.capacity.held.storageMiB > 0);
    const given = await office.gives("Nam", "A plan", "Plan the week");
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    assert.equal((await attempt(waiting[0]?.m as string)).waits, "own_share", "what is given goes before it, and beside it");
    const last = Object.entries(missions).find(([, m]) => m === waiting[0]?.m)?.[0] as string;
    go(["Tam", "Vy", "Binh"].find((n) => n !== last) as string);
    await runs(waiting[0]?.m as string);
    for (const name of ["Tam", "Vy", "Binh"]) go(name);
    await office.quiet(one, two, three);
    await givenBack(one, two, three);
    assert.deepEqual([await atOnce(one, two, three), (await company()).capacity.held.runs], [2, 0]);
  });

  // Another server of this installation beside it, and both of them giving places out over and over, for as long as `during` takes.
  const byTwo = async (during: () => Promise<void>): Promise<void> => {
    const other = await office.beside();
    const signals = [h, other].map((s) => s.app.get(WorkerSignals));
    const again = setInterval(() => signals.forEach((s) => s.kick()), 5);
    try {
      await during();
    } finally {
      clearInterval(again);
      await other.close(true);
    }
  };
  // Nobody starts anything.
  const nobody = (): Promise<void> => budget({ maxConcurrent: 0 });
  const FOUR = ["Tam", "Vy", "Binh", "Mai"];

  test("two servers that give places out at one moment never give the same one twice (A084)", async () => {
    const { missions, go } = await begin(FOUR, nobody);
    const all = FOUR.map((n) => missions[n] as string);
    assert.equal(await held(...all), 0);
    await byTwo(async () => {
      // Half of a budget of six has room for two of them at once.
      await budget({ cpuMillis: 6_000, maxConcurrent: 16 });
      await eventually(() => held(...all), (n) => n === 2, 30_000);
      for (const name of FOUR) go(name);
      await office.quiet(...all);
      await givenBack(...all);
    });
    assert.equal(await atOnce(...all), 2);
  });

  test("nor the same minutes: what is left of a day is given once, and who finds too little waits for more (A084)", async () => {
    const { missions, go } = await begin(FOUR, nobody);
    const all = FOUR.map((n) => missions[n] as string);
    // Ninety for everybody, of which each would take sixty: the second is given what is left, and nobody the same again.
    await leaves({ limits: { concurrentRuns: null, dailyRuns: null, dailyMinutes: 90 } });
    await byTwo(async () => {
      await budget({ maxConcurrent: 16 });
      const given = await eventually(() => Promise.all(all.map(attempt)), (rs) => rs.filter((r) => r.state === "running").length === 2 && rs.filter((r) => r.waits === "own_minutes").length === 2, 30_000);
      const [most, rest] = given.flatMap((r) => (r.state === "running" ? [r.minutes as number] : [])).sort((a, b) => b - a) as [number, number];
      assert.ok(most === 60 && rest >= 15 && rest <= 30, JSON.stringify(given));
      assert.match(given.find((r) => r.waits === "own_minutes")?.why ?? "", /^What your employees begin by themselves used its 90 minutes of today, or is using them/);
      // What they did not take is free again once they are done.
      for (const name of FOUR) go(name);
      await eventually(() => Promise.all(all.map(attempt)), (rs) => rs.every((r) => r.state === "succeeded"), 30_000);
    });
  });

  test("the last room there is stays free for an answer to their owner, who has one beside anything they began -- the CEO's own work too (A085)", async () => {
    // Room for three at once, of which what they began may have two; and somebody is given something first.
    await leaves({ kept: { people: 25, reviews: 0, factory: 0 } });
    await budget({ maxConcurrent: 3 });
    const given = office.heldBack("Plan the week");
    const mission = await office.gives("Nam", "A plan", "Plan the week");
    await runs(mission);
    const { missions, go } = await begin(["Chi", "Tam"]);
    const [ceos, tams] = [missions.Chi as string, missions.Tam as string];
    const last = await eventually(async () => (await Promise.all([ceos, tams].map(async (m) => ({ m, r: await attempt(m) })))).filter((x) => x.r.state !== "running"), (x) => x.length === 1 && x[0]?.r.waits === "own_last_room", 30_000);
    assert.match(last[0]?.r.why ?? "", /kept for an answer to you/);
    // (Whoever of the two it is: the other waits for a place, and the CEO answers with both of them as they are.)
    assert.match(JSON.stringify((await (await asks("Are we on track?"))()).messages.at(-1)), /We are\./);
    const s = ok<ExecutiveState>(await office.b.get("/api/executive"));
    assert.deepEqual([s.state, s.converse.ok], ["available", true]);
    go("Chi");
    go("Tam");
    given();
    await office.quiet(ceos, tams, mission);

    // While the CEO is at what they began, they answer all the same: one of its own beside one for a person, and no more.
    const again = await begin(["Chi"]);
    await runs(again.missions.Chi as string);
    await (await asks("And now?"))();
    assert.equal((await attempt(again.missions.Chi as string)).state, "running", "nothing was stopped for it");
    again.go("Chi");
  });

  // ---- a provider that has no more ---------------------------------------------------------------------------------------------------

  test("whose provider has no more asks it for nothing by themselves until it has; what somebody gives is asked all the same", async () => {
    const r = await office.looksAfter("Tam", looksInto("a stain"));
    const v = await office.looksAfter("Vy", looksInto("a scratch"));
    await office.sweep();
    office.refuses = "Claude AI usage limit reached";
    await opens("Here is a stain");
    await office.sweep();
    const [mission] = (await office.begun(r.id)) as [string];
    await eventually(() => attempt(mission), (x) => x.state === "failed", 30_000);
    const limited = await eventually(company, (c) => c.connections.some((x) => x.limited !== null), 10_000);
    assert.match(limited.connections.find((x) => x.limited !== null)?.limited?.words ?? "", /no more for now/);
    // Nothing of anybody's is begun on it: the finding says what it waits for.
    await opens("Here is a scratch");
    await office.sweep();
    assert.deepEqual(await stands(v), ["READY connection_limited"]);
    // What a person gives is asked about: its provider says what it says -- and has more again.
    office.refuses = null;
    const given = await office.gives("Binh", "A list", "List what there is");
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    await eventually(company, (c) => c.connections.every((x) => x.limited === null), 10_000);
    office.later(61);
    await office.sweep();
    await office.sweep();
    assert.deepEqual(await stands(v), ["LINKED started"]);
    await office.quiet(...(await office.begun(v.id)));
  });

  // ---- what the company leaves them ---------------------------------------------------------------------------------------------------

  test("what the company leaves them is a person's to set, whole and as they last read it; a department's limit holds its own alone", async () => {
    const before_ = await company();
    const say = (body: unknown, version: number): Promise<Reply> => office.b.send("PUT", "/api/autonomy/company", body, ifMatch(version));
    const usual = usualCompanyAutonomy();
    assert.deepEqual([before_.settings, before_.problems], [usual, []]);
    for (const [body, field] of [[{ ...usual, kept: { people: 60, reviews: 60, factory: 0 } }, "kept"], [{ ...usual, more: 1 }, "more"], [{ kept: usual.kept }, "limits"]] as const) {
      const r = await say(body, before_.version);
      assert.equal(r.status, 400, field);
      assert.match(JSON.stringify(r.body), new RegExp(field));
    }
    const nowhere = await say({ ...usual, departments: [{ departmentId: repository, concurrentRuns: 1, dailyRuns: null, dailyMinutes: null }] }, before_.version);
    assert.deepEqual([nowhere.status, codeOf(nowhere)], [422, "department_unknown"]);
    const set = ok<CompanyAutonomyView>(await say({ ...usual, departments: [{ departmentId: office.dept.Engineering, concurrentRuns: 1, dailyRuns: null, dailyMinutes: null }] }, before_.version));
    assert.deepEqual([set.version, set.settings.departments.length, set.updatedBy], [before_.version + 1, 1, `owner:${h.accountId}`]);
    const late = await say(usual, before_.version);
    assert.deepEqual([late.status, codeOf(late), (await company()).version], [412, "stale_version", set.version]);

    // Engineering's own: the second of its two waits; Operations' begins.
    const gates = ["Tam", "Vy", "Binh"].map((n) => office.heldBack(`Look into ${n}'s door, please.`));
    const [tam, vy, binh] = await Promise.all(["Tam", "Vy", "Binh"].map((n) => office.looksAfter(n, looksInto(`${n}'s door`)))) as [ResponsibilityView, ResponsibilityView, ResponsibilityView];
    await office.sweep();
    for (const n of ["Tam", "Vy", "Binh"]) await opens(`It is ${n}'s door`);
    for (let i = 0; i < 2; i += 1) await office.sweep();
    assert.deepEqual([...(await stands(tam)), ...(await stands(vy))].sort(), ["LINKED started", "READY limit_department"]);
    assert.deepEqual(await stands(binh), ["LINKED started"]);
    const v = await company();
    assert.deepEqual(v.departments.map((d) => [d.name, d.atWork, d.startedToday]).sort(), [["Engineering", 1, 1], ["Operations", 1, 1]]);
    // Said otherwise, it goes on at once: nobody waits for a quarter of an hour that has to be over.
    await leaves({ limits: { concurrentRuns: 2, dailyRuns: null, dailyMinutes: null } });
    await office.sweep();
    assert.deepEqual([...(await stands(tam)), ...(await stands(vy))].sort(), ["LINKED started", "READY limit_company"]);
    await leaves({});
    await office.sweep();
    assert.deepEqual([...(await stands(tam)), ...(await stands(vy))], ["LINKED started", "LINKED started"]);
    for (const go of gates) go();
    const said = (await office.record(an, "office.command")).filter((x) => x.command === "autonomy.company.save");
    assert.ok(said.length >= 3 && said.every((x) => !JSON.stringify(x).includes("door")), JSON.stringify(said.at(-1)));
    // Nobody is switched on by it, and no cost is made up: what nobody told is said to be unknown.
    const { cost } = await company();
    assert.ok(cost.reported + cost.unknown >= 0 && (cost.usd === null) === (cost.reported === 0), JSON.stringify(cost));
  });

  // ---- a desk of one's own ------------------------------------------------------------------------------------------------------------

  test("nobody reads another's desk, whatever they look after: what is there is its employee's alone (A086)", async () => {
    office.does.set("Keep what you know", async (t) => {
      await t.call("write_file", { path: "/work/known.md", content: "Only Vy knows this.\n" });
      await office.handsIn(t);
    });
    const given = await office.gives("Vy", "What we know", "Keep what you know");
    await office.accepts(given);
    await office.delivered();
    const sandbox = String((await sql("SELECT id FROM workforce.sandboxes WHERE employee_id = $1", [office.who.Vy]))[0]?.id);
    assert.ok([...(office.sandbox.desks.get(sandbox)?.files.keys() ?? [])].includes("work/known.md"), "it is on Vy's");
    const listed: string[] = [];
    const read: { text: string; isError: boolean }[] = [];
    office.does.set("Look into what Tam has, please.", async (t) => {
      for (const path of ["/work", "/output", "/toolbox"]) listed.push((await t.call("list_files", { path })).text);
      for (const path of ["/work/known.md", `/desks/${sandbox}/work/known.md`, "/work/../../known.md", `/employees/${office.who.Vy}/work/known.md`]) read.push(await t.call("read_file", { path }));
      await office.handsIn(t);
    });
    const r = await office.looksAfter("Tam", looksInto("what Tam has"));
    await office.sweep();
    await opens("This is what Tam has");
    await office.sweep();
    const [mission] = (await office.begun(r.id)) as [string];
    await office.rootWhen(mission, "AWAITING_ACCEPTANCE");
    assert.deepEqual([listed.length, read.length, read.filter((x) => !x.isError)], [3, 4, []]);
    const prompt = office.prompts.find((p) => p.includes("Look into what Tam has, please.")) ?? "";
    for (const text of [...listed, prompt]) assert.ok(!text.includes("known.md"), text.slice(0, 300));
    for (const text of [...listed, prompt, ...read.map((x) => x.text)]) assert.ok(!text.includes("Only Vy knows"), text.slice(0, 300));
  });

  test("each has their own copy of a repository: fetched once, used again where they may still read it, and told where they may not (A087)", async () => {
    const heads: Record<string, string[]> = { Nga: [], Son: [] };
    for (const name of Object.keys(heads)) {
      await office.hire(name, "Operations");
      await office.autonomous(name, { limits: FREE });
      office.does.set(`Look into ${name}'s window, please.`, async (t) => {
        const readme = join(cloneOf(t), "README.md");
        heads[name]?.push(existsSync(readme) ? readFileSync(readme, "utf8") : "nothing");
        await office.handsIn(t);
      });
    }
    const from = office.sandbox.repositoryCalls.length;
    const syncs = (name: string): Promise<(number | null)[]> => sql("SELECT id FROM workforce.sandboxes WHERE employee_id = $1", [office.who[name]]).then(([s]) =>
      office.sandbox.repositoryCalls.slice(from).filter((c) => c.op === "sync" && c.sandboxId === s?.id).map((c) => c.packObjects));
    const nga = await office.looksAfter("Nga", looksInto("Nga's window"));
    const son = await office.looksAfter("Son", looksInto("Son's window"));
    await office.sweep();
    for (const n of ["Nga", "Son"]) await opens(`It is ${n}'s window`);
    await office.sweep();
    await office.quiet(...(await office.begun(nga.id)), ...(await office.begun(son.id)));
    assert.deepEqual(heads, { Nga: ["# tools\n"], Son: ["# tools\n"] });
    for (const fetched of [await syncs("Nga"), await syncs("Son")]) assert.ok(fetched.length === 1 && (fetched[0] ?? 0) > 0, `a copy of their own: ${JSON.stringify(fetched)}`);
    // The same repository once more, where nothing moved: nothing is fetched again.
    office.later(1);
    await opens("It is Nga's window, again");
    await office.sweep();
    await office.quiet(...(await office.begun(nga.id)));
    assert.deepEqual([heads.Nga?.length, (await syncs("Nga")).slice(1)], [2, [0]]);
    // Who may not read it any more is given nothing of it, and it is said why: what they look after rests on it.
    await office.may("Son", "repository", repository, "NO_ACCESS");
    office.later(1);
    await opens("It is Son's window, again");
    await office.sweep();
    await office.sweep();
    assert.equal((await office.begun(son.id)).length, 1, JSON.stringify(await stands(son)));
    const { uses } = ok<ResponsibilityDependencies>(await office.b.get(`/api/responsibilities/${son.id}/dependencies`));
    assert.match(uses.find((d) => d.kind === "repository" && d.state === "missing")?.words ?? "", /Son may not read acme\/tools/);
    assert.equal(heads.Son?.length, 1);
  });

  test("what somebody left unfinished in their copy stays as they left it: other work has a clone of its own, and a revision goes on from it (A088)", async () => {
    const files = (dir: string): string[] => readdirSync(dir).filter((f) => f !== ".git").sort();
    const seen: string[][] = [];
    office.does.set("Look into the roof, please.", async (t) => {
      const clone = cloneOf(t);
      seen.push(files(clone));
      // (Not committed: nobody but its employee ever said this is anything.)
      if (seen.length === 1) writeFileSync(join(clone, "half-done.md"), "Half of it.\n");
      await office.handsIn(t);
    });
    const other: string[][] = [];
    office.does.set("Look into the floor, please.", async (t) => {
      const clone = cloneOf(t);
      other.push(files(clone));
      await office.handsIn(t);
    });
    const roof = await office.looksAfter("Vy", looksInto("the roof"));
    const floor = await office.looksAfter("Vy", looksInto("the floor"));
    await office.sweep();
    await opens("It is the roof");
    await office.sweep();
    const [mission] = await office.begun(roof.id) as [string];
    await office.rootWhen(mission, "AWAITING_ACCEPTANCE");
    await opens("It is the floor");
    await office.sweep();
    await office.quiet(...(await office.begun(floor.id)));
    const m = await office.rootWhen(mission, "AWAITING_ACCEPTANCE");
    await actsOn(mission, "request-revision", { handoffDigest: m.handoffs.find((x) => x.status === "submitted")?.digest, criteria: "Say who was there." });
    await eventually(() => office.mission(mission), (x) => office.root(x).state === "AWAITING_ACCEPTANCE" && x.handoffs.length === 2, 30_000);
    assert.deepEqual([seen, other], [[["README.md"], ["README.md", "half-done.md"]], [["README.md"]]]);
    // Nothing of it reached the repository, or the copy its employee begins other work from.
    assert.deepEqual(office.tools.git.git("ls-tree", "--name-only", tools.defaultBranch).split("\n"), ["README.md"]);
  });

  // ---- whoever is away, and whoever leaves ------------------------------------------------------------------------------------------------

  test("whoever is suspended gives back what they held, and begins nothing until they are back; what waits for its owner waits (A089)", async () => {
    await office.sets("Binh", { limits: { ...FREE, concurrentRuns: 2 } });
    const done = await office.looksAfter("Binh", looksInto("a lamp"));
    await office.sweep();
    await opens("It is a lamp");
    await office.sweep();
    const [result] = await office.begun(done.id) as [string];
    await office.rootWhen(result, "AWAITING_ACCEPTANCE");
    const { missions } = await begin(["Binh"]);
    const going = missions.Binh as string;
    await runs(going);
    assert.equal(await held(going), 1);
    await office.employ("Binh", "suspend", { held: "keep_paused" });
    await office.rootWhen(going, "PAUSED");
    await givenBack(going);
    assert.deepEqual([(await company()).capacity.held.runs, (await office.autonomy("Binh")).enabled, (await office.autonomy("Binh")).standing.state], [0, true, "away"]);
    office.later(31);
    await opens("It is a lamp, again");
    await office.sweep();
    await office.sweep();
    assert.deepEqual([await office.begun(done.id), office.root(await office.mission(result)).state], [[result], "AWAITING_ACCEPTANCE"], "nothing new begins, and what was handed in is still there to take");
    await office.employ("Binh", "reinstate");
    office.later(31);
    await office.sweep();
    await office.sweep();
    await office.quiet(...(await office.begun(done.id)));
    assert.equal((await office.begun(done.id)).length, 2, JSON.stringify(await stands(done)));
    assert.equal(office.root(await office.mission(going)).state, "PAUSED", "what somebody paused goes on when somebody says so");
  });

  test("whoever leaves gives back everything: nothing of it goes on, no yes is left, and what was done is still there to read (A090)", async () => {
    await office.hire("Huy", "Operations");
    await office.autonomous("Huy", { limits: FREE });
    const { missions, another } = await begin(["Huy"]);
    const going = missions.Huy as string;
    await runs(going);
    const [r] = await office.held("Huy") as [ResponsibilityView];
    await another("Huy");
    await office.sweep();
    assert.deepEqual(await stands(r), ["LINKED started", "READY busy"]);
    await office.employ("Huy", "archive");
    await givenBack(going);
    await office.delivered();
    const ended = await eventually(() => office.mission(going), (m) => m.state !== "open", 30_000);
    assert.deepEqual([ended.state, await stands(r), (await office.autonomy("Huy")).enabled], ["cancelled", ["LINKED started", "SUPERSEDED employee_left"], false]);
    const now = await office.view(r.id);
    assert.deepEqual([now.state, now.grant, (await sql("SELECT count(*)::int AS n FROM autonomy.authorizations WHERE responsibility_id = $1 AND ended_at IS NULL", [r.id]))[0]?.n], ["disabled", null, 0]);
    office.later(31);
    await another("Huy");
    await office.sweep();
    await office.sweep();
    assert.equal((await found(r)).length, 2, "nobody looks for anything for who is not here");
    assert.ok((await office.histories(r.id)).revisions.length > 0 && (await company()).capacity.held.runs === 0);
  });
});

// ---- the sandboxes runs answer in ------------------------------------------------------------------------------------------------------------

describe("the sandboxes everything is answered in", () => {
  const office = new AutonomyOffice();
  const { github, an, cara } = office;
  const tools = office.tools.there;
  const sandboxes = new FakeSessionSandboxes(office.fake, 2, 1);
  let h: Harness;
  let hook: EventSourceWithSecret;
  let repository = "";

  before(async () => {
    // (A minute of a run is five seconds here: what nobody waits to see gives up its wait after one, and may itself take three.)
    office.env.ORBIT_WEB_RUN_MINUTE_MS = "5000";
    h = await office.begins([SESSION_SANDBOXES, sandboxes]);
    office.fake.on(claudeRun, { spawn: executiveAnswer(() => "Done.") });
    await office.staffed();
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    repository = (await office.registers(tools))[0]?.id as string;
    hook = await office.hook("GitHub", "github");
    office.goTo(at(10));
    for (const name of ["Tam", "Vy"]) await office.autonomous(name, { limits: FREE });
  });
  after(async () => {
    await office.clears();
    await office.shut();
  });

  test("what nobody waits to see leaves the last one free: a chat has it at once, and what found none asks again in a while (A085)", async () => {
    const looks = (name: string): ResponsibilityDocument =>
      document({
        name: `${name}'s bugs`, objective: "No bug waits.", kind: "investigate", trigger: { kind: "event", events: ["github.issue_opened"] }, sources: [{ kind: "event_source", sourceId: hook.source.id, repositories: [repository] }], workTypes: [],
        conditions: { all: [{ field: "title", op: "contains", value: name }] }, triage: { ai: true, question: "" }, actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [repository] },
        work: { instructions: "Look into it.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, limits: MANY,
      });
    const r = { Tam: await office.looksAfter("Tam", looks("Tam")), Vy: await office.looksAfter("Vy", looks("Vy")) };
    await office.sweep();
    const go = office.readsSlowly();
    const opens = async (title: string): Promise<void> => void (await office.tells(hook, ofIssue("opened", github.work.issue(tools, title, { by: cara }))));
    const stands = async (id: string): Promise<unknown[][]> => (await office.activity(id)).filter((o) => o.reason?.code !== "not_matching").map((o) => [o.state, o.reason?.code, o.reading?.state ?? null]);
    await opens("For Tam");
    await office.sweep();
    await eventually(() => Promise.resolve(office.questions.length), (n) => n === 1, 20_000);
    await opens("For Vy");
    await office.sweep();
    // One is asked, and the other has no place: the one that is free is kept for who waits to see something.
    await eventually(() => h.sql("SELECT failure FROM autonomy.readings WHERE state = 'failed'"), (rows) => rows.length === 1 && rows[0]?.failure === "no_place", 20_000);
    assert.equal(office.questions.length, 1, "nobody was asked in its place");
    const chat = ok<SessionSummary>(await office.b.send("POST", "/api/sessions", { model: "haiku", prompt: "Say done." }), 201);
    await eventually(() => Promise.resolve(sandboxes.acquired.some((s) => s.sessionId === chat.id)), (there) => there, 20_000);
    await office.sweep();
    assert.deepEqual([await stands(r.Tam.id), (await stands(r.Vy.id)).map(([state]) => state)], [[["READY", "being_read", "asked"]], ["READY"]], "nothing found is the worse for it");
    go();
    await office.answered();
    office.later(6);
    await office.sweep();
    await office.answered();
    await office.sweep();
    await office.sweep();
    assert.deepEqual([...(await stands(r.Tam.id)), ...(await stands(r.Vy.id))].map(([state]) => state), ["LINKED", "LINKED"]);
    assert.equal(office.questions.length, 2);
    await office.quiet(...(await office.begun(r.Tam.id)), ...(await office.begun(r.Vy.id)));
  });
});
