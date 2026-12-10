// PENDING REVIEWS (0.8.2), end to end through HTTP on PostgreSQL with scripted employees: GET /api/reviews/pending lists
// every hand-in that waits for a decision across the account's missions -- who decides it, the revision, since when, and
// where its review stands in the backend's own facts: a lead's review held for resources says admission's words, new work
// held back for it says why it stays queued, a paused lead waits for a person, and a mission's result is the person's,
// with its Needs me item. Another account sees none of it.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type AssignmentView, type EmployeeDetail, type MissionAccepted, type MissionDetail, type MissionList, type PendingReview, type PendingReviews, type ResourceSummary, type RuntimeConnection } from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { ClarificationsService } from "../../src/contexts/work/application/clarifications.service.js";
import { PendingReviewsQueries } from "../../src/contexts/work/application/pending-reviews.queries.js";
import { Db } from "../../src/infra/db/db.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ENV = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300", ORBIT_WEB_CAPACITY_CPU: "16", ORBIT_WEB_CAPACITY_MEMORY: "64g", ORBIT_WEB_CAPACITY_RESERVE_CPU: "0%", ORBIT_WEB_CAPACITY_RESERVE_MEMORY: "0%" };
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let n = 0;
const key = () => ({ "idempotency-key": `pending-reviews-${Date.now()}-${(n += 1)}` });
const LIGHT = DEFAULT_PRESETS[0]?.profile;
// The lead is bigger than its team and than the new work around it: 2 CPUs (+ 0.5 of model plane) against 1 (+ 0.5).
const LEAD = { ...LIGHT, presetId: null, cpuMillis: 2000 };

// What a transaction saw, carried out of it as it is rolled back: rows written in it are never seen by anybody else.
class RolledBack extends Error {
  constructor(readonly seen: unknown) {
    super("rolled back on purpose");
  }
}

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

