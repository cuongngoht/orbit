// THE CHAINS FIRST (0.8.2 operational hardening): the admission pass takes the audit chain of every account it works for
// BEFORE any of that account's rows, and never waits for one; releasing an attempt's compute takes the account's chain
// before its budget. Before, the pass locked an account's waiting runs and only then waited for the account's chain to
// record an admission -- while a person's command (a cancel, whose decision is recorded first) held that chain and waited
// for one of those runs (RunRequests.stop): PostgreSQL aborted one of the two for a deadlock, and the person was told
// "something went wrong" (seen once in the full suite, in engine-liveness's clean-up, and in the database's log of others).
//
// Each case makes that meeting happen on purpose, with a side connection that holds the account's chain as a command
// does, then asks for what the command asks for next. The test drives every pass itself: the worker is stopped once the
// employee is hired, so nothing else admits.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { DEFAULT_PRESETS, type EmployeeDetail, type MissionAccepted, type RuntimeConnection } from "@orbit-web/contracts";
import { AdmissionService } from "../../src/contexts/execution/application/admission.service.js";
import { ExecutionWorker } from "../../src/contexts/execution/application/execution.worker.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const OWNER = "admission-lock-order-test";
const POLICY = { agingMinutes: 30, guardMinutes: 60 };
// Long enough that nothing reclaims what this test's passes admit while it runs.
const LEASE_MS = 600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Settled<T> = { ok: true; value: T } | { ok: false; error: string };
const settle = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }),
  );

describe("the chains first: an admission pass never deadlocks with a command that holds an account's chain", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let admission: AdmissionService;
  let runId: string;
  const sandbox = new FakeSandboxProvider();

  const connect = async (): Promise<{ c: pg.Client; pid: number }> => {
    const c = new pg.Client({ connectionString: h.database.url });
    await c.connect();
    return { c, pid: Number((await c.query("SELECT pg_backend_pid() AS pid")).rows[0]?.pid) };
  };
  const blocked = async (pid: number): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid]))[0]?.n);
  const run = async (): Promise<{ state: string; lease_owner: string | null }> => (await h.sql("SELECT state, lease_owner FROM workforce.runs WHERE account_id = $1 AND id = $2", [accountId, runId]))[0] as { state: string; lease_owner: string | null };
  // A side connection holding the account's chain, as a command does from its start (its decision is recorded first).
  const holdingTheChain = async (): Promise<{ c: pg.Client; pid: number }> => {
    const side = await connect();
    await side.c.query("BEGIN");
    await side.c.query("SELECT head_seq FROM governance.audit_chains WHERE id = $1 FOR UPDATE", [`account:${accountId}`]);
    // Whatever it asks for next is granted at once, or refused: never a wait the test could mistake for a turn.
    await side.c.query("SET LOCAL lock_timeout = '500ms'");
    return side;
  };
  const asked = (side: { c: pg.Client }, sql: string, args: unknown[]): Promise<string> =>
    side.c.query(sql, args).then(
      () => "granted",
      (err: unknown) => `refused: ${err instanceof Error ? err.message : String(err)}`,
    );
  // What `work` did while `side` held the chain: answered, or waits on that connection (or neither, in five seconds).
  const whileHeld = async (work: Promise<unknown>, pid: number): Promise<"answered" | "waiting" | "neither"> => {
    let done = false;
    void work.then(() => (done = true));
    for (let i = 0; i < 200; i += 1) {
      if (done) return "answered";
      if ((await blocked(pid)) > 0) return "waiting";
      await sleep(25);
    }
    return "neither";
  };

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1" } });
    b = h.owner as Browser;
    accountId = h.accountId as string;
    admission = h.app.get(AdmissionService);
    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Chains first Co" })).status, 200);
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const hired = await b.send("POST", "/api/employees", {
      name: "Lan",
      profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    const employeeId = (await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY")).id;
    // From here on only this test's own passes admit anything.
    await h.app.get(ExecutionWorker).onModuleDestroy();
    const given = await b.send("POST", "/api/missions", { title: "A report", goal: "Write the report.", targetEmployeeId: employeeId, whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Correct"] }, { "idempotency-key": `chains-first-${Date.now()}` });
    assert.ok(given.status === 201 || given.status === 202, JSON.stringify(given.body));
    const missionId = (given.body as MissionAccepted).missionId;
    const rows = await eventually(
      () => h.sql("SELECT r.id FROM workforce.runs r JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id WHERE r.account_id = $1 AND a.mission_id = $2 AND r.state = 'requested'", [accountId, missionId]),
      (r) => r.length === 1,
    );
    runId = String(rows[0]?.id);
  });

  after(async () => {
    await h?.close();
  });

  test("a pass leaves an account whose chain a command holds wholly alone, and admits its work once the command is done", async () => {
    const side = await holdingTheChain();
    try {
      const passing = settle(admission.pass(OWNER, POLICY, LEASE_MS));
      // It answers at once: it took nothing of the account, so it waits for nothing the command holds. (Before, it locked
      // the waiting run and then waited for the chain to record the admission.)
      assert.equal(await whileHeld(passing, side.pid), "answered");
      const first = await passing;
      assert.ok(first.ok, first.ok ? "" : first.error);
      assert.deepEqual(first.value.admitted, []);
      assert.equal((await run()).state, "requested");
      // What the command takes next -- the run it stops (RunRequests.stop), the office's version, the account's budget --
      // is free.
      assert.equal(await asked(side, "SELECT 1 FROM workforce.runs WHERE account_id = $1 AND id = $2 FOR UPDATE", [accountId, runId]), "granted");
      assert.equal(await asked(side, "UPDATE workforce.office_versions SET version = version + 1 WHERE account_id = $1", [accountId]), "granted");
      assert.equal(await asked(side, "SELECT 1 FROM workforce.budgets WHERE account_id = $1 FOR UPDATE", [accountId]), "granted");
      await side.c.query("COMMIT");
    } finally {
      await side.c.query("ROLLBACK").catch(() => undefined);
      await side.c.end();
    }
    // The command done, the next pass admits the work it left.
    const next = await admission.pass(OWNER, POLICY, LEASE_MS);
    assert.deepEqual(
      next.admitted.map((a) => a.runId),
      [runId],
    );
    assert.deepEqual(await run(), { state: "starting", lease_owner: OWNER });
  });

  test("releasing an attempt's compute takes the account's chain before its budget, as the pass does", async () => {
    assert.equal((await run()).state, "starting");
    const side = await holdingTheChain();
    const releasing = settle(admission.release(accountId, runId, "the test's release"));
    try {
      // It waits for the chain, holding nothing of the account yet ...
      assert.equal(await whileHeld(releasing, side.pid), "waiting");
      // ... so the budget a pass takes after the chain is free. (Before, the release held the budget while it waited for
      // the chain to record.)
      assert.equal(await asked(side, "SELECT 1 FROM workforce.budgets WHERE account_id = $1 FOR UPDATE", [accountId]), "granted");
      await side.c.query("COMMIT");
    } finally {
      await side.c.query("ROLLBACK").catch(() => undefined);
      await side.c.end();
    }
    const released = await releasing;
    assert.ok(released.ok, released.ok ? "" : released.error);
    assert.equal(released.value, true);
    const reservation = (await h.sql("SELECT released_at, release_reason FROM workforce.compute_reservations WHERE account_id = $1 AND run_id = $2", [accountId, runId]))[0];
    assert.ok(reservation?.released_at !== null && reservation?.released_at !== undefined);
    assert.equal(reservation?.release_reason, "the test's release");
  });
});
