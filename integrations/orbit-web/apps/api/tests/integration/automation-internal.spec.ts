// ORBIT WEB'S OWN FACTS AS EVENTS (0.8.2), end to end through HTTP on PostgreSQL with a scripted employee: a mission
// completed -- its root's hand-in accepted by the owner -- is one incoming event of each of the account's ACTIVE internal
// sources made by then, under the fact's own id, with one evaluation queued each; never of a paused, retired or webhook
// source, never of a source made after it, never twice however often it is delivered, and -- one step deeper than its
// mission -- ignored once a chain of automation is as deep as one may go.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { AUTOMATION_LIMITS, DEFAULT_PRESETS, type AssignmentView, type EmployeeDetail, type EventSourceView, type IncomingEventPage, type IncomingEventView, type MissionAccepted, type MissionDetail, type RuntimeConnection } from "@orbit-web/contracts";
import { INTERNAL_CONSUMER } from "../../src/contexts/automation/application/internal-events.consumer.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const BASE = "/api/automation/sources";
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let n = 0;
const key = () => ({ "idempotency-key": `internal-key-${Date.now()}-${(n += 1)}` });

describe("an internal source: a completed mission is an event", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let ana: string;
  const sandbox = new FakeSandboxProvider();

  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  // A mission Ana is given, handed in, and accepted by the owner: its id and its MissionCompleted fact's.
  const complete = async (title: string, before?: (missionId: string) => Promise<void>): Promise<{ missionId: string; factId: string }> => {
    const made = await b.send("POST", "/api/missions", { title, goal: "Total the quarter.", targetEmployeeId: ana, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Has the total"] }, key());
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const missionId = (made.body as MissionAccepted).missionId;
    await before?.(missionId);
    const m = await eventually(() => mission(missionId), (x) => root(x).state === "AWAITING_ACCEPTANCE", 30_000);
    const handed = m.handoffs.filter((x) => x.assignmentId === root(m).id).at(-1);
    const r = await b.send("POST", `/api/assignments/${root(m).id}/accept`, { handoffDigest: handed?.digest }, ifMatch(root(m).version));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const fact = await h.sql("SELECT id FROM workforce.events WHERE account_id = $1 AND mission_id = $2 AND type = 'MissionCompleted'", [accountId, missionId]);
    assert.equal(fact.length, 1);
    return { missionId, factId: String(fact[0]?.id) };
  };
  const source = async (body: Record<string, unknown>): Promise<EventSourceView> => {
    const r = await b.send("POST", BASE, body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return (r.body as { source: EventSourceView }).source;
  };
  const change = async (s: EventSourceView, body: Record<string, unknown>): Promise<EventSourceView> => {
    const r = await b.send("PATCH", `${BASE}/${s.id}`, body, ifMatch(s.version));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as EventSourceView;
  };
  // Every event of the account kept for a fact, whatever its source.
  const eventsOf = (factId: string) => h.sql("SELECT id, source_id, state, ignored_reason, causal_depth FROM automation.incoming_events WHERE account_id = $1 AND external_event_id = $2 ORDER BY source_id", [accountId, factId]);
  const evaluations = async (eventIds: string[]): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM workforce.jobs WHERE kind = 'trigger.evaluate' AND dedup_key = ANY($1)", [eventIds]))[0]?.n);
  const dispatched = () => h.app.get(EventDispatcher).drained(15_000);
  // Each event received evaluated in the background (no rule here takes it).
  const evaluated = () => h.app.get(JobQueue).drained(15_000);
  // A fact delivered again, as if its handling had never been recorded (its row gone, the consumer's cursor back on it).
  const redeliver = async (factId: string): Promise<void> => {
    const forgot = await h.sql("DELETE FROM workforce.consumer_inbox WHERE consumer_id = $1 AND event_id = $2 RETURNING event_id", [INTERNAL_CONSUMER, factId]);
    assert.equal(forgot.length, 1);
    const back = await h.sql("UPDATE workforce.consumer_registrations r SET cursor_xid = e.txid FROM workforce.events e WHERE r.consumer_id = $1 AND e.id = $2 RETURNING r.consumer_id", [INTERNAL_CONSUMER, factId]);
    assert.equal(back.length, 1);
    h.app.get(EventDispatcher).wake();
    await dispatched();
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM workforce.consumer_inbox WHERE consumer_id = $1 AND event_id = $2", [INTERNAL_CONSUMER, factId]))[0]?.n), 1, "delivered again, and handled");
  };

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    b = h.owner as Browser;
    accountId = h.accountId as string;
    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Internal events office" })).status, 200);
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        await t.call("write_file", { path: "/output/report.md", content: "# Done\n" });
        await t.call("submit_handoff", { summary: "Done." });
      }),
    });
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const hired = await b.send("POST", "/api/employees", {
      name: "Ana",
      profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    ana = (await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY")).id;
  });

  after(async () => {
    await h?.close();
  });

  test("a completed mission is one event of each active internal source made by then -- under the fact's own id, one step deeper, evaluated once -- and of no other source", async () => {
    // Before any internal source: the fact is nobody's event, then or later.
    const earlier = await complete("Before the sources");
    await dispatched();

    const ours = await source({ name: "Our completions", kind: "internal", settings: { eventTypes: ["MissionCompleted"] } });
    const paused = await change(await source({ name: "Paused completions", kind: "internal", settings: { eventTypes: ["MissionCompleted"] } }), { state: "paused" });
    await change(await source({ name: "Retired completions", kind: "internal", settings: { eventTypes: ["MissionCompleted"] } }), { state: "retired" });
    const hook = await source({ name: "A webhook", kind: "generic_webhook" });

    const done = await complete("Q3 report");
    await dispatched();
    await evaluated();
    const kept = await eventsOf(done.factId);
    assert.equal(kept.length, 1, JSON.stringify(kept));
    const row = kept[0] as Record<string, unknown>;
    assert.deepEqual([row.source_id, row.state, row.ignored_reason, Number(row.causal_depth)], [ours.id, "evaluated", null, 1]);
    assert.equal(await evaluations([String(row.id)]), 1);
    const job = await h.sql("SELECT payload FROM workforce.jobs WHERE kind = 'trigger.evaluate' AND dedup_key = $1", [String(row.id)]);
    assert.deepEqual(job[0]?.payload, { eventId: row.id });
    assert.equal((await eventsOf(earlier.factId)).length, 0, "a fact from before a source was made is not its event");
    // Not even delivered again now that the sources are there: a source takes what happens from when it is made.
    await redeliver(earlier.factId);
    assert.equal((await eventsOf(earlier.factId)).length, 0, "a fact from before a source was made is not its event, delivered again after");

    // The owner reads it as any event: its source, its type, the fact's id, and -- one event at a time -- what it says.
    const page = (await b.get(`/api/automation/events?sourceId=${ours.id}`)).body as IncomingEventPage;
    assert.deepEqual(page.items.map((e) => [e.id, e.sourceKind, e.eventType, e.externalEventId, e.state]), [[row.id, "internal", "MissionCompleted", done.factId, "evaluated"]]);
    const one = (await b.get(`/api/automation/events/${String(row.id)}`)).body as IncomingEventView;
    const m = await mission(done.missionId);
    assert.deepEqual(one.projection, {
      missionId: done.missionId,
      rootAssignmentId: root(m).id,
      handoffId: m.handoffs.filter((x) => x.assignmentId === root(m).id).at(-1)?.id,
      handoffRevision: m.handoffs.filter((x) => x.assignmentId === root(m).id).at(-1)?.revision,
      handoffDigest: m.handoffs.filter((x) => x.assignmentId === root(m).id).at(-1)?.digest,
      originKind: "person",
      originRef: null,
      externalRef: null,
      templateId: null,
      templateRevision: null,
      scheduleId: null,
    });
    assert.equal(JSON.stringify(one).includes("Q3 report"), false, "an event names the work, never a word of it");
    assert.equal(one.occurredAt !== null && Date.parse(one.occurredAt) <= Date.parse(one.receivedAt), true);

    // The other sources took nothing, then or now.
    for (const s of [paused.id, hook.id]) assert.equal(Number((await h.sql("SELECT count(*) AS n FROM automation.incoming_events WHERE account_id = $1 AND source_id = $2", [accountId, s]))[0]?.n), 0);
  });

  test("a fact delivered again is the same event: nothing more is kept or queued", async () => {
    const done = await complete("Delivered twice");
    await dispatched();
    const first = await eventsOf(done.factId);
    assert.equal(first.length, 1);
    await redeliver(done.factId);
    const again = await eventsOf(done.factId);
    assert.deepEqual(again, first);
    assert.equal(await evaluations(again.map((r) => String(r.id))), 1);
  });

  test("a mission at the end of a chain of automation completes into an event kept as too deep: nothing evaluates it", async () => {
    // A mission as deep in a chain as one may go (as a rule's mission of such a chain is).
    const deepest = AUTOMATION_LIMITS.maxCausalDepth;
    const done = await complete("End of a chain", async (missionId) => {
      await h.sql("UPDATE workforce.missions SET causal_depth = $3 WHERE account_id = $1 AND id = $2", [accountId, missionId, deepest]);
    });
    await dispatched();
    const kept = await eventsOf(done.factId);
    assert.equal(kept.length, 1);
    const row = kept[0] as Record<string, unknown>;
    assert.deepEqual([row.state, row.ignored_reason, Number(row.causal_depth)], ["ignored", "too_deep", deepest + 1]);
    assert.equal(await evaluations([String(row.id)]), 0);
  });
});
