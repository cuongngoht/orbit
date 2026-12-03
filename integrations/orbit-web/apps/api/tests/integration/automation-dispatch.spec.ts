// WHAT AN EVENT STARTS (0.8.2), end to end through HTTP on PostgreSQL with a scripted employee: an event a rule matches
// becomes ONE execution of that rule -- however often the event is sent, however many dispatches of it run at once -- and
// that execution starts one mission, made by the automation under its grant from the template's own words, its input
// data the mission's root reads. Everything it names is held to it again when it is dispatched: a rule changed, disabled
// or retired since, a paused source, a revoked grant, a retired template, the rule's cooldown, the grant's limits (under
// concurrency too), more rules than the source lets one event start, an input the template does not take, the account's
// policy -- and an approval the owner grants starts it as the automation, never as the owner. A chain of automation stops
// where automation may go no deeper. The owner reads what each match came to, and tries again only one Orbit Web gave up
// on; nothing of it is another account's.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import {
  DEFAULT_PRESETS,
  type ApprovalView,
  type AssignmentView,
  type AutomationGrantView,
  type Department,
  type EmployeeDetail,
  type EventSourceView,
  type EventSourceWithSecret,
  type HookAnswer,
  type MissionDetail,
  type MissionTemplateView,
  type RevisionView,
  type RuntimeConnection,
  type TriggerExecutionPage,
  type TriggerExecutionView,
  type TriggerRuleDocument,
  type TriggerRuleView,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { DISPATCH_JOB } from "../../src/contexts/automation/application/trigger-dispatch.service.js";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { Maintenance } from "../../src/contexts/shared/infrastructure/maintenance.js";
import { ApprovalService } from "../../src/modules/governance/approvals.service.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const GRANTS = "/api/automation/grants";
const RULES = "/api/automation/rules";
const EXECUTIONS = "/api/automation/executions";
const NOBODY = "00000000-0000-4000-8000-0000000000aa";
const code = (r: { body: unknown }): string => (r.body as { error?: { code?: string } }).error?.code ?? "";
const hmac = (key: string, text: string): string => createHmac("sha256", key).update(text).digest("hex");
// What a generic webhook signs: its time, then what its headers say the event is (nothing when not sent), then its body.
const signedText = (t: number, said: Record<string, string>, body: string): string =>
  [t, said["orbit-event-id"] ?? "", said["orbit-event-type"] ?? "", said["orbit-causal-depth"] ?? "", said["orbit-correlation-id"] ?? "", body].join("\n");

// The ticket template's input: a ticket's text (required) and its severity.
const TICKET_INPUT = {
  type: "object",
  properties: { ticket: { type: "string", maxLength: 500 }, severity: { type: "integer", minimum: 1, maximum: 5 } },
  required: ["ticket"],
  additionalProperties: false,
};
// What only the event says: never a word of the mission's own.
const SECRET_TICKET = "Osprey-Nine 41 badge reader rejects the night shift";
const severe = (title = "Printer down", severity = 4) => ({ ticket: { title, severity } });

// Holds one row in a transaction of the test's own until released -- FOR NO KEY UPDATE, as a dispatch holds its grant:
// a dispatch under that grant waits there, while what only refers to the row (a new execution naming it) does not.
async function holdRow(url: string, sql: string, params: unknown[]): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("BEGIN");
  const held = await client.query(sql, params);
  assert.equal(held.rowCount, 1, "the row is there to hold");
  return async () => {
    await client.query("COMMIT");
    await client.end();
  };
}

