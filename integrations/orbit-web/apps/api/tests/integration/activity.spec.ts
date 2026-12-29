// WHAT ORBIT WEB DOES BY ITSELF, TOLD TO ITS OWNER (0.9.0, ADR 0067), through HTTP on real PostgreSQL, with a GitHub and a
// Microsoft that can lose an answer, ask to be left alone or take a right away (testing/fake-*.ts):
//   - of each thing that goes on by itself: whether it is on, when it last did its work, when it does so next, how late it is;
//   - what stands in the way is told once, with everything it stops, what puts it right and where -- and is gone once it is;
//   - what Orbit Web gave up on is told while something waits for it, and is asked for again from here;
//   - what ran is a line each, newest first, with how often it was tried and what everything recorded with it is found by;
//   - looking changes nothing, tells nobody else's, and shows of Orbit Today what the policy lets be read.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  ACTIVITY_FEATURES,
  type ActivityEntryView,
  type ActivityFeature,
  type ActivityFeatureView,
  type ActivityLogPage,
  type ActivityTroubleView,
  type ActivityView,
  type AuditPage,
  type AutomationGrantView,
  type CeoDaySettingsView,
  type DeadLetters,
  type EmployeeDetail,
  type MissionTemplateView,
  type TeamsOutboundView,
  type TodayConnectionView,
  type TodaySourceView,
  type TriggerRuleView,
} from "@orbit-web/contracts";
import { GIVEN_UP } from "../../src/contexts/activity/domain/standing.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { TodaySyncRunner } from "../../src/contexts/today/application/sync-runner.js";
import type { TeamsChatRoom } from "../../src/testing/fake-teams.js";
import { FactoryOffice, OnGitHub } from "../../src/testing/factory-office.js";
import { eventually, type Browser, type Harness } from "../../src/testing/harness.js";
import { chatKey, employee, TeamsOffice } from "../../src/testing/teams-office.js";
import { codeOf, ifMatch, ok, PUBLIC_HTTPS_ORIGIN } from "../../src/testing/today-kit.js";

const CONNECTIONS = { page: "connections", id: null };
// A word that is in every message, and the name of the chat they are in: nothing here may say either.
const SAID = "heron-four";
const ROOM = "Release 4 behind the scenes";

const standing = async (b: Browser): Promise<ActivityView> => ok(await b.get("/api/activity"));
const log = async (b: Browser, query = ""): Promise<ActivityLogPage> => ok(await b.get(`/api/activity/log${query}`));
const of = (v: ActivityView, feature: ActivityFeature): ActivityFeatureView => v.features.find((f) => f.feature === feature) ?? assert.fail(`${feature} is not told of`);
const states = (v: ActivityView): Record<string, string> => Object.fromEntries(v.features.map((f) => [f.feature, f.state]));
const told = (t: ActivityTroubleView | undefined): unknown[] => [t?.features, t?.names, t?.remedy, t?.place];
const first = (p: ActivityLogPage): ActivityEntryView => p.entries[0] ?? assert.fail("nothing ran");
// What was recorded under one name, the first first.
const together = async (b: Browser, correlationId: string | null): Promise<string[]> => ok<AuditPage>(await b.get(`/api/governance/audit?correlation=${correlationId}`)).events.reverse().map((e) => String((e.data as { command?: string }).command ?? e.eventType));

