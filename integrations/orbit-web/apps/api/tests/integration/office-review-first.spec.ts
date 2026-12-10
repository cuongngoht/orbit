// REVIEW FIRST (0.8.2), end to end through HTTP on PostgreSQL with scripted employees: a lead reviews a part's hand-in as
// soon as it arrives -- never only once an unrelated part still being worked on has ended -- and its review is admitted
// before new work, whatever path that work came by and however long it has waited. A review that could start holds the
// capacity it needs: new work that would fit beside it waits (`reserved_for_reviews`, said on its run), and starts once
// the review has. A review a person must do holds nothing. A lead whose wake was lost is woken by the sweep, which also
// runs once at start. And no hand-in or lead's decision slips past an admission pass in progress: each waits on the
// barrier the pass holds, so a pass sees a review whole or not at all.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { DEFAULT_PRESETS, type AssignmentView, type EmployeeDetail, type MissionAccepted, type MissionDetail, type ObjectiveDetail, type ResourceSummary, type RuntimeConnection, type ScheduleView } from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SYSTEM_ACCOUNT } from "../../src/contexts/execution/application/resources.service.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { deferredOwnerActor, systemActor } from "../../src/contexts/shared/application/commands.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { ClarificationsService } from "../../src/contexts/work/application/clarifications.service.js";
import { MissionsService } from "../../src/contexts/work/application/missions.service.js";
import { SchedulesService } from "../../src/contexts/work/application/schedules.service.js";
import type { MissionOrigin } from "../../src/contexts/work/domain/origin.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

// A host with room for many attempts at once: the account's budget is what holds them.
const ENV = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300", ORBIT_WEB_CAPACITY_CPU: "16", ORBIT_WEB_CAPACITY_MEMORY: "64g", ORBIT_WEB_CAPACITY_RESERVE_CPU: "0%", ORBIT_WEB_CAPACITY_RESERVE_MEMORY: "0%" };
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let n = 0;
const key = () => ({ "idempotency-key": `review-first-${Date.now()}-${(n += 1)}` });
const LIGHT = DEFAULT_PRESETS[0]?.profile;
// The lead is bigger than its team and than the new work around it: 2 CPUs (+ 0.5 of model plane) against 1 (+ 0.5).
const LEAD = { ...LIGHT, presetId: null, cpuMillis: 2000 };

// Each employee holds its attempt open until the test lets it hand in.
class Gates {
  private readonly open = new Map<string, () => void>();
  private readonly waits = new Map<string, Promise<void>>();

  wait(name: string): Promise<void> {
    let w = this.waits.get(name);
    if (w === undefined) {
      w = new Promise<void>((resolve) => this.open.set(name, resolve));
      this.waits.set(name, w);
    }
    return w;
  }

  release(name: string): void {
    void this.wait(name);
    this.open.get(name)?.();
  }
}

interface RunRow {
  name: string;
  state: string;
  purpose: string;
  schedulingClass: string;
  waitingCode: string | null;
  waitingReason: string | null;
  waitingSince: string | null;
  startedAt: string | null;
}

