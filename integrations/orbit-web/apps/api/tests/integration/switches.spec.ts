// EACH THING ORBIT WEB DOES BY ITSELF, SWITCHED OFF AND ON AGAIN (0.9.0, ADR 0067), through HTTP on real PostgreSQL, with a
// GitHub and a Microsoft that have people in them and employees who do as they are told. Every switch goes through the same:
//   - it is on, and did its work by itself;
//   - switched off, the same comes about once more and nothing is done for it; what it did before is there to be read, and
//     whoever asks what goes on by itself is told that this does not, or what keeps it from it;
//   - switched on again, it goes by what is so now and makes up for nothing it missed, and nothing leaves Orbit Web for it:
//     what had been let go before was called off, or waits for a person;
//   - and from there on it does its work as before.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import type {
  ActivityEntryKind,
  ActivityEntryView,
  ActivityFeature,
  ActivityFeatureState,
  ActivityLogPage,
  ActivityView,
  CeoDaySettings,
  CeoDaySettingsView,
  CeoDayView,
  EventSourceView,
  FactoryOrderView,
  RepositoryCatalogEntry,
  RuntimeConnection,
  TeamsOutboundView,
  TodayConnectionsView,
  TodayConnectionView,
  TodaySourceView,
  TriggerRuleView,
} from "@orbit-web/contracts";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { TodaySyncRunner } from "../../src/contexts/today/application/sync-runner.js";
import { TeamsSubscriptionsService } from "../../src/contexts/today/application/teams-subscriptions.service.js";
import { executiveAnswer, executiveRun } from "../../src/testing/executive-fixtures.js";
import type { GitHubThread } from "../../src/testing/fake-github-work.js";
import type { TeamsChatRoom } from "../../src/testing/fake-teams.js";
import { FactoryOffice, OnGitHub } from "../../src/testing/factory-office.js";
import { GitRepository } from "../../src/testing/git-repository.js";
import { eventually, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { chatKey, employee, TeamsOffice } from "../../src/testing/teams-office.js";
import { ifMatch, ok, PUBLIC_HTTPS_ORIGIN } from "../../src/testing/today-kit.js";

const HCM = "Asia/Ho_Chi_Minh";
const SAYS = /^POST graph\.microsoft\.com\/v1\.0\/chats\/[^/]+\/messages$/;

const lines = async (b: Browser, feature: ActivityFeature): Promise<ActivityEntryView[]> => ok<ActivityLogPage>(await b.get(`/api/activity/log?feature=${feature}&limit=100`)).entries;
const ids = (entries: readonly ActivityEntryView[]): string[] => entries.map((e) => e.id);
const done = (entries: readonly ActivityEntryView[]): string[] => ids(entries.filter((e) => e.result === "done"));
// What is told of one thing that goes on by itself: whether it is on, when it does its work next, and what stands in its way.
async function told(b: Browser, feature: ActivityFeature): Promise<[ActivityFeatureState | undefined, string | null | undefined, string[]]> {
  const v = ok<ActivityView>(await b.get("/api/activity"));
  const f = v.features.find((x) => x.feature === feature);
  return [f?.state, f?.nextAt, v.troubles.filter((t) => t.features.includes(feature)).map((t) => t.code)];
}
const went = (r: Reply): void => assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.body)}`);

interface Switch {
  feature: ActivityFeature;
  // What it is that is switched, as its owner says it.
  what: string;
  // Something comes about that this has its work with, and the time passes in which it does it.
  comes: () => Promise<unknown>;
  // Something was let go, and is not out yet as it is switched off.
  letGo?: () => Promise<unknown>;
  off: () => Promise<unknown>;
  on: () => Promise<unknown>;
  // What is told of it meanwhile, where that is not "off" -- and, where something else keeps it from its work, what.
  shows?: ActivityFeatureState;
  says?: string;
  // What it does as it is switched on again, each a line of the log: it looks at what is so now (none: nothing).
  takesUp?: readonly ActivityEntryKind[];
  // How often its provider was asked so far.
  asked?: () => number;
}

describe("what goes on by itself, switched off and on again", () => {
  const kit = new TeamsOffice(PUBLIC_HTTPS_ORIGIN);
  const { microsoft: teams, github } = kit;
  const contoso = teams.directory("Contoso");
  const me = teams.person(contoso, "ann@contoso.example", "Ann Owner");
  const lan = teams.person(contoso, "lan@contoso.example", "Lan Nguyễn");
  const octo = github.person("octo-ann", { name: "Ann" });
  const cara = github.person("cara-codes", { name: "Cara" });
  const [one, two] = [github.repository("acme/one", { readers: [octo, cara] }), github.repository("acme/two", { readers: [octo, cara] })];
  const git = new GitRepository("acme/tools");
  const priced = (tax: string): Record<string, string> => ({ "src/price.ts": `export const price = (cents: number): number => cents;\nexport const tax = (cents: number): number => ${tax};\n` });
  const base = git.commit("trunk", priced("cents * 0.1"), "Prices");
  const tools = github.repository("acme/tools", { readers: [octo, cara], defaultBranch: "trunk" });

  let h: Harness;
  let b: Browser;
  let hub: TodayConnectionView;
  let account: TodayConnectionView;
  let watched: TodaySourceView[];
  let talk: TeamsChatRoom;
  let room: TeamsChatRoom;
  let n = 0;

  // ---- time, and what it brings ---------------------------------------------------------------------------------------------------

  // What was begun by itself is over, and its owner took it: whoever did it is free for the next.
  async function over(): Promise<void> {
    await eventually(async () => ok<CeoDayView>(await b.get("/api/executive/day")).preparing, (p) => p === null, 30_000);
    await eventually(async () => Number((await h.sql("SELECT count(*) AS n FROM pull_reviews.reviews WHERE account_id = $1 AND state IN ('preparing', 'asked', 'working', 'checking')", [b.accountId]))[0]?.n), (open) => open === 0, 30_000);
    for (const m of await h.sql("SELECT id FROM workforce.missions WHERE account_id = $1 AND origin_kind = 'trigger' AND state = 'open'", [b.accountId])) await kit.accept(String(m.id));
    await h.app.get(JobQueue).drained(30_000);
  }

  // So many minutes pass, and what is done by the clock in them is done to its end -- also what was put off by this machine's
  // own clock, which the tests do not move.
  async function pass(minutes: number): Promise<void> {
    kit.later(minutes);
    await h.sql("UPDATE workforce.jobs SET run_at = now() WHERE account_id = $1 AND state IN ('ready', 'retry_wait') AND run_at > now()", [b.accountId]);
    await h.app.get(TeamsSubscriptionsService).look();
    // (What is read is read before anybody is reminded of it: a reminder of what nobody read lately waits for the next minute.)
    for (let i = 0; i < 2; i += 1) await h.app.get(TodaySyncRunner).tick();
    await h.app.get(JobQueue).drained(30_000);
    await kit.minute();
    await over();
  }
  // The next time it is this time of the day in Ho Chi Minh City, which is seven hours ahead.
  async function until(hour: number, minute: number): Promise<void> {
    const at = new Date(kit.now().getTime());
    at.setUTCHours(hour - 7, minute, 10, 0);
    while (at.getTime() <= kit.now().getTime()) at.setUTCDate(at.getUTCDate() + 1);
    await pass((at.getTime() - kit.now().getTime()) / 60_000);
  }
  const morning = (): Promise<void> => until(8, 0);

  // Somebody gives them something to do, and the half hour is over after which that is looked for.
  async function given(): Promise<void> {
    github.work.issue(one, `Round the totals (${(n += 1)})`, { by: cara, assignees: [octo] });
    await pass(61);
  }
  // Something of theirs is due the day after tomorrow, and it becomes a day before that. (The one before it was done.)
  let due: GitHubThread | null = null;
  async function dueSoon(): Promise<void> {
    if (due !== null) github.work.close(due);
    const day = new Date(kit.now().getTime() + 7 * 3_600_000 + 2 * 86_400_000).toISOString().slice(0, 10);
    due = github.work.issue(one, `Send the offer (${(n += 1)})`, { by: cara, assignees: [octo], milestone: { title: `Offer ${n}`, dueOn: `${day}T08:00:00Z` } });
    await kit.read(b, ...watched);
    const at = new Date(kit.now().getTime() + 7 * 3_600_000);
    await pass(24 * 60 - (at.getUTCHours() * 60 + at.getUTCMinutes()) + 1);
  }
  // Somebody writes, and Microsoft says so.
  async function writes(to: TeamsChatRoom): Promise<void> {
    teams.say(to, lan, `Can you look at this? (${(n += 1)})`);
    await teams.deliver();
    await pass(1.1);
  }
  // A change is proposed to them, and waits for as long as it may.
  async function proposed(): Promise<void> {
    const head = git.commit(`change/${(n += 1)}`, priced(`Math.round(cents * 0.1) + ${n} * 0`), `Whole cents (${n})`, base);
    github.work.pullRequest(tools, `Whole cents (${n})`, { by: cara, reviewers: [octo], head, base: "trunk" });
    await kit.read(b, ...watched);
    await pass(4 * 60 + 1);
  }

  // ---- what an employee has to say ---------------------------------------------------------------------------------------------------

  const message = async (id: string): Promise<TeamsOutboundView> => ok(await b.get(`/api/teams/outbound/${id}`));
  // Mai proposes something for the room (null: she may not), and its owner approves it.
  async function letsGo(): Promise<string | null> {
    let answer = "";
    await kit.attempt("Mai", async (ask) => void (answer = (await ask("teams_propose_message", { conversation: chatKey(contoso, room), text: `It is ready (${(n += 1)})` })).text));
    const id = /\(message ([0-9a-f-]{36})\)/.exec(answer)?.[1] ?? null;
    if (id === null) return null;
    const { approvalId } = await message(id);
    const { fingerprint } = ok<{ fingerprint: string }>(await b.get(`/api/governance/approvals/${approvalId}`));
    ok(await b.send("POST", `/api/governance/approvals/${approvalId}/grant`, { fingerprint }));
    return id;
  }
  async function says(): Promise<void> {
    const id = await letsGo();
    if (id !== null) await eventually(() => message(id), (m) => !["awaiting_approval", "ready", "sending"].includes(m.state), 15_000);
  }

  // ---- the switches ------------------------------------------------------------------------------------------------------------------

  const connection = async (id: string): Promise<TodayConnectionView> => {
    const v = ok<TodayConnectionsView>(await b.get("/api/today/connections"));
    return [...v.providers.map((p) => p.connection), ...v.teams.map((t) => t.connection)].find((c) => c?.id === id) ?? assert.fail("it is not connected");
  };
  const leaves = async (c: TodayConnectionView): Promise<void> => went(await b.send("POST", `/api/today/connections/${c.id}/disconnect`, undefined, ifMatch((await connection(c.id)).version)));
  const each = async (sources: readonly TodaySourceView[], what: "pause" | "resume"): Promise<void> => {
    for (const s of sources) went(await kit.move(b, s, what));
  };
  const chats = async (): Promise<TodaySourceView[]> => ok<TodaySourceView[]>(await b.get("/api/today/sources")).filter((s) => s.kind === "teams_chats" && s.connectionId === account.id);
  async function ceo(change: Partial<CeoDaySettings>): Promise<void> {
    const { saved: _saved, updatedAt: _at, version, runsOn, noneRuns: _none, connected: _connected, briefing: _briefing, ...now } = ok<CeoDaySettingsView>(await b.get("/api/executive/day/settings"));
    const receiver = runsOn === null ? null : { runtime: runsOn.runtime, connectionId: runsOn.connectionId };
    ok(await b.send("PUT", "/api/executive/day/settings", { ...now, receiver, ...change }, ifMatch(version)));
  }
  const ruleNow = async (r: TriggerRuleView): Promise<TriggerRuleView> => ok(await b.get(`/api/automation/rules/${r.id}`));
  const change = async (r: TriggerRuleView, what: Partial<Pick<TriggerRuleView, "state" | "document">>): Promise<void> => void ok(await b.send("PATCH", `/api/automation/rules/${r.id}`, what, ifMatch((await ruleNow(r)).version)));

  // What left Orbit Web: each request that changes something at a provider, and each message it wrote.
  const outside = (): string[] => [...github.writes().map((x) => `${x.method} ${x.url.pathname}`), ...[talk, room].flatMap((c) => c.messages.filter((m) => m.through !== null).map((m) => m.html))];
  // What was begun that nobody asked for: missions, and runs of the CEO's AI.
  const begun = async (): Promise<unknown> => (await h.sql("SELECT (SELECT count(*) FROM workforce.missions WHERE account_id = $1 AND origin_kind <> 'person')::int AS missions, (SELECT count(*) FROM workforce.conversation_runs WHERE account_id = $1)::int AS plans", [b.accountId]))[0];

  const goes = (s: Switch): void => {
    void test(`${s.feature}: ${s.what}`, async () => {
      const never = ids(await lines(b, s.feature));
      await s.comes();
      const newest = (await lines(b, s.feature)).filter((e) => !never.includes(e.id));
      assert.ok(newest.length > 0 && newest.every((e) => e.result === "done"), `on, it does its work: ${JSON.stringify(newest.map((e) => [e.kind, e.result, e.why]))}`);
      assert.equal((await told(b, s.feature))[0], "on");
      await s.letGo?.();

      await s.off();
      const [did, out, work, asked] = [await lines(b, s.feature), outside(), await begun(), s.asked?.()];
      await s.comes();
      assert.deepEqual(await told(b, s.feature), [s.shows ?? "off", null, s.says === undefined ? [] : [s.says]]);
      const off = await lines(b, s.feature);
      assert.deepEqual([done(off), outside(), await begun(), s.asked?.()], [done(did), out, work, asked], "off, nothing is done by itself");
      assert.deepEqual(off.filter((e) => ids(did).includes(e.id)).map((e) => e.id), ids(did), "and what it did is there to be read");
      const refused = off.filter((e) => !ids(did).includes(e.id));
      assert.ok(refused.every((e) => s.says !== undefined && e.why !== null), `what was not done for something else that stands in the way says why: ${JSON.stringify(refused)}`);

      await s.on();
      await pass(21);
      const again = await lines(b, s.feature);
      const takenUp = again.filter((e) => !ids(off).includes(e.id));
      assert.deepEqual(takenUp.map((e) => e.kind).sort(), [...(s.takesUp ?? [])].sort(), "on again, it makes up for nothing it missed");
      assert.deepEqual(outside(), out, "and nothing leaves Orbit Web for it");
      if (s.takesUp?.includes("review") !== true) assert.deepEqual(await begun(), work);
      assert.deepEqual((({ 0: state, 2: inTheWay }) => [state, inTheWay])(await told(b, s.feature)), ["on", []]);

      await s.comes();
      const later = (await lines(b, s.feature)).filter((e) => !ids(again).includes(e.id));
      assert.ok(later.some((e) => e.result === "done"), `and does its work again: ${JSON.stringify(later.map((e) => [e.kind, e.result, e.why]))}`);
    });
  };

  before(async () => {
    // (Nothing goes by the servers' own minutes here: the clock is this test's.)
    process.env.ORBIT_WEB_DISABLE_TIMERS = "1";
    kit.goTo("2038-01-05T02:00:00Z");
    h = await kit.open("Contoso", { env: { ORBIT_WEB_GITHUB_URL: `file://${git.root}` } });
    b = kit.b;
    await kit.prefer(b, { timezone: HCM, workDays: [1, 2, 3, 4, 5, 6, 7], quietHours: null });
    await kit.setUp(b, contoso);
    [talk, room] = [teams.chat("oneOnOne", [me, lan]), teams.chat("group", [me, lan], { topic: "Release 4" })];
    account = await kit.teams(b, me);
    account = await kit.teams(b, me, account.id, false, true);
    hub = await kit.connect(b, octo);
    watched = await kit.watch(b, hub, kit.repo(one), kit.repo(two));
    await kit.read(b, ...watched);
    await kit.department("Engineering");
    await kit.hire("Mai", "Engineering", { manages: true });
    await pass(1);
  });
  after(async () => {
    delete process.env.ORBIT_WEB_DISABLE_TIMERS;
    await h.close();
    kit.sandbox.disposeRepositories();
    git.gone();
  });

  describe("what is found", () => {
    const asked = (): number => github.exchanges.length;
    goes({ feature: "reading", what: "what I watch is read on a schedule", comes: given, off: () => kit.prefer(b, { discoveryOn: false }), on: () => kit.prefer(b, { discoveryOn: true }), takesUp: ["reading"], asked });
    goes({ feature: "reading", what: "each place of mine is read", comes: given, off: () => each(watched, "pause"), on: () => each(watched, "resume"), takesUp: ["reading"], asked });
    goes({
      feature: "reading",
      what: "the account it is read with is connected",
      comes: given,
      off: () => leaves(hub),
      on: async () => {
        hub = await kit.connect(b, octo);
        watched = await kit.watch(b, hub, kit.repo(one), kit.repo(two));
      },
      shows: "unset",
      takesUp: ["reading"],
      asked,
    });
    goes({ feature: "teams", what: "what is written to me is read", comes: () => writes(talk), off: async () => each(await chats(), "pause"), on: async () => each(await chats(), "resume"), takesUp: ["reading"] });
  });

  describe("the day", () => {
    goes({ feature: "reminders", what: "Orbit reminds me by itself", comes: dueSoon, off: () => kit.prefer(b, { remindersOn: false }), on: () => kit.prefer(b, { remindersOn: true }) });
    goes({ feature: "briefings", what: "each working day begins with a briefing", comes: morning, off: () => kit.prefer(b, { briefingOn: false }), on: () => kit.prefer(b, { briefingOn: true }) });
  });

  describe("the CEO's plan of the day", () => {
    before(async () => {
      kit.fake.on(executiveRun, {
        spawn: executiveAnswer((prompt) => {
          const work = /^W\d+(?=: )/m.exec(prompt)?.[0];
          return ["orbit-day-plan", { summary: "Begin with this.", items: [{ work, why: "It waits for you.", minutes: 30 }] }, "orbit-intent", { intent: "DIRECT_ANSWER" }].map((x) => (typeof x === "string" ? `\`\`\`${x}` : `${JSON.stringify(x)}\n\`\`\`\n`)).join("\n");
        }),
      });
      const chi = await kit.hire("Chi", "Engineering");
      ok(await b.send("POST", "/api/office/appointments", { role: "ceo", employeeId: chi, reason: "the first" }), 201);
      await ceo({ readsToday: true, plansDay: true });
      await given();
    });
    goes({ feature: "ceo", what: "my CEO plans my day", comes: morning, off: () => ceo({ plansDay: false }), on: () => ceo({ plansDay: true }) });
    goes({ feature: "ceo", what: "what waits for me is given to my CEO", comes: morning, off: () => ceo({ readsToday: false, plansDay: false }), on: () => ceo({ readsToday: true, plansDay: true }) });
    goes({ feature: "ceo", what: "the briefing is made that a plan is made from", comes: morning, off: () => kit.prefer(b, { briefingOn: false }), on: () => kit.prefer(b, { briefingOn: true }), shows: "on", says: "briefing_off" });
  });

  describe("what a conversation starts, and what an employee says in it", () => {
    let source: EventSourceView;
    let rule: TriggerRuleView;
    const lets = (): Promise<unknown> => kit.give(employee("Mai"), account, [chatKey(contoso, room)], { propose: true });
    const comes = (): Promise<void> => writes(room);
    before(async () => {
      await lets();
      source = await kit.listen("The room", account, chatKey(contoso, room));
      rule = ok<TriggerRuleView>(await kit.rule(kit.ruleDocument(source, await kit.work(source, employee("Mai"), { department: "Engineering" }))), 201);
    });
    goes({ feature: "rules", what: "the rule is enabled", comes, off: () => change(rule, { state: "disabled" }), on: () => change(rule, { state: "enabled" }) });
    goes({ feature: "rules", what: "what its events come from is listened to", comes, off: () => kit.turn(source.id, "paused"), on: () => kit.turn(source.id, "active"), shows: "on", says: "rule_source" });
    goes({ feature: "rules", what: "whoever does its work may read that conversation", comes, off: () => kit.takeBack(employee("Mai"), account), on: lets, shows: "on", says: "rule_reading" });
    goes({
      feature: "rules",
      what: "it is granted that it starts missions",
      comes,
      off: async () => ok(await b.send("POST", `/api/automation/grants/${(await ruleNow(rule)).document.grantId}/revoke`, { reason: "enough" })),
      on: async () => change(rule, { document: kit.ruleDocument(source, await kit.work(source, employee("Mai"), { department: "Engineering" })) }),
      shows: "on",
      says: "rule_grant",
    });

    let waits: string;
    goes({
      feature: "sending",
      what: "my Teams account may send",
      comes: says,
      // Approved, and Microsoft asks to be left alone for twenty minutes before it takes it.
      letGo: async () => {
        teams.fault(SAYS, { status: 429, headers: { "retry-after": "1200" }, body: { error: { code: "TooManyRequests", message: "Slow down." } } });
        waits = (await letsGo()) as string;
        await eventually(() => message(waits), (m) => m.reason === "Not sent yet: Microsoft asks Orbit Web to wait. Orbit Web tries again.");
      },
      off: async () => {
        went(await b.send("POST", `/api/today/connections/${account.id}/stop-sending`, {}, ifMatch((await connection(account.id)).version)));
        const m = await message(waits);
        assert.deepEqual([m.state, m.reason], ["cancelled", "Its Teams account was to send nothing any more before it was sent."]);
      },
      on: async () => {
        kit.later(21);
        account = await kit.teams(b, me, account.id, false, true);
      },
    });
  });

  describe("the drafts of reviews", () => {
    let rule: TriggerRuleView;
    before(async () => {
      const finding = { severity: "major", area: "data", file: "src/price.ts", side: "new", line: 2, title: "Half a cent is rounded up", evidence: "Line 2 rounds with Math.round.", effect: "Totals are one cent higher.", fix: "Round half to even.", test: "tax(5) is 0." };
      kit.scripts.set("Prepare the draft of a review", async (t) => void (await t.call("write_file", { path: "/output/review.json", content: JSON.stringify({ summary: "Taxes are whole cents now.", findings: [finding], read: ["src/price.ts"], unverified: ["What stored totals become"] }) })));
      const { id: repositoryId } = ok<RepositoryCatalogEntry>(await b.send("POST", "/api/company/repositories", { source: "github", id: "acme/tools" }), 201);
      watched = [...watched, ...(await kit.watch(b, hub, kit.repo(tools)))];
      const review = { repositoryIds: [repositoryId], waitHours: 4, baseBranches: [], drafts: false, forks: false, commands: false, run: { cpuMillis: 500, memoryMiB: 1024, timeoutMinutes: 30 } };
      rule = ok(await b.send("POST", "/api/pull-reviews/rules", { name: "Reviews that wait", departmentId: kit.dept.Engineering, employeeId: null, review, limits: { missionsPerHour: null, missionsPerDay: null, openMissions: 3 } }), 201);
      await change(rule, { state: "enabled" });
    });
    // (Whoever still waits for a review when it is enabled again is waiting now: their draft is prepared, once.)
    goes({ feature: "reviews", what: "a review that waits has its draft prepared", comes: proposed, off: () => change(rule, { state: "disabled" }), on: () => change(rule, { state: "enabled" }), takesUp: ["event", "review"] });
  });

  describe("everything that stands on a Teams account", () => {
    const comes = (): Promise<void> => writes(talk);
    goes({
      feature: "teams",
      what: "my Teams account is connected",
      comes,
      off: () => leaves(account),
      on: async () => {
        account = await kit.teams(b, me);
      },
      shows: "unset",
      takesUp: ["reading"],
    });
    goes({
      feature: "teams",
      what: "this installation has its Microsoft app",
      comes,
      // (The answer is that the app is gone; each account that stood on it ends after that, in a transaction of its own.)
      off: async () => {
        went(await b.send("DELETE", "/api/microsoft/app", undefined, ifMatch((await kit.app(b)).version)));
        await eventually(async () => ok<TodayConnectionsView>(await b.get("/api/today/connections")).teams.length, (n) => n === 0);
      },
      on: async () => {
        await kit.setUp(b, contoso);
        account = await kit.teams(b, me);
      },
      shows: "unset",
      takesUp: ["reading"],
    });
  });
});

