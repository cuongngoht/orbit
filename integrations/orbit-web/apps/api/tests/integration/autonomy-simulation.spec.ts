// WHAT A RESPONSIBILITY WOULD DO, SEEN BEFORE IT IS SWITCHED ON (0.9.1, ADR 0069), on the whole application and PostgreSQL:
//   - what its sources told is asked every question the real thing asks, and each thing comes to what would come of it, with why;
//   - and nothing at all is done: no row of any table is another afterwards, nobody is asked anything, no yes is spent;
//   - what is switched on then does what was said it would -- one by one, by the hour, and by a condition, in each way its
//     employee may be set;
//   - what its employee may not read is not in it, and what the account's policy forbids is said to be forbidden;
//   - a change of it is seen beside what it is, and so are things a person makes up.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import {
  noResources, simulationInWords, SIMULATED_OUTCOMES,
  type AutonomyMode,
  type AutonomyOccurrenceView,
  type EventSourceWithSecret,
  type ResponsibilityDocument,
  type ResponsibilitySimulation,
  type ResponsibilityView,
  type SimulatedOutcome,
  type SimulatedThing,
  type SimulateResponsibilityRequest,
  type SimulationExample,
} from "@orbit-web/contracts";
import { Db } from "../../src/infra/db/db.js";
import { HCM } from "../../src/testing/acceptance-office.js";
import { atWork, AutonomyOffice, aReading, report, timed } from "../../src/testing/autonomy-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import type { GitHubRepo } from "../../src/testing/fake-github.js";
import type { GitHubThread } from "../../src/testing/fake-github-work.js";
import type { Browser, Harness, Reply } from "../../src/testing/harness.js";
import { ofIssue } from "../../src/testing/provider-events.js";
import { codeOf, ok } from "../../src/testing/today-kit.js";

const MANY = { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 };
const FREE = { concurrentRuns: 3, hourlyRuns: 60, dailyRuns: 200, dailyMinutes: 1440, retryAttempts: 3, revisionCycles: 2 };
// That time of a day of September 2038 in Ho Chi Minh City (the 1st is a Wednesday).
const at = (day: number, time = "09:00"): string => new Date(`2038-09-${String(day).padStart(2, "0")}T${time}:05+07:00`).toISOString();
// Each test begins on the morning of a working day of its own, and may go on into the day after.
const DAYS = [2, 6, 8, 10, 13, 14, 15, 16, 20, 22, 23, 24, 27, 28, 29];

const SET = ["Tam", "Vy", "Binh", "Mai"];