describe("review first: a hand-in is reviewed at once, and reviews go before new work", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  const sandbox = new FakeSandboxProvider();
  const gates = new Gates();
  const ids: Record<string, string> = {};
  const problems: string[] = [];

  const hire = async (name: string, canDelegate = false): Promise<void> => {
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const r = await b.send("POST", "/api/employees", {
      name,
      profile: { title: canDelegate ? "Team lead" : "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate, maxAssistants: 0, canHirePermanent: false },
      resources: canDelegate ? LEAD : LIGHT,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids[name] = (await eventually(async () => (await b.get(`/api/employees/${(r.body as EmployeeDetail).id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY")).id;
  };
  const nameOf = (employeeId: string): string => Object.keys(ids).find((k) => ids[k] === employeeId) ?? "?";
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  const part = (m: MissionDetail, unit: string): AssignmentView => m.assignments.find((a) => a.unitKey === unit) as AssignmentView;
  const give = async (to: string, goal: string): Promise<string> => {
    const made = await b.send("POST", "/api/missions", { title: goal.slice(0, 40), goal, targetEmployeeId: ids[to], whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, key());
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return (made.body as MissionAccepted).missionId;
  };
  // The account's runs -- of these missions only, when named.
  const runs = async (missions: string[] | null = null): Promise<RunRow[]> =>
    (
      await h.sql(
        `SELECT r.employee_id, r.state, r.purpose, r.scheduling_class, r.waiting_code, r.waiting_reason, r.waiting_since, r.started_at FROM workforce.runs r
         JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id
         WHERE r.account_id = $1 AND ($2::uuid[] IS NULL OR a.mission_id = ANY($2::uuid[])) ORDER BY r.created_at, r.id`,
        [accountId, missions],
      )
    ).map((r) => ({
      name: nameOf(String(r.employee_id)),
      state: String(r.state),
      purpose: String(r.purpose),
      schedulingClass: String(r.scheduling_class),
      waitingCode: r.waiting_code === null ? null : String(r.waiting_code),
      waitingReason: r.waiting_reason === null ? null : String(r.waiting_reason),
      waitingSince: r.waiting_since === null ? null : new Date(String(r.waiting_since)).toISOString(),
      startedAt: r.started_at === null ? null : new Date(String(r.started_at)).toISOString(),
    }));
  const live = (rs: RunRow[]): string[] => rs.filter((r) => ["starting", "running"].includes(r.state)).map((r) => r.name).sort();
  const runsOf = async (assignmentId: string): Promise<{ purpose: string; schedulingClass: string; state: string }[]> =>
    (await h.sql("SELECT purpose, scheduling_class, state FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY attempt_no", [accountId, assignmentId])).map((r) => ({ purpose: String(r.purpose), schedulingClass: String(r.scheduling_class), state: String(r.state) }));
  const budget = async (set: { maxConcurrent: number; cpuMillis?: number }): Promise<void> => {
    const r = (await b.get("/api/office/resources")).body as ResourceSummary;
    const done = await b.send("PATCH", "/api/office/resources/budget", { cpuMillis: set.cpuMillis ?? r.budget.authorized.cpuMillis, maxConcurrent: set.maxConcurrent }, ifMatch(r.budget.version));
    assert.equal(done.status, 200, JSON.stringify(done.body));
  };
  const accept = async (id: string): Promise<void> => {
    const m = await eventually(() => mission(id), (x) => root(x)?.state === "AWAITING_ACCEPTANCE", 30_000);
    const r = root(m);
    const handed = m.handoffs.find((x) => x.assignmentId === r.id);
    const ok = await b.send("POST", `/api/assignments/${r.id}/accept`, { handoffDigest: handed?.digest }, ifMatch(r.version));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  };
  // Nothing of the account still running or waiting: each test starts from a quiet office.
  const quiet = () => eventually(runs, (rs) => rs.every((r) => !["requested", "waiting_for_resources", "starting", "running", "unknown"].includes(r.state)), 30_000);

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: ENV });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Review-first office" })).status, 200);
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const p = t.prompt;
        // New work: held open until its gate is released, then handed in.
        const work = /\[nw:([a-z0-9-]+)\]/.exec(p);
        if (work !== null) {
          await gates.wait(`nw:${work[1]}`);
          await t.call("write_file", { path: "/output/report.md", content: `# ${work[1]}\n` });
          await t.call("submit_handoff", { summary: `Did ${work[1]}.` });
          return;
        }
        // A part of a lead's plan: the same.
        const tag = /\[(r[0-9]):([a-z])\]/.exec(p);
        if (tag !== null && !p.includes("The parts you gave your team")) {
          await gates.wait(`${tag[1]}:${tag[2]}`);
          await t.call("write_file", { path: `/output/${tag[2]}.md`, content: `part ${tag[2]}\n` });
          await t.call("submit_handoff", { summary: `Part ${tag[2]}.` });
          return;
        }
        const plan = /\[plan:(r[0-9])\]/.exec(p);
        if (plan === null) return;
        const round = plan[1] as string;
        if (!p.includes("The parts you gave your team")) {
          const parts = [
            { key: "a", employee: "Lan", title: "A", goal: `[${round}:a] Part A.`, deliverables: ["a.md"] },
            { key: "b", employee: "Hoa", title: "B", goal: `[${round}:b] Part B.`, deliverables: ["b.md"] },
          ];
          const r = await t.call("delegate", { parts });
          if (r.isError) problems.push(r.text);
          return;
        }
        // A review: decide on every part handed in; integrate once every part ended. (r5's lead decides only once the
        // test lets it.)
        if (round === "r5") await gates.wait("review:r5");
        const lines = p.split("\n").filter((l) => /^- [ab]: /.test(l));
        for (const l of lines.filter((x) => x.includes("awaiting acceptance"))) await t.call("review_unit", { part: (l.match(/^- ([ab]):/) as RegExpMatchArray)[1], decision: "accept" });
        if (lines.some((l) => !l.includes("awaiting acceptance") && !l.includes(", completed"))) return;
        await t.call("write_file", { path: "/output/report.md", content: "# Report\n" });
        await t.call("submit_handoff", { summary: "Integrated the parts." });
      }),
    });
    await hire("Mai", true);
    for (const name of ["Lan", "Hoa", "Binh", "Khoa", "Linh", "Minh", "Nam", "Phuong"]) await hire(name);
    for (const name of ["Lan", "Hoa"]) assert.equal((await b.send("POST", `/api/employees/${ids.Mai}/delegation-grants`, { target: { kind: "employee", employeeId: ids[name] }, note: "leads the team in this test" })).status, 201);
  });

  after(async () => {
    await h?.close();
  });

  test("a part's hand-in is reviewed at once while an unrelated part still runs: each run says why it runs", async () => {
    await budget({ maxConcurrent: 4 });
    const id = await give("Mai", "[plan:r1] Two independent parts.");
    await eventually(runs, (rs) => ["Hoa", "Lan"].every((x) => live(rs).includes(x)), 30_000);
    assert.deepEqual(problems, []);
    gates.release("r1:a");
    // The lead is woken for a's result and accepts it while b is still being worked on.
    const m = await eventually(() => mission(id), (x) => part(x, "a")?.state === "COMPLETED", 30_000);
    assert.equal(part(m, "b").state, "RUNNING", "b never held a's review back");
    const lead = root(m);
    assert.deepEqual(
      (await runsOf(lead.id)).map((r) => [r.purpose, r.schedulingClass]),
      [
        ["work", "NEW_WORK"],
        ["review", "REVIEW"],
      ],
    );
    assert.deepEqual((await runsOf(part(m, "a").id)).map((r) => [r.purpose, r.schedulingClass]), [["work", "NEW_WORK"]], "a lead's part is new work");
    // What a page reads: why the run exists, and its class.
    assert.deepEqual([lead.lastRun?.purpose, lead.lastRun?.schedulingClass], ["review", "REVIEW"]);
    gates.release("r1:b");
    await accept(id);
    await quiet();
  });

  test("with two slots, the lead's review starts before new work that has waited longer -- and that work starts once it ended", async () => {
    await budget({ maxConcurrent: 2 });
    const id = await give("Mai", "[plan:r2] Two parts, two slots.");
    await eventually(runs, (rs) => ["Hoa", "Lan"].every((x) => live(rs).includes(x)), 30_000);
    const older = await give("Binh", "[nw:older] New work given before any part handed in.");
    await eventually(runs, (rs) => rs.some((r) => r.name === "Binh" && r.state === "waiting_for_resources"), 30_000);
    gates.release("r2:a");
    const reviewed = await eventually(() => mission(id), (x) => part(x, "a")?.state === "COMPLETED", 30_000);
    assert.equal(part(reviewed, "b").state, "RUNNING");
    const rs = await runs([id, older]);
    const review = rs.find((r) => r.name === "Mai" && r.purpose === "review") as RunRow;
    const work = rs.find((r) => r.name === "Binh") as RunRow;
    assert.ok(review.startedAt !== null, "the review ran");
    assert.ok(work.waitingSince !== null && review.waitingSince !== null && work.waitingSince < review.waitingSince, "the new work had waited longer");
    assert.ok(work.startedAt === null || work.startedAt > review.startedAt, `the review started first (review ${review.startedAt}, new work ${work.startedAt})`);
    // The review ended (b still runs): the new work takes its slot.
    await eventually(runs, (x) => live(x).includes("Binh"), 30_000);
    gates.release("r2:b");
    gates.release("nw:older");
    await accept(id);
    await accept(older);
    await quiet();
  });

  test("a hand-in waiting for its owner's review holds nothing: new work starts beside it", async () => {
    await budget({ maxConcurrent: 1 });
    const solo = await give("Lan", "[nw:solo] Work its owner reviews.");
    gates.release("nw:solo");
    await eventually(() => mission(solo), (x) => root(x)?.state === "AWAITING_ACCEPTANCE", 30_000);
    await quiet();
    const next = await give("Hoa", "[nw:beside] New work beside an owner's review.");
    await eventually(runs, (rs) => live(rs).includes("Hoa"), 30_000);
    assert.equal(root(await mission(next)).lastRun?.waitingCode ?? null, null);
    gates.release("nw:beside");
    await accept(solo);
    await accept(next);
    await quiet();
  });

  test("a lead whose wake was lost is woken by the sweep (as it is once at start)", async () => {
    await budget({ maxConcurrent: 4 });
    const id = await give("Mai", "[plan:r3] Two parts, a lost wake.");
    const m = await eventually(() => mission(id), (x) => ["a", "b"].every((k) => part(x, k)?.state === "RUNNING"), 30_000);
    const lead = root(m);
    assert.equal(lead.state, "WAITING_FOR_SUBORDINATES");
    // The wake that a's hand-in raises finds its lead not waiting (as a delivery that died would leave it), and changes
    // nothing; the lead is then back to waiting, with a's result undecided and nothing asked of it.
    await h.sql("UPDATE workforce.assignments SET state = 'PAUSED', paused_from = 'WAITING_FOR_SUBORDINATES' WHERE account_id = $1 AND id = $2", [accountId, lead.id]);
    gates.release("r3:a");
    await eventually(() => mission(id), (x) => part(x, "a")?.state === "AWAITING_ACCEPTANCE", 30_000);
    await h.app.get(EventDispatcher).drained();
    await h.sql("UPDATE workforce.assignments SET state = 'WAITING_FOR_SUBORDINATES', paused_from = NULL WHERE account_id = $1 AND id = $2", [accountId, lead.id]);
    assert.deepEqual((await runsOf(lead.id)).map((r) => r.purpose), ["work"], "nothing woke the lead");
    await h.app.get(ClarificationsService).sweep();
    const woken = await eventually(() => mission(id), (x) => part(x, "a")?.state === "COMPLETED", 30_000);
    assert.equal(part(woken, "b").state, "RUNNING");
    assert.deepEqual((await runsOf(lead.id)).map((r) => r.purpose), ["work", "review"]);
    gates.release("r3:b");
    await accept(id);
    await quiet();
  });

  test("new work from every path waits for a review that cannot start yet: the capacity it needs is held for it", async () => {
    // 3.5 CPUs: the lead's two parts (1.5 each) run side by side; once one hands in, its lead's review (2.5) does not fit
    // beside the other -- while any one piece of new work (1.5) would.
    await budget({ maxConcurrent: 8, cpuMillis: 3500 });
    const id = await give("Mai", "[plan:r4] Two parts, a review that must wait.");
    await eventually(runs, (rs) => ["Hoa", "Lan"].every((x) => live(rs).includes(x)), 30_000);
    // New work by every path that gives it: a person, a schedule, an objective's accepted proposal, the CEO conversation,
    // an external system, a trigger rule.
    const made: Record<string, string> = {};
    made.person = await give("Binh", "[nw:person] A person's new work.");
    const schedule = await b.send("POST", "/api/schedules", { name: "Monthly totals", rule: { kind: "monthly", timezone: "UTC", localTime: "08:00", dayOfMonth: 1, period: "previous" }, employeeId: ids.Khoa, mission: { goal: "[nw:schedule] Total the invoices of the period.", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Right"] }, recipients: [] });
    assert.equal(schedule.status, 201, JSON.stringify(schedule.body));
    const s = schedule.body as ScheduleView;
    assert.equal(await h.app.get(SchedulesService).tick(Date.parse(s.next[0]?.dueAt ?? "") + 60_000), 1);
    made.schedule = ((await b.get(`/api/schedules/${s.id}/occurrences`)).body as { missionId: string }[])[0]?.missionId as string;
    const objective = (await b.send("POST", "/api/objectives", { title: "Grow", scope: "company", cadence: "manual" })).body as ObjectiveDetail;
    const proposed = (await b.send("POST", `/api/objectives/${objective.objective.id}/proposals`, { title: "Grow the pipeline", goal: "[nw:objective] Find ten leads.", rationale: "The objective needs them.", target: { kind: "employee", employeeId: ids.Linh } })).body as ObjectiveDetail;
    const decided = await b.send("POST", `/api/objectives/${objective.objective.id}/proposals/${proposed.proposals[0]?.id}/decide`, { decision: "accept", reason: "Go" }, ifMatch(proposed.proposals[0]?.version as number));
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    made.objective = (decided.body as ObjectiveDetail).proposals[0]?.missionId as string;
    const owner = deferredOwnerActor({ kind: "owner", accountId, userId: "u", sessionId: "s", username: "octo", fullName: "Octo", email: "o@x", csrfToken: "c", expiresAt: new Date(Date.now() + 60_000).toISOString() }, `review-first:${Date.now()}`);
    const system = systemActor(accountId, "review-first:test", `review-first:${Date.now()}`);
    const origins: [string, string, ReturnType<typeof systemActor>, MissionOrigin][] = [
      ["ceo_chat", "Minh", owner, { kind: "ceo_chat", conversationId: randomUUID() }],
      ["enterprise", "Nam", system, { kind: "enterprise", serviceAccountId: randomUUID(), requestId: randomUUID(), externalRef: `ext-${randomUUID()}` }],
      ["trigger", "Phuong", system, { kind: "trigger", ruleId: randomUUID(), executionId: randomUUID(), eventId: randomUUID(), grantId: randomUUID(), causalDepth: 1 }],
    ];
    for (const [kind, to, actor, origin] of origins) {
      const answer = await h.app.get(MissionsService).create(actor, { title: `From ${kind}`, goal: `[nw:${kind.replace("_", "-")}] Work from ${kind}.`, targetEmployeeId: ids[to], whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, `review-first-${kind}-${Date.now()}`, origin);
      assert.equal(answer.status, 201, JSON.stringify(answer.body));
      made[kind] = (answer.body as MissionAccepted).missionId;
    }
    const NEW = ["Binh", "Khoa", "Linh", "Minh", "Nam", "Phuong"];
    await eventually(runs, (rs) => NEW.every((x) => rs.some((r) => r.name === x && r.state === "waiting_for_resources")), 30_000);
    // a hands in: its run ends and frees 1.5 CPUs -- enough for any one piece of new work, not for the review.
    gates.release("r4:a");
    const mine = () => runs([id, ...Object.values(made)]);
    // Every piece of new work held for the review, and the review itself waiting for the CPU the running part holds (the
    // first pass after the hand-in may hold the new work for a review whose run is not asked for yet).
    const held = await eventually(mine, (rs) => NEW.every((x) => rs.some((r) => r.name === x && r.waitingCode === "reserved_for_reviews")) && rs.some((r) => r.name === "Mai" && r.purpose === "review" && r.waitingCode === "budget_cpu"), 30_000);
    assert.deepEqual(live(held), ["Hoa"], "nothing new started beside the part still running");
    for (const r of held.filter((x) => NEW.includes(x.name))) {
      assert.deepEqual([r.purpose, r.schedulingClass, r.state], ["work", "NEW_WORK", "waiting_for_resources"], r.name);
      assert.match(r.waitingReason ?? "", /held for 1 review of handed-in work that can start \(Mai\)/);
    }
    // What a page reads on the work that waits.
    const person = root(await mission(made.person as string));
    assert.deepEqual([person.lastRun?.purpose, person.lastRun?.schedulingClass, person.lastRun?.waitingCode], ["work", "NEW_WORK", "reserved_for_reviews"]);
    // b hands in: the review starts first, then the new work as the review frees what it held.
    gates.release("r4:b");
    await eventually(() => mission(id), (x) => root(x)?.state === "AWAITING_ACCEPTANCE", 30_000);
    const after = await mine();
    const reviewRun = after.find((r) => r.name === "Mai" && r.purpose === "review" && r.startedAt !== null) as RunRow;
    for (const x of NEW) {
      const r = after.find((y) => y.name === x) as RunRow;
      assert.ok(r.startedAt === null || (reviewRun.startedAt !== null && r.startedAt > reviewRun.startedAt), `${x} started after the review`);
    }
    for (const kind of Object.keys(made)) gates.release(`nw:${kind.replace("_", "-")}`);
    await accept(id);
    for (const m of Object.values(made)) await accept(m);
    await quiet();
  });

  test("concurrent scheduling cannot pass the allocation barrier: a hand-in, and its lead's decision on it, made while an admission pass runs wait for that pass and commit nothing before it ends", async () => {
    await budget({ maxConcurrent: 4, cpuMillis: 8000 });
    // A pass in progress, as PostgreSQL sees one: the capacity row held FOR UPDATE for the pass's whole transaction
    // (AdmissionService.pass -> ResourcesService.capacity(true)), by a side connection the test ends.
    const passRunning = async (): Promise<{ pid: number; end: () => Promise<void> }> => {
      const c = new pg.Client({ connectionString: h.database.url });
      await c.connect();
      const pid = Number((await c.query("SELECT pg_backend_pid() AS pid")).rows[0]?.pid);
      await c.query("BEGIN");
      await c.query("SELECT 1 FROM workforce.capacity WHERE account_id = $1 FOR UPDATE", [SYSTEM_ACCOUNT]);
      return {
        pid,
        end: async () => {
          await c.query("COMMIT");
          await c.end();
        },
      };
    };
    // What waits on that pass at the barrier (the fence a hand-in or a lead's decision takes first), as PostgreSQL says it.
    const atTheBarrier = async (pid: number): Promise<string[]> =>
      (await h.sql("SELECT query FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid])).map((r) => String(r.query)).filter((q) => /FROM workforce\.capacity WHERE account_id = \$1 FOR SHARE/.test(q));
    const id = await give("Mai", "[plan:r5] Two parts, a pass in progress.");
    let m = await eventually(() => mission(id), (x) => root(x)?.state === "WAITING_FOR_SUBORDINATES" && part(x, "a")?.state === "RUNNING" && part(x, "b")?.state === "RUNNING", 30_000);
    const a = part(m, "a");
    const handedIn = async (): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM workforce.handoffs WHERE account_id = $1 AND assignment_id = $2", [accountId, a.id]))[0]?.n);

    // a hands in while a pass runs: the hand-in waits at the barrier, and nothing of it is committed until the pass ends.
    let pass = await passRunning();
    try {
      gates.release("r5:a");
      await eventually(() => atTheBarrier(pass.pid), (q) => q.length === 1, 10_000);
      assert.equal(await handedIn(), 0, "no hand-in committed while the pass runs");
      assert.equal(part(await mission(id), "a").state, "RUNNING");
    } finally {
      await pass.end();
    }
    m = await eventually(() => mission(id), (x) => part(x, "a")?.state === "AWAITING_ACCEPTANCE", 10_000);
    assert.equal(await handedIn(), 1, "made whole once the pass ended");

    // The lead's review runs (b still being worked on); its decision, made while another pass runs, waits the same way.
    await eventually(() => runsOf(root(m).id), (rs) => rs.some((r) => r.purpose === "review" && r.state === "running"), 30_000);
    pass = await passRunning();
    try {
      gates.release("review:r5");
      await eventually(() => atTheBarrier(pass.pid), (q) => q.length === 1, 10_000);
      assert.equal(part(await mission(id), "a").state, "AWAITING_ACCEPTANCE", "no decision committed while the pass runs");
    } finally {
      await pass.end();
    }
    await eventually(() => mission(id), (x) => part(x, "a")?.state === "COMPLETED", 10_000);
    assert.equal(part(await mission(id), "b").state, "RUNNING");
    assert.deepEqual(problems, []);
    gates.release("r5:b");
    await accept(id);
    await quiet();
  });
});
