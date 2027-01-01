// THE ENGINE KEEPS GOING (0.8.2), through HTTP on PostgreSQL with a scripted employee: work that automation will feed it
// must never stall on a gap of the engine's own. A schedule that fails is set aside and every other one still runs; a
// scheduler away for months makes the newest period and records each one it did not make. A part that waits for a part
// that was cancelled ends too, so its lead integrates what was done; a lead resumed while its team waited for it is woken
// for what came meanwhile; a part resumed after its lead answered it goes on with the answer. And work resumed while its
// previous attempt is still stopping waits for that attempt, saying so -- never a second live attempt, never a 500.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type AssignmentView, type EmployeeCard, type EmployeeDetail, type MissionAccepted, type MissionDetail, type OfficeOperations, type RuntimeConnection, type ScheduleView } from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { SchedulesService } from "../../src/contexts/work/application/schedules.service.js";
import { WorkLivenessService } from "../../src/contexts/work/application/work-liveness.service.js";
import { PAUSES_BEFORE_082 } from "../../src/infra/db/migrations.js";
import { program, type FakeChild } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

// A slow stop on purpose: an attempt asked to stop is given this long before it is killed.
const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "4000", ORBIT_WEB_STOP_GRACE_MS: "5000" };
const DAY = 86_400_000;
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const key = () => ({ "idempotency-key": `liveness-${Date.now()}-${(n += 1)}` });

interface Gate {
  open: () => void;
  opened: Promise<void>;
}