describe("what goes on by itself is told to its owner", () => {
  const kit = new TeamsOffice(PUBLIC_HTTPS_ORIGIN);
  const { microsoft: teams, github } = kit;
  const contoso = teams.directory("Contoso");
  const me = teams.person(contoso, "ann@contoso.example", "Ann Owner");
  const lan = teams.person(contoso, "lan@contoso.example", "Lan Nguyễn");
  const octo = github.person("octo-ann", { name: "Ann" });
  const [one, two] = [github.repository("acme/one", { readers: [octo] }), github.repository("acme/two", { readers: [octo] })];
  let h: Harness;
  let b: Browser;
  let account: TodayConnectionView;
  let hub: TodayConnectionView;
  let sources: [TodaySourceView, TodaySourceView];
  let room: TeamsChatRoom;

  const trouble = async (key: RegExp): Promise<ActivityTroubleView | undefined> => (await standing(b)).troubles.find((t) => key.test(t.key));
  // What is due is read, and that is over.
  async function round(): Promise<void> {
    for (let i = 0; i < 2; i += 1) await h.app.get(TodaySyncRunner).tick();
    await h.app.get(JobQueue).drained(30_000);
  }
  // Microsoft makes its calls, and the minute passes that a turn is waited for.
  async function heard(): Promise<void> {
    await teams.deliver();
    kit.later(1.1);
    await kit.minute();
  }

  before(async () => {
    // (Nothing goes by the servers' own minutes here: the clock is this test's.)
    process.env.ORBIT_WEB_DISABLE_TIMERS = "1";
    kit.goTo("2038-01-05T02:00:00Z");
    h = await kit.open("Contoso");
    b = kit.b;
    await kit.setUp(b, contoso);
    room = teams.chat("group", [me, lan], { topic: ROOM });
    account = await kit.teams(b, me);
    account = await kit.teams(b, me, account.id, false, true);
    hub = await kit.connect(b, octo);
    sources = (await kit.watch(b, hub, kit.repo(one), kit.repo(two))) as [TodaySourceView, TodaySourceView];
    await kit.read(b, ...sources);
    await kit.department("Engineering");
    await kit.hire("Mai", "Engineering", { manages: true });
  });
  after(async () => {
    delete process.env.ORBIT_WEB_DISABLE_TIMERS;
    await h.close();
    kit.sandbox.disposeRepositories();
  });

  test("of an account with nothing set up nothing goes on, nothing is in the way, and looking leaves no trace", async () => {
    const stranger = await h.as("activity-stranger", { connect: false });
    const traces = async (): Promise<unknown> => (await h.sql("SELECT (SELECT count(*) FROM governance.audit_events WHERE account_id = $1)::int AS records, (SELECT count(*) FROM workforce.events WHERE account_id = $1)::int AS events, (SELECT count(*) FROM workforce.jobs WHERE account_id = $1)::int AS jobs, (SELECT count(*) FROM workforce.budgets WHERE account_id = $1)::int AS budgets", [stranger.accountId]))[0];
    const before = await traces();
    const v = await standing(stranger);
    assert.deepEqual(states(v), Object.fromEntries(ACTIVITY_FEATURES.map((f) => [f, "unset"])));
    assert.deepEqual([v.withheld, v.troubles, v.allowances, v.queue], [[], [], [], { waiting: 0, running: 0, retrying: 0, later: 0, oldestAt: null, ai: { running: 0, waiting: 0, oldestAt: null, atOnce: null } }]);
    assert.deepEqual((({ entries, nextCursor, withheld }) => [entries, nextCursor, withheld])(await log(stranger)), [[], null, []], "and nothing of anybody else's");
    assert.deepEqual(await traces(), before);
    assert.equal((await h.anonymous.get("/api/activity")).status, 401);
    assert.equal((await h.anonymous.get("/api/activity/log")).status, 401);
  });

  test("a reading: when it was, when the next one is, and everything that was recorded with it", async () => {
    const run = await kit.read(b, ...sources);
    const read = of(await standing(b), "reading");
    assert.deepEqual([read.state, read.watched, read.atWork, read.lateMinutes], ["on", 2, false, 0]);
    assert.ok((read.lastAt as string) <= (run.finishedAt as string) && Date.parse(read.nextAt as string) > kit.now().getTime());
    const e = first(await log(b, "?feature=reading"));
    assert.deepEqual([e.id, e.kind, e.provider, e.name, e.detail, e.result, e.place], [run.id, "reading", "github", "octo-ann", "manual", "done", CONNECTIONS]);
    assert.deepEqual([e.askedAt, e.beganAt, e.endedAt, e.requests?.again], [run.requestedAt, run.startedAt, run.finishedAt, 0]);
    assert.ok((e.requests?.made as number) >= 2);
    assert.deepEqual([e.parts, e.why], [{ done: 2, all: 2 }, null]);
    assert.equal((await together(b, e.correlationId)).at(-1), "today.sync.ask", "the request that asked for it");
    assert.equal((await b.get("/api/governance/audit?correlation=not%20one")).status, 400);

    // Due, and nobody took it up; then somebody did.
    kit.later(60);
    const late = of(await standing(b), "reading");
    assert.ok(late.lateMinutes >= 20 && late.lateMinutes <= 60, `${late.lateMinutes} minutes`);
    await round();
    assert.equal(of(await standing(b), "reading").lateMinutes, 0);
    assert.deepEqual([first(await log(b, "?feature=reading")).detail, (await log(b, "?feature=reading&result=failed")).entries], ["schedule", []]);
  });

  test("a right that was taken away is told until it is put right, and what still can be read goes on", async () => {
    two.readers.delete(octo.id);
    await kit.read(b, ...sources);
    const lost = await trouble(/^source:/);
    assert.deepEqual(told(lost), [["reading"], ["acme/two"], "access", CONNECTIONS]);
    assert.deepEqual([lost?.nextAt, lost?.again, of(await standing(b), "reading").nextAt !== null], [null, null, true]);
    const partly = first(await log(b, "?feature=reading"));
    assert.deepEqual([partly.result, partly.parts, partly.why], ["partly", { done: 1, all: 2 }, lost?.why], "and why, in the words of the one that could not be read");
    two.readers.add(octo.id);
    ok(await kit.move(b, sources[1], "retry"), 202);
    await round();
    assert.equal(await trouble(/^source:/), undefined);
  });

  test("a provider that asks to be left alone is told once for everything that waits for it", async () => {
    github.fault(/^GET api\.github\.com\/repos\//, { status: 429, headers: { "retry-after": "1200" }, body: { message: "Slow down." } }, 20);
    await kit.read(b, ...sources);
    github.clearFaults();
    const v = await standing(b);
    const waits = v.troubles.filter((t) => t.features.includes("reading"));
    assert.deepEqual(waits.map((t) => [t.key, ...told(t)]), [[`wait:${hub.id}`, ["reading"], ["octo-ann"], "wait", CONNECTIONS]]);
    const until = Date.parse(waits[0]?.nextAt as string) - kit.now().getTime();
    assert.ok(until > 15 * 60_000 && until <= 21 * 60_000, `${until} ms`);
    assert.ok((of(v, "reading").nextAt as string) >= (waits[0]?.nextAt as string), "nothing of it goes out before then");
    kit.later(90);
    await round();
    assert.deepEqual((await standing(b)).troubles.filter((t) => t.features.includes("reading")), []);
  });

  test("a day nobody chose anything for is not on; a plan is told of with what it may use, and so is that nobody is there to write it", async () => {
    assert.deepEqual([of(await standing(b), "briefings").state, of(await standing(b), "ceo").state], ["unset", "unset"]);
    await kit.prefer(b, { timezone: "Asia/Ho_Chi_Minh" });
    const chi = await kit.hire("Chi", "Engineering");
    ok(await b.send("POST", "/api/office/appointments", { role: "ceo", employeeId: chi, reason: "the first" }), 201);
    const { saved: _saved, updatedAt: _at, version, runsOn, noneRuns: _none, connected: _connected, briefing: _briefing, ...suggested } = ok<CeoDaySettingsView>(await b.get("/api/executive/day/settings"));
    const receiver = { runtime: runsOn?.runtime, connectionId: runsOn?.connectionId };
    ok(await b.send("PUT", "/api/executive/day/settings", { ...suggested, readsToday: true, plansDay: true, receiver }, ifMatch(version)));
    const place = { page: "ceo_settings", id: null };
    const ofCeo = async (): Promise<ActivityTroubleView[]> => (await standing(b)).troubles.filter((t) => t.features.includes("ceo"));
    const v = await standing(b);
    assert.deepEqual([of(v, "briefings").state, of(v, "reminders").state, of(v, "ceo").state, of(v, "ceo").place], ["on", "on", "on", place]);
    assert.ok(of(v, "briefings").nextAt !== null);
    assert.deepEqual([v.allowances.map((a) => [a.grant, a.limits, a.place]), await ofCeo()], [[[null, [{ of: "ceo_day", used: 0, allowed: suggested.runsADay }], place]], []]);
    const { version: at } = ok<EmployeeDetail>(await b.get(`/api/employees/${chi}`));
    ok(await b.send("POST", `/api/employees/${chi}/employment`, { command: "suspend", reason: "away" }, ifMatch(at)));
    assert.deepEqual((await ofCeo()).map((t) => [t.code, ...told(t)]), [["ceo_unavailable", ["ceo"], [], "change", place]]);
  });

  test("a rule: what it started and by what name, what is left of what it may, and what keeps it from starting more", async () => {
    await kit.give(employee("Mai"), account, [chatKey(contoso, room)], { propose: true });
    const source = await kit.listen("The room", account, chatKey(contoso, room));
    const made = await kit.work(source, employee("Mai"), { department: "Engineering" });
    const limited = ok<AutomationGrantView>(await b.send("PATCH", `/api/automation/grants/${made.grant.id}`, { scope: { ...made.grant.scope, limits: { missionsPerHour: 1, missionsPerDay: null, openMissions: null } } }, ifMatch(made.grant.version)));
    const rule = ok<TriggerRuleView>(await kit.rule(kit.ruleDocument(source, made)), 201);
    const allowance = async (): Promise<unknown> => (await standing(b)).allowances.find((a) => a.grant === limited.name);
    const place = { page: "grant", id: limited.id };
    const limits = (used: number): object[] => [{ of: "per_hour", used, allowed: 1 }, { of: "per_day", used, allowed: null }, { of: "open", used, allowed: null }];
    assert.deepEqual([states(await standing(b)).rules, of(await standing(b), "rules").watched, await allowance()], ["on", 1, { grant: limited.name, limits: limits(0), place }]);

    teams.say(room, lan, `${SAID}: can somebody look?`);
    await heard();
    const event = await eventually(async () => (await kit.events(source.id))[0], (e) => e !== undefined);
    const [started] = await kit.executions(event?.id as string);
    assert.equal(started?.state, "started", JSON.stringify(started?.reason));
    const e = first(await log(b, "?feature=rules"));
    assert.deepEqual([e.id, e.kind, e.name, e.result, e.place, e.correlationId], [started?.id, "event", rule.name, "done", { page: "execution", id: started?.id }, `event:${event?.id}`]);
    assert.ok((await together(b, e.correlationId)).includes("mission.create"), "the mission it started was recorded with it");
    assert.deepEqual([await allowance(), of(await standing(b), "rules").lastAt !== null], [{ grant: limited.name, limits: limits(1), place }, true]);
    // The hour's one mission was started: that passes by itself.
    const full = await trouble(/^limit:/);
    assert.deepEqual([full?.why, ...told(full)], ["Nothing starts now: the grant's 1 mission an hour has started.", ["rules"], [rule.name], "wait", place]);

    await kit.accept(started?.missionId as string);
    ok(await b.send("POST", `/api/automation/grants/${limited.id}/revoke`, { reason: "enough" }));
    const revoked = await trouble(/^grant:/);
    assert.deepEqual([revoked?.why, ...told(revoked)], ["Nothing starts now: the automation grant is revoked.", ["rules"], [rule.name], "change", place]);
    assert.equal(await allowance(), undefined, "nothing may be started by it any more");
    ok(await b.send("PATCH", `/api/automation/rules/${rule.id}`, { state: "disabled" }, ifMatch(rule.version)));
    assert.deepEqual([await trouble(/^grant:/), states(await standing(b)).rules], [undefined, "off"]);
    assert.equal(first(await log(b, "?feature=rules")).id, started?.id, "what it did is still told");
  });

  test("what was given up is told while something waits for it, and is asked for again from here", async () => {
    const source = await kit.listen("The room again", account, chatKey(contoso, room));
    const made: { template: MissionTemplateView; grant: AutomationGrantView } = await kit.work(source, employee("Mai"), { department: "Engineering" });
    const rule = ok<TriggerRuleView>(await kit.rule(kit.ruleDocument(source, made)), 201);
    // The work an event started was refused eight times by a disk that was full.
    teams.say(room, lan, `${SAID}: and now?`);
    await heard();
    const event = await eventually(async () => (await kit.events(source.id))[0], (e) => e !== undefined);
    const [started] = await kit.executions(event?.id as string);
    await kit.accept(started?.missionId as string);
    const gaveUp = (kind: string, key: string): Promise<unknown> =>
      h.sql("INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, last_error, created_at, updated_at, finished_at) SELECT gen_random_uuid(), $1, $2, $3, 'dead', $4::jsonb, now(), 8, 8, 'the disk was full', now(), now(), now()", [b.accountId, kind, `test:${key}`, JSON.stringify({ [kind === "trigger.dispatch" ? "executionId" : "eventId"]: key })]);
    await gaveUp("trigger.dispatch", started?.id as string);
    assert.equal(await trouble(/^given_up:/), undefined, "it was started all the same: nothing waits for that work");
    await h.sql("UPDATE automation.trigger_executions SET state = 'pending', decided_at = NULL, mission_id = NULL, decision_id = NULL WHERE id = $1", [started?.id as string]);
    const dead = await trouble(/^given_up:/);
    assert.deepEqual([dead?.work, dead?.why, dead?.tries, ...told(dead)], ["start_rule", "the disk was full", 8, ["rules"], [rule.name], "again", null]);
    // However many were given up since that nothing waits for, this one is still told.
    await h.sql(
      `INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, last_error, created_at, updated_at, finished_at)
       SELECT gen_random_uuid(), $1, 'trigger.dispatch', 'test:over-' || n, 'dead', jsonb_build_object('executionId', CASE WHEN n = 1 THEN 'no-id' ELSE gen_random_uuid()::text END), now(), 8, 8, 'the disk was full', now(), now() + interval '1 second', now() FROM generate_series(1, 120) n`,
      [b.accountId],
    );
    assert.equal((await trouble(/^given_up:/))?.key, dead?.key);
    await h.sql("DELETE FROM workforce.jobs WHERE account_id = $1 AND dedup_key LIKE 'test:over-%'", [b.accountId]);
    const letters = ok<DeadLetters>(await b.get("/api/office/dead-letters"));
    assert.ok(letters.jobs.some((j) => dead?.again?.kind === "job" && j.id === dead.again.jobId));
    const stranger = await h.as("activity-meddler", { connect: false });
    assert.equal((await stranger.send("POST", "/api/office/dead-letters/requeue", dead?.again)).status, 404);
    ok(await b.send("POST", "/api/office/dead-letters/requeue", dead?.again));
    await h.app.get(JobQueue).drained(30_000);
    assert.equal(await trouble(/^given_up:/), undefined);
    const [again] = await kit.executions(event?.id as string);
    assert.deepEqual([again?.state, again?.missionId], ["started", started?.missionId], "the mission it had made is found, and no second one is made");
    ok(await b.send("PATCH", `/api/automation/rules/${rule.id}`, { state: "disabled" }, ifMatch(rule.version)));
    await kit.turn(source.id, "paused");
  });

  test("a message nobody knows the fate of is looked for, and then it is its owner's to settle", async () => {
    let answer = "";
    await kit.attempt("Mai", async (ask) => void (answer = (await ask("teams_propose_message", { conversation: chatKey(contoso, room), text: `${SAID}: it is ready` })).text));
    const id = /\(message ([0-9a-f-]{36})\)/.exec(answer)?.[1] as string;
    const message = async (): Promise<TeamsOutboundView> => ok(await b.get(`/api/teams/outbound/${id}`));
    const { approvalId } = await message();
    const waiting = first(await log(b, "?feature=sending"));
    assert.deepEqual([waiting.id, waiting.kind, waiting.name, waiting.result, waiting.tries], [id, "message", me.username, "waiting", 0]);
    teams.fault(/^POST graph\.microsoft\.com\/v1\.0\/chats\/[^/]+\/messages$/, { status: 504, body: { error: { code: "GatewayTimeout", message: "The gateway timed out." } } });
    const { fingerprint } = ok<{ fingerprint: string }>(await b.get(`/api/governance/approvals/${approvalId}`));
    ok(await b.send("POST", `/api/governance/approvals/${approvalId}/grant`, { fingerprint }));
    await eventually(message, (m) => m.state === "unknown", 15_000);
    const looked = await trouble(/^unknown:message/);
    assert.deepEqual([looked?.code, ...told(looked)], ["message_unknown", ["sending"], [looked?.names[0]], "wait", CONNECTIONS]);
    assert.ok(looked?.nextAt !== null, "and it says when");
    for (const minutes of [1.1, 4.1]) {
      kit.later(minutes);
      await kit.minute();
    }
    const theirs = await trouble(/^unknown:message/);
    assert.deepEqual([theirs?.nextAt, ...told(theirs)], [null, ["sending"], looked?.names, "settle", CONNECTIONS]);
    const e = first(await log(b, "?result=unknown"));
    assert.deepEqual([e.id, e.kind, e.tries, e.place], [id, "message", 1, CONNECTIONS]);
    assert.ok((await together(b, e.correlationId)).length > 0, "what was recorded when it was let go");
    ok(await b.send("POST", `/api/teams/outbound/${id}/reconcile`, { outcome: "not_sent" }, ifMatch((await message()).version)));
    assert.equal(await trouble(/^unknown:/), undefined);
    assert.equal(first(await log(b, "?feature=sending")).result, "failed");
    const all = JSON.stringify([await standing(b), await log(b, "?limit=100")]);
    for (const word of [SAID, ROOM, "it is ready"]) assert.ok(!all.includes(word), `${word} is nobody's to read here`);
  });

  test("an account that signed out is one trouble of everything it is needed for", async () => {
    const source = await kit.listen("The room, a third time", account, chatKey(contoso, room));
    const made = await kit.work(source, employee("Mai"), { department: "Engineering" });
    const rule = ok<TriggerRuleView>(await kit.rule(kit.ruleDocument(source, made)), 201);
    teams.revoke(me);
    const refused = await b.send("POST", `/api/today/connections/${account.id}/check`);
    assert.deepEqual([refused.status, codeOf(refused)], [409, "connection_reauth_required"]);
    const out = (await standing(b)).troubles.filter((t) => t.key.includes(account.id));
    assert.deepEqual(out.map((t) => [t.key, t.why, ...told(t)]), [[`connection:${account.id}`, "Microsoft no longer accepts this sign-in.", ["teams", "rules", "sending"], [me.username], "sign_in", CONNECTIONS]]);
    await kit.teams(b, me, account.id, false, true);
    assert.equal(await trouble(new RegExp(`^connection:${account.id}`)), undefined);
    ok(await b.send("PATCH", `/api/automation/rules/${rule.id}`, { state: "disabled" }, ifMatch(rule.version)));
    await kit.turn(source.id, "paused");
  });

  test("the log is one list, page after page, and a word it does not know is refused by its name", async () => {
    const all = (await log(b, "?limit=100")).entries;
    assert.ok(all.length > 10 && new Set(all.map((e) => e.kind)).size >= 4, all.map((e) => e.kind).join(" "));
    const pages: ActivityEntryView[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: ActivityLogPage = await log(b, `?limit=3${cursor === "" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      pages.push(...page.entries);
      cursor = page.nextCursor;
    }
    assert.deepEqual(pages, all);
    // A line leads to what was recorded with it, and only where anything was.
    const names = new Set(all.map((e) => e.correlationId));
    assert.ok(names.delete(null) && names.size > 5, `${names.size} of ${all.length}`);
    for (const name of names) assert.ok((await together(b, name)).length > 0, `${name}`);
    for (const f of new Set(all.map((e) => e.feature))) assert.deepEqual((await log(b, `?limit=100&feature=${f}`)).entries, all.filter((e) => e.feature === f), f);
    for (const r of new Set(all.map((e) => e.result))) assert.deepEqual((await log(b, `?limit=100&result=${r}`)).entries, all.filter((e) => e.result === r), r);
    for (const [q, name] of [["feature=naps", "feature"], ["result=perhaps", "result"], ["limit=0", "limit"], ["cursor=x", "cursor"]] as const) {
      const r = await b.get(`/api/activity/log?${q}`);
      assert.deepEqual([r.status, codeOf(r)], [400, "invalid_request"], q);
      assert.match((r.body as { error: { message: string } }).error.message, new RegExp(name));
    }
  });

  test("what the policy lets nobody read of Orbit Today is named as withheld, and nothing more is said of it", async () => {
    const records = async (): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM governance.audit_events WHERE account_id = $1", [b.accountId]))[0]?.n);
    const undo = await kit.policy(b, "today.read", "deny");
    const before = await records();
    const v = await standing(b);
    const withheld = ["reading", "teams", "briefings", "reminders", "ceo", "reviews"];
    assert.deepEqual([v.withheld, v.features.map((f) => f.feature)], [withheld, ["rules", "deliveries", "sending"]]);
    assert.ok(v.troubles.every((t) => !t.features.some((f) => withheld.includes(f))) && v.allowances.every((a) => a.grant !== null));
    const l = await log(b, "?limit=100");
    assert.deepEqual([l.withheld, l.entries.filter((e) => withheld.includes(e.feature)), l.entries.length > 0], [withheld, [], true]);
    assert.deepEqual((await log(b, "?feature=reading")).entries, []);
    assert.equal(await records(), before, "a page that asks again and again is no refusal each time");
    await undo();
    assert.deepEqual((await standing(b)).withheld, []);
  });

  test("a feature that is switched off says so, keeps what it did, and has nothing due", async () => {
    await kit.prefer(b, { discoveryOn: false, briefingOn: false, remindersOn: false });
    const v = await standing(b);
    assert.deepEqual([states(v).reading, states(v).teams, states(v).briefings, states(v).reminders], ["off", "off", "off", "off"]);
    assert.deepEqual([of(v, "reading").nextAt, of(v, "reading").lastAt !== null, of(v, "briefings").nextAt], [null, true, null]);
    await kit.prefer(b, { discoveryOn: true, briefingOn: true, remindersOn: true });
    assert.equal(of(await standing(b), "reading").state, "on");
  });

  test("of every kind of work there is, it is known whether it stands still once it was given up", async () => {
    assert.deepEqual([...h.app.get(JobQueue).kinds()].sort(), Object.keys(GIVEN_UP).sort());
  });

  test("what waits for its turn is counted, and since when", async () => {
    const quiet = (await standing(b)).queue;
    assert.deepEqual([quiet.waiting, quiet.running, quiet.oldestAt], [0, 0, null], JSON.stringify(quiet));
    assert.ok((quiet.ai.atOnce as number) >= 1 && quiet.ai.waiting === 0);
    await h.sql("INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, created_at, updated_at) SELECT gen_random_uuid(), $1, 'nobody.takes.this', 'test:' || n, 'ready', '{}'::jsonb, now() + (n || ' minutes')::interval, 0, 8, now(), now() FROM unnest(ARRAY[-9, -3, 60]) AS n", [b.accountId]);
    const v = (await standing(b)).queue;
    assert.deepEqual([v.waiting - quiet.waiting, v.later - quiet.later], [2, 1]);
    const waits = Date.now() - Date.parse(v.oldestAt as string);
    assert.ok(waits >= 9 * 60_000 && waits < 10 * 60_000, `${waits} ms`);
    await h.sql("DELETE FROM workforce.jobs WHERE kind = 'nobody.takes.this'");
  });
});

describe("what the Software Factory does by itself is told to its owner", () => {
  const office = new FactoryOffice();
  before(() => office.open((kit) => new OnGitHub(kit)));
  after(() => office.shut());

  test("a pull request: each step there, what it is followed for, and whose it is when it cannot be read", async () => {
    const { b, place } = office;
    assert.deepEqual([of(await standing(b), "deliveries").state, (await log(b, "?feature=deliveries")).entries], ["on", []]);
    const project = await office.binding({ automaticPullRequests: true, requiredWorkflows: [office.requires(place.check("CI"))] });
    const fae = await office.engineer({ project });
    await fae.verified("feat/told", { "told.mjs": "export const told = true;\n" });
    assert.match((await fae.propose()).text, /^The pull request is open: https:/);
    const { entries } = await log(b, "?feature=deliveries");
    assert.deepEqual(entries.map((e) => [e.kind, e.provider, e.name, e.detail, e.result, e.tries]).reverse(), [["step", "github", "acme/tools", "branch", "done", 1], ["step", "github", "acme/tools", "pull_request", "done", 1]], "each step's own tries");
    const { missionId } = await office.order(fae.orderId);
    assert.deepEqual([entries[0]?.place, entries.every((e) => e.beganAt !== null && e.endedAt !== null)], [{ page: "mission", id: missionId }, true]);
    assert.ok((await together(b, first({ entries, nextCursor: null, withheld: [], asOf: "" }).correlationId)).includes("policy.decision"));

    const meets = async (status: number): Promise<ActivityTroubleView[]> => {
      place.fault(/./, { status }, 50);
      office.later(20);
      await office.turn();
      place.answers();
      return (await standing(b)).troubles.filter((t) => t.features.includes("deliveries"));
    };
    const away = await meets(503);
    assert.deepEqual(away.map((t) => [t.code, ...told(t)]), [["checks_unread", ["deliveries"], ["acme/tools #1"], "wait", { page: "mission", id: missionId }]]);
    assert.ok(away[0]?.nextAt !== null);
    const shut = await meets(403);
    assert.deepEqual(shut.map((t) => [t.code, t.nextAt, ...told(t)]), [["checks_unread", null, ["deliveries"], ["acme/tools #1"], "access", { page: "connectors", id: null }]]);
    office.later(20);
    await office.turn();
    const well = await standing(b);
    assert.deepEqual([well.troubles.filter((t) => t.features.includes("deliveries")), of(well, "deliveries").watched], [[], 1]);
    await office.suspend();
    const off = of(await standing(b), "deliveries");
    assert.deepEqual([off.state, off.nextAt, (await log(b, "?feature=deliveries")).entries.length], ["off", null, 2], "what it did is still told");
    await office.resume();
    // Its engineer may be told to stop from the roster as well: the Factory says the same of itself there and here.
    const { employeeId } = await office.readiness();
    const engineer = async (): Promise<EmployeeDetail> => ok(await b.get(`/api/employees/${String(employeeId)}`));
    const both = async (): Promise<unknown[]> => [(await office.readiness()).status, of(await standing(b), "deliveries").state];
    assert.deepEqual(await both(), ["READY", "on"]);
    ok(await b.send("POST", `/api/employees/${String(employeeId)}/employment`, { command: "suspend", reason: "Away", held: "keep_paused" }, ifMatch((await engineer()).version)));
    assert.deepEqual(await both(), ["SUSPENDED", "off"]);
    ok(await b.send("POST", `/api/employees/${String(employeeId)}/employment`, { command: "reinstate", reason: "Back" }, ifMatch((await engineer()).version)));
    await eventually(both, ([status]) => status === "READY", 15_000);
    assert.deepEqual(await both(), ["READY", "on"]);
  });

  test("an approval that could not be taken back is told for as long as it stands, given or not", async () => {
    const { b } = office;
    const fae = await office.engineer({});
    await fae.verified("feat/left-standing", { "left.mjs": "export const left = true;\n" });
    assert.match((await fae.propose()).text, /^Proposed, and it waits for a person/);
    const p = await office.pull(fae.orderId);
    await office.h.sql(
      "INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, last_error, created_at, updated_at, finished_at) VALUES (gen_random_uuid(), $1, 'factory.approval.withdraw', 'test:left', 'dead', $2::jsonb, now(), 8, 8, 'the database was away', now(), now(), now())",
      [office.h.accountId, JSON.stringify({ proposalId: p.proposalId })],
    );
    const said = async (): Promise<unknown[]> => {
      const t = (await standing(b)).troubles.find((x) => x.key.startsWith("given_up:"));
      return [(await office.approval(p.approvalId)).state, t?.work, t?.names];
    };
    assert.deepEqual(await said(), ["pending", "withdraw_approval", ["acme/tools"]]);
    // Given while the Factory stands still: nothing spends it.
    await office.suspend();
    assert.equal((await office.approve(p.approvalId)).status, 409);
    assert.deepEqual(await said(), ["granted", "withdraw_approval", ["acme/tools"]]);
    await office.resume();
    ok(await office.cancel(p.proposalId as string, "It is not wanted any more"));
    await eventually(said, ([state]) => state === "expired", 15_000);
    assert.deepEqual(await said(), ["expired", undefined, undefined]);
  });
});