describe("what an event starts: evaluation, dispatch, approvals and the execution history", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  const sandbox = new FakeSandboxProvider();
  const seen: Record<string, string[]> = {};
  let support: string;
  let mai: string;
  // A department of its own for the follow-ups, so they are not queued behind Support's held work.
  let followUps: string;
  let ticket: MissionTemplateView;
  let followUp: MissionTemplateView;
  let tickets: EventSourceWithSecret;
  let grant: AutomationGrantView;
  // An event of a type no rule takes: what an execution written by hand (one a dispatch has not decided yet) names.
  let unmatched: string;

  // The answer's body, once it said yes (`status`: exactly that; else 200 or 201).
  const ok = <T>(r: { status: number; body: unknown }, status?: number): T => {
    assert.ok(status === undefined ? r.status === 200 || r.status === 201 : r.status === status, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    return r.body as T;
  };
  const hire = async (name: string, departmentId: string): Promise<string> => {
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const r = await b.send("POST", "/api/employees", {
      name,
      profile: { title: "Manager", duties: "Answers tickets.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
      departmentId,
    });
    const id = ok<EmployeeDetail>(r, 201).id;
    await eventually(async () => (await b.get(`/api/employees/${id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY");
    return id;
  };
  const template = async (name: string, goal: string, inputSchema?: Record<string, unknown>, departmentId = support): Promise<MissionTemplateView> =>
    ok<MissionTemplateView>(
      await b.send("POST", "/api/automation/templates", {
        name,
        document: { title: `${name} (from automation)`, goal, target: { kind: "department", departmentId }, deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Answers it"], ...(inputSchema !== undefined ? { inputSchema } : {}) },
      }),
      201,
    );
  const source = async (body: Record<string, unknown>): Promise<EventSourceWithSecret> => ok<EventSourceWithSecret>(await b.send("POST", "/api/automation/sources", body), 201);
  const newGrant = async (name: string, scope: Partial<AutomationGrantView["scope"]> = {}): Promise<AutomationGrantView> =>
    ok<AutomationGrantView>(
      await b.send("POST", GRANTS, { name, scope: { sourceIds: [tickets.source.id], templateIds: [ticket.id], departmentIds: [support], limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null }, ...scope }, expiresInDays: null }),
      201,
    );
  const newRule = async (name: string, o: Partial<TriggerRuleDocument> = {}): Promise<TriggerRuleView> =>
    ok<TriggerRuleView>(
      await b.send("POST", RULES, {
        name,
        state: "enabled",
        document: {
          sourceId: tickets.source.id,
          eventTypes: ["ticket.opened"],
          conditions: { all: [{ field: "ticket.severity", op: "gt", value: 2 }] },
          templateId: ticket.id,
          templateRevision: ticket.revision,
          input: { ticket: { from: "ticket.title" }, severity: { from: "ticket.severity" } },
          grantId: grant.id,
          cooldownSeconds: 0,
          ...o,
        },
      }),
      201,
    );
  const patchRule = async (id: string, body: Record<string, unknown>): Promise<TriggerRuleView> => {
    const now = ok<TriggerRuleView>(await b.get(`${RULES}/${id}`));
    return ok<TriggerRuleView>(await b.send("PATCH", `${RULES}/${id}`, body, ifMatch(now.version)));
  };
  // A generic webhook's event, signed as Orbit Web asks: what Orbit Web answered.
  const send = async (s: EventSourceWithSecret, said: Record<string, string>, payload: Record<string, unknown>): Promise<{ status: number; body: HookAnswer }> => {
    const body = JSON.stringify(payload);
    const t = Math.floor(Date.now() / 1000);
    const r = await fetch(`${h.url}${s.source.hookPath as string}`, { method: "POST", headers: { "content-type": "application/json", "orbit-signature": `t=${t},v1=${hmac(s.secret as string, signedText(t, said, body))}`, ...said }, body });
    return { status: r.status, body: (await r.json()) as HookAnswer };
  };
  // A new event, kept: its id.
  const hook = async (s: EventSourceWithSecret, id: string, type: string, payload: Record<string, unknown>, more: Record<string, string> = {}): Promise<string> => {
    const r = await send(s, { "orbit-event-id": id, "orbit-event-type": type, ...more }, payload);
    assert.equal(r.status, 202, JSON.stringify(r.body));
    return r.body.eventId;
  };
  // Everything due in the background done: the events' evaluations and dispatches, and the office's events handled.
  const settled = async (): Promise<void> => {
    await h.app.get(JobQueue).drained(20_000);
    await h.app.get(EventDispatcher).drained(20_000);
    await h.app.get(JobQueue).drained(20_000);
  };
  const executions = async (q: Record<string, string>): Promise<TriggerExecutionView[]> => ok<TriggerExecutionPage>(await b.get(`${EXECUTIONS}?${new URLSearchParams({ limit: "100", ...q }).toString()}`)).items;
  const execution = async (id: string): Promise<TriggerExecutionView> => ok<TriggerExecutionView>(await b.get(`${EXECUTIONS}/${id}`));
  // The one execution of a rule and an event.
  const onlyOf = async (ruleId: string, eventId: string): Promise<TriggerExecutionView> => {
    const found = await executions({ ruleId, eventId });
    assert.equal(found.length, 1, JSON.stringify(found));
    return found[0] as TriggerExecutionView;
  };
  const missionsOf = async (ruleId: string): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM workforce.missions WHERE account_id = $1 AND origin_kind = 'trigger' AND origin_ref = $2", [accountId, ruleId]))[0]?.n);
  const mission = async (id: string): Promise<MissionDetail> => ok<MissionDetail>(await b.get(`/api/missions/${id}`));
  const root = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  // The owner accepts a mission's hand-in, once its root handed one in.
  const accept = async (id: string): Promise<void> => {
    const m = await eventually(() => mission(id), (x) => root(x).state === "AWAITING_ACCEPTANCE", 30_000);
    const handed = m.handoffs.filter((x) => x.assignmentId === root(m).id).at(-1);
    ok(await b.send("POST", `/api/assignments/${root(m).id}/accept`, { handoffDigest: handed?.digest }, ifMatch(root(m).version)));
  };
  // An execution as an evaluation leaves it -- matched and not yet decided -- written by hand for a rule (at `revision`)
  // and an event, with its dispatch asked for (`runAt`: not before then).
  const pending = async (rule: TriggerRuleView, revision = rule.revision, runAt?: string): Promise<string> => {
    const id = randomUUID();
    await h.sql(
      `INSERT INTO automation.trigger_executions (id, account_id, rule_id, rule_revision, incoming_event_id, grant_id, template_id, template_revision, causal_depth, state, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 'pending', now(), now())`,
      [id, accountId, rule.id, revision, unmatched, rule.document.grantId, rule.document.templateId, rule.document.templateRevision],
    );
    await h.app.get(JobQueue).enqueue(accountId, DISPATCH_JOB, id, { executionId: id }, runAt === undefined ? {} : { runAt });
    return id;
  };
  const reasonOf = (x: TriggerExecutionView): [string, string | null] => [x.state, x.reason?.code ?? null];
  // How many of the database's sessions wait for a lock on automation's rows now.
  const waitingOnLocks = async (): Promise<number> =>
    Number((await h.sql("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%automation.%'"))[0]?.n);
  // The office event a mission's completion was kept as.
  const completionOf = async (missionId: string): Promise<string> => String((await h.sql("SELECT id FROM workforce.events WHERE account_id = $1 AND mission_id = $2 AND type = 'MissionCompleted'", [accountId, missionId]))[0]?.id);
  const approval = async (id: string): Promise<ApprovalView> => ok<ApprovalView>(await b.get(`/api/governance/approvals/${id}`));
  // A revision drafted from the policy in effect, with automation.execute given `effect`, validated and published with
  // the owner's confirmation.
  const publish = async (effect: "allow" | "require_approval" | "deny"): Promise<void> => {
    const drafted = await b.send("POST", "/api/governance/revisions", {});
    assert.ok(drafted.status === 200 || drafted.status === 201, JSON.stringify(drafted.body));
    const draft = drafted.body as RevisionView;
    const document = draft.document as Constitution;
    const edited: Constitution = { ...document, rules: document.rules.map((r) => (r.action === "automation.execute" ? { ...r, effect } : r)) };
    ok<RevisionView>(await b.send("PUT", `/api/governance/revisions/${draft.id}`, { document: edited, expectedDigest: draft.digest }));
    const read = ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/validate`));
    ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: read.base, acknowledgedRisk: read.impact?.risk ?? null }));
  };

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: { ...FAST, ORBIT_WEB_API_FAILURES_PER_MINUTE: "1000" } });
    sandbox.readInput = (path) => h.app.get(AttemptInputs).read(path);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    connection = ok<{ connections: RuntimeConnection[] }>(await b.get("/api/connections")).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Dispatch office" })).status, 200);
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        if (t.prompt.includes("[ticket]")) (seen.request ??= []).push((await t.call("read_file", { path: "/input/request.json" })).text);
        await t.call("write_file", { path: "/output/report.md", content: "# Answered\n" });
        await t.call("submit_handoff", { summary: "Answered." });
      }),
    });
    support = ok<Department>(await b.send("POST", "/api/office/departments", { name: "Support" }), 201).id;
    mai = await hire("Mai", support);
    ok(await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: support, employeeId: mai, reason: "leadership" }), 201);
    followUps = ok<Department>(await b.send("POST", "/api/office/departments", { name: "Follow-ups" }), 201).id;
    ok(await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: followUps, employeeId: await hire("Lan", followUps), reason: "leadership" }), 201);
    ticket = await template("Support ticket", "[ticket] Answer the ticket described in the request.", TICKET_INPUT);
    followUp = await template("Follow-up", "[follow-up] Follow the work up.", undefined, followUps);
    tickets = await source({ name: "Ticketing", kind: "generic_webhook" });
    grant = await newGrant("Support tickets");
    unmatched = await hook(tickets, "NOBODY-TAKES-IT", "nobody.takes.it", severe("Nobody takes it"));
    await settled();
  });
  after(async () => h?.close());

  test("an event a rule matches starts one mission: the automation's, under its grant, from the template's words, its input data its root reads -- however often the event is sent", async () => {
    const rule = await newRule("Severe tickets");
    const critical = await newRule("Critical tickets", { conditions: { all: [{ field: "ticket.severity", op: "gt", value: 4 }] } });
    const payload = severe(SECRET_TICKET, 3);
    const eventId = await hook(tickets, "TCK-100", "ticket.opened", payload);
    await settled();

    const x = await onlyOf(rule.id, eventId);
    assert.deepEqual(
      [x.state, x.reason, x.job, x.departmentId, x.causalDepth, x.ruleName, x.ruleRevision, x.sourceName, x.grantName, x.eventType, x.templateId, x.templateRevision],
      ["started", null, null, support, 0, "Severe tickets", 1, "Ticketing", "Support tickets", "ticket.opened", ticket.id, ticket.revision],
    );
    assert.match(String(x.decisionId), /^dec-/);
    assert.ok(x.decidedAt !== null);
    assert.deepEqual(await executions({ ruleId: critical.id }), [], "a rule whose conditions do not hold keeps nothing");
    assert.deepEqual((await h.sql("SELECT state, matched FROM automation.incoming_events WHERE id = $1", [eventId]))[0], { state: "evaluated", matched: 1 });

    // The mission: the automation's, under its grant, from the template's words -- its input data the root reads.
    const m = await mission(x.missionId as string);
    assert.deepEqual(m.origin, { kind: "trigger", ref: rule.id, externalRef: eventId, template: { id: ticket.id, revision: ticket.revision }, causalDepth: 0 });
    assert.equal(m.createdBy, `system:automation:${grant.id}`);
    assert.deepEqual([m.title, root(m).employeeId], ["Support ticket (from automation)", mai]);
    assert.equal(JSON.stringify(m).includes(SECRET_TICKET), false, "nothing the event said is a word of the mission");
    await eventually(async () => seen.request?.length ?? 0, (n) => n > 0, 30_000);
    assert.deepEqual(JSON.parse(seen.request?.[0] ?? "{}"), { ticket: SECRET_TICKET, severity: 3 }, "its root reads it as data");
    // Decided as the automation under its grant's department -- what it may start, and the work it gave.
    const decided = await h.sql("SELECT principal_id, principal_type, outcome, data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'policy.decision' AND data->>'action' = 'automation.execute' AND data->>'resource' = $2", [accountId, x.id]);
    assert.deepEqual(decided.map((d) => [d.principal_id, d.principal_type, d.outcome, (d.data as { departmentId?: string }).departmentId]), [[`automation:${grant.id}`, "system", "allow", support]]);
    const assigned = await h.sql("SELECT outcome FROM governance.audit_events WHERE account_id = $1 AND event_type = 'policy.decision' AND data->>'action' = 'work.assign' AND principal_id = $2", [accountId, `automation:${grant.id}`]);
    assert.deepEqual(assigned.map((d) => d.outcome), ["allow"]);
    assert.ok(ok<TriggerRuleView>(await b.get(`${RULES}/${rule.id}`)).lastStartedAt !== null);

    // The same event sent a hundred times more, many at once: the event as it stands, and nothing new.
    for (let batch = 0; batch < 5; batch += 1) {
      const answers = await Promise.all(Array.from({ length: 20 }, () => send(tickets, { "orbit-event-id": "TCK-100", "orbit-event-type": "ticket.opened" }, payload)));
      assert.ok(answers.every((r) => r.status === 200 && r.body.duplicate && r.body.eventId === eventId), JSON.stringify(answers.find((r) => r.status !== 200 || !r.body.duplicate)));
    }
    // Its evaluation run again (as if nothing of it had been kept): the rule has matched that event already.
    await h.sql("UPDATE automation.incoming_events SET state = 'received', evaluated_at = NULL WHERE id = $1", [eventId]);
    await h.app.get(JobQueue).enqueue(accountId, "trigger.evaluate", `${eventId}:again`, { eventId });
    await settled();
    assert.equal((await executions({ ruleId: rule.id, eventId })).length, 1);
    assert.equal(await missionsOf(rule.id), 1, "one rule makes one mission of one event");
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM workforce.jobs WHERE account_id = $1 AND kind = $2 AND payload->>'executionId' = $3", [accountId, DISPATCH_JOB, x.id]))[0]?.n), 1);
    await patchRule(rule.id, { state: "disabled" });
    await patchRule(critical.id, { state: "disabled" });
  });

  test("dispatches of one execution at once decide it once", async () => {
    const rule = await newRule("Dispatched at once", { eventTypes: ["at.once"] });
    // Its dispatch waits on the grant (held here) holding the execution; four more of it, asked for meanwhile, wait on the
    // execution.
    const release = await holdRow(h.database.url, "SELECT 1 FROM automation.grants WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [accountId, grant.id]);
    let id: string;
    try {
      const eventId = await hook(tickets, "AT-ONCE-1", "at.once", severe());
      id = String((await eventually(() => executions({ ruleId: rule.id, eventId }), (found) => found.length === 1, 15_000))[0]?.id);
      for (let i = 0; i < 4; i += 1) await h.app.get(JobQueue).enqueue(accountId, DISPATCH_JOB, `${id}:again:${i}`, { executionId: id });
      await eventually(waitingOnLocks, (n) => n >= 5, 15_000);
    } finally {
      await release();
    }
    await settled();
    const x = await execution(id);
    assert.equal(x.state, "started");
    assert.equal(await missionsOf(rule.id), 1);
    assert.equal(Number((await h.sql("SELECT version FROM automation.trigger_executions WHERE id = $1", [x.id]))[0]?.version), 2, "decided once: matched, then started");
    const jobs = await h.sql("SELECT state, count(*)::int AS n FROM workforce.jobs WHERE account_id = $1 AND kind = $2 AND payload->>'executionId' = $3 GROUP BY state", [accountId, DISPATCH_JOB, x.id]);
    assert.deepEqual(jobs, [{ state: "done", n: 5 }]);
    const asked = await h.sql("SELECT count(*)::int AS n FROM governance.audit_events WHERE account_id = $1 AND event_type = 'policy.decision' AND data->>'action' = 'automation.execute' AND data->>'resource' = $2", [accountId, x.id]);
    assert.equal(asked[0]?.n, 1, "the policy was asked once");
    await patchRule(rule.id, { state: "disabled" });
  });

  test("a grant's limits hold under concurrency: of two events dispatched at once, one starts work and one is skipped", async () => {
    const g = await newGrant("One an hour", { limits: { missionsPerHour: 1, missionsPerDay: null, openMissions: null } });
    const rule = await newRule("Counted at once", { eventTypes: ["counted"], grantId: g.id });
    const release = await holdRow(h.database.url, "SELECT 1 FROM automation.grants WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [accountId, g.id]);
    try {
      await Promise.all([hook(tickets, "COUNTED-1", "counted", severe()), hook(tickets, "COUNTED-2", "counted", severe())]);
      // Both dispatches wait on the grant: neither has counted what the other starts.
      await eventually(waitingOnLocks, (n) => n >= 2, 15_000);
    } finally {
      await release();
    }
    await settled();
    const found = await executions({ ruleId: rule.id });
    assert.deepEqual(found.map(reasonOf).sort(), [["skipped", "grant_limit"], ["started", null]]);
    assert.equal(found.find((x) => x.state === "skipped")?.reason?.message, "Nothing more starts under this grant now: the grant's 1 mission an hour has started.");
    assert.equal(await missionsOf(rule.id), 1);
    assert.deepEqual(ok<AutomationGrantView>(await b.get(`${GRANTS}/${g.id}`)).usage.lastHour, 1);
    // A skipped execution is decided: nothing more is made of it.
    const again = await b.send("POST", `${EXECUTIONS}/${found.find((x) => x.state === "skipped")?.id ?? NOBODY}/retry`, {});
    assert.deepEqual([again.status, code(again)], [409, "execution_decided"]);
    await patchRule(rule.id, { state: "disabled" });
  });

  test("a rule's cooldown: the event after the one it started work for, within it, starts nothing", async () => {
    const rule = await newRule("Cooled", { eventTypes: ["cooled"], cooldownSeconds: 600 });
    const first = await hook(tickets, "COOLED-1", "cooled", severe());
    await settled();
    const second = await hook(tickets, "COOLED-2", "cooled", severe());
    await settled();
    assert.deepEqual(reasonOf(await onlyOf(rule.id, first)), ["started", null]);
    const cooled = await onlyOf(rule.id, second);
    assert.deepEqual([...reasonOf(cooled), cooled.reason?.message], ["skipped", "cooldown", "The rule started work less than 600 seconds ago (its cooldown)."]);
    assert.equal(await missionsOf(rule.id), 1);
    await patchRule(rule.id, { state: "disabled" });
  });

  test("more rules matching an event than its source lets one event start: the rules made first take it", async () => {
    const one = await source({ name: "One rule an event", kind: "generic_webhook", settings: { matchesPerEvent: 1 } });
    const g = await newGrant("One rule an event", { sourceIds: [one.source.id] });
    const first = await newRule("First made", { sourceId: one.source.id, eventTypes: ["shared"], grantId: g.id });
    const second = await newRule("Made after", { sourceId: one.source.id, eventTypes: ["shared"], grantId: g.id });
    const eventId = await hook(one, "SHARED-1", "shared", severe());
    await settled();
    assert.deepEqual(reasonOf(await onlyOf(first.id, eventId)), ["started", null]);
    const over = await onlyOf(second.id, eventId);
    assert.deepEqual([...reasonOf(over), over.reason?.message, over.job], ["skipped", "too_many_matches", "More rules matched this event than its source lets one event start (1): the rules made first took it.", null]);
    assert.deepEqual((await h.sql("SELECT matched FROM automation.incoming_events WHERE id = $1", [eventId]))[0]?.matched, 1);
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM workforce.jobs WHERE account_id = $1 AND kind = $2 AND dedup_key = $3", [accountId, DISPATCH_JOB, over.id]))[0]?.n), 0, "a skipped match is never dispatched");
    await patchRule(first.id, { state: "disabled" });
    await patchRule(second.id, { state: "disabled" });
  });

  test("what changed after an event matched is held against it when it is dispatched: its rule, its source, its grant, its template, its input", async () => {
    // Its rule changed, disabled, retired.
    const changed = await newRule("Changed since", { eventTypes: ["held.changed"] });
    await patchRule(changed.id, { document: { ...changed.document, cooldownSeconds: 5 } });
    const disabled = await newRule("Disabled since", { eventTypes: ["held.disabled"] });
    await patchRule(disabled.id, { state: "disabled" });
    const retired = await newRule("Retired since", { eventTypes: ["held.retired"] });
    await patchRule(retired.id, { state: "retired" });
    // Its source paused since.
    const paused = await source({ name: "Paused since", kind: "generic_webhook" });
    const onPaused = await newRule("On a paused source", { sourceId: paused.source.id, eventTypes: ["held.paused"], grantId: (await newGrant("Paused source", { sourceIds: [paused.source.id] })).id });
    const src = ok<EventSourceView>(await b.get(`/api/automation/sources/${paused.source.id}`));
    ok(await b.send("PATCH", `/api/automation/sources/${src.id}`, { state: "paused" }, ifMatch(src.version)));
    // Its template retired since.
    const retiring = await template("Retiring", "Answer it.");
    const onRetiring = await newRule("On a retiring template", { eventTypes: ["held.template"], templateId: retiring.id, templateRevision: retiring.revision, input: {}, grantId: (await newGrant("Retiring template", { templateIds: [retiring.id] })).id });
    const t = ok<MissionTemplateView>(await b.get(`/api/automation/templates/${retiring.id}`));
    ok(await b.send("PATCH", `/api/automation/templates/${retiring.id}`, { state: "retired" }, ifMatch(t.version)));
    const ids = { changed: await pending(changed, 1), disabled: await pending(disabled), retired: await pending(retired), paused: await pending(onPaused), template: await pending(onRetiring) };

    // Its grant revoked since: the rule still takes the event, and its dispatch refuses it.
    const revoking = await newGrant("Revoked since");
    const onRevoked = await newRule("On a revoked grant", { eventTypes: ["held.grant"], grantId: revoking.id });
    ok(await b.send("POST", `${GRANTS}/${revoking.id}/revoke`, { reason: "The ticketing system is replaced." }));
    const revokedEvent = await hook(tickets, "HELD-GRANT-1", "held.grant", severe());
    // An event whose fields make no input the template takes: the field named, never its value.
    const unfit = await newRule("Unfit input", { eventTypes: ["held.input"] });
    const unfitEvent = await hook(tickets, "HELD-INPUT-1", "held.input", { ticket: { title: "Disk", severity: 4.5 } });
    await settled();

    const states = Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([k, id]) => [k, reasonOf(await execution(id))] as const)));
    assert.deepEqual(states, {
      changed: ["skipped", "rule_changed"],
      disabled: ["skipped", "rule_disabled"],
      retired: ["skipped", "rule_retired"],
      paused: ["skipped", "source_paused"],
      template: ["refused", "template_retired"],
    });
    assert.equal((await execution(ids.changed)).reason?.message, "Its trigger rule changed since the event matched (revision 1, now 2).");
    const revoked = await onlyOf(onRevoked.id, revokedEvent);
    assert.deepEqual([...reasonOf(revoked), revoked.reason?.message], ["refused", "automation_grant_revoked", "Its automation grant is revoked: it lets nothing start."]);
    const refused = await onlyOf(unfit.id, unfitEvent);
    assert.deepEqual(reasonOf(refused), ["refused", "input_invalid"]);
    assert.match(String(refused.reason?.message), /severity/);
    assert.ok(!String(refused.reason?.message).includes("4.5"), String(refused.reason?.message));
    for (const r of [changed, disabled, retired, onPaused, onRetiring, onRevoked, unfit]) assert.equal(await missionsOf(r.id), 0, r.name);
    // Nothing decided is decided again: each was asked once, and a dispatch asked for again changes nothing.
    await h.app.get(JobQueue).enqueue(accountId, DISPATCH_JOB, `${ids.changed}:again`, { executionId: ids.changed });
    await settled();
    assert.equal(Number((await h.sql("SELECT version FROM automation.trigger_executions WHERE id = $1", [ids.changed]))[0]?.version), 2);
    await patchRule(changed.id, { state: "disabled" });
    await patchRule(unfit.id, { state: "disabled" });
  });

  test("a policy that asks for approval: each match waits for the owner, whose grant starts it as the automation; a rejection, an expiry or a change since end it or hold it", async () => {
    await publish("require_approval");
    try {
      const rule = await newRule("Approved first", { eventTypes: ["asked"] });
      const openBefore = ok<AutomationGrantView>(await b.get(`${GRANTS}/${grant.id}`)).usage.open;
      const one = await hook(tickets, "ASKED-1", "asked", severe(SECRET_TICKET, 4));
      const two = await hook(tickets, "ASKED-2", "asked", severe(SECRET_TICKET, 4));
      await settled();
      const [x1, x2] = [await onlyOf(rule.id, one), await onlyOf(rule.id, two)];
      for (const x of [x1, x2]) assert.deepEqual([x.state, x.missionId, x.departmentId], ["awaiting_approval", null, support]);
      assert.ok(x1.approvalId !== null && x2.approvalId !== null && x1.approvalId !== x2.approvalId, "two matches the same, two approvals");
      assert.deepEqual((await h.sql("SELECT input FROM automation.trigger_executions WHERE id = $1", [x1.id]))[0]?.input, { ticket: SECRET_TICKET, severity: 4 }, "its input kept while it waits");
      const pendingApproval = await approval(x1.approvalId as string);
      assert.deepEqual([pendingApproval.action, pendingApproval.state, pendingApproval.requestedBy, pendingApproval.requestedByType], ["automation.execute", "pending", `system:automation:${grant.id}`, "system"]);
      assert.equal(JSON.stringify(pendingApproval).includes(SECRET_TICKET), false, "the approval names the execution, never what the event said");
      assert.equal(ok<AutomationGrantView>(await b.get(`${GRANTS}/${grant.id}`)).usage.open, openBefore + 2, "an approval asked is open under its grant");

      // Granted: the mission is made then, by the automation; the approval says who decided.
      ok(await b.send("POST", `/api/governance/approvals/${x1.approvalId}/grant`, { fingerprint: pendingApproval.fingerprint }));
      const started = await execution(x1.id);
      assert.equal(started.state, "started");
      const m = await mission(started.missionId as string);
      assert.deepEqual([m.createdBy, m.origin.kind, m.origin.ref, m.origin.externalRef], [`system:automation:${grant.id}`, "trigger", rule.id, one]);
      const spent = await approval(x1.approvalId as string);
      assert.deepEqual([spent.state, spent.decidedBy], ["consumed", `owner:${accountId}`]);
      assert.equal((await h.sql("SELECT input FROM automation.trigger_executions WHERE id = $1", [x1.id]))[0]?.input, null, "its input is the mission's now, kept nowhere else");

      // Rejected: it ends so.
      ok(await b.send("POST", `/api/governance/approvals/${x2.approvalId}/reject`, { fingerprint: (await approval(x2.approvalId as string)).fingerprint }));
      await settled();
      const rejected = await execution(x2.id);
      assert.deepEqual([...reasonOf(rejected), rejected.reason?.message, rejected.missionId], ["rejected", "approval_rejected", "The account's owner did not approve it.", null]);

      // No longer current: its rule was disabled before the owner granted it -- the approval is not spent, and carries the
      // work out once the rule takes events again.
      const three = await hook(tickets, "ASKED-3", "asked", severe());
      await settled();
      const x3 = await onlyOf(rule.id, three);
      await patchRule(rule.id, { state: "disabled" });
      const notNow = await b.send("POST", `/api/governance/approvals/${x3.approvalId}/grant`, { fingerprint: (await approval(x3.approvalId as string)).fingerprint });
      assert.deepEqual([notNow.status, code(notNow)], [409, "action_not_current"]);
      assert.equal((await execution(x3.id)).state, "awaiting_approval");
      await patchRule(rule.id, { state: "enabled" });
      ok(await b.send("POST", `/api/governance/approvals/${x3.approvalId}/execute`));
      assert.equal((await execution(x3.id)).state, "started");

      // Granted when it was no longer current, and never presented again: it runs out of time APPROVED -- it ends failed,
      // never as if nobody had approved it.
      const five = await hook(tickets, "ASKED-5", "asked", severe());
      await settled();
      const x5 = await onlyOf(rule.id, five);
      await patchRule(rule.id, { state: "disabled" });
      const unspent = await b.send("POST", `/api/governance/approvals/${x5.approvalId}/grant`, { fingerprint: (await approval(x5.approvalId as string)).fingerprint });
      assert.deepEqual([unspent.status, code(unspent)], [409, "action_not_current"]);
      await patchRule(rule.id, { state: "enabled" });

      // Nobody decides: it expires with its approval. One whose event is old keeps its row while it waits.
      const four = await hook(tickets, "ASKED-4", "asked", severe());
      await settled();
      const x4 = await onlyOf(rule.id, four);
      await h.sql("UPDATE automation.incoming_events SET received_at = now() - interval '401 days' WHERE id = $1", [four]);
      await h.app.get(Maintenance).retention();
      assert.equal((await h.sql("SELECT projection FROM automation.incoming_events WHERE id = $1", [four]))[0]?.projection, null, "its fields are cleared: the execution keeps its own input");
      assert.equal((await execution(x4.id)).state, "awaiting_approval", "kept while it waits");
      assert.ok((await h.app.get(ApprovalService).expireDue(new Date(Date.now() + 25 * 3600_000).toISOString())) >= 1);
      await settled();
      const expired = await execution(x4.id);
      assert.deepEqual([...reasonOf(expired), expired.reason?.message], ["expired", "approval_expired", "Nobody approved it in time."]);
      const lapsed = await execution(x5.id);
      assert.deepEqual([...reasonOf(lapsed), lapsed.reason?.message, lapsed.missionId], ["failed", "approval_failed", "It was approved, but its mission could not be made.", null]);
      assert.equal((await approval(x5.approvalId as string)).state, "expired");
      // Ended, its event's row goes, and what its rule made of it with it.
      await h.app.get(Maintenance).retention();
      assert.equal((await b.get(`${EXECUTIONS}/${x4.id}`)).status, 404);
      assert.equal(await missionsOf(rule.id), 2);
      await patchRule(rule.id, { state: "disabled" });
    } finally {
      await publish("allow");
    }
  });

  test("a policy that denies refuses the match, naming the decision", async () => {
    await publish("deny");
    try {
      const rule = await newRule("Denied", { eventTypes: ["denied"] });
      const eventId = await hook(tickets, "DENIED-1", "denied", severe());
      await settled();
      const x = await onlyOf(rule.id, eventId);
      assert.deepEqual([...reasonOf(x), x.missionId, x.approvalId], ["refused", "policy_denied", null, null]);
      assert.match(String(x.decisionId), /^dec-/);
      const decided = await h.sql("SELECT outcome FROM governance.audit_events WHERE account_id = $1 AND event_type = 'policy.decision' AND data->>'action' = 'automation.execute' AND data->>'resource' = $2", [accountId, x.id]);
      assert.deepEqual(decided.map((d) => d.outcome), ["deny"]);
      await patchRule(rule.id, { state: "disabled" });
    } finally {
      await publish("allow");
    }
  });

  test("a chain of automation stops where automation may go no deeper", async () => {
    const ours = (await source({ name: "Our own work", kind: "internal" })).source;
    const g = await newGrant("Follow-ups", { sourceIds: [tickets.source.id, ours.id], templateIds: [followUp.id], departmentIds: [followUps] });
    const start = await newRule("Follow a ticket up", { eventTypes: ["follow.up"], templateId: followUp.id, templateRevision: followUp.revision, input: {}, grantId: g.id });
    const again = await newRule("Follow a follow-up up", { sourceId: ours.id, eventTypes: ["MissionCompleted"], conditions: { all: [{ field: "templateId", op: "eq", value: followUp.id }] }, templateId: followUp.id, templateRevision: followUp.revision, input: {}, grantId: g.id });
    // Sent two automated steps deep already.
    const first = await hook(tickets, "LOOP-1", "follow.up", severe(), { "orbit-causal-depth": "2" });
    await settled();
    const x1 = await onlyOf(start.id, first);
    assert.deepEqual([x1.state, x1.causalDepth], ["started", 2]);
    assert.equal((await mission(x1.missionId as string)).origin.causalDepth, 2);

    // Its mission completed is an event one step deeper, which the rule on Orbit Web's own work takes: a mission at the
    // deepest step automation may take.
    await accept(x1.missionId as string);
    await settled();
    const [x2] = await executions({ ruleId: again.id });
    assert.deepEqual([x2?.state, x2?.causalDepth, x2?.eventType], ["started", 3, "MissionCompleted"]);
    assert.equal((await mission(x2?.missionId as string)).origin.causalDepth, 3);

    // That one completed is deeper than automation may go: kept, ignored, and starting nothing.
    await accept(x2?.missionId as string);
    await settled();
    const last = await h.sql("SELECT state, ignored_reason, causal_depth FROM automation.incoming_events WHERE account_id = $1 AND source_id = $2 AND external_event_id = $3", [accountId, ours.id, await completionOf(x2?.missionId as string)]);
    assert.deepEqual(last, [{ state: "ignored", ignored_reason: "too_deep", causal_depth: 4 }]);
    assert.equal((await executions({ ruleId: again.id })).length, 1);
    await patchRule(start.id, { state: "disabled" });
    await patchRule(again.id, { state: "disabled" });
  });

  test("however much a template's fields say, a refused execution says why in at most a thousand characters -- and is decided", async () => {
    // Fields whose values are long: naming what each takes says more than a reason keeps.
    const kinds = Array.from({ length: 10 }, (_, i) => `${i} ${"a kind of ticket the helpdesk sorts its queue by ".repeat(4)}`.slice(0, 190));
    const wordy = await template("Wordy kinds", "Answer it.", {
      type: "object",
      properties: { kind: { type: "string", enum: kinds }, area: { type: "string", enum: kinds } },
      required: ["kind", "area"],
      additionalProperties: false,
    });
    const g = await newGrant("Wordy kinds", { templateIds: [wordy.id] });
    const rule = await newRule("Wordy kinds", { eventTypes: ["wordy"], conditions: { all: [] }, templateId: wordy.id, templateRevision: wordy.revision, input: { kind: { from: "ticket.kind" }, area: { from: "ticket.area" } }, grantId: g.id });
    const eventId = await hook(tickets, "WORDY-1", "wordy", { ticket: { kind: "none of them", area: "nor this" } });
    await settled();
    const x = await onlyOf(rule.id, eventId);
    assert.deepEqual(reasonOf(x), ["refused", "input_invalid"]);
    const said = String(x.reason?.message);
    assert.ok([...said].length <= 1000, `${[...said].length} characters`);
    assert.match(said, /^The event's fields do not make an input the template revision takes: (kind|area) must be one of the template's values/);
    assert.ok(said.endsWith("…"), said.slice(-40));
    await patchRule(rule.id, { state: "disabled" });
  });

  test("an event whose mission is still open is kept past its time: its grant still counts the mission, and the event sent again is still the one it took", async () => {
    const g = await newGrant("Kept while open");
    const rule = await newRule("Kept while open", { eventTypes: ["kept.open"], grantId: g.id });
    const eventId = await hook(tickets, "KEPT-OPEN-1", "kept.open", severe());
    await settled();
    const x = await onlyOf(rule.id, eventId);
    assert.equal(x.state, "started");
    const openNow = async (): Promise<number> => ok<AutomationGrantView>(await b.get(`${GRANTS}/${g.id}`)).usage.open;
    assert.equal(await openNow(), 1);

    await h.sql("UPDATE automation.incoming_events SET received_at = now() - interval '401 days' WHERE id = $1", [eventId]);
    await h.app.get(Maintenance).retention();
    assert.equal((await execution(x.id)).state, "started", "kept while its mission is open");
    assert.equal(await openNow(), 1, "its grant still counts the mission");
    const again = await send(tickets, { "orbit-event-id": "KEPT-OPEN-1", "orbit-event-type": "kept.open" }, severe());
    assert.deepEqual([again.status, again.body.duplicate, again.body.eventId], [200, true, eventId], "still the event it took");
    await settled();
    assert.equal(await missionsOf(rule.id), 1);

    // Its mission ended: the event goes, and what its rule made of it with it.
    const r = root(await mission(x.missionId as string));
    ok(await b.send("POST", `/api/assignments/${r.id}/cancel`, { reason: "the test is done with it" }, ifMatch(r.version)));
    await eventually(async () => (await mission(x.missionId as string)).state, (s) => s !== "open", 15_000);
    await h.app.get(Maintenance).retention();
    assert.equal((await b.get(`${EXECUTIONS}/${x.id}`)).status, 404);
    assert.equal(await openNow(), 0);
    await patchRule(rule.id, { state: "disabled" });
  });

  test("the execution history: newest first, a page at a time, by rule, event or state; one Orbit Web gave up on is tried again by the owner, recorded", async () => {
    const all = await executions({});
    assert.ok(all.length >= 10);
    assert.deepEqual(
      all.map((x) => x.createdAt),
      [...all.map((x) => x.createdAt)].sort((p, q) => q.localeCompare(p)),
      "newest first",
    );
    const first = ok<TriggerExecutionPage>(await b.get(`${EXECUTIONS}?limit=3`));
    assert.equal(first.items.length, 3);
    assert.ok(first.nextCursor !== null);
    const next = ok<TriggerExecutionPage>(await b.get(`${EXECUTIONS}?limit=3&cursor=${encodeURIComponent(first.nextCursor)}`));
    assert.deepEqual([...first.items, ...next.items].map((x) => x.id), all.slice(0, 6).map((x) => x.id));
    assert.ok((await executions({ state: "skipped" })).every((x) => x.state === "skipped"));
    assert.deepEqual(await executions({ ruleId: "not-an-id" }), []);
    assert.deepEqual(await executions({ eventId: NOBODY }), []);
    for (const q of ["state=done", "limit=0", "limit=101", "limit=x", "cursor=nonsense"]) assert.deepEqual([(await b.get(`${EXECUTIONS}?${q}`)).status], [400], q);
    for (const id of [NOBODY, "not-an-id"]) assert.equal((await b.get(`${EXECUTIONS}/${id}`)).status, 404, id);

    // Pending, its dispatch not due yet: shown with the work that carries it out -- and not tried again by anyone yet.
    const rule = await newRule("Tried again", { eventTypes: ["tried.again"] });
    const id = await pending(rule, rule.revision, new Date(Date.now() + 3600_000).toISOString());
    const waiting = await execution(id);
    assert.deepEqual([waiting.state, waiting.job?.state, waiting.job?.attempts, waiting.job?.lastError], ["pending", "ready", 0, null]);
    const early = await b.send("POST", `${EXECUTIONS}/${id}/retry`, {});
    assert.deepEqual([early.status, code(early)], [409, "execution_not_given_up"]);
    // An old event's fields stay while an execution still to be carried out reads them.
    await h.sql("UPDATE automation.incoming_events SET received_at = now() - interval '31 days' WHERE id = $1", [unmatched]);
    await h.app.get(Maintenance).retention();
    assert.ok((await h.sql("SELECT projection FROM automation.incoming_events WHERE id = $1", [unmatched]))[0]?.projection !== null, "read by a pending execution: kept");

    // Given up on (every attempt failed): the owner tries it again, recorded -- and it is carried out.
    await h.sql("UPDATE workforce.jobs SET state = 'dead', attempts = 8, last_error = 'the database was away', run_at = now(), finished_at = now(), updated_at = now() WHERE account_id = $1 AND kind = $2 AND dedup_key = $3", [accountId, DISPATCH_JOB, id]);
    const dead = await execution(id);
    assert.deepEqual([dead.job?.state, dead.job?.attempts, dead.job?.lastError], ["dead", 8, "the database was away"]);
    const retried = ok<TriggerExecutionView>(await b.send("POST", `${EXECUTIONS}/${id}/retry`, {}), 200);
    assert.ok(["pending", "started"].includes(retried.state), retried.state);
    // What a retry answers is newer than any copy read before it -- the execution's row did not move, its work did -- so a
    // page that keeps the newer copy of a record shows the retry, never the dead job again.
    assert.ok(Date.parse(retried.updatedAt) > Date.parse(dead.updatedAt), `${retried.updatedAt} is after ${dead.updatedAt}`);
    if (retried.state === "pending") assert.notEqual(retried.job?.state, "dead");
    await settled();
    const done = await execution(id);
    assert.deepEqual([done.state, done.job], ["started", null]);
    const audit = await h.sql("SELECT event_type, data FROM governance.audit_events WHERE account_id = $1 AND ((event_type = 'office.command' AND data->>'aggregateId' = $2) OR event_type = 'job.requeued') ORDER BY seq", [accountId, id]);
    assert.deepEqual(
      audit.map((r) => [r.event_type, (r.data as { command?: string; kind?: string }).command ?? (r.data as { kind?: string }).kind]),
      [
        ["job.requeued", DISPATCH_JOB],
        ["office.command", "trigger_execution.retry"],
      ],
    );
    const twice = await b.send("POST", `${EXECUTIONS}/${id}/retry`, {});
    assert.deepEqual([twice.status, code(twice)], [409, "execution_decided"]);
    // Decided, nothing reads the event's fields any more: they go.
    await h.app.get(Maintenance).retention();
    assert.equal((await h.sql("SELECT projection FROM automation.incoming_events WHERE id = $1", [unmatched]))[0]?.projection, null);
    await patchRule(rule.id, { state: "disabled" });
  });

  test("another account sees none of it, and tries none of it again", async () => {
    const [any] = await executions({});
    assert.ok(any !== undefined);
    const other = await h.as("someone-else");
    assert.equal((await other.send("POST", "/api/office/setup", { name: "Another office" })).status, 200);
    assert.deepEqual((await other.get(EXECUTIONS)).body, { items: [], nextCursor: null });
    assert.deepEqual((await other.get(`${EXECUTIONS}?ruleId=${any.ruleId}`)).body, { items: [], nextCursor: null });
    assert.equal((await other.get(`${EXECUTIONS}/${any.id}`)).status, 404);
    assert.equal((await other.send("POST", `${EXECUTIONS}/${any.id}/retry`, {})).status, 404);
    assert.equal((await h.anonymous.get(EXECUTIONS)).status, 401);
  });
});