describe("the engine keeps going: schedules, teams and attempts", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  const sandbox = new FakeSandboxProvider();
  const ids: Record<string, string> = {};
  const said: Record<string, string[]> = {};
  const note = (who: string, what: string) => (said[who] ??= []).push(what);
  const gates = new Map<string, Gate>();
  const gate = (name: string): Gate => {
    let g = gates.get(name);
    if (g === undefined) {
      let open = (): void => undefined;
      const opened = new Promise<void>((r) => (open = r));
      g = { open, opened };
      gates.set(name, g);
    }
    return g;
  };
  // Children slow to stop: a signal reaches them only once their gate opened.
  const stubborn = new Map<FakeChild, string>();
  let stubbornAttempts = 0;

  const hire = async (name: string, canDelegate = false): Promise<string> => {
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const r = await b.send("POST", "/api/employees", {
      name,
      profile: { title: canDelegate ? "Team lead" : "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids[name] = (await eventually(async () => (await b.get(`/api/employees/${(r.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY")).id;
    return ids[name] as string;
  };
  const grant = async (lead: string, to: string) => {
    const r = await b.send("POST", `/api/employees/${ids[lead]}/delegation-grants`, { target: { kind: "employee", employeeId: ids[to] }, note: "leads the team in this test" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  };
  const give = async (employee: string, goal: string): Promise<string> => {
    const r = await b.send("POST", "/api/missions", { title: goal.slice(0, 60), goal, targetEmployeeId: ids[employee], whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Correct"] }, key());
    assert.ok(r.status === 201 || r.status === 202, JSON.stringify(r.body));
    return (r.body as MissionAccepted).missionId;
  };
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  const part = (m: MissionDetail, unit: string): AssignmentView => m.assignments.find((a) => a.unitKey === unit) as AssignmentView;
  const until = (id: string, ok: (m: MissionDetail) => boolean, ms = 20_000) => eventually(() => mission(id), ok, ms);
  const act = async (a: AssignmentView, verb: "pause" | "resume" | "cancel"): Promise<void> => {
    const r = await b.send("POST", `/api/assignments/${a.id}/${verb}`, verb === "resume" ? undefined : { reason: `the test's ${verb}` }, ifMatch(a.version));
    assert.equal(r.status, 200, `${verb}: ${r.status} ${JSON.stringify(r.body)}`);
  };
  // A test's own clean-up: the mission's root cancelled, read again while the engine moves it (a run that starts or ends), and
  // everybody free again: an attempt whose process has not ended yet still holds its employee, and the next test gives them work.
  const over = (a: AssignmentView): boolean => ["COMPLETED", "CANCELLED", "FAILED_FINAL"].includes(a.state);
  const cancel = async (id: string): Promise<void> => {
    for (let i = 0; i < 20; i += 1) {
      const m = await mission(id);
      if (m.state !== "open") return;
      const a = root(m);
      const r = await b.send("POST", `/api/assignments/${a.id}/cancel`, { reason: "the test's clean-up" }, ifMatch(a.version));
      if (r.status === 200) return void (await until(id, (x) => x.assignments.every(over)));
      assert.equal(r.status, 412, `cancel: ${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.fail("the mission kept moving: it was never cancelled");
  };
  // Every event of `type` about `aggregateId` has been through `consumer`.
  const handled = (consumer: string, type: string, aggregateId: string) =>
    eventually(
      async () => (await h.sql("SELECT count(*) FILTER (WHERE ci.event_id IS NULL) AS left, count(*) AS n FROM workforce.events e LEFT JOIN workforce.consumer_inbox ci ON ci.event_id = e.id AND ci.consumer_id = $4 WHERE e.account_id = $1 AND e.type = $2 AND e.aggregate_id = $3", [accountId, type, aggregateId, consumer]))[0],
      (r) => Number(r?.n) > 0 && Number(r?.left) === 0,
    );
  const integrate = async (t: ToolCaller, who: string) => {
    note(who, t.prompt);
    await t.call("write_file", { path: "/output/report.md", content: "# Integrated\n" });
    await t.call("submit_handoff", { summary: "Integrated what the team did." });
  };

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Liveness office" })).status, 200);
    const inner = scriptedEmployee(async (t: ToolCaller) => {
      const p = t.prompt;
      const q = /\[q:([0-9a-f-]{36})\]/.exec(p)?.[1];
      const reviewing = p.includes("The parts you gave your team");
      // A lead whose second part waits for its first.
      if (p.includes("[cascade]") && !reviewing) {
        note("cascade", (await t.call("delegate", { parts: [{ key: "first", employee: "Minh", title: "First", goal: "[part:hold] The first part.", deliverables: ["first.md"] }, { key: "second", employee: "Hoa", title: "Second", goal: "[part:quick] The second part.", deliverables: ["second.md"], waits_for: ["first"] }] })).text);
        return;
      }
      if (p.includes("[cascade]")) return integrate(t, "cascade:integrate");
      // A lead paused while its team works.
      if (p.includes("[pausewake]") && !reviewing) {
        note("pausewake", (await t.call("delegate", { parts: [{ key: "pw", employee: "Minh", title: "Gated", goal: "[part:gated] gate:pw The part.", deliverables: ["pw.md"] }] })).text);
        return;
      }
      if (p.includes("[pausewake]")) {
        note("pausewake:review", (await t.call("review_unit", { part: "pw", decision: "accept" })).text);
        return integrate(t, "pausewake:integrate");
      }
      // A lead whose part asks it a question.
      if (p.includes("[askpause]") && q === undefined && !reviewing) {
        note("askpause", (await t.call("delegate", { parts: [{ key: "asker", employee: "Hoa", title: "Asker", goal: "[part:asker] Ask, then work.", deliverables: ["asker.md"] }] })).text);
        return;
      }
      if (p.includes("[askpause]") && q !== undefined) {
        note("askpause:question", q);
        // Its answer waits for the gate its goal names ("answer" when it names none).
        await gate(/gate:([a-z]+)/.exec(p)?.[1] ?? "answer").opened;
        note("askpause:answer", (await t.call("answer_question", { question_id: q, answer: "The third quarter." })).text);
        return;
      }
      if (p.includes("[askpause]")) {
        note("askpause:review", (await t.call("review_unit", { part: "asker", decision: "accept" })).text);
        return integrate(t, "askpause:integrate");
      }
      if (p.includes("[part:hold]")) {
        while (t.child.signals.length === 0) await sleep(25);
        return;
      }
      if (p.includes("[part:gated]")) await gate(/gate:([a-z]+)/.exec(p)?.[1] ?? "none").opened;
      if (p.includes("[part:asker]") && !p.includes("Answers you were given")) {
        await t.call("ask_question", { question: "Which quarter?" });
        return;
      }
      if (p.includes("[part:asker]")) note("asker:answered", p);
      // Work whose first attempt is slow to stop.
      if (p.includes("[stubborn]")) {
        stubbornAttempts += 1;
        if (stubbornAttempts === 1) {
          stubborn.set(t.child, "stubborn");
          await gate("stubborn").opened;
          return;
        }
        note("stubborn:second", p);
      }
      await t.call("write_file", { path: "/output/report.md", content: "# Done\n" });
      await t.call("submit_handoff", { summary: "Done." });
    });
    sandbox.cli.on(program("claude"), {
      spawn: (child, call) => {
        const on = child.onSignal.bind(child);
        child.onSignal = (listener) =>
          on((signal) => {
            const held = stubborn.get(child);
            if (held === undefined) return listener(signal);
            void gate(held).opened.then(() => listener(signal));
          });
        inner(child, call);
      },
    });
    await hire("Lan", true);
    await hire("Minh");
    await hire("Hoa");
    await hire("Tuan");
    await hire("Vy");
    await grant("Lan", "Minh");
    await grant("Lan", "Hoa");
  });

  after(async () => {
    for (const g of gates.values()) g.open();
    await h?.close();
  });

  // ---- schedules ------------------------------------------------------------------------------------------------------

  const schedule = async (name: string, missedPolicy = "catch_up_latest"): Promise<ScheduleView> => {
    const r = await b.send("POST", "/api/schedules", {
      name,
      rule: { kind: "daily", timezone: "Asia/Ho_Chi_Minh", localTime: "08:00", period: "current" },
      employeeId: ids.Vy,
      mission: { goal: "Total the day's invoices.", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["The total is right"] },
      recipients: [],
      missedPolicy,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as ScheduleView;
  };
  const occurrences = async (scheduleId: string) => h.sql("SELECT period_key, state, reason, mission_id FROM workforce.occurrences WHERE account_id = $1 AND schedule_id = $2 ORDER BY due_at", [accountId, scheduleId]);
  const cancelMissionsOf = async (scheduleId: string) => {
    for (const o of await occurrences(scheduleId)) {
      if (o.mission_id === null) continue;
      await cancel(String(o.mission_id));
    }
  };

  test("a schedule that fails is set aside, saying why, and every other due schedule still runs; once it works again it runs", async () => {
    const broken = await schedule("Broken schedule");
    const healthy = await schedule("Healthy schedule");
    const due = Date.parse(healthy.next[0]?.dueAt ?? "");
    // Its stored rule names a time zone that does not exist (a row no API would write), and it is due first.
    await h.sql("UPDATE workforce.schedules SET rule = jsonb_set(rule, '{timezone}', '\"Mars/Olympus_Mons\"'), next_due_at = $3 WHERE account_id = $1 AND id = $2", [accountId, broken.id, new Date(due - 3_600_000).toISOString()]);
    const schedules = h.app.get(SchedulesService);
    const now = due + 60_000;
    assert.equal(await schedules.tick(now), 1, "the healthy one still made its period");
    assert.equal((await occurrences(healthy.id)).length, 1);
    const set = (await h.sql("SELECT failure_count, last_error, retry_at FROM workforce.schedules WHERE account_id = $1 AND id = $2", [accountId, broken.id]))[0];
    assert.equal(Number(set?.failure_count), 1);
    assert.match(String(set?.last_error), /time zone|timeZone/i);
    assert.ok(Date.parse(String(set?.retry_at)) > now, "and it is tried again later, not on every pass");
    const view = (await b.get(`/api/schedules/${broken.id}`)).body as ScheduleView;
    assert.deepEqual([view.failures, view.lastError !== null, view.retryAt !== null], [1, true, true], "the owner reads why it did not run");
    assert.deepEqual(view.next, [], "and no next run is promised from a rule that cannot be read");
    assert.equal(await schedules.tick(now + 1_000), 0, "set aside: not tried again at once");
    assert.equal(Number((await h.sql("SELECT failure_count FROM workforce.schedules WHERE id = $1", [broken.id]))[0]?.failure_count), 1);

    // Its rule is put right: once its retry is due, it runs, and its failures are forgotten.
    await h.sql("UPDATE workforce.schedules SET rule = jsonb_set(rule, '{timezone}', '\"Asia/Ho_Chi_Minh\"') WHERE account_id = $1 AND id = $2", [accountId, broken.id]);
    assert.equal(await schedules.tick(now + 30 * 60_000), 1);
    const healed = (await b.get(`/api/schedules/${broken.id}`)).body as ScheduleView;
    assert.deepEqual([healed.failures, healed.lastError, healed.retryAt], [0, null, null]);
    await cancelMissionsOf(broken.id);
    await cancelMissionsOf(healthy.id);
    for (const s of [broken, healthy]) {
      const v = (await b.get(`/api/schedules/${s.id}`)).body as ScheduleView;
      assert.equal((await b.send("PATCH", `/api/schedules/${s.id}`, { state: "paused" }, ifMatch(v.version))).status, 200);
    }
  });

  test("a person's change to a schedule set aside after a failure clears what that failure said; resuming one whose rule cannot be read is refused until it has a new rule", async () => {
    const broken = await schedule("Set aside, then changed");
    const due = Date.parse(broken.next[0]?.dueAt ?? "");
    await h.sql("UPDATE workforce.schedules SET rule = jsonb_set(rule, '{timezone}', '\"Mars/Olympus_Mons\"'), next_due_at = $3 WHERE account_id = $1 AND id = $2", [accountId, broken.id, new Date(due - 3_600_000).toISOString()]);
    assert.equal(await h.app.get(SchedulesService).tick(due + 60_000), 0);
    let v = (await b.get(`/api/schedules/${broken.id}`)).body as ScheduleView;
    assert.deepEqual([v.failures, v.lastError !== null], [1, true]);
    // A person pauses it: what the failure said is cleared with it (the next run says whether it works).
    let r = await b.send("PATCH", `/api/schedules/${broken.id}`, { state: "paused" }, ifMatch(v.version));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    v = r.body as ScheduleView;
    assert.deepEqual([v.failures, v.lastError, v.retryAt], [0, null, null]);
    // Resumed with the rule it has -- one that cannot be read -- it is refused, saying so; never a server error.
    r = await b.send("PATCH", `/api/schedules/${broken.id}`, { state: "active" }, ifMatch(v.version));
    assert.deepEqual([r.status, (r.body as { error?: { code?: string } }).error?.code], [422, "rule_invalid"], JSON.stringify(r.body));
    // With a new rule it resumes.
    r = await b.send("PATCH", `/api/schedules/${broken.id}`, { state: "active", rule: { kind: "daily", timezone: "Asia/Ho_Chi_Minh", localTime: "08:00", period: "current" } }, ifMatch(v.version));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    v = r.body as ScheduleView;
    assert.deepEqual([v.state, v.failures, v.next.length > 0], ["active", 0, true]);
    assert.equal((await b.send("PATCH", `/api/schedules/${broken.id}`, { state: "paused" }, ifMatch(v.version))).status, 200);
  });

  test("a run that fails while a person changes its schedule leaves the person's change as it is -- the failure is not booked onto it", async () => {
    const s = await schedule("Changed while it failed");
    const due = Date.parse(s.next[0]?.dueAt ?? "");
    const schedules = h.app.get(SchedulesService);
    const inner = schedules as unknown as { runSchedule: (orbitId: string, id: string, now: number) => Promise<number> };
    const original = inner.runSchedule;
    // Its run fails -- and, before the failure is booked, a person renames the schedule and pauses it.
    inner.runSchedule = async () => {
      const read = (await b.get(`/api/schedules/${s.id}`)).body as ScheduleView;
      const r = await b.send("PATCH", `/api/schedules/${s.id}`, { name: "Renamed by a person", state: "paused" }, ifMatch(read.version));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      throw new Error("the run failed");
    };
    try {
      assert.equal(await schedules.tick(due + 60_000), 0);
    } finally {
      inner.runSchedule = original;
    }
    const v = (await b.get(`/api/schedules/${s.id}`)).body as ScheduleView;
    assert.deepEqual([v.name, v.state, v.failures, v.lastError, v.retryAt], ["Renamed by a person", "paused", 0, null, null]);
  });

  test("a scheduler away for months makes the newest period -- not the hundredth oldest -- and records every period it did not make", async () => {
    const s = await schedule("Daily totals");
    const first = Date.parse(s.next[0]?.dueAt ?? "");
    const now = first + 150 * DAY + 60_000;
    assert.equal(await h.app.get(SchedulesService).tick(now), 1);
    const all = await occurrences(s.id);
    assert.equal(all.length, 151, "each owed period is recorded: one made, the others skipped");
    const made = all.filter((o) => o.state === "created");
    assert.equal(made.length, 1);
    const newest = new Date(now + 7 * 3_600_000).toISOString().slice(0, 10);
    assert.equal(made[0]?.period_key, newest, "the period made is the newest one owed");
    assert.ok(all.slice(0, -1).every((o) => o.state === "skipped" && /later period/.test(String(o.reason))));
    await cancelMissionsOf(s.id);
    const v = (await b.get(`/api/schedules/${s.id}`)).body as ScheduleView;
    assert.equal((await b.send("PATCH", `/api/schedules/${s.id}`, { state: "paused" }, ifMatch(v.version))).status, 200);
  });

  // ---- teams ----------------------------------------------------------------------------------------------------------

  test("a part that waits for a part that was cancelled ends too, and its lead integrates what was done", async () => {
    const id = await give("Lan", "[cascade] Two parts, the second after the first.");
    let m = await until(id, (x) => part(x, "first")?.state === "ASSIGNED" || part(x, "first")?.state === "RUNNING");
    assert.equal(part(m, "second").state, "QUEUED");
    await eventually(async () => (await h.sql("SELECT state FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY attempt_no DESC LIMIT 1", [accountId, part(m, "first").id]))[0]?.state, (s) => s === "running");
    // Its attempt is marked running before the part itself moves (a write of its own, which moves its version): the part
    // is read once it says it runs, or the cancel names a version it no longer has.
    m = await until(id, (x) => part(x, "first").state === "RUNNING");
    await act(part(m, "first"), "cancel");
    m = await until(id, (x) => part(x, "second").state === "CANCELLED");
    assert.match(part(m, "second").reason ?? "", /first/, "it says which part it waited for");
    m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    assert.equal(said["cascade:integrate"]?.length, 1, "its lead was woken once every part had ended");
    await cancel(id);
  });

  test("a lead paused while its team works, then resumed, is woken for the result that came meanwhile", async () => {
    const id = await give("Lan", "[pausewake] One part, while the lead is paused.");
    let m = await until(id, (x) => root(x).state === "WAITING_FOR_SUBORDINATES" && part(x, "pw")?.state === "RUNNING");
    await act(root(m), "pause");
    await until(id, (x) => root(x).state === "PAUSED");
    gate("pw").open();
    m = await until(id, (x) => part(x, "pw").state === "AWAITING_ACCEPTANCE");
    // The wake that came while it was paused found it paused.
    await handled("work.team", "HandoffSubmitted", part(m, "pw").id);
    assert.equal(root(await mission(id)).state, "PAUSED");
    m = await mission(id);
    await act(root(m), "resume");
    m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    assert.equal(part(m, "pw").state, "COMPLETED", "it reviewed what its team handed in, then integrated");
    assert.equal(said["pausewake:integrate"]?.length, 1);
    await cancel(id);
  });

  test("a part paused while its lead answers it, then resumed, goes on with the answer -- and until then says whom it waits for", async () => {
    const id = await give("Lan", "[askpause] One part that asks first.");
    let m = await until(id, (x) => part(x, "asker")?.state === "BLOCKED" && root(x).state === "ANSWERING");
    await eventually(() => said["askpause:question"]?.length ?? 0, (k) => k === 1);
    await act(part(m, "asker"), "pause");
    await until(id, (x) => part(x, "asker").state === "PAUSED");
    gate("answer").open();
    m = await until(id, (x) => root(x).state === "WAITING_FOR_SUBORDINATES");
    assert.match(said["askpause:answer"]?.[0] ?? "", /answer/i);
    await act(part(m, "asker"), "resume");
    m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    assert.equal(part(m, "asker").state, "COMPLETED");
    assert.match(said["asker:answered"]?.[0] ?? "", /The third quarter\./, "its attempt was given the answer");
    await cancel(id);
  });

  test("a part paused while it waits for its lead's answer, and resumed before the answer, waits for its lead again -- never for the owner", async () => {
    // Its lead's answer is held at a gate of its own until the part was paused and resumed.
    const id = await give("Lan", "[askpause] gate:late Paused and resumed before the answer.");
    let m = await until(id, (x) => part(x, "asker")?.state === "BLOCKED" && root(x).state === "ANSWERING");
    await act(part(m, "asker"), "pause");
    m = await until(id, (x) => part(x, "asker").state === "PAUSED");
    await act(part(m, "asker"), "resume");
    m = await mission(id);
    assert.equal(part(m, "asker").state, "BLOCKED", "resumed into the wait it was paused in");
    assert.equal(part(m, "asker").waitingOn, "lead");
    const card = await eventually(
      async () => ((await b.get("/api/office/operations")).body as OfficeOperations).employees.find((e: EmployeeCard) => e.id === ids.Hoa),
      (c) => c?.operational.waiting !== null && c?.operational.waiting !== undefined,
    );
    assert.equal(card?.operational.waiting?.reason, "information_lead", "it waits for its lead, as before the pause");
    // The answer comes: the part goes on with it.
    gate("late").open();
    m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    assert.equal(part(m, "asker").state, "COMPLETED");
    await cancel(id);
  });

  test("a part paused before 0.8.2 while it waited for its lead's answer -- a pause then kept nothing of that -- is worked out once by the upgrade: resumed, it goes on with the answer that came meanwhile", async () => {
    const id = await give("Lan", "[askpause] gate:legacy Paused in an earlier release.");
    let m = await until(id, (x) => part(x, "asker")?.state === "BLOCKED" && root(x).state === "ANSWERING");
    await act(part(m, "asker"), "pause");
    m = await until(id, (x) => part(x, "asker").state === "PAUSED");
    const asker = part(m, "asker").id;
    // As a pause made before 0.8.2 left it: whom it waited for, and why, not kept.
    await h.sql("UPDATE workforce.assignments SET paused_reason = NULL, paused_waiting_on = NULL WHERE account_id = $1 AND id = $2", [accountId, asker]);
    const given = said["asker:answered"]?.length ?? 0;
    gate("legacy").open();
    m = await until(id, (x) => root(x).state === "WAITING_FOR_SUBORDINATES");
    // The upgrade works it out once, from the question the part asked.
    for (const q of PAUSES_BEFORE_082) await h.sql(q);
    const [row] = await h.sql("SELECT paused_waiting_on, paused_reason FROM workforce.assignments WHERE account_id = $1 AND id = $2", [accountId, asker]);
    assert.deepEqual([row?.paused_waiting_on, row?.paused_reason], ["lead", "Which quarter?"]);
    await act(part(m, "asker"), "resume");
    m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    assert.equal(part(m, "asker").state, "COMPLETED");
    assert.equal(said["asker:answered"]?.length, given + 1, "its attempt was given the answer");
    await cancel(id);
  });

  // ---- attempts -------------------------------------------------------------------------------------------------------

  test("work resumed while its previous attempt is still stopping waits for that attempt, saying so -- never a second live attempt", async () => {
    const id = await give("Tuan", "[stubborn] Slow to stop.");
    let m = await until(id, (x) => root(x).state === "RUNNING");
    await act(root(m), "pause");
    m = await until(id, (x) => root(x).state === "PAUSED");
    await act(root(m), "resume");
    const runs = await h.sql("SELECT attempt_no, state FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY attempt_no", [accountId, root(m).id]);
    assert.equal(runs.length, 2);
    assert.ok(["starting", "running", "unknown"].includes(String(runs[0]?.state)), `its first attempt is still stopping (${String(runs[0]?.state)})`);
    assert.ok(["requested", "waiting_for_resources"].includes(String(runs[1]?.state)), String(runs[1]?.state));
    const card = await eventually(
      async () => ((await b.get("/api/office/operations")).body as OfficeOperations).employees.find((e: EmployeeCard) => e.id === ids.Tuan),
      (c) => c?.operational.waiting?.reason === "previous_attempt",
    );
    assert.equal(card?.operational.state, "waiting");
    // Its first attempt stops: the second starts, and the work is done.
    gate("stubborn").open();
    m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    assert.equal(said["stubborn:second"]?.length, 1);
    // Its hand-in comes before its process ends: the second attempt has ended once the worker settled it.
    const ended = await eventually(
      () => h.sql("SELECT attempt_no, state, detail FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY attempt_no", [accountId, root(m).id]),
      (rows) => rows.every((r) => !["requested", "waiting_for_resources", "starting", "running", "unknown"].includes(String(r.state))),
    );
    // The first ended as a paused attempt ends (stopped, not lost); the second did the work.
    assert.deepEqual(ended.map((r) => r.state), ["cancelled", "succeeded"]);
    assert.match(String(ended[0]?.detail), /paused/);
    await cancel(id);
  });

  // ---- an attempt whose end is not known --------------------------------------------------------------------------------

  // Its worker loses the attempt (another took its lease and went away) while the allocator does not answer: whether it
  // still runs cannot be established, so its work is RECOVERING until Orbit Web establishes the attempt is gone.
  const lose = async (employee: string, goal: string): Promise<{ id: string; runId: string; m: MissionDetail }> => {
    const id = await give(employee, goal);
    const running = await until(id, (x) => root(x).state === "RUNNING");
    const [run] = await h.sql("SELECT id FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND state IN ('starting', 'running')", [accountId, root(running).id]);
    assert.ok(run !== undefined);
    sandbox.findFails = true;
    const runId = String(run.id);
    await h.sql("UPDATE workforce.runs SET lease_owner = 'a-worker-that-went-away', lease_until = now() - interval '1 minute' WHERE id = $1", [runId]);
    const m = await until(id, (x) => root(x).state === "RECOVERING");
    assert.equal((await h.sql("SELECT state FROM workforce.runs WHERE id = $1", [runId]))[0]?.state, "unknown");
    return { id, runId, m };
  };
  const runsOf = (assignmentId: string) => h.sql("SELECT state, waiting_code, waiting_reason FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY attempt_no", [accountId, assignmentId]);
  const interrupted = (runId: string) => eventually(async () => (await h.sql("SELECT state FROM workforce.runs WHERE id = $1", [runId]))[0]?.state, (state) => state === "interrupted");

  test("work whose last attempt may still run somewhere is not retried beside it: a retry is refused until Orbit Web establishes that attempt is gone -- then it runs", async () => {
    const { id, runId, m } = await lose("Tuan", "[part:hold] Run until stopped.");
    try {
      const r = await b.send("POST", `/api/assignments/${root(m).id}/retry`, undefined, ifMatch(root(m).version));
      assert.deepEqual([r.status, (r.body as { error?: { code?: string } }).error?.code], [409, "attempt_unknown"], JSON.stringify(r.body));
      assert.deepEqual((await runsOf(root(m).id)).map((x) => x.state), ["unknown"], "no second attempt was asked for");
      const open = await h.sql("SELECT kind FROM workforce.decisions WHERE account_id = $1 AND assignment_id = $2 AND state = 'open'", [accountId, root(m).id]);
      assert.equal(open.length, 1, "the person's item that says what happened stays open");
    } finally {
      sandbox.findFails = false;
    }
    // Orbit Web establishes the attempt is gone: reconciliation exits RECOVERING cleanly into BLOCKED (retryable).
    await interrupted(runId);
    const settled = await until(id, (x) => root(x).state === "BLOCKED");
    const gone = root(settled);
    assert.equal(gone.state, "BLOCKED");
    const r = await b.send("POST", `/api/assignments/${gone.id}/retry`, undefined, ifMatch(gone.version));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await until(id, (x) => root(x).state === "RUNNING");
    await cancel(id);
  });

  test("work resumed while whether its last attempt still runs is not established waits for that attempt, saying so -- and starts once it is gone", async () => {
    const { id, runId, m } = await lose("Hoa", "[part:hold] Run until stopped.");
    try {
      await act(root(m), "pause");
      const paused = await until(id, (x) => root(x).state === "PAUSED");
      await act(root(paused), "resume");
      const waiting = await eventually(async () => (await runsOf(root(m).id))[1], (x) => x?.state === "waiting_for_resources");
      assert.equal(waiting?.waiting_code, "previous_attempt");
      assert.match(String(waiting?.waiting_reason), /could not be established/, "it says the previous attempt's end is not known -- not that it is stopping");
    } finally {
      sandbox.findFails = false;
    }
    await interrupted(runId);
    await until(id, (x) => root(x).state === "RUNNING");
    await cancel(id);
  });

  // ---- work liveness self-healing (REVIEWING recovery, orphaned CANCELLING, idle QUEUED sweep) -------------------------

  test("a lead stuck in REVIEWING after a pre-start interrupted review attempt self-heals automatically and completes the review", async () => {
    const id = await give("Lan", "[pausewake] Recover REVIEWING lead after pre-start interruption.");
    let m = await until(id, (x) => root(x).state === "WAITING_FOR_SUBORDINATES" && part(x, "pw")?.state === "RUNNING");
    // Hold Lan in REVIEWING manually after Minh hands in: simulate an already-interrupted pre-start review attempt
    // (the exact crash window when Orbit Web restarts while REVIEWING is starting and the allocator is unreachable).
    await act(root(m), "pause");
    await until(id, (x) => root(x).state === "PAUSED");
    gate("pw").open();
    m = await until(id, (x) => part(x, "pw").state === "AWAITING_ACCEPTANCE");
    await handled("work.team", "HandoffSubmitted", part(m, "pw").id);
    const leadId = root(m).id;
    const leadRow = (await h.sql("SELECT fence FROM workforce.assignments WHERE account_id = $1 AND id = $2", [accountId, leadId]))[0];
    const leadFence = Number(leadRow?.fence ?? 0) + 1;
    await h.sql(
      "UPDATE workforce.assignments SET state = 'REVIEWING', paused_from = NULL, paused_reason = NULL, paused_waiting_on = NULL, reason = NULL, waiting_on = NULL, fence = $2, version = version + 1 WHERE account_id = $1 AND id = $3",
      [accountId, leadFence, leadId],
    );
    await h.sql(
      `INSERT INTO workforce.runs (id, account_id, assignment_id, employee_id, attempt_no, state, dispatch_key, fence, requested, priority, started_at, ended_at, detail, created_at, updated_at, purpose, scheduling_class)
       VALUES (gen_random_uuid(), $1, $2, $3, 99, 'interrupted', $4, $5, '{}'::jsonb, 0, NULL, now(), 'Orbit Web stopped while this attempt ran.', now(), now(), 'review', 'REVIEW')`,
      [accountId, leadId, ids.Lan, `${leadId}:99`, leadFence],
    );
    // ExecutionWorker.recover() finds the unsettled interrupted REVIEWING attempt and self-heals it into a fresh review run.
    m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE", 20_000);
    assert.equal(part(m, "pw").state, "COMPLETED", "the self-healed review run accepted the part and integrated");
    await cancel(id);
  });

  test("WorkLivenessService settles orphaned CANCELLING assignments and unblocks QUEUED work behind them", async () => {
    const id = await give("Tuan", "[part:hold] Orphaned cancelling work.");
    const running = await until(id, (x) => root(x).state === "RUNNING");
    const assignmentId = root(running).id;
    // Queue a second mission behind Tuan while he holds the first.
    const q = await b.send("POST", "/api/missions", { title: "Queued behind orphan", goal: "Finish quickly.", targetEmployeeId: ids.Tuan, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Correct"] }, key());
    assert.equal(q.status, 202, JSON.stringify(q.body));
    const queuedMissionId = (q.body as MissionAccepted).missionId;
    // Pause and let the live attempt stop cleanly, then plant an orphaned CANCELLING state (still holding reservation)
    // with no active/pending run remaining — simulating a crash after run termination before Work settled CANCELLING.
    await act(root(running), "pause");
    await until(id, (x) => root(x).state === "PAUSED" && root(x).lastRun?.state === "cancelled");
    await h.sql(
      "UPDATE workforce.assignments SET state = 'CANCELLING', paused_from = NULL, paused_reason = NULL, paused_waiting_on = NULL, waiting_on = 'run_stop', fence = fence + 1, version = version + 1 WHERE account_id = $1 AND id = $2",
      [accountId, assignmentId],
    );
    const liveness = h.app.get(WorkLivenessService);
    const swept = await liveness.sweep();
    assert.ok(swept.settledCancelling >= 1, "orphaned CANCELLING was settled");
    await until(id, (x) => root(x).state === "CANCELLED", 15_000);
    // Once CANCELLING settles and releases the reservation, the queued mission behind Tuan starts and finishes.
    await until(queuedMissionId, (x) => root(x).state === "AWAITING_ACCEPTANCE", 20_000);
    await cancel(queuedMissionId);
  });
});
