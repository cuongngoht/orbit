// MANAGERS AND THE CEO, SET TO WORK BY THEMSELVES (0.9.1, ADR 0069), on the whole application and PostgreSQL. They are employees
// like any other, with one thing more: they may give work away. So each of these holds:
//   - whoever is switched on works by themselves, whoever leads them or is led by them is not;
//   - what a manager or the CEO begins by themselves goes only where their responsibility says, down every level, under one yes;
//   - what their team handed in is decided on before anything new is begun, and is theirs to read while it is their team;
//   - work is given away so far and no further: not back up, not twice, not for ever, and not to whoever may not do it;
//   - the Software Factory is nobody's to give ordinary work to.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import {
  noResources,
  type AutonomyOccurrenceView,
  type EmployeeDetail,
  type EventSourceWithSecret,
  type ExecutiveConversationDetail,
  type ExecutiveSent,
  type MissionDetail,
  type OrbitReach,
  type ResponsibilityAction,
  type ResponsibilityDocument,
  type ResponsibilityResources,
  type ResponsibilityView,
} from "@orbit-web/contracts";
import { HCM } from "../../src/testing/acceptance-office.js";
import { atWork, AutonomyOffice, fresh, report, timed } from "../../src/testing/autonomy-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import type { ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, type Harness, type Reply } from "../../src/testing/harness.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const LIMITS = { concurrentRuns: 3, hourlyRuns: 60, dailyRuns: 200, dailyMinutes: 1440, retryAttempts: 3, revisionCycles: 2 };
const ALONE: ResponsibilityAction[] = ["workspace.execute"];
const LEADS: ResponsibilityAction[] = ["workspace.execute", "work.delegate"];
const at = (day: number, time = "09:00:05"): string => new Date(`2038-06-${String(day).padStart(2, "0")}T${time}+07:00`).toISOString();
const DAYS = [7, 8, 9, 10, 11, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25];

interface Answer {
  text: string;
  isError: boolean;
}
interface Part {
  key: string;
  employee?: string;
  department?: string;
  title: string;
  goal: string;
  deliverables: string[];
  share_repositories?: boolean;
  hire?: Record<string, unknown>;
}
const part = (key: string, to: { employee: string } | { department: string }, title: string, goal: string, more: Partial<Part> = {}): Part => ({ key, ...to, title, goal, deliverables: ["summary.md"], ...more });
const on = (over: Partial<ResponsibilityResources>): ResponsibilityResources => ({ ...noResources(), ...over });
const gate = (): { opened: Promise<void>; open: () => void } => {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
};

// What its parts are, and how each stands, as a lead is told.
function partsIn(prompt: string): { key: string; state: string }[] {
  const from = prompt.indexOf("The parts you gave your team:");
  return from < 0 ? [] : [...prompt.slice(from).matchAll(/^- ([a-z0-9-]+): [^,\n]+, ([a-z ]+)/gm)].map((m) => ({ key: m[1] as string, state: (m[2] as string).trim() }));
}
const ENDED = ["awaiting acceptance", "completed", "cancelled", "failed final"];

