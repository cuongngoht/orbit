// THE ORDER A TRANSACTION TAKES ITS LOCKS IN (0.8.2 operational hardening): the account's audit chain first, then the
// office's version (AuditService.holdChain). A person's command that moved the office's version and only then recorded
// itself on the chain could wait for the chain while holding the version -- and whoever held the chain and then moved the
// version (any command that records before it touches the office) waited for it: PostgreSQL aborted one of the two for a
// deadlock, and the person was told "something went wrong" (found in the records spec: an objective made while a mission
// was being accepted).
//
// Each case below makes that meeting happen on purpose, with two side connections: one holds the office's version while
// the command starts; a second takes the chain, then asks for the version; the first lets go. A command that holds the
// chain FIRST waits for the second in turn, never each for the other.
//
// (0.9.0) And who is only NAMED is never waited for: a command that changes an employee or a department takes that row
// first and others after it, and whoever holds one of those others may be writing a row that names the employee. Found in
// the e-mail tools' spec: an employee archived while their accepted work was being put on their desk. The work itself is
// named by whatever is recorded of it, by whoever holds the chain then: a person's decision on it holds the chain first.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { DEFAULT_PRESETS, type Department, type EmployeeDetail, type MissionAccepted, type ObjectiveDetail, type RuntimeConnection } from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });

describe("the audit chain first, then what it is about, then the office's version: a person's command never deadlocks with one that records first", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  const sandbox = new FakeSandboxProvider();
  // Who is at work, by what their brief says, and is at it until the test has them do something.
  const atWork = new Map<string, ToolCaller>();

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100" } });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t) => {
        atWork.set(/\[at:(\w+)\]/.exec(t.prompt)?.[1] ?? "", t);
        await new Promise(() => undefined);
      }),
    });
    b = h.owner as Browser;
    accountId = h.accountId as string;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Lock order Co" })).status, 200);
  });

  after(async () => {
    await h?.close();
  });

  const connect = async (): Promise<{ c: pg.Client; pid: number }> => {
    const c = new pg.Client({ connectionString: h.database.url });
    await c.connect();
    return { c, pid: Number((await c.query("SELECT pg_backend_pid() AS pid")).rows[0]?.pid) };
  };
  const blocked = (pid: number) => h.sql("SELECT count(*) AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid]);
  const waiting = (pid: number) => h.sql("SELECT cardinality(pg_blocking_pids($1)) AS n", [pid]);

  // `act` runs while the office's version is held by one side connection; a second then takes the chain and asks for the
  // version. Answers what the command answered and what the second connection's own work came to.
  async function meet(act: () => Promise<Reply>): Promise<{ reply: Reply; other: string }> {
    const holder = await connect();
    const recorder = await connect();
    try {
      await holder.c.query("BEGIN");
      await holder.c.query("UPDATE workforce.office_versions SET version = version + 1 WHERE account_id = $1", [accountId]);
      const reply = act();
      // The command waits for the version the holder keeps.
      await eventually(() => blocked(holder.pid), (r) => Number(r[0]?.n) > 0, 10_000);
      // The second connection records first, as a command that records before it touches the office does.
      await recorder.c.query("BEGIN");
      await recorder.c.query("SET LOCAL lock_timeout = '20s'");
      const other = recorder.c
        .query("SELECT head_seq FROM governance.audit_chains WHERE id = $1 FOR UPDATE", [`account:${accountId}`])
        .then(() => recorder.c.query("UPDATE workforce.office_versions SET version = version + 1 WHERE account_id = $1", [accountId]))
        .then(() => recorder.c.query("COMMIT"))
        .then(
          () => "committed",
          async (err: unknown) => {
            await recorder.c.query("ROLLBACK").catch(() => undefined);
            return `refused: ${err instanceof Error ? err.message : String(err)}`;
          },
        );
      await eventually(() => waiting(recorder.pid), (r) => Number(r[0]?.n) > 0, 10_000);
      await holder.c.query("COMMIT");
      return { reply: await reply, other: await other };
    } finally {
      await holder.c.query("ROLLBACK").catch(() => undefined);
      await holder.c.end();
      await recorder.c.end();
    }
  }

  test("making an objective, changing it and giving it a key result: each waits its turn, none is aborted for a deadlock", async () => {
    const made = await meet(() => b.send("POST", "/api/objectives", { title: "Grow the pipeline", scope: "company", cadence: "manual" }));
    assert.equal(made.reply.status, 201, JSON.stringify(made.reply.body));
    assert.equal(made.other, "committed");
    const obj = made.reply.body as ObjectiveDetail;

    const changed = await meet(() => b.send("PATCH", `/api/objectives/${obj.objective.id}`, { description: "Ten new leads a month." }, ifMatch(obj.objective.version)));
    assert.equal(changed.reply.status, 200, JSON.stringify(changed.reply.body));
    assert.equal(changed.other, "committed");

    const kr = await meet(() => b.send("POST", `/api/objectives/${obj.objective.id}/key-results`, { title: "Leads", metricKind: "manual", startValue: 0, targetValue: 10, unit: "leads", weight: 1 }));
    assert.ok(kr.reply.status === 200 || kr.reply.status === 201, JSON.stringify(kr.reply.body));
    assert.equal(kr.other, "committed");

    const evaluated = await meet(() => b.send("POST", `/api/objectives/${obj.objective.id}/evaluate`, {}));
    assert.ok(evaluated.reply.status === 200 || evaluated.reply.status === 201, JSON.stringify(evaluated.reply.body));
    assert.equal(evaluated.other, "committed");
  });

  // A side connection holds what the command takes second; once the command waits for it, the side connection asks for
  // the row the command took first, the way the database does for a row that names it (a foreign key: FOR KEY SHARE).
  // Answers what the command answered, and what the side connection's own work came to.
  async function named<T>(holds: string, names: string, act: () => Promise<T>): Promise<{ reply: T; other: string }> {
    const side = await connect();
    try {
      await side.c.query("BEGIN");
      assert.equal((await side.c.query(holds)).rowCount, 1);
      const reply = act();
      await eventually(() => blocked(side.pid), (r) => Number(r[0]?.n) > 0, 10_000);
      const other = await side.c.query(names).then(
        async (r) => {
          await side.c.query("COMMIT");
          return `read ${r.rowCount}`;
        },
        async (err: unknown) => {
          await side.c.query("ROLLBACK");
          return `refused: ${err instanceof Error ? err.message : String(err)}`;
        },
      );
      return { reply: await reply, other };
    } finally {
      await side.c.end();
    }
  }

  // A department, and who works in it.
  async function staffed(name: string, ...people: string[]): Promise<{ dept: Department; staff: EmployeeDetail[] }> {
    const dept = (await b.send("POST", "/api/office/departments", { name })).body as Department;
    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections[0] as RuntimeConnection;
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const staff: EmployeeDetail[] = [];
    for (const person of people) {
      const r = await b.send("POST", "/api/employees", {
        name: person,
        departmentId: dept.id,
        profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
        resources: DEFAULT_PRESETS[0]?.profile,
        skipProbation: true,
        skipReason: "a test employee",
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      staff.push(r.body as EmployeeDetail);
    }
    return { dept, staff };
  }

  // A piece of work of theirs: they are at it, or it waits behind the one they are at.
  const gives = async (employeeId: string, word: string): Promise<{ id: string; row: string }> => {
    const given = await b.send("POST", "/api/missions", { title: word, goal: `[at:${word}] The numbers.`, targetEmployeeId: employeeId, whenBusy: "enqueue", deliverables: [], acceptanceCriteria: [] }, { "idempotency-key": `lock-order-${word}` });
    assert.ok(given.status === 201 || given.status === 202, JSON.stringify(given.body));
    const id = (given.body as MissionAccepted).assignmentId;
    return { id, row: `SELECT version, state FROM workforce.assignments WHERE account_id = '${accountId}' AND id = '${id}'` };
  };
  const isAt = (word: string): Promise<ToolCaller> => eventually(async () => atWork.get(word), (t) => t !== undefined, 20_000) as Promise<ToolCaller>;

  test("an employee archived while something that names them is written, and a department while work names it: neither waits for the other", async () => {
    const { dept, staff } = await staffed("Reports", "Lan", "Binh");
    const [lan, binh] = staff as [EmployeeDetail, EmployeeDetail];
    const employee = (id: string) => `workforce.employees WHERE account_id = '${accountId}' AND id = '${id}'`;

    // As the desk's publisher: it holds the sandbox, and its publication names the employee.
    const archived = await named(`SELECT 1 FROM workforce.sandboxes WHERE account_id = '${accountId}' AND employee_id = '${lan.id}' FOR UPDATE`, `SELECT 1 FROM ${employee(lan.id)} FOR KEY SHARE`, () => b.send("POST", `/api/employees/${lan.id}/employment`, { command: "archive", reason: "left the company" }, ifMatch(lan.version)));
    assert.deepEqual([archived.other, archived.reply.status], ["read 1", 200], JSON.stringify(archived.reply.body));

    // As a claim of the department's other member: it holds the employee, and the assignment it writes names the department.
    const closed = await named(`SELECT 1 FROM ${employee(binh.id)} FOR NO KEY UPDATE`, `SELECT 1 FROM workforce.departments WHERE account_id = '${accountId}' AND id = '${dept.id}' FOR KEY SHARE`, () => b.send("POST", `/api/office/departments/${dept.id}/archive`, { moveTo: null }, ifMatch(dept.version)));
    assert.deepEqual([closed.other, closed.reply.status], ["read 1", 200], JSON.stringify(closed.reply.body));
  });

  // Whatever is recorded of a piece of work names it, by whoever holds the chain then.
  test("work that is handed over, called off or given on to a team while something is recorded of it: neither waits for the other", async () => {
    const { dept, staff } = await staffed("Sales", "Mai", "Nam", "Oanh");
    const [mai, nam, oanh] = staff as [EmployeeDetail, EmployeeDetail, EmployeeDetail];
    const appointed = await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: dept.id, employeeId: mai.id, reason: "leads the sales" });
    assert.equal(appointed.status, 201, JSON.stringify(appointed.body));
    const whileRecorded = <T>(work: { row: string }, act: () => Promise<T>): Promise<{ reply: T; other: string }> => named(`SELECT head_seq FROM governance.audit_chains WHERE id = 'account:${accountId}' FOR UPDATE`, `${work.row} FOR KEY SHARE`, act);
    const decides = async (work: { id: string; row: string }, what: string, body: Record<string, unknown>): Promise<unknown[]> => {
      const version = Number((await h.sql(work.row))[0]?.version);
      const { other, reply } = await whileRecorded(work, () => b.send("POST", `/api/assignments/${work.id}/${what}`, body, ifMatch(version)));
      return [other, reply.status, (reply.body as { state?: string }).state ?? reply.body];
    };

    await gives(nam.id, "first");
    await isAt("first");
    assert.deepEqual(await decides(await gives(nam.id, "second"), "cancel", { reason: "Not needed." }), ["read 1", 200, "CANCELLED"]);
    assert.deepEqual(await decides(await gives(nam.id, "third"), "hand-over", { employeeId: oanh.id }), ["read 1", 200, "QUEUED"]);

    const quarter = await gives(mai.id, "quarter");
    const lead = await isAt("quarter");
    const planned = await whileRecorded(quarter, () => lead.call("delegate", { parts: [{ key: "north", employee: "Nam", title: "The north", goal: "[at:north] Its numbers." }] }));
    assert.deepEqual([planned.other, planned.reply.isError], ["read 1", false], planned.reply.text);
  });
});