describe("what a responsibility would do, before it is switched on", () => {
  const office = new AutonomyOffice();
  const { an, bao, cara, github, fabrikam, fiber } = office;
  const [tools, storefront] = [office.tools.there, office.storefront];
  let h: Harness;
  let hooked: EventSourceWithSecret;
  const ids = { tools: "", storefront: "" };
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);

  // Somebody looks into what is opened in acme/tools, and is called so. (`words`: what its work is known by.)
  const does = (words: string, called: string, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    document({
      name: words, objective: "Nothing there is left lying.", kind: "investigate", trigger: { kind: "event", events: ["github.issue_opened"] },
      sources: [{ kind: "event_source", sourceId: hooked.source.id, repositories: [ids.tools] }], workTypes: [], conditions: { all: [{ field: "title", op: "contains", value: called }] },
      actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [ids.tools] },
      work: { instructions: `${words}, please.`, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, limits: MANY, ...over,
    });
  const opens = async (title: string, { labels = [], where = tools }: { labels?: string[]; where?: GitHubRepo } = {}): Promise<GitHubThread> => {
    const t = github.work.issue(where, title, { by: cara });
    await office.tells(hooked, ofIssue("opened", t, { labels }));
    return t;
  };
  const closes = async (t: GitHubThread): Promise<void> => {
    github.work.close(t);
    await office.tells(hooked, ofIssue("closed", t));
  };
  // Somebody else is at what is called so, and stays at it. (Told of once they are there for it, and looked at until they are.)
  const isAt = async (name: string, title: string): Promise<string> => {
    const r = await office.looksAfter(name, does(`What ${name} has of ${title}`, title));
    office.heldBack(r.document.name);
    await office.sweep();
    await opens(title, { labels: ["bug"] });
    for (let n = 0; n < 6 && (await office.begun(r.id)).length === 0; n += 1) await office.sweep();
    const [mission] = await office.begun(r.id);
    await office.rootWhen(mission as string, "RUNNING");
    return mission as string;
  };

  const asked = (over: Partial<SimulateResponsibilityRequest>): SimulateResponsibilityRequest => ({ document: null, days: null, as: null, examples: [], ...over });
  const simulated = async (r: Pick<ResponsibilityView, "id">, over: Partial<SimulateResponsibilityRequest> = {}): Promise<ResponsibilitySimulation> => ok(await an.b.send("POST", `/api/responsibilities/${r.id}/simulate`, asked(over)));
  const triesOut = (name: string, d: ResponsibilityDocument | null, over: Partial<SimulateResponsibilityRequest> = {}, b: Browser = an.b): Promise<Reply> => b.send("POST", `/api/employees/${office.who[name]}/responsibilities/simulate`, asked({ document: d, ...over }));
  const tried = async (name: string, d: ResponsibilityDocument, over: Partial<SimulateResponsibilityRequest> = {}): Promise<ResponsibilitySimulation> => ok(await triesOut(name, d, over));

  // What each of them would come to, by what it is called, without what is none of its business.
  const comes = (s: ResponsibilitySimulation): Record<string, string> => Object.fromEntries(s.things.filter((t) => t.outcome !== "not_matching").map((t) => [t.title, `${t.outcome} ${t.reason.code}`]));
  const one = (s: ResponsibilitySimulation, title: string): SimulatedThing => s.things.find((t) => t.title === title) ?? assert.fail(`${title}: not among ${JSON.stringify(s.things.map((t) => t.title))}`);
  const problems = (s: ResponsibilitySimulation): string[] => s.preview.problems.map((p) => p.code);
  const addsUp = (s: ResponsibilitySimulation): void => assert.equal(SIMULATED_OUTCOMES.reduce((n, o) => n + s.counts[o], 0) + s.unasked, s.looked, "each comes to one thing, and none is left out");

  // Every row of every table there is, table by table: but for how far those have come who run anyway, by the clock, and what
  // is measured of somebody at work.
  const pulse = (table: string): string => `'{lease_until,heartbeat_at,usage,cursor_xid,legacy_seq${table === "workforce.runs" ? ",updated_at" : ""}}'::text[]`;
  const everyRow = async (): Promise<Map<string, string>> => {
    const tables = (await sql("SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1")).map((r) => String(r.name));
    const rows = await sql(tables.map((t) => `SELECT '${t}' AS name, count(*) || ' ' || md5(coalesce(string_agg((to_jsonb(x) - ${pulse(t)})::text, '|' ORDER BY (to_jsonb(x) - ${pulse(t)})::text), '')) AS said FROM ${t} x`).join(" UNION ALL "));
    return new Map(rows.map((r) => [String(r.name), String(r.said)]));
  };
  // Nothing is another for whatever is done in between: no row, nothing at a provider, and nobody's AI was asked.
  const changesNothing = async <T>(work: () => Promise<T>): Promise<T> => {
    await office.delivered();
    const outside = (): unknown[] => [office.written(), office.github.writes().length, office.prompts.length, office.questions.length, office.readWords.length];
    const [before, told] = [await everyRow(), outside()];
    const answer = await work();
    const now = await everyRow();
    assert.deepEqual([...now].flatMap(([t, said]) => (before.get(t) === said ? [] : [t])), [], "no row of any table is another");
    assert.deepEqual(outside(), told, "and nobody outside was told or asked anything");
    return answer;
  };

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    [ids.tools, ids.storefront] = (await office.registers(tools, storefront)).map((r) => r.id) as [string, string];
    hooked = await office.hook("GitHub", "github");
    office.goTo(at(1));
    for (const name of SET) await office.autonomous(name, { limits: FREE });
  });
  beforeEach(() => office.goTo(at(DAYS.shift() as number)));
  // (Everybody is set as they were, whatever a test came to.)
  afterEach(async () => {
    await office.clears();
    for (const name of SET) {
      if ((await office.autonomy(name)).pause !== null) await office.switches(name, "resume");
      await office.sets(name, atWork({ limits: FREE }));
    }
  });
  after(() => office.shut());

  // ---- one by one ---------------------------------------------------------------------------------------------------------------

  test("what came in the days before, each with what would come of it and why; and nothing is done by looking (A117, A118)", async () => {
    // Somebody is at one of them already, and one is over.
    const theirs = await isAt("Vy", "A parcel that Vy has");
    const [twice, lost] = [await opens("A parcel is counted twice", { labels: ["bug"] }), await opens("A parcel is lost", { labels: ["bug", "urgent"] })];
    await opens("A parcel wants a ribbon", { labels: ["idea"] });
    await closes(await opens("A parcel was late", { labels: ["bug"] }));
    await opens("The lights are out", { labels: ["bug"] });

    const bugs = does("Look into every bug", "parcel", { conditions: { all: [{ field: "title", op: "contains", value: "parcel" }, { field: "labels", op: "contains", value: "bug" }] } });
    const s = await changesNothing(() => tried("Tam", bugs));
    assert.deepEqual([s.basis, s.days, s.looked, s.unasked, s.piece, s.more], ["told", 7, 6, 0, null, 0]);
    addsUp(s);
    assert.deepEqual(comes(s), { "A parcel is counted twice": "begins begins", "A parcel is lost": "begins begins", "A parcel that Vy has": "handled linked", "A parcel was late": "over no_longer_so" });
    assert.equal(simulationInWords(s), "6 things came in the last 7 days. Work would begin: 2. Taken care of already: 1. Matched then, and is over by now: 1. Does not match: 2.");
    // Why not, by what was found instead.
    const ribbon = one(s, "A parcel wants a ribbon");
    assert.deepEqual([ribbon.outcome, ribbon.wanted, ribbon.conditions.map((c) => [c.field, c.op, c.value, c.actual])], ["not_matching", [], [["labels", "contains", "bug", ["idea"]]]]);
    // Who is at it already, and where they all come from.
    assert.equal(one(s, "A parcel that Vy has").missionId, theirs);
    const [first] = s.things;
    assert.deepEqual([first?.source, first?.what, first?.workType, first?.place, first?.url?.startsWith("https://github.com/acme/tools/issues/")], [`event_source:${hooked.source.id}`, "github.issue_opened", "issue", 1, true]);
    assert.deepEqual(new Set(s.things.filter((t) => t.outcome === "begins").map((t) => t.reference)), new Set([`acme/tools#${twice.number}`, `acme/tools#${lost.number}`]));
    const [heard] = s.sources;
    assert.deepEqual([s.sources.length, heard?.name, heard?.found, heard?.failing, heard?.missing, heard?.cut], [1, "GitHub", 6, null, null, false]);
    assert.ok(Math.abs(Date.parse(heard?.heardAt as string) - office.now().getTime()) < 60_000, "and when it was heard of last");
    assert.ok(Math.abs(Date.parse(heard?.from as string) - (office.now().getTime() - 7 * 86_400_000)) < 60_000);
    // What it is taken to be, and what would be needed.
    assert.deepEqual([s.responsibilityId, s.as, s.assumed.map((x) => x.code), s.now, s.compared], [null, { mode: "internal", backgroundAllowed: true }, ["not_kept"], [], null]);
    assert.deepEqual([s.preview.problems, s.preview.grant.actions, s.access.begins.policy, s.effects], [[], ["workspace.execute", "repository.read"], "allow", []]);
    assert.ok(s.says.some((w) => w.part === "work" && w.words.includes("summary.md")), "what it hands in");
    // What is reckoned: four came that were its business and nobody's, and this is the first day of them.
    assert.deepEqual([s.estimate.days, s.estimate.pieces, s.estimate.busiest?.pieces, s.estimate.behind, s.estimate.readings, s.estimate.measured], [7, 3, 3, 0, 0, null]);
    assert.deepEqual(await office.held("Tam"), [], "and nothing was kept");
  });

  test("what is switched on then does what was said it would, however its employee is set (one by one)", async () => {
    const set = { Tam: { mode: "internal" }, Vy: { mode: "recommend" }, Binh: { mode: "observe" }, Mai: { mode: "internal" } } satisfies Record<string, { mode: AutonomyMode }>;
    const names = Object.keys(set) as (keyof typeof set)[];
    const its = {} as Record<keyof typeof set, ResponsibilityView>;
    for (const name of names) {
      await office.sets(name, set[name]);
      its[name] = await office.looksAfter(name, does(`Look into what ${name} gets`, `for ${name}`, { askBeforeStart: name === "Mai" }));
      await office.switches(name, "pause", { until: null, reason: "Back in a moment" });
    }
    await office.autonomous("Lan", { limits: FREE });
    await isAt("Lan", `Which Lan has: ${names.map((name) => `for ${name}`).join(", ")}`);
    for (const name of names) {
      await opens(`Open for ${name}`);
      await closes(await opens(`Closed for ${name}`));
    }
    await opens("For nobody");

    const said = {} as Record<keyof typeof set, ResponsibilitySimulation>;
    for (const name of names) said[name] = await changesNothing(() => simulated(its[name], { days: 1 }));
    for (const name of names) {
      assert.deepEqual([said[name].responsibilityId, said[name].assumed, said[name].now.map((n) => n.code)], [its[name].id, [], ["paused"]], `${name} is taken to be at work, and is not now`);
      addsUp(said[name]);
      await office.switches(name, "resume");
    }
    for (let n = 0; n < 4; n += 1) await office.sweep();

    // What each really came to, as a simulation calls it.
    const cameTo = ({ state, began, reason }: AutonomyOccurrenceView): string => {
      const code = reason?.code ?? "";
      if (state === "LINKED") return began ? "begins begins" : `handled ${code}`;
      const as: Partial<Record<string, SimulatedOutcome>> = { observed: "noted", no_longer_so: "over", asks_first: "asks" };
      return `${as[code] ?? state} ${code}`;
    };
    for (const name of names) {
      const really = Object.fromEntries((await office.activity(its[name].id)).filter((o) => o.reason?.code !== "not_matching").map((o) => [o.title, cameTo(o)]));
      // (What was opened and closed before anybody looked is nothing to find any more: had they looked in between, it was.)
      const { [`Closed for ${name}`]: closed, ...rest } = comes(said[name]);
      assert.deepEqual([rest, closed], [really, "over no_longer_so"], name);
      assert.equal(Object.keys(really).length, 2, name);
    }
    assert.deepEqual(names.map((name) => one(said[name], `Open for ${name}`).outcome), ["begins", "asks", "noted", "asks"]);

    // And once it has, that is what is said of it.
    const now = await simulated(its.Tam, { days: 1 });
    const open = one(now, "Open for Tam");
    assert.deepEqual([open.outcome, open.reason.code, open.missionId], ["handled", "started", (await office.activity(its.Tam.id)).find((o) => o.title === "Open for Tam")?.missionId]);
    assert.deepEqual([now.counts.begins, now.now, now.estimate.pieces], [0, [], 2], "what it began is among what there would have been to do");
    // And once it has begun as much as a day has room for, that is what holds it up now.
    await office.sets("Tam", { limits: { ...FREE, hourlyRuns: 1, dailyRuns: 1 } });
    const full = await simulated(its.Tam, { days: 1 });
    assert.deepEqual([full.now.map((n) => [n.code, n.until !== null]), full.estimate.most.piecesADay], [[["limit_day", true]], 1]);
  });

  test("what comes by the hour: what its next piece of work would be given, and is", async () => {
    const daily = does("Look into the shed", "shed", { trigger: timed({ kind: "daily", at: "10:00" }), conditions: { all: [{ field: "title", op: "contains", value: "shed" }, { field: "open", op: "eq", value: true }] } });
    const r = await office.looksAfter("Tam", daily);
    await isAt("Vy", "The shed that Vy has");
    for (const title of ["The shed leaks", "The shed creaks"]) await opens(title);
    await closes(await opens("The shed was open"));

    const s = await changesNothing(() => simulated(r));
    assert.deepEqual([s.basis, s.days, s.piece], ["given", null, { outcome: "begins", reason: { code: "begins", words: "Nothing is in its way: it would begin by itself." }, given: 2, leftOut: 0 }]);
    assert.deepEqual(comes(s), { "The shed leaks": "given given", "The shed creaks": "given given", "The shed that Vy has": "handled linked" });
    assert.match(simulationInWords(s), /Would go into its next piece of work: 2\. .*One piece of work would begin, about 2 things\.$/);
    assert.deepEqual([s.estimate.days, s.estimate.pieces, s.estimate.busiest?.pieces], [7, 5, 1], "ten o'clock comes on five of its working days");

    await office.sweptAt(at(8, "10:00"));
    await office.sweep();
    const [mission] = await office.begun(r.id);
    const given = ((await office.request(mission as string)) as { found: { title: string }[] }).found.map((x) => x.title);
    assert.deepEqual(given.sort(), s.things.filter((t) => t.outcome === "given").map((t) => t.title).sort());
    await office.quiet(mission as string);

    // The time after that there is nothing new: what was given is not given again.
    const next = await simulated(r);
    assert.deepEqual([comes(next)["The shed leaks"], next.piece?.outcome, next.piece?.reason.code], ["handled handed_over", "nothing", "all_at_work"]);

    // One that looks nowhere is about nothing that is found; and one nobody but a person has run comes when they say so.
    const nowhere = await tried("Tam", report());
    assert.deepEqual([nowhere.looked, nowhere.piece?.outcome, nowhere.piece?.given, nowhere.things, simulationInWords(nowhere)], [0, "begins", 0, [], "One piece of work would begin."]);
    const byHand = await tried("Tam", report({ trigger: { kind: "manual" } }), { as: { mode: "observe", backgroundAllowed: false } });
    assert.deepEqual([byHand.piece?.outcome, byHand.estimate.pieces, byHand.estimate.busiest], ["begins", 0, null], "whoever has it run says yes by that");
    assert.equal((await tried("Tam", report(), { as: { mode: "observe", backgroundAllowed: false } })).piece?.outcome, "noted");
    assert.equal((await tried("Tam", report(), { as: { mode: "internal", backgroundAllowed: false } })).piece?.outcome, "asks");
  });

  test("what has become so: what there is now, whenever it became so, and once it is found that is said of it", async () => {
    await opens("A lamp from yesterday");
    office.goTo(at(11, "10:00"));
    await opens("A lamp from today");
    await closes(await opens("A lamp that burns"));
    const old = does("Look into what nobody looks at", "lamp", { trigger: { kind: "condition", condition: { kind: "unresolved", hours: 24 }, everyMinutes: 30 } });
    await office.sets("Tam", { workingDays: [1, 2, 3, 4, 5, 6] });
    const s = await changesNothing(() => tried("Tam", old));
    assert.deepEqual([s.basis, s.days, comes(s), s.sources[0]?.from], ["so", null, { "A lamp from yesterday": "begins begins" }, null]);
    addsUp(s);
    assert.match(simulationInWords(s), /^\d+ things there are now were looked at\. Work would begin: 1\. Does not match: \d+\.$/);
    assert.deepEqual([s.estimate.days, s.estimate.pieces], [1, 1]);

    const r = await office.looksAfter("Tam", old);
    for (let n = 0; n < 3; n += 1) await office.sweep();
    assert.deepEqual((await office.activity(r.id)).map((o) => [o.title, o.state, o.began]), [["A lamp from yesterday", "LINKED", true]]);
    assert.deepEqual(comes(await simulated(r)), { "A lamp from yesterday": "handled started" });
  });

  test("what its employee may not read is not in it, and that is not called nothing (A119)", async () => {
    await opens("A door in the tools");
    await opens("A door in the shop", { where: storefront });
    const doors = does("Look after every door", "door", {
      sources: [{ kind: "event_source", sourceId: hooked.source.id, repositories: [ids.tools, ids.storefront] }], resources: { ...noResources(), repositories: [ids.tools, ids.storefront] },
    });
    const all = await tried("Tam", doors);
    assert.deepEqual([Object.keys(comes(all)).sort(), all.unread, all.preview.problems], [["A door in the shop", "A door in the tools"], 0, []]);
    const shop: SimulationExample = { event: null, title: "A door nobody made", workType: "issue", repositoryId: ids.storefront, at: null, facts: {} };
    try {
      await office.may("Tam", "repository", ids.storefront, "NO_ACCESS");
      const some = await changesNothing(() => tried("Tam", doors, { examples: [shop] }));
      assert.deepEqual([comes(some), some.unread], [{ "A door in the tools": "begins begins" }, 1], "what it may read is there as before");
      assert.match(some.sources[0]?.missing ?? "", /acme\/storefront/);
      assert.match(simulationInWords(some), /^\d+ things? came in the last 7 days\. One of its sources could not be read, or not all of it: what is there is not known\./);
      assert.deepEqual([[...new Set(problems(some))], Object.fromEntries(some.access.resources.map((x) => [x.name, x.mode]))], [["repository_not_readable"], { "acme/tools": "READ_WRITE", "acme/storefront": "NO_ACCESS" }]);
      assert.deepEqual(some.examples.map((x) => [x.title, x.source, x.outcome, x.reason.code]), [["A door nobody made", "example", "blocked", "no_access"]]);
      assert.equal(JSON.stringify(some.things).includes("A door in the shop"), false, "it is not told what it may not know");

      await office.may("Tam", "repository", ids.tools, "NO_ACCESS");
      const none = await tried("Tam", doors);
      assert.deepEqual([none.looked, none.unread, none.things, none.sources[0]?.found], [0, 1, [], 0]);
      assert.ok((none.sources[0]?.failing ?? "").length > 0);
      assert.equal(simulationInWords(none), "One of its sources could not be read, or not all of it: what is there is not known.", "nobody says that nothing came");
    } finally {
      for (const id of [ids.tools, ids.storefront]) await office.may("Tam", "repository", id, "INHERIT");
    }
    assert.deepEqual(Object.keys(comes(await tried("Tam", doors))).length, 2, "and with what it may read again, all of it is there again");
  });

  test("its owner's Orbit Today: only where its employee is let read it, as old as it is, and as it is there", async () => {
    await office.watches(an, [office.repo(tools)], [office.project(fabrikam, fiber)]);
    await office.reads();
    await office.sets("Tam", { readsToday: true });
    const todays = does("Look into what is An's", "desk", { trigger: { kind: "event", events: ["github.issue_assigned"] }, sources: [{ kind: "today", repositories: [ids.tools] }] });
    const r = await office.looksAfter("Tam", todays);
    await office.sweep();
    office.later(1);
    for (const title of ["A desk for An", "A desk for nobody"]) github.work.issue(tools, title, { by: cara, assignees: title === "A desk for An" ? [an.gh] : [] });
    office.later(31);
    await office.reads();
    const s = await changesNothing(() => simulated(r));
    const [heard] = s.sources;
    assert.deepEqual([comes(s), heard?.source, heard?.name, heard?.heardAt !== null && Date.parse(heard?.heardAt as string) > office.now().getTime() - 5 * 60_000], [{ "A desk for An": "begins begins" }, "today", "Your Orbit Today", true]);
    assert.ok(s.notes.some((n) => n.includes("Orbit Today")));
    await office.sweep();
    assert.deepEqual((await office.activity(r.id)).map((o) => [o.title, o.began]), [["A desk for An", true]]);
    // Whoever is not let read it is told nothing of it.
    const nobodys = await tried("Vy", todays);
    assert.deepEqual([nobodys.things, nobodys.unread, problems(nobodys)], [[], 1, ["today_not_read"]]);
    await office.sets("Tam", { readsToday: false });
  });

  test("the office's own journal, and what anybody's webhook says: each as it was told of, and nobody's own work is theirs", async () => {
    const say = async (words: string): Promise<string> => {
      const id = await office.gives("Binh", words, `${words}, please.`);
      await office.rootWhen(id, "AWAITING_ACCEPTANCE");
      await office.accepts(id);
      return id;
    };
    const done = does("Look into what was done", "stock", { kind: "report", trigger: { kind: "event", events: ["orbit.mission_completed"] }, sources: [{ kind: "orbit", reach: "company" }], actions: ["workspace.execute"], resources: noResources() });
    // (Who leads the company hears of all of it.)
    await office.appointed("Chi");
    await office.autonomous("Chi", { limits: FREE });
    const r = await office.looksAfter("Chi", done);
    await office.sweep();
    await say("Count the stock");
    await office.delivered();
    const s = await changesNothing(() => simulated(r));
    assert.deepEqual([comes(s), s.sources[0]?.name, s.sources[0]?.heardAt], [{ "Count the stock": "begins begins" }, "Orbit Web", null]);
    for (let n = 0; n < 3 && (await office.begun(r.id)).length === 0; n += 1) await office.sweep();
    const [own] = await office.begun(r.id);
    await office.accepts(own as string);
    await office.delivered();
    const then = await changesNothing(() => simulated(r, { document: { ...done, conditions: { all: [] } } }));
    const ofOwn = then.things.filter((t) => t.outcome === "own_doing");
    assert.deepEqual([ofOwn.length, ofOwn[0]?.reason.code], [1, "own_work"], "its own report is nothing for it to report on");

    const hook = await office.hook("Orders");
    const orders = does("Look into late orders", "order", { trigger: { kind: "event", events: ["webhook.received"] }, sources: [{ kind: "event_source", sourceId: hook.source.id, repositories: [] }], conditions: { all: [{ field: "event.days", op: "gt", value: 3 }] }, actions: ["workspace.execute"], resources: noResources() });
    await office.sends(hook, "o-1", { order: 4711, days: 5 });
    await office.sends(hook, "o-2", { order: 4712, days: 1 });
    const late = await changesNothing(() => tried("Tam", orders, { examples: [{ event: null, title: "An order nobody sent", workType: "webhook", repositoryId: null, at: null, facts: { "event.days": 9 } }] }));
    assert.deepEqual([late.counts.begins, late.counts.not_matching, late.looked], [1, 1, 2]);
    assert.deepEqual(late.things.find((t) => t.outcome === "not_matching")?.conditions.map((c) => [c.field, c.actual]), [["event.days", 1]]);
    assert.deepEqual(late.examples.map((x) => x.outcome), ["begins"]);
  });

  test("what the account's policy forbids is forbidden in it, and what it asks for is asked for (A119)", async () => {
    const writes = { actions: ["workspace.execute", "repository.read", "connector.write"] as ResponsibilityDocument["actions"] };
    await opens("A window will not close");
    const windows = does("Look after the windows", "window", writes);
    const outside = { mode: "governed_external", backgroundAllowed: true } as const;
    const may = await tried("Tam", windows, { as: outside });
    assert.deepEqual([comes(may), may.effects.map((e) => [e.action, e.asksFirst])], [{ "A window will not close": "begins begins" }, [["connector.write", false]]]);
    assert.match(may.effects[0]?.words ?? "", /comment, change the state of a work item, or propose a change as a pull request.*: acme\/tools\.$/);
    assert.deepEqual((await tried("Tam", windows)).effects, [], "as it is set it reaches nothing outside Orbit Web");

    const during = async (action: "autonomy.execute" | "connector.write", effect: "deny" | "require_approval"): Promise<ResponsibilitySimulation> => {
      const undo = await office.policy(an.b, action, effect);
      try {
        return await changesNothing(() => tried("Tam", windows, { as: outside }));
      } finally {
        await undo();
      }
    };
    const denied = await during("autonomy.execute", "deny");
    assert.deepEqual([comes(denied), problems(denied), denied.access.begins.policy], [{ "A window will not close": "blocked not_ready" }, ["policy_denies_start"], "deny"]);
    assert.match(one(denied, "A window will not close").reason.words, /policy/);
    const asks = await during("autonomy.execute", "require_approval");
    assert.deepEqual([comes(asks), asks.preview.approvals.map((a) => a.code)], [{ "A window will not close": "asks policy_asks" }, ["policy_asks"]]);
    const proposes = await during("connector.write", "require_approval");
    assert.deepEqual([comes(proposes), proposes.effects.map((e) => e.asksFirst)], [{ "A window will not close": "begins begins" }, [true]]);
    const silent = await during("connector.write", "deny");
    assert.deepEqual([silent.effects, silent.access.actions.find((a) => a.action === "connector.write")?.policy], [[], "deny"]);
  });

  test("what comes at night begins in the morning, and so it does", async () => {
    const nights = does("Look into what comes at night", "noise");
    const r = await office.looksAfter("Tam", nights);
    await office.sweep();
    office.goTo(at(20, "22:00"));
    await opens("A noise in the attic");
    const s = await changesNothing(() => simulated(r));
    const noise = one(s, "A noise in the attic");
    assert.deepEqual([noise.outcome, noise.reason.code, noise.until, noise.place], ["off_hours", "off_hours", new Date("2038-09-21T08:00:00+07:00").toISOString(), 1]);
    assert.deepEqual(s.now.map((n) => [n.code, n.until]), [["resting", noise.until]]);
    assert.deepEqual([s.estimate.pieces, s.estimate.behind], [0, 1], "nothing of it would have begun until now");

    await office.sweep();
    await office.sweep();
    assert.deepEqual(await office.stands(r.id), [], "nobody looks at night");
    office.goTo(at(21, "08:00"));
    for (let n = 0; n < 3; n += 1) await office.sweep();
    assert.deepEqual(await office.stands(r.id), ["LINKED started"]);
  });

  test("its employee's AI is asked nothing, what it would be asked is said, and what it said before is known", async () => {
    await opens("An invoice nobody asked for");
    const invoices = does("Look into every invoice", "invoice", { triage: { ai: true, question: "Is it about money we owe?" } });
    const s = await changesNothing(() => tried("Tam", invoices));
    const before = one(s, "An invoice nobody asked for");
    assert.deepEqual([before.outcome, before.asksAi, s.estimate.readings], ["begins", true, 1]);
    assert.ok(s.notes.some((n) => n.includes("AI is asked")), "and that its answer is not known");

    // Asked for good, it finds nothing in it: so it is known of the same thing, asked about in the same words.
    office.says = () => aReading({ actionable: false, category: "INFORMATION", summary: "An advertisement." });
    const r = await office.looksAfter("Tam", invoices);
    await office.sweep();
    await opens("An invoice from the printer");
    await office.sweep();
    for (let n = 0; n < 4; n += 1) {
      await office.answered();
      await office.sweep();
    }
    assert.deepEqual(await office.stands(r.id), ["NO_ACTION nothing_in_it"]);
    const again = await changesNothing(() => tried("Tam", invoices));
    const [known, unknown] = [one(again, "An invoice from the printer"), one(again, "An invoice nobody asked for")];
    assert.deepEqual([known.outcome, known.reason.code, known.asksAi, unknown.outcome, unknown.asksAi], ["not_matching", "nothing_in_it", false, "begins", true]);
  });

  // ---- a change, and what somebody makes up ------------------------------------------------------------------------------------

  test("a change of it beside what it is: what of the same things would come to something else, and nothing is changed by it", async () => {
    await opens("A chair that creaks", { labels: ["bug"] });
    await opens("A chair for the hall", { labels: ["idea"] });
    await opens("A chair for two", { labels: ["bug", "idea"] });
    const labelled = (label: string): Pick<ResponsibilityDocument, "conditions"> => ({ conditions: { all: [{ field: "title", op: "contains", value: "chair" }, { field: "labels", op: "contains", value: label }] } });
    const r = await office.drafted("Tam", does("Look into the chairs", "chair", labelled("bug")));
    const made: SimulationExample = { event: "github.issue_opened", title: "A chair somebody made up", workType: "issue", repositoryId: ids.tools, at: null, facts: { labels: ["idea"] } };
    const s = await changesNothing(() => simulated(r, { document: { ...r.document, ...labelled("idea"), name: "Look into ideas for chairs" }, examples: [made] }));
    assert.deepEqual(comes(s), { "A chair for the hall": "begins begins", "A chair for two": "begins begins" });
    const { compared } = s;
    assert.ok(compared !== null);
    assert.deepEqual([compared.counts.begins, compared.looked, compared.changes.map((c) => c.part)], [2, s.looked, ["name", "conditions"]]);
    assert.match(`${compared.changes[1]?.before} -> ${compared.changes[1]?.after}`, /bug.*->.*idea/);
    assert.deepEqual(compared.differs.map((x) => [x.title, x.before, x.after]).sort(), [["A chair for the hall", "not_matching", "begins"], ["A chair somebody made up", "not_matching", "begins"], ["A chair that creaks", "begins", "not_matching"]]);
    assert.deepEqual([s.assumed.map((x) => x.code), s.preview.change?.material], [["switched_off"], true]);

    const now = await office.view(r.id);
    assert.deepEqual([now.state, now.version, now.revision, now.digest], ["draft", r.version, r.revision, r.digest], "it is what it was, and is not on");
    assert.equal((await simulated(r)).compared, null, "as it is, there is nothing to compare it with");
    assert.equal((await simulated(r, { document: r.document })).compared, null);
  });

  test("what somebody makes up comes to what it would come to, and is counted nowhere", async () => {
    const bugs = does("Look into broken cups", "cup", { workTypes: ["issue"], conditions: { all: [{ field: "title", op: "contains", value: "cup" }, { field: "labels", op: "contains", value: "bug" }] } });
    const cup = (title: string, over: Partial<SimulationExample> = {}): SimulationExample => ({ event: "github.issue_opened", title, workType: "issue", repositoryId: ids.tools, at: null, facts: { labels: ["bug"] }, ...over });
    const s = await changesNothing(() => tried("Tam", bugs, {
      examples: [
        cup("A cup is broken"), cup("A cup at night", { at: at(24, "23:00") }), cup("A cup nobody labelled", { facts: {} }), cup("A cup that is a task", { workType: "task" }),
        cup("A cup that was assigned", { event: "github.issue_assigned" }), cup("A cup in the shop", { repositoryId: ids.storefront }), cup("A cup from nowhere", { event: null, repositoryId: null }),
      ],
    }));
    assert.deepEqual(s.examples.map((x) => [x.title, x.outcome, x.reason.code]), [
      ["A cup is broken", "begins", "begins"], ["A cup at night", "off_hours", "off_hours"], ["A cup nobody labelled", "not_matching", "not_matching"], ["A cup that is a task", "not_matching", "not_matching"],
      ["A cup that was assigned", "not_matching", "other_event"], ["A cup in the shop", "not_matching", "elsewhere"], ["A cup from nowhere", "begins", "begins"],
    ]);
    assert.deepEqual([s.examples[1]?.until, s.examples[2]?.conditions.map((c) => [c.field, c.actual ?? null]), s.examples[3]?.wanted], [new Date("2038-09-27T08:00:00+07:00").toISOString(), [["labels", null]], ["issue"]], "on the Monday after; and each says why not");
    assert.deepEqual([comes(s), s.counts.begins, s.estimate.pieces], [{}, 0, 0]);
    const hourly = await tried("Tam", { ...bugs, trigger: timed({ kind: "daily", at: "09:00" }) }, { examples: [cup("A cup is broken"), cup("A cup nobody labelled", { facts: {} })] });
    assert.deepEqual(hourly.examples.map((x) => x.outcome), ["given", "not_matching"]);
  });

  // ---- who would do it, and who may ask ----------------------------------------------------------------------------------------

  test("as its employee would be set, and what holds them up now", async () => {
    // (Late in the afternoon there, when whoever works by the account's own clock is at work as well.)
    office.later(7 * 60);
    await opens("A plant without water");
    const plants = does("Water the plants", "plant");
    // Nobody ever switched Hoa's autonomy on: as it is usually set, they would only note it.
    await office.hire("Hoa", "Operations");
    const usual = await tried("Hoa", plants);
    assert.deepEqual([comes(usual), usual.as, usual.assumed.map((x) => x.code)], [{ "A plant without water": "noted observed" }, { mode: "observe", backgroundAllowed: false }, ["not_kept", "employee_off"]]);
    for (const [as, outcome] of [[{ mode: "recommend", backgroundAllowed: false }, "asks"], [{ mode: "internal", backgroundAllowed: false }, "asks"], [{ mode: "internal", backgroundAllowed: true }, "begins"]] as const) {
      const s = await changesNothing(() => tried("Hoa", plants, { as }));
      assert.deepEqual([one(s, "A plant without water").outcome, s.as, s.assumed.map((x) => x.code)], [outcome, as, ["not_kept", "employee_off", "set_otherwise"]]);
      assert.equal(s.preview.warnings.some((w) => w.code === "only_observes"), false, "and what is missing for it is said of them as they would be set");
    }
    assert.deepEqual([(await office.autonomy("Hoa")).enabled, (await office.autonomy("Hoa")).configured], [false, false], "and it is still off, and nothing of it is kept");

    // What somebody gave them goes first.
    const given = await (async (): Promise<string> => {
      office.heldBack("Count the keys");
      const id = await office.gives("Tam", "Count the keys", "Count the keys, please.");
      await office.rootWhen(id, "RUNNING");
      return id;
    })();
    await office.sets("Tam", { reviewFirst: true });
    const busy = await changesNothing(() => tried("Tam", plants));
    assert.deepEqual([comes(busy), busy.now.map((n) => n.code)], [{ "A plant without water": "begins begins" }, ["other_work_first"]], `mission ${given} goes first`);
    await office.switches("Tam", "pause", { until: null, reason: "A day in the garden" });
    assert.deepEqual((await tried("Tam", plants)).now.map((n) => n.code), ["paused", "other_work_first"]);
  });

  test("more than is asked about: the newest are, the rest is counted, and only so many are shown", async () => {
    const many = Array.from({ length: 104 }, (_, n) => n + 1);
    for (const n of many) await opens(`A tile is loose (${n})`);
    const s = await changesNothing(() => tried("Tam", does("Look after the tiles", "tile", { limits: { ...MANY, startsPerDay: 20 } })));
    assert.deepEqual([s.counts.begins, s.unasked, s.things.filter((t) => t.outcome === "begins").length], [100, 4, 30]);
    assert.ok(s.more >= 70);
    addsUp(s);
    assert.deepEqual(new Set(s.things.filter((t) => t.outcome === "begins").map((t) => t.place)), new Set(Array.from({ length: 30 }, (_, n) => n + 1)), "the first of them, in the order they would begin");
    assert.deepEqual([s.estimate.pieces, s.estimate.busiest?.pieces, s.estimate.behind], [20, 20, 84], "as many as a day has room for");
    assert.match(simulationInWords(s), /4 more match, and were asked nothing further\.$/);
  });

  test("who may ask, and about what; and the database lets nobody write who only looks", async () => {
    const doc = does("Look into anything", "anything");
    const r = await office.drafted("Tam", doc);
    const refused = async (reply: Promise<Reply>): Promise<[number, string]> => {
      const answer = await reply;
      return [answer.status, codeOf(answer)];
    };
    assert.deepEqual(await refused(triesOut("Tam", null)), [400, "document_required"]);
    for (const wrong of [{ days: 0 }, { days: 31 }, { as: { mode: "free", backgroundAllowed: true } }, { examples: [{ title: "" }] }, { password: "x" }]) assert.equal((await an.b.send("POST", `/api/responsibilities/${r.id}/simulate`, wrong)).status, 400, JSON.stringify(wrong));
    const elsewhere: SimulationExample = { event: null, title: "Somewhere else", workType: null, repositoryId: "7d4f1c9e-2b6a-4c3d-9e8f-0a1b2c3d4e5f", at: null, facts: {} };
    assert.deepEqual(await refused(triesOut("Tam", doc, { examples: [elsewhere] })), [422, "repository_not_registered"]);
    assert.deepEqual(await refused(an.b.send("POST", "/api/employees/7d4f1c9e-2b6a-4c3d-9e8f-0a1b2c3d4e5f/responsibilities/simulate", asked({ document: doc }))), [404, "not_found"]);
    // Somebody else's company is none of theirs.
    for (const reply of [triesOut("Tam", doc, {}, bao.b), bao.b.send("POST", `/api/responsibilities/${r.id}/simulate`, asked({}))]) assert.deepEqual(await refused(reply), [404, "not_found"]);
    // One that is over may still be looked at, and begins nothing.
    await office.acts(r.id, "retire");
    assert.deepEqual((await simulated(r)).assumed.map((x) => x.code), ["retired"]);

    const db = h.app.get(Db);
    await assert.rejects(db.snapshot(() => db.query("UPDATE autonomy.responsibilities SET version = version + 1")), /read-only transaction/);
    await assert.rejects(db.snapshot(() => db.tx(() => db.query("SELECT 1 FROM autonomy.responsibilities FOR UPDATE"))), /read-only transaction/);
  });
});