describe("the Software Factory's pull requests, switched off and on again", () => {
  const office = new FactoryOffice();
  const file = (name: string): Record<string, string> => ({ [`${name}.mjs`]: `export const ${name} = true;\n` });
  before(() => office.open((kit) => new OnGitHub(kit)));
  afterEach(() => office.calms());
  after(() => office.shut());

  test("deliveries: the Factory goes on -- suspended meanwhile, what it was let do before waits for its owner's word", async () => {
    const { b, place } = office;
    const project = await office.binding({ automaticPullRequests: true });
    const first = await office.engineer({ project });
    await first.verified("feat/first", file("first"));
    assert.match((await first.propose()).text, /^The pull request is open: https:/);
    const did = ids(await lines(b, "deliveries"));
    assert.equal(did.length, 2, "its branch and its pull request");

    // The next is let go at once, as the project says, and the Factory is suspended before anything of it is sent.
    const second = await office.engineer({ project });
    await second.verified("feat/second", file("second"));
    office.stopsAt("after_consume_before_dispatch", "branch", () => office.suspend());
    const going = second.propose();
    await office.pullWhen(second.orderId, (p) => /suspended/.test(p.reason ?? ""));
    const out = place.writes();
    const nothingNew = async (): Promise<void> => {
      office.later(30);
      await office.turn();
      assert.deepEqual([ids(await lines(b, "deliveries")), place.writes(), place.out("feat/second")], [did, out, { pushes: 0, tip: null, pulls: [] }]);
    };
    assert.deepEqual(await told(b, "deliveries"), ["off", null, []]);
    await nothingNew();

    await office.resume();
    const mine = await office.pullWhen(second.orderId, (p) => p.status === "needs_you");
    await nothingNew();
    const { troubles } = ok<ActivityView>(await b.get("/api/activity"));
    const { missionId } = await office.order(second.orderId);
    assert.deepEqual(troubles.filter((t) => t.features.includes("deliveries")).map((t) => [t.code, t.remedy, t.names, t.place]), [["step_unknown", "settle", ["acme/tools"], { page: "mission", id: missionId }]]);
    assert.match(troubles.find((t) => t.code === "step_unknown")?.why ?? "", /^The Software Factory was suspended after this was let go/);
    ok(await office.decide(mine.intentId, "again"));
    await office.pullWhen(second.orderId, (p) => p.status === "opened");
    await going.catch(() => undefined);
    assert.deepEqual([(await lines(b, "deliveries")).length, (await told(b, "deliveries"))[2]], [did.length + 2, []]);
  });

  test("deliveries: there is a Software Factory -- turned off it keeps what it did, and an engineer is set up anew", async () => {
    const { b, place } = office;
    const orders = async (): Promise<FactoryOrderView[]> => ok(await b.get("/api/factory/orders"));
    for (const o of await orders()) if (o.missionState === "open" && !["CANCELLING", "CANCELLED"].includes(o.assignmentState)) await office.callsOff(o.id);
    const [did, out] = [ids(await lines(b, "deliveries")), place.writes()];
    assert.ok(did.length > 0);
    await eventually(() => b.send("POST", "/api/factory/disable", { reason: "Not this quarter." }), (r) => r.status === 200, 20_000);
    const still = async (state: ActivityFeatureState): Promise<void> => {
      office.later(30);
      await office.turn();
      assert.deepEqual([(await told(b, "deliveries"))[0], ids(await lines(b, "deliveries")), place.writes()], [state, did, out]);
    };
    await still("off");
    ok(await b.send("POST", "/api/factory/provision"));
    await still("unset");
    const runtime = ok<{ connections: RuntimeConnection[] }>(await b.get("/api/connections")).connections.find((c) => c.runtime === "claude");
    const model = runtime?.catalog.models[0];
    ok(await b.send("POST", "/api/factory/engineer", { name: "Gia", connectionId: runtime?.id, runtime: "claude", model: model?.id, effort: model?.efforts[0] ?? null, webSearch: false, resourceStrategy: "MAX_AUTHORIZED", consentGranted: true, skipProbation: true }), 201);
    await eventually(() => office.readiness(), (r) => r.status === "READY", 30_000);
    await still("on");
  });
});