describe("pending reviews: every hand-in waiting for a decision, who decides it and why it waits", () => {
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
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  const part = (m: MissionDetail, unit: string): AssignmentView => m.assignments.find((a) => a.unitKey === unit) as AssignmentView;
  const give = async (to: string, goal: string): Promise<string> => {
    const made = await b.send("POST", "/api/missions", { title: goal.slice(0, 40), goal, targetEmployeeId: ids[to], whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, key());
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return (made.body as MissionAccepted).missionId;
  };
  const pending = async (browser: Browser = b): Promise<PendingReviews> => {
    const r = await browser.get("/api/reviews/pending");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as PendingReviews;
  };
  const reviewOf = (p: PendingReviews, assignmentId: string): PendingReview | undefined => p.reviews.find((r) => r.assignmentId === assignmentId);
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
  const busy = async (): Promise<number> => Number((await h.sql("SELECT count(*)::int AS n FROM workforce.runs WHERE account_id = $1 AND state IN ('requested', 'waiting_for_resources', 'starting', 'running', 'unknown')", [accountId]))[0]?.n ?? 0);
  const quiet = () => eventually(busy, (x) => x === 0, 30_000);

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: ENV });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Pending reviews office" })).status, 200);
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const p = t.prompt;
        const work = /\[nw:([a-z0-9-]+)\]/.exec(p);
        if (work !== null) {
          await gates.wait(`nw:${work[1]}`);
          await t.call("write_file", { path: "/output/report.md", content: `# ${work[1]}\n` });
          await t.call("submit_handoff", { summary: `Did ${work[1]}.` });
          return;
        }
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
            { key: "a", employee: "Lan", title: "Part A", goal: `[${round}:a] Part A.`, deliverables: ["a.md"] },
            { key: "b", employee: "Hoa", title: "Part B", goal: `[${round}:b] Part B.`, deliverables: ["b.md"] },
          ];
          const r = await t.call("delegate", { parts });
          if (r.isError) problems.push(r.text);
          return;
        }
        const lines = p.split("\n").filter((l) => /^- [ab]: /.test(l));
        for (const l of lines.filter((x) => x.includes("awaiting acceptance"))) await t.call("review_unit", { part: (l.match(/^- ([ab]):/) as RegExpMatchArray)[1], decision: "accept" });
        if (lines.some((l) => !l.includes("awaiting acceptance") && !l.includes(", completed"))) return;
        await t.call("write_file", { path: "/output/report.md", content: "# Report\n" });
        await t.call("submit_handoff", { summary: "Integrated the parts." });
      }),
    });
    await hire("Mai", true);
    for (const name of ["Lan", "Hoa", "Binh"]) await hire(name);
    for (const name of ["Lan", "Hoa"]) assert.equal((await b.send("POST", `/api/employees/${ids.Mai}/delegation-grants`, { target: { kind: "employee", employeeId: ids[name] }, note: "leads the team in this test" })).status, 201);
  });

  after(async () => {
    await h?.close();
  });

  test("a lead's review held for resources says admission's words; new work held back for it says why it stays queued; another account sees none of it", async () => {
    // 3.5 CPUs: the two parts (1.5 each) run side by side; once one hands in, its lead's review (2.5) does not fit beside
    // the other -- while the new work (1.5) would.
    await budget({ maxConcurrent: 8, cpuMillis: 3500 });
    const id = await give("Mai", "[plan:r1] Two parts, a review that must wait.");
    const started = await eventually(() => mission(id), (x) => ["a", "b"].every((k) => part(x, k)?.state === "RUNNING"), 30_000);
    assert.deepEqual(problems, []);
    const newWork = await give("Binh", "[nw:binh] New work beside the team.");
    assert.equal((await pending()).reviews.length, 0, "nothing is handed in yet");
    gates.release("r1:a");
    const a = part(started, "a").id;
    const held = await eventually(pending, (p) => reviewOf(p, a)?.status.code === "waiting_for_resources" && p.heldNewWork.some((w) => w.missionId === newWork), 30_000);
    const review = reviewOf(held, a) as PendingReview;
    assert.equal(review.missionId, id);
    assert.equal(review.title, "Part A");
    assert.deepEqual(review.producer, { employeeId: ids.Lan, name: "Lan" });
    assert.deepEqual(review.reviewer, { kind: "employee", employeeId: ids.Mai, name: "Mai", assignmentId: root(started).id });
    assert.equal(review.handoff?.revision, 1);
    assert.equal(review.waitingSince, review.handoff?.submittedAt);
    assert.equal(review.run?.purpose, "review");
    assert.equal(review.run?.waitingCode, "budget_cpu");
    assert.ok((review.run?.waitingReason ?? "") !== "", "admission said why");
    assert.equal(review.status.text, `Its review waits for resources: ${(review.run?.waitingReason ?? "").replace(/[.\s]+$/, "")}.`, "admission's words, as they are");
    assert.deepEqual(review.needsPerson, []);
    assert.equal(held.total, 1);
    const w = held.heldNewWork.find((x) => x.missionId === newWork);
    assert.ok(w !== undefined);
    assert.equal(w.employeeName, "Binh");
    assert.match(w.reason, /held for 1 review of handed-in work that can start \(Mai\)/);
    assert.ok(held.heldTotal >= 1);
    assert.ok(held.version > 0);
    // Why that new work stays queued is said where the work is listed, and on its mission: admission's words on its run.
    const listed = ((await b.get("/api/missions?state=open")).body as MissionList).missions.find((x) => x.id === newWork);
    assert.equal(listed?.assignment.state, "ASSIGNED");
    assert.deepEqual([listed?.admission?.runState, listed?.admission?.waitingCode], ["waiting_for_resources", "reserved_for_reviews"]);
    assert.equal(listed?.nextAction, `Binh has not started yet. ${listed?.admission?.waitingReason ?? ""}`);
    assert.match(listed?.admission?.waitingReason ?? "", /held for 1 review of handed-in work that can start \(Mai\)/);
    assert.equal((await mission(newWork)).admission?.waitingCode, "reserved_for_reviews");
    assert.equal((await mission(id)).admission?.waitingCode, "budget_cpu", "the lead's review run waits too, with its own reason");
    // Another account: none of it.
    const stranger = await pending(await h.as("stranger"));
    assert.deepEqual([stranger.reviews, stranger.total, stranger.heldNewWork, stranger.heldTotal], [[], 0, [], 0]);
    // b hands in: the review runs, the lead integrates, and the mission's result is the person's to review -- its Needs
    // me item beside it.
    gates.release("r1:b");
    const done = await eventually(() => mission(id), (x) => root(x)?.state === "AWAITING_ACCEPTANCE", 30_000);
    const owner = await eventually(pending, (p) => reviewOf(p, root(done).id) !== undefined && reviewOf(p, a) === undefined, 30_000);
    const result = reviewOf(owner, root(done).id) as PendingReview;
    assert.deepEqual(result.reviewer, { kind: "owner" });
    assert.equal(result.status.code, "owner_review");
    assert.equal(result.run, null);
    assert.deepEqual(result.producer, { employeeId: ids.Mai, name: "Mai" });
    assert.ok(result.needsPerson.some((x) => x.kind === "acceptance"), JSON.stringify(result.needsPerson));
    gates.release("nw:binh");
    await accept(id);
    await accept(newWork);
    await quiet();
    assert.equal((await pending()).total, 0);
    const ran = ((await b.get("/api/missions?state=closed")).body as MissionList).missions.find((x) => x.id === newWork);
    assert.equal(ran?.admission, null, "nothing waits once it ran");
  });

  test("a paused lead: its part's hand-in waits for a person to resume it, said with nothing asked of the lead", async () => {
    await budget({ maxConcurrent: 8, cpuMillis: 16000 });
    const id = await give("Mai", "[plan:r2] Two parts, a paused lead.");
    const m = await eventually(() => mission(id), (x) => ["a", "b"].every((k) => part(x, k)?.state === "RUNNING"), 30_000);
    const lead = root(m);
    // As a pause left it: the wake a's hand-in raises finds its lead not waiting and changes nothing.
    await h.sql("UPDATE workforce.assignments SET state = 'PAUSED', paused_from = 'WAITING_FOR_SUBORDINATES', reason = 'Paused for the audit.' WHERE account_id = $1 AND id = $2", [accountId, lead.id]);
    gates.release("r2:a");
    await eventually(() => mission(id), (x) => part(x, "a")?.state === "AWAITING_ACCEPTANCE", 30_000);
    await h.app.get(EventDispatcher).drained();
    const paused = reviewOf(await pending(), part(m, "a").id) as PendingReview;
    assert.equal(paused.status.code, "lead_paused");
    assert.equal(paused.status.text, "Mai's work is paused: Paused for the audit. Its review starts once a person resumes it.");
    assert.equal(paused.run, null);
    // Back to waiting: nothing asked of it yet, until the sweep wakes it.
    await h.sql("UPDATE workforce.assignments SET state = 'WAITING_FOR_SUBORDINATES', paused_from = NULL, reason = NULL WHERE account_id = $1 AND id = $2", [accountId, lead.id]);
    assert.equal((reviewOf(await pending(), part(m, "a").id) as PendingReview).status.code, "not_requested");
    // Two runs of the lead at once -- a started one a stop was asked of, and one asked for while it ends (one_started_run,
    // one_pending_run): still ONE row for the hand-in, resting on the run it waits with; once the started one goes on, on
    // that one. Written and read in a transaction that is rolled back, so no worker ever sees them.
    const db = h.app.get(Db);
    const reads = await db
      .tx(async () => {
        const run = async (attempt: number, state: string, stop: string | null, code: string | null, reason: string | null): Promise<string> =>
          String(
            (
              await db.one(
                `INSERT INTO workforce.runs (id, account_id, assignment_id, employee_id, attempt_no, state, dispatch_key, fence, requested, purpose, scheduling_class, stop_requested, waiting_code, waiting_reason, waiting_since, created_at, updated_at)
                 VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, gen_random_uuid()::text, 0, '{}'::jsonb, 'review', 'REVIEW', $6, $7, $8, now(), now(), now()) RETURNING id`,
                [accountId, lead.id, ids.Mai as string, attempt, state, stop, code, reason],
              )
            )?.id,
          );
        const started = await run(900, "running", "a person asked it to stop", null, null);
        const asked = await run(901, "waiting_for_resources", null, "employee_running", "Another run of this employee starts first: one run of an employee at a time.");
        const stopping = await h.app.get(PendingReviewsQueries).pending(accountId);
        await db.query("UPDATE workforce.runs SET stop_requested = NULL WHERE account_id = $1 AND id = $2", [accountId, started]);
        const goesOn = await h.app.get(PendingReviewsQueries).pending(accountId);
        throw new RolledBack({ started, asked, stopping, goesOn });
      })
      .catch((err: unknown) => {
        if (err instanceof RolledBack) return err.seen as { started: string; asked: string; stopping: PendingReviews; goesOn: PendingReviews };
        throw err;
      });
    const rowsOf = (p: PendingReviews) => p.reviews.filter((r) => r.assignmentId === part(m, "a").id);
    assert.equal(rowsOf(reads.stopping).length, 1, "one hand-in, one row");
    assert.equal(rowsOf(reads.stopping)[0]?.run?.id, reads.asked);
    assert.equal(rowsOf(reads.stopping)[0]?.status.text, "Its review waits for resources: Another run of this employee starts first: one run of an employee at a time.");
    assert.equal(rowsOf(reads.goesOn).length, 1);
    assert.deepEqual([rowsOf(reads.goesOn)[0]?.run?.id, rowsOf(reads.goesOn)[0]?.run?.stopping, rowsOf(reads.goesOn)[0]?.status.code], [reads.started, false, "reviewing"]);
    assert.equal(Number((await h.sql("SELECT count(*)::int AS n FROM workforce.runs WHERE account_id = $1 AND attempt_no >= 900", [accountId]))[0]?.n), 0, "nothing of it was kept");
    await h.app.get(ClarificationsService).sweep();
    await eventually(() => mission(id), (x) => part(x, "a")?.state === "COMPLETED", 30_000);
    assert.equal(reviewOf(await pending(), part(m, "a").id), undefined, "decided: no longer pending");
    gates.release("r2:b");
    await accept(id);
    await quiet();
  });
});