// What every one of these tests does with an office: waits for what its shop says, and has people lead.
function leading(office: AutonomyOffice) {
  let shop: EventSourceWithSecret | null = null;
  let told = 0;
  const last = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView> => (await office.activity(r.id))[0] as AutonomyOccurrenceView;
  const waits = (words: string, actions: ResponsibilityAction[], resources = noResources(), over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    document({
      name: words, objective: "Nobody waits for an answer.", trigger: { kind: "event", events: ["webhook.received"] }, sources: [{ kind: "event_source", sourceId: shop?.source.id as string, repositories: [] }], workTypes: [],
      conditions: { all: [{ field: "event.for", op: "eq", value: words }] }, actions, resources, limits: { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 },
      work: { instructions: words, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, ...over,
    });
  // Something it waits for comes up, and is looked at.
  const comes = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView> => {
    told += 1;
    await office.sends(shop as EventSourceWithSecret, `n-${told}`, { for: r.document.work.instructions, n: told });
    await office.sweep();
    return last(r);
  };
  const begins = async (r: ResponsibilityView): Promise<string> => {
    const o = await comes(r);
    assert.deepEqual([o.state, o.reason?.code, o.began], ["LINKED", "started", true], JSON.stringify(o));
    return o.missionId as string;
  };
  // Whoever leads the work with these words in it gives it away as `first` says; decides on what came of each part, once
  // `until` is over; and hands in the whole when nothing of it is left, after `whole`.
  const leads = (words: string, first: (t: ToolCaller) => Promise<unknown>, o: { until?: Promise<void>; whole?: (t: ToolCaller) => Promise<unknown> } = {}): void => {
    office.does.set(words, async (t) => {
      const parts = partsIn(t.prompt);
      if (parts.length === 0) return void (await first(t));
      await o.until;
      for (const p of parts.filter((x) => x.state === "awaiting acceptance")) await t.call("review_unit", { part: p.key, decision: "accept" });
      if (!parts.every((p) => ENDED.includes(p.state))) return;
      await o.whole?.(t);
      await office.handsIn(t);
    });
  };
  return {
    opened: async (): Promise<void> => void (shop = await office.hook("Shop")),
    waits, comes, begins, last, leads,
    gives: (t: ToolCaller, ...parts: Part[]): Promise<Answer> => t.call("delegate", { parts }),
    partsOf: (m: MissionDetail): MissionDetail["assignments"] => m.assignments.filter((a) => a.parentId !== null),
    promptsOf: (words: string): string[] => office.prompts.filter((p) => p.includes(words)),
    handedIn: (missionId: string): Promise<MissionDetail> => office.rootWhen(missionId, "AWAITING_ACCEPTANCE"),
  };
}
const refusedFor = (a: Answer | undefined, why: RegExp): void => {
  assert.equal(a?.isError, true, a?.text);
  assert.match(a?.text ?? "", why);
};
const problemsOf = (r: Reply): { code: string; words: string }[] => (r.body as { error: { details: { problems: { code: string; words: string }[] } } }).error.details.problems;
const given = (a: Answer | undefined, n = 1): void => assert.deepEqual([a?.isError, a?.text.startsWith(`Gave ${n} part(s)`)], [false, true], a?.text);

describe("managers and the CEO, set to work by themselves", () => {
  const office = new AutonomyOffice();
  const { an } = office;
  const { opened, waits, comes, begins, last, leads, gives, partsOf, promptsOf, handedIn } = leading(office);
  const ids: Record<string, string> = {};
  let h: Harness;
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);
  const departments = (...names: string[]): ResponsibilityResources => on({ departments: names.map((n) => office.dept[n] as string) });
  const ofOrbit = (words: string, event: "orbit.result_submitted" | "orbit.work_blocked", reach: OrbitReach, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    waits(words, ALONE, noResources(), { trigger: { kind: "event", events: [event] }, sources: [{ kind: "orbit", reach }], conditions: { all: [] }, ...over });
  const moves = async (name: string, to: string): Promise<void> => {
    const path = `/api/employees/${office.who[name]}`;
    ok(await an.b.send("POST", `${path}/department`, { departmentId: office.dept[to] }, ifMatch(ok<EmployeeDetail>(await an.b.get(path)).version)));
  };
  const undo: (() => Promise<unknown>)[] = [];
  const EVERYBODY = ["Minh", "Lan", "Binh", "Mai", "Tam", "Vy"];

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.appointed("Minh");
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    const [tools] = await office.registers(office.tools.there);
    ids.tools = tools?.id as string;
    await opened();
    office.goTo(at(1));
    for (const name of EVERYBODY) await office.sets(name, atWork({ limits: LIMITS }));
  });
  beforeEach(async () => {
    office.goTo(at(DAYS.shift() as number));
    for (const name of EVERYBODY) {
      const now = await office.sets(name, atWork({ limits: LIMITS }));
      if (now.enabled) await office.switches(name, "disable");
    }
  });
  afterEach(async () => {
    for (const back of undo.splice(0).reverse()) await back();
    await office.clears();
  });
  after(() => office.shut());

  // ---- each by themselves ---------------------------------------------------------------------------------------------------

  test("whoever is set to work by themselves does, and the CEO and the managers only what they are asked: off, or switched off again (A091, A092)", async () => {
    const r = await office.looksAfter("Tam", waits("Look into the late order", ALONE));
    const others = [await office.looksAfter("Mai", waits("Look into the late order", ALONE, noResources(), { kind: "research" })), await office.looksAfter("Minh", waits("Look into the late order", ALONE, noResources(), { kind: "follow_up" }))];
    await office.switches("Tam", "enable");
    assert.deepEqual(await Promise.all(["Minh", "Mai"].map(async (n) => (await office.autonomy(n)).standing.state)), ["off", "off"]);
    await handedIn(await begins(r));
    for (const name of ["Mai", "Minh"]) {
      await office.switches(name, "enable");
      await office.switches(name, "disable");
      await handedIn(await begins(r));
    }
    assert.deepEqual(await Promise.all(others.map((o) => office.activity(o.id))), [[], []], "nothing was found for whoever is off");
    const whose = await sql("SELECT DISTINCT e.name FROM workforce.missions m JOIN workforce.assignments a ON a.mission_id = m.id JOIN workforce.employees e ON e.id = a.employee_id WHERE m.origin_kind = 'responsibility' AND m.origin_ref = ANY($1)", [[r.id, ...others.map((o) => o.id)]]);
    assert.deepEqual(whose.map((x) => x.name), ["Tam"]);
  });

  test("a manager gives what they found to somebody who does nothing by themselves, and decides on what comes back before they begin anything new -- however they are set (A093, A096)", async () => {
    const r = await office.looksAfter("Mai", waits("Hand out the late orders", LEADS, departments("Engineering")));
    await office.switches("Mai", "enable");
    for (const reviewFirst of [true, false]) {
      await office.sets("Mai", { reviewFirst });
      const decides = gate();
      leads("Hand out the late orders", (t) => gives(t, part("a", { employee: "Tam" }, "The late order", "Ask where it is.")), { until: decides.opened });
      const first = await begins(r);
      const waiting = await eventually(() => office.mission(first), (m) => partsOf(m)[0]?.state === "AWAITING_ACCEPTANCE" && office.root(m).state === "REVIEWING", 30_000);
      assert.equal(partsOf(waiting)[0]?.employeeId, office.who.Tam);
      const second = await comes(r);
      assert.deepEqual([second.state, second.reason?.code, second.reason?.words, second.began], ["READY", "other_work_first", "1 review of what its team handed in goes first.", false]);
      decides.open();
      const m = await handedIn(first);
      assert.deepEqual(partsOf(m).map((a) => a.state), ["COMPLETED"]);
      await office.sweep();
      await office.sweep();
      const begun = await last(r);
      assert.deepEqual([begun.id, begun.state, begun.began], [second.id, "LINKED", true]);
      await handedIn(begun.missionId as string);
    }
    const tam = await office.autonomy("Tam");
    assert.deepEqual([tam.enabled, tam.use.startedToday, tam.occurrencesWaiting], [false, 0, 0], "Tam began nothing by themselves");
  });

  test("the CEO, a manager and an employee, each set to work by themselves, each do their own within what each was let", async () => {
    const [ceo, manager, employee] = [
      await office.looksAfter("Minh", waits("Bring the numbers together", LEADS, departments("Operations"))),
      await office.looksAfter("Lan", waits("Look after the vans", ALONE)),
      await office.looksAfter("Tam", waits("Look after the gate", ALONE)),
    ];
    for (const name of ["Minh", "Lan", "Tam"]) await office.switches(name, "enable");
    leads("Bring the numbers together", (t) => gives(t, part("a", { department: "Operations" }, "Numbers of Operations", "Count the vans out")));
    leads("Count the vans out", (t) => gives(t, part("b", { employee: "Binh" }, "At the yard", "Stand at the yard")));
    const counted = office.heldBack("Stand at the yard");
    const whole = await begins(ceo);
    await eventually(() => office.mission(whole), (m) => partsOf(m).length === 2, 30_000);
    // While the CEO waits for Operations and Lan for Binh, Lan and Tam go on with what each looks after -- and do so still once
    // the CEO is switched off.
    await handedIn(await begins(manager));
    await handedIn(await begins(employee));
    await office.switches("Minh", "disable");
    await handedIn(await begins(manager));
    counted();
    await handedIn(whole);
    const yes = async (missionId: string): Promise<unknown[]> => (await sql("SELECT DISTINCT b.authorization_id FROM governance.run_bindings b JOIN workforce.assignments a ON a.id = b.assignment_id WHERE a.mission_id = $1", [missionId])).map((x) => x.authorization_id);
    assert.deepEqual(await yes(whole), [(await office.view(ceo.id)).grant?.id], "everybody who had a part of it did that under the CEO's yes, and no other");
    assert.deepEqual(await yes((await office.begun(manager.id))[0] as string), [(await office.view(manager.id)).grant?.id]);
    const began = await Promise.all(["Minh", "Lan", "Tam", "Binh"].map(async (n) => (await office.autonomy(n)).use.startedToday));
    assert.deepEqual(began, [1, 2, 1, 0], "a part of somebody else's work is nothing they began");
  });

  // ---- to whom --------------------------------------------------------------------------------------------------------------

  test("what the CEO begins goes only to the departments its responsibility names, at every level, and never back up (A094, A097)", async () => {
    const answers: Record<string, Answer[]> = { Minh: [], Lan: [] };
    const r = await office.looksAfter("Minh", waits("Look into the slow deliveries", LEADS, departments("Operations")));
    await office.switches("Minh", "enable");
    leads("Look into the slow deliveries", async (t) => {
      answers.Minh?.push(await gives(t, part("a", { department: "Engineering" }, "Deliveries", "Count what was late")));
      answers.Minh?.push(await gives(t, part("a", { department: "Operations" }, "Deliveries", "Count what was late")));
    });
    leads("Count what was late", async (t) => {
      for (const employee of ["Minh", "Lan", "Tam", "Binh"]) answers.Lan?.push(await gives(t, part("b", { employee }, "The drivers", "Ring every driver")));
    });
    // (A person let Lan give work to both of them, for what people ask of her.)
    for (const to of ["Minh", "Tam"]) ok(await an.b.send("POST", `/api/employees/${office.who.Lan}/delegation-grants`, { target: { kind: "employee", employeeId: office.who[to] } }), 201);
    const m = await handedIn(await begins(r));
    refusedFor(answers.Minh?.[0], /"Engineering" may have no part of this work\. You may give one to the department Operations, or do it yourself/);
    given(answers.Minh?.[1]);
    for (const n of [0, 1, 2]) refusedFor(answers.Lan?.[n], /may have no part of this work\. You may give one to Binh, or do it yourself/);
    given(answers.Lan?.[3]);
    assert.deepEqual(m.assignments.map((a) => a.employeeName).sort(), ["Binh", "Lan", "Minh"]);
    // Whoever did any of it, and however far down: it is told by the same responsibility and the same yes.
    const started = await sql(
      `SELECT e.data FROM governance.audit_events e JOIN workforce.runs r ON r.id::text = e.run_id JOIN workforce.assignments a ON a.id = r.assignment_id WHERE a.mission_id = $1 AND e.event_type = 'run.started'`, [m.id],
    );
    assert.equal(started.length, 5, "two attempts of each who led, one of whoever did it");
    const grant = (await office.view(r.id)).grant?.id;
    assert.deepEqual(new Set(started.map(({ data }) => JSON.stringify([(data as Record<string, unknown>).responsibilityId, (data as Record<string, unknown>).authorizationId]))), new Set([JSON.stringify([r.id, grant])]));
  });

  test("a manager's responsibility names their own department and nobody else's, or it is not switched on", async () => {
    const drafted = await office.drafted("Mai", waits("Give it to the others", LEADS, departments("Operations")));
    const refused = await office.act(drafted.id, "enable", { digest: drafted.digest, expiresInDays: null });
    const problems = problemsOf(refused);
    assert.deepEqual([refused.status, codeOf(refused), problems.map((p) => p.code)], [422, "responsibility_not_ready", ["department_not_theirs"]]);
    assert.match(problems[0]?.words ?? "", /Operations/);
  });

  test("the CEO and a manager who look into the same thing do it once, and begin with what it says it needs (A097)", async () => {
    const both = [await office.looksAfter("Minh", ofOrbit("Look into what stands still", "orbit.work_blocked", "company")), await office.looksAfter("Mai", ofOrbit("See why it stands still", "orbit.work_blocked", "team"))];
    for (const name of ["Minh", "Mai"]) await office.switches(name, "enable");
    await office.sweep();
    office.does.set("Fix the gate", async () => undefined);
    const stuck = await office.gives("Tam", "The gate", "Fix the gate");
    await office.rootWhen(stuck, "BLOCKED");
    for (let n = 0; n < 3; n += 1) await office.sweep();
    const found = (await Promise.all(both.map((r) => office.activity(r.id)))).flat();
    assert.deepEqual([found.length, found.filter((o) => o.began).length, new Set(found.map((o) => o.missionId)).size], [2, 1, 1], JSON.stringify(found.map((o) => [o.state, o.reason, o.missionId])));
    const request = (await office.request(found[0]?.missionId as string)) as { found: { title: string; facts: Record<string, unknown> }[] };
    assert.deepEqual([request.found.length, request.found[0]?.title], [1, "The gate"]);
    assert.match(String(request.found[0]?.facts.reason), /ended its run without handing in a result/);
  });

  // ---- how far --------------------------------------------------------------------------------------------------------------

  test("it is given on so many levels and no further, whoever could give it on (A098)", async () => {
    for (const [from, to] of [["Binh", "Vy"], ["Vy", "Tam"]] as const) ok(await an.b.send("POST", `/api/employees/${office.who[from]}/delegation-grants`, { target: { kind: "employee", employeeId: office.who[to] } }), 201);
    const r = await office.looksAfter("Minh", waits("Trace the lost parcel", LEADS, departments("Operations", "Engineering")));
    await office.switches("Minh", "enable");
    const answers: Answer[] = [];
    const passes = (words: string, to: { employee: string } | { department: string }, goal: string): void => leads(words, async (t) => void answers.push(await gives(t, part("a", to, goal, goal))));
    passes("Trace the lost parcel", { department: "Operations" }, "Find the driver");
    passes("Find the driver", { employee: "Binh" }, "Find the van");
    passes("Find the van", { employee: "Vy" }, "Find the street");
    office.does.set("Find the street", async (t) => {
      answers.push(await gives(t, part("a", { employee: "Tam" }, "Find the house", "Find the house")));
      await office.handsIn(t);
    });
    const m = await handedIn(await begins(r));
    for (const a of answers.slice(0, 3)) given(a);
    refusedFor(answers[3], /already given down 3 levels: do this part yourself/);
    assert.deepEqual(m.assignments.map((a) => a.employeeName).sort(), ["Binh", "Lan", "Minh", "Vy"]);
  });

  test("nobody is asked for the same as somebody else, nobody is hired for it, and it is given in so many parts and no more (A098)", async () => {
    const r = await office.looksAfter("Lan", waits("Take the whole stock", LEADS, departments("Operations")));
    await office.switches("Lan", "enable");
    const shelves = (from: number, n: number): Part[] => Array.from({ length: n }, (_, i) => part(`s${from + i}`, { employee: "Binh" }, `Shelf ${from + i}`, `Count shelf ${from + i}.`));
    const answers: Answer[] = [];
    const hired: Part = { key: "h", title: "The cellar", goal: "Count the cellar.", deliverables: ["summary.md"], hire: { name: "Nga", title: "Counter", duties: "Counts.", skills: [], languages: ["en"] } };
    leads("Take the whole stock", async (t) => {
      answers.push(await gives(t, ...shelves(1, 1), { ...(shelves(1, 1)[0] as Part), key: "again" }), await gives(t, hired), await gives(t, ...shelves(1, 8)));
    }, { whole: async (t) => void answers.push(await gives(t, ...shelves(9, 5))) });
    const m = await handedIn(await begins(r));
    refusedFor(answers[0], /"again" asks for the same as "s1": give it once, or say what is different/);
    refusedFor(answers[1], /nobody is hired for work somebody began by themselves/);
    given(answers[2], 8);
    refusedFor(answers[3], /given in 12 parts at most, and this was given in 8: give 4 more at most/);
    assert.equal(partsOf(m).length, 8);
    assert.deepEqual(await sql("SELECT 1 FROM workforce.employees WHERE account_id = $1 AND kind = 'assistant'", [an.b.accountId]), []);
  });

  // ---- who suits it ---------------------------------------------------------------------------------------------------------

  test("a lead is told what is known of each they may choose, as far as the policy lets them, and gives nothing to somebody who could not read what it is about (A093)", async () => {
    const path = `/api/employees/${office.who.Tam}`;
    const tam = ok<EmployeeDetail>(await an.b.get(path));
    ok(await an.b.send("PATCH", path, { profile: { ...tam.profile, skills: ["TypeScript", "Release notes"] } }, ifMatch(tam.version)));
    await office.looksAfter("Tam", waits("Look after the gate", ALONE));
    await office.switches("Tam", "enable");
    for (let n = 0; n < 5; n += 1) await office.accepts(await office.gives("Tam", `Small thing ${n}`, `Do small thing ${n}`));
    await office.may("Vy", "repository", ids.tools as string, "NO_ACCESS");
    undo.push(() => office.may("Vy", "repository", ids.tools as string, "INHERIT"));
    const answers: Answer[] = [];
    leads("Check the tools", async (t) => {
      for (const employee of ["Vy", "Tam"]) answers.push(await gives(t, part("a", { employee }, "The tools", "Read the readme", { share_repositories: true })));
    });
    const daily = (time: string): ResponsibilityDocument =>
      report({ name: `Check the tools at ${time}`, trigger: timed({ kind: "daily", at: time }), actions: [...LEADS, "repository.read"], resources: { ...departments("Engineering"), repositories: [ids.tools as string] }, work: { instructions: "Check the tools", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["They work"] } });
    const r = await office.looksAfter("Mai", daily("09:30"));
    await office.switches("Mai", "enable");
    const day = Number(new Date(office.now()).toISOString().slice(8, 10));
    await office.sweptAt(at(day, "09:30:05"));
    const [first] = await office.begun(r.id);
    await handedIn(first as string);
    refusedFor(answers[0], /"a": Vy may read nothing of what this work brings \(acme\/tools\); Tam may: give it to them, or say in your hand-in whose access is missing/);
    given(answers[1]);
    const prompt = promptsOf("Check the tools")[0] as string;
    const lineOf = (name: string): string => new RegExp(`^- ${name} \\(.*\\n {2}(.*)$`, "m").exec(prompt)?.[1] ?? "";
    assert.match(lineOf("Tam"), /^skills: TypeScript, Release notes; looks after "Look after the gate"; acme\/tools: may read and change it; nothing in hand; last 90 days: \d+ of \d+ results accepted, \d+ as first handed in$/);
    assert.match(lineOf("Vy"), /^acme\/tools: may not read it; nothing in hand$/);
    assert.match(prompt, /Choose by what the office's records say under each name/);
    // How somebody's results went is for whoever the policy lets read it.
    undo.push(await office.policy(an.b, "performance.read", "deny"));
    const again = await office.looksAfter("Mai", daily("09:40"));
    await office.sweptAt(at(day, "09:40:05"));
    await handedIn((await office.begun(again.id))[0] as string);
    const later = promptsOf("Check the tools").filter((p) => !p.includes("The parts you gave your team")).at(-1) as string;
    assert.match(later, /^- Tam \(.*\n {2}skills: TypeScript, Release notes; /m);
    assert.doesNotMatch(later, /last 90 days/);
  });

  // ---- what they read -------------------------------------------------------------------------------------------------------

  test("what their team handed in is a manager's to read while it is their team, whoever asked for it; nobody else's is, and somebody who moves away takes theirs along (A096, A099)", async () => {
    const r = await office.looksAfter("Mai", ofOrbit("Look over what was handed in", "orbit.result_submitted", "team", { kind: "review" }));
    const hands = await office.looksAfter("Mai", waits("Hand out the late orders", LEADS, departments("Engineering")));
    await office.switches("Mai", "enable");
    await office.sweep();
    const [looked, goesOn] = [gate(), gate()];
    const read: string[] = [];
    office.does.set("Look over what was handed in", async (t) => {
      read.push(t.prompt, (await t.call("read_file", { path: "/input/result-1-prices.md" })).text);
      looked.open();
      await goesOn.opened;
      await office.handsIn(t);
    });
    office.does.set("Compare the prices", (t) => office.handsIn(t, "prices.md", "Ours are lower.\n"));
    const ours = await office.gives("Tam", "Prices", "Compare the prices", ["prices.md"]);
    const others = await office.gives("Binh", "Prices elsewhere", "Compare the prices", ["prices.md"]);
    for (const id of [ours, others]) await office.rootWhen(id, "AWAITING_ACCEPTANCE");
    await office.sweep();
    const found = await office.activity(r.id);
    assert.deepEqual(found.map((o) => [o.title, o.began]), [["Prices", true]], "what Operations hands in is not found at all");
    await looked.opened;
    assert.match(read[0] as string, /^- result-1-summary\.md -- what Tam handed in of "Prices" \(revision 1\): its summary\n- result-1-prices\.md -- what Tam handed in of "Prices" \(revision 1\): its prices\.md$/m);
    assert.match(read[1] as string, /Ours are lower/);
    // Tam goes to Operations: what they handed in is their new manager's to know of now.
    await moves("Tam", "Operations");
    undo.push(() => moves("Tam", "Engineering"));
    await office.delivered();
    const stopped = await office.rootWhen(found[0]?.missionId as string, "BLOCKED");
    assert.match(office.root(stopped).reason ?? "", /access|no longer/i);
    goesOn.open();
    // And nothing is given to them as one of the team any more.
    const answers: Answer[] = [];
    leads("Hand out the late orders", async (t) => {
      for (const employee of ["Tam", "Vy"]) answers.push(await gives(t, part("a", { employee }, "The late order", "Ask where it is.")));
    });
    await handedIn(await begins(hands));
    refusedFor(answers[0], /"Tam" may have no part of this work\. You may give one to Vy, or do it yourself/);
    given(answers[1]);
  });

  test("whoever moves to another department works by themselves on with what they may read there, and not with what they might before (A099)", async () => {
    const rule = (mode: string): object => ({ rules: [{ kind: "repository", resourceId: ids.tools, mode }] });
    const sets = async (path: string, mode: string): Promise<void> => void ok(await an.b.send("PUT", path, rule(mode)));
    const [company, engineering] = ["/api/company/access", `/api/departments/${office.dept.Engineering}/access`];
    await sets(company, "NO_ACCESS");
    undo.push(() => sets(company, "READ_WRITE"));
    await sets(engineering, "READ_ONLY");
    undo.push(() => sets(engineering, "INHERIT"));
    const r = await office.looksAfter("Tam", waits("Read the readme again", [...ALONE, "repository.read"], on({ repositories: [ids.tools as string] })));
    await office.switches("Tam", "enable");
    await handedIn(await begins(r));
    await moves("Tam", "Operations");
    const o = await comes(r);
    assert.deepEqual([o.state, o.failure, o.began], ["BLOCKED", "AUTHORIZATION", false], JSON.stringify(o));
    assert.match(o.reason?.words ?? "", /acme\/tools/);
    // Back where they may, it is taken up by itself.
    await moves("Tam", "Engineering");
    await office.delivered();
    await office.sweep();
    const again = await last(r);
    assert.deepEqual([again.id, again.state, again.began], [o.id, "LINKED", true], JSON.stringify(again));
    await handedIn(again.missionId as string);
  });

  test("the CEO's report is given what the company's people handed in, but for what its owner keeps to themselves", async () => {
    const r = await office.looksAfter("Minh", report({
      name: "The company's day", trigger: timed({ kind: "daily", at: "09:30" }), sources: [{ kind: "orbit", reach: "company" }], workTypes: ["mission", "result"],
      work: { instructions: "Say what the company did today", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Everybody knows"] },
    }));
    await office.switches("Minh", "enable");
    for (const [name, title, goal] of [["Tam", "Prices", "Compare the prices"], ["Binh", "Salaries", "Compare the salaries"]] as const) await office.accepts(await office.gives(name, title, goal));
    await office.delivered();
    const [kept] = await sql("SELECT d.id, d.version FROM records.documents d JOIN workforce.missions m ON m.id = d.mission_id WHERE m.account_id = $1 AND m.title = 'Salaries'", [an.b.accountId]);
    ok(await an.b.send("PATCH", `/api/records/${kept?.id}`, { classification: "restricted" }, ifMatch(Number(kept?.version))));
    await office.sweptAt(at(Number(new Date(office.now()).toISOString().slice(8, 10)), "09:30:05"));
    await handedIn((await office.begun(r.id))[0] as string);
    const [prompt] = promptsOf("Say what the company did today") as [string];
    assert.match(prompt, /- result-\d+-summary\.md -- what Tam handed in of "Prices" \(revision 1, accepted\)/);
    assert.match(prompt, /Not given to you \(yet\):\n(?:- .*\n)*- what Binh handed in of "Salaries" \(revision 1, accepted\): its record is restricted\./);
    assert.doesNotMatch(prompt, /result-\d+-\S+ -- what Binh handed in of "Salaries"/);
    assert.match(prompt, /You are the CEO\. Do this yourself from what you were given to read/);
  });

  // ---- a question is a question ---------------------------------------------------------------------------------------------

  test("asked how things stand, the CEO answers, and nothing is begun -- though they work by themselves (A095)", async () => {
    await office.looksAfter("Minh", waits("Look into the slow deliveries", LEADS, departments("Operations")));
    await office.switches("Minh", "enable");
    await office.sweep();
    const all = async (): Promise<unknown> => (await sql("SELECT (SELECT count(*)::int FROM workforce.missions) AS missions, (SELECT count(*)::int FROM autonomy.occurrences) AS found, (SELECT count(*)::int FROM autonomy.responsibilities) AS looks"))[0];
    const before = await all();
    office.mind = () => "Two orders are late, and nothing is blocked.";
    const { conversationId, turn } = ok<ExecutiveSent>(await an.b.send("POST", "/api/executive/conversations", { text: "What is the current delivery status?" }, fresh()), 201);
    const answered = await eventually(async () => ok<ExecutiveConversationDetail>(await an.b.get(`/api/executive/conversations/${conversationId}`)), (d) => d.turns.find((t) => t.id === turn.id)?.state === "completed", 30_000);
    assert.ok(answered.messages.some((m) => JSON.stringify(m).includes("Two orders are late")));
    for (let n = 0; n < 2; n += 1) await office.sweep();
    assert.deepEqual(await all(), before);
  });
});

// ---- the Software Factory ------------------------------------------------------------------------------------------------------

describe("the Software Factory, where the CEO works by themselves", () => {
  const office = new AutonomyOffice();
  const { opened, waits, begins, leads, gives, promptsOf, handedIn } = leading(office);

  before(async () => {
    await office.begins();
    await office.staffed();
    await office.appointed("Minh");
    await office.factoryOfAn();
    await opened();
    office.goTo(at(7));
    await office.autonomous("Minh", { limits: LIMITS });
  });
  after(() => office.shut());

  test("no responsibility gives it work, nobody is told of it as somebody to choose, and what is asked of a business department never reaches it (A100)", async () => {
    const [factory] = await office.h.sql("SELECT id, name FROM workforce.departments WHERE account_id = $1 AND system_kind = 'SOFTWARE_FACTORY'", [office.an.b.accountId as string]);
    const names = (...ids: unknown[]): ResponsibilityResources => on({ departments: ids.map(String) });
    const wrong = await office.drafted("Minh", waits("Research the market", LEADS, names(office.dept.Operations, factory?.id)));
    const refused: Reply = await office.act(wrong.id, "enable", { digest: wrong.digest, expiresInDays: null });
    assert.deepEqual([refused.status, problemsOf(refused).map((p) => p.code)], [422, ["department_is_factory"]]);
    const orders = async (): Promise<unknown> => (await office.h.sql("SELECT count(*)::int AS n FROM factory.orders", []))[0]?.n;
    const before = await orders();
    const answers: Answer[] = [];
    leads("Research the market", async (t) => {
      for (const department of [String(factory?.name), String(factory?.id), "Operations"]) answers.push(await gives(t, part("a", { department }, "The market", "Ask around")));
    });
    leads("Ask around", (t) => gives(t, part("b", { employee: "Binh" }, "The neighbours", "Ring the neighbours")));
    const r = await office.looksAfter("Minh", waits("Research the market", LEADS, names(office.dept.Operations)));
    const m = await handedIn(await begins(r));
    for (const n of [0, 1]) refusedFor(answers[n], /may have no part of this work\. You may give one to the department Operations, or do it yourself/);
    given(answers[2]);
    assert.deepEqual(m.assignments.map((a) => a.employeeName).sort(), ["Binh", "Lan", "Minh"]);
    assert.ok(!(promptsOf("Research the market")[0] as string).includes(String(factory?.name)), "it is not among those there are to choose from");
    assert.equal(await orders(), before);
  });
});
