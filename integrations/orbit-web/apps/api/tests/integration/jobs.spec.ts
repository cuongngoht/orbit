// DURABLE JOBS (0.8.2), on PostgreSQL: a job is enqueued once per key, in the transaction of what asked for it; two
// workers never take one job; a failed try is tried again after a pause and, after its last attempt, is DEAD -- recorded
// on its account's chain, listed for the owner, and tried again only by the owner's recorded act; a handler may put a
// job off without spending an attempt; a try past its deadline settles nothing; and a job whose worker stopped is
// claimed again and told so -- unless that was its last attempt, which makes it dead. A job that dies, by either road,
// tells its handler what it was for, in the transaction that records the death.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { DeadLetters } from "@orbit-web/contracts";
import { JobQueue, type JobContext, type JobRecord } from "../../src/contexts/shared/infrastructure/jobs.js";
import { Db } from "../../src/infra/db/db.js";
import { AuditService } from "../../src/modules/governance/audit.service.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

describe("durable jobs", () => {
  let h: Harness;
  let db: Db;
  let jobs: JobQueue;
  let accountId: string;

  before(async () => {
    h = await startHarness();
    db = h.app.get(Db);
    jobs = h.app.get(JobQueue);
    accountId = h.accountId as string;
  });

  after(async () => {
    await h?.close();
  });

  const row = async (id: string) => (await h.sql("SELECT state, attempts, max_attempts, last_error, run_at, finished_at, lease_token FROM workforce.jobs WHERE id = $1", [id]))[0] ?? null;
  const recorded = async (type: string, jobId: string) => h.sql("SELECT principal_type, data FROM governance.audit_events WHERE event_type = $1 AND account_id = $2 AND data->>'jobId' = $3", [type, accountId, jobId]);

  test("a job is enqueued once per key, in the transaction of what asked for it: never for a change that rolled back", async () => {
    const ran: string[] = [];
    jobs.register({ kind: "test.echo", deadlineMs: 5000, handle: async (job) => void ran.push(job.id) });
    const first = await jobs.enqueue(accountId, "test.echo", "key-1", { n: 1 });
    const again = await jobs.enqueue(accountId, "test.echo", "key-1", { n: 2 });
    assert.equal(first.created, true);
    assert.deepEqual(again, { id: first.id, created: false }, "the same key is the same job");
    await assert.rejects(
      db.tx(async () => {
        await jobs.enqueue(accountId, "test.echo", "key-2", { n: 3 });
        throw new Error("what asked for it rolls back");
      }),
      /rolls back/,
    );
    assert.equal((await h.sql("SELECT count(*) AS n FROM workforce.jobs WHERE kind = 'test.echo' AND dedup_key = 'key-2'"))[0]?.n, 0);
    await jobs.drained();
    assert.deepEqual(ran, [first.id], "run once");
    const done = await row(first.id);
    assert.equal(done?.state, "done");
    assert.equal(Number(done?.attempts), 1);
    assert.notEqual(done?.finished_at, null);
    assert.equal(done?.lease_token, null);
    await assert.rejects(jobs.enqueue(accountId, "Not A Kind", "k", {}), /lowercase word/);
    await assert.rejects(jobs.enqueue(accountId, "test.echo", "big", { text: "x".repeat(9000) }), /keep ids, never content/);
  });

  test("two workers never take one job, and every job is done once", async () => {
    const taken: { worker: string; id: string }[] = [];
    const handler = (worker: string) => ({
      kind: "test.share",
      deadlineMs: 5000,
      handle: async (job: JobRecord) => {
        taken.push({ worker, id: job.id });
        await new Promise((r) => setTimeout(r, 15));
      },
    });
    jobs.register(handler("first"));
    // A second worker on the same database: another replica of Orbit Web.
    const second = new JobQueue(db, h.app.get(AuditService));
    second.register(handler("second"));
    const ids: string[] = [];
    await db.tx(async () => {
      for (let i = 0; i < 30; i += 1) ids.push((await jobs.enqueue(accountId, "test.share", `share-${i}`, { i })).id);
    });
    jobs.kick();
    second.kick();
    await eventually(async () => taken.length, (n) => n >= 30);
    await jobs.drained();
    await second.drained();
    assert.equal(taken.length, 30, `each job once: ${JSON.stringify(taken.map((t) => t.worker))}`);
    assert.deepEqual([...new Set(taken.map((t) => t.id))].sort(), [...ids].sort());
    const states = await h.sql("SELECT state, attempts FROM workforce.jobs WHERE kind = 'test.share'");
    assert.ok(states.every((s) => s.state === "done" && Number(s.attempts) === 1));
    await second.onApplicationShutdown();
  });

  test("a failed try is tried again after a pause; after its last attempt the job is DEAD, recorded, listed, and tried again only by the owner", async () => {
    let failing = true;
    let succeeded = 0;
    jobs.register({
      kind: "test.flaky",
      deadlineMs: 5000,
      maxAttempts: 2,
      handle: async () => {
        if (failing) throw new Error("the provider answered 503");
        succeeded += 1;
      },
    });
    const { id } = await jobs.enqueue(accountId, "test.flaky", "flaky-1", { ref: "x" });
    const waiting = await eventually(() => row(id), (r) => r?.state === "retry_wait");
    assert.equal(Number(waiting?.attempts), 1);
    assert.equal(waiting?.last_error, "the provider answered 503");
    assert.ok(Date.parse(String(waiting?.run_at)) > Date.now() + 2000, "it waits out a pause before its next try");
    // The pause is over.
    await h.sql("UPDATE workforce.jobs SET run_at = now() WHERE id = $1", [id]);
    jobs.kick();
    const dead = await eventually(() => row(id), (r) => r?.state === "dead");
    assert.equal(Number(dead?.attempts), 2);
    const records = await recorded("job.dead", id);
    assert.equal(records.length, 1, "recorded on the account's chain");
    assert.deepEqual(records[0]?.data, { jobId: id, kind: "test.flaky", attempts: 2, cause: "the provider answered 503" });
    assert.equal(records[0]?.principal_type, "system");

    const owner = h.owner as Browser;
    const listed = ((await owner.get("/api/office/dead-letters")).body as DeadLetters).jobs.find((j) => j.id === id);
    assert.equal(listed?.kind, "test.flaky");
    assert.equal(listed?.error, "the provider answered 503");
    await jobs.drained(1000);
    assert.equal((await row(id))?.state, "dead", "a dead job waits for the owner: nothing tries it on its own");

    failing = false;
    assert.equal((await owner.send("POST", "/api/office/dead-letters/requeue", { kind: "job", jobId: id })).status, 200);
    await eventually(async () => succeeded, (n) => n === 1);
    await eventually(() => row(id), (r) => r?.state === "done");
    assert.deepEqual((await recorded("job.requeued", id)).map((r) => r.principal_type), ["human"]);
    assert.equal((await owner.send("POST", "/api/office/dead-letters/requeue", { kind: "job", jobId: id })).status, 404, "only a dead job is tried again");
    assert.equal((await owner.send("POST", "/api/office/dead-letters/requeue", { kind: "job", jobId: randomUUID() })).status, 404);
  });

  test("a handler may put a job off ('retry after') without spending an attempt", async () => {
    const later = new Date(Date.now() + 3_600_000).toISOString();
    jobs.register({ kind: "test.later", deadlineMs: 5000, handle: async () => ({ deferUntil: later }) });
    const { id } = await jobs.enqueue(accountId, "test.later", "later-1", {});
    const put = await eventually(() => row(id), (r) => r?.state === "retry_wait");
    assert.equal(Number(put?.attempts), 0, "no attempt spent");
    assert.equal(new Date(String(put?.run_at)).toISOString(), later);
    assert.equal(put?.last_error, null);
  });

  test("a try past its deadline is aborted and settles nothing: the job is tried again", async () => {
    let calls = 0;
    let sawAbort: boolean | null = null;
    jobs.register({
      kind: "test.slow",
      deadlineMs: 200,
      handle: async (_job: JobRecord, ctx: JobContext) => {
        calls += 1;
        if (calls > 1) return;
        await new Promise((r) => setTimeout(r, 600));
        sawAbort = ctx.signal.aborted;
      },
    });
    const { id } = await jobs.enqueue(accountId, "test.slow", "slow-1", {});
    const timedOut = await eventually(() => row(id), (r) => r?.state === "retry_wait");
    assert.match(String(timedOut?.last_error), /did not end within 200 ms/);
    await eventually(async () => sawAbort, (v) => v !== null);
    assert.equal(sawAbort, true, "the handler is told to stop");
    const still = await row(id);
    assert.equal(still?.state, "retry_wait", "its late end settled nothing");
    assert.equal(Number(still?.attempts), 1);
  });

  test("a job whose worker stopped is claimed again and told so; one that stopped during its last attempt is dead", async () => {
    const reclaimed: boolean[] = [];
    jobs.register({ kind: "test.reclaim", deadlineMs: 5000, maxAttempts: 3, handle: async (_job: JobRecord, ctx: JobContext) => void reclaimed.push(ctx.reclaimed) });
    // What a worker that stopped mid-try leaves: a lease that ran out.
    const leftOver = randomUUID();
    const lastTry = randomUUID();
    for (const [id, attempts, max] of [
      [leftOver, 1, 3],
      [lastTry, 2, 2],
    ] as const) {
      await h.sql(
        `INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, lease_token, lease_until, created_at, updated_at)
         VALUES ($1, $2, 'test.reclaim', $5, 'leased', '{}', now() - interval '10 minutes', $3, $4, gen_random_uuid(), now() - interval '1 minute', now(), now())`,
        [id, accountId, attempts, max, `left-${id}`],
      );
    }
    jobs.kick();
    await eventually(() => row(leftOver), (r) => r?.state === "done");
    assert.deepEqual(reclaimed, [true], "the handler is told its try before never ended (never resends blindly)");
    assert.equal(Number((await row(leftOver))?.attempts), 2);
    const dead = await eventually(() => row(lastTry), (r) => r?.state === "dead");
    assert.equal(dead?.last_error, "its worker stopped during its last attempt");
    assert.equal((await recorded("job.dead", lastTry)).length, 1);
  });
  test("a job that dies tells its handler what it was for, by either road -- its last try failed, or its worker stopped during it -- and what the handler writes then commits with the death; a handler that fails there leaves nothing of what it wrote, and the job dead and recorded all the same", async () => {
    const told: string[] = [];
    let failing = false;
    jobs.register({ kind: "test.after", deadlineMs: 5000, handle: async () => undefined });
    jobs.register({
      kind: "test.told",
      deadlineMs: 5000,
      maxAttempts: 1,
      handle: async () => {
        throw new Error("the receiver refused it");
      },
      dead: async (job: JobRecord, why: string) => {
        told.push(`${job.dedupKey}: ${why}`);
        await jobs.enqueue(accountId, "test.after", `after-${job.dedupKey}`, {});
        if (failing) throw new Error("the handler could not finish");
      },
    });
    const followUp = async (key: string): Promise<number> => (await h.sql("SELECT id FROM workforce.jobs WHERE account_id = $1 AND kind = 'test.after' AND dedup_key = $2", [accountId, `after-${key}`])).length;

    // Its last try failed.
    const { id: refused } = await jobs.enqueue(accountId, "test.told", "refused", {});
    await eventually(() => row(refused), (r) => r?.state === "dead");
    // Its worker stopped during its last try: the sweep finds its lease run out.
    const stopped = randomUUID();
    await h.sql(
      `INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, lease_token, lease_until, created_at, updated_at)
       VALUES ($1, $2, 'test.told', 'stopped', 'leased', '{}', now() - interval '10 minutes', 1, 1, gen_random_uuid(), now() - interval '1 minute', now(), now())`,
      [stopped, accountId],
    );
    jobs.kick();
    await eventually(() => row(stopped), (r) => r?.state === "dead");
    assert.deepEqual(told, ["refused: the receiver refused it", "stopped: its worker stopped during its last attempt"]);
    assert.deepEqual([await followUp("refused"), await followUp("stopped")], [1, 1], "what the handler wrote commits with the death");

    // Its handler fails while it is told.
    failing = true;
    const { id: broken } = await jobs.enqueue(accountId, "test.told", "broken", {});
    const dead = await eventually(() => row(broken), (r) => r?.state === "dead");
    assert.equal(dead?.last_error, "the receiver refused it");
    assert.equal(told.at(-1), "broken: the receiver refused it");
    assert.equal(await followUp("broken"), 0, "nothing of what a failed handler wrote is kept");
    for (const id of [refused, stopped, broken]) assert.equal((await recorded("job.dead", id)).length, 1, "each death is recorded on the account's chain");
    await jobs.drained();
  });

  test("a try that outran its deadline leaves an outcome nobody knows: the next try is told so, and the late try keeps its slot until it ends", async () => {
    const told: boolean[] = [];
    let lateEnded = false;
    jobs.register({
      kind: "test.outrun",
      deadlineMs: 150,
      handle: async (_job: JobRecord, ctx: JobContext) => {
        told.push(ctx.reclaimed);
        if (told.length > 1) return;
        // A provider call that takes longer than the deadline -- and goes on, whatever the abort says.
        await new Promise((r) => setTimeout(r, 500));
        lateEnded = true;
      },
    });
    const { id } = await jobs.enqueue(accountId, "test.outrun", "outrun-1", {});
    await eventually(() => row(id), (r) => r?.state === "retry_wait");
    await jobs.drained(5000);
    assert.equal(lateEnded, true, "a worker is not idle while a try it gave up on still runs");
    await h.sql("UPDATE workforce.jobs SET run_at = now() WHERE id = $1", [id]);
    jobs.kick();
    await eventually(() => row(id), (r) => r?.state === "done");
    assert.deepEqual(told, [false, true], "the try after one that outran its deadline is told its earlier try may have acted");
  });

  test("a job its worker left on the last attempt, tried again by the owner, is told its earlier try never ended", async () => {
    const told: boolean[] = [];
    jobs.register({ kind: "test.requeued", deadlineMs: 5000, maxAttempts: 1, handle: async (_job: JobRecord, ctx: JobContext) => void told.push(ctx.reclaimed) });
    const id = randomUUID();
    await h.sql(
      `INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, lease_token, lease_until, created_at, updated_at)
       VALUES ($1, $2, 'test.requeued', 'requeued-1', 'leased', '{}', now() - interval '10 minutes', 1, 1, gen_random_uuid(), now() - interval '1 minute', now(), now())`,
      [id, accountId],
    );
    jobs.kick();
    await eventually(() => row(id), (r) => r?.state === "dead");
    assert.equal((await (h.owner as Browser).send("POST", "/api/office/dead-letters/requeue", { kind: "job", jobId: id })).status, 200);
    await eventually(() => row(id), (r) => r?.state === "done");
    assert.deepEqual(told, [true]);
  });

  test("a lease that ran out on the job's last attempt is never claimed again, even before the sweep has made it dead", async () => {
    let ran = 0;
    jobs.register({ kind: "test.lastlease", deadlineMs: 5000, maxAttempts: 2, handle: async () => void (ran += 1) });
    const id = randomUUID();
    await h.sql(
      `INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, lease_token, lease_until, created_at, updated_at)
       VALUES ($1, $2, 'test.lastlease', 'lastlease-1', 'leased', '{}', now() - interval '10 minutes', 2, 2, gen_random_uuid(), now() - interval '1 minute', now(), now())`,
      [id, accountId],
    );
    // The moment between the reap and the claim: nothing has made the job dead yet.
    const q = jobs as unknown as { reap: (kinds: string[]) => Promise<void> };
    q.reap = async () => undefined;
    try {
      jobs.kick();
      await jobs.drained(1000).catch(() => undefined);
      assert.equal(ran, 0, "a job past its last attempt never runs again");
      assert.equal(Number((await row(id))?.attempts), 2);
    } finally {
      delete (q as { reap?: unknown }).reap;
    }
    jobs.kick();
    await eventually(() => row(id), (r) => r?.state === "dead");
  });

  test("what a failed try said is kept and listed with its credentials masked", async () => {
    jobs.register({
      kind: "test.leaky",
      deadlineMs: 5000,
      maxAttempts: 1,
      handle: async () => {
        throw new Error("POST https://svc:hunter2hunter2@hooks.example.test/x answered 401 for Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789");
      },
    });
    const { id } = await jobs.enqueue(accountId, "test.leaky", "leaky-1", {});
    const dead = await eventually(() => row(id), (r) => r?.state === "dead");
    const said = String(dead?.last_error);
    assert.match(said, /answered 401/);
    assert.equal(said.includes("hunter2hunter2"), false, said);
    assert.equal(said.includes("abcdefghijklmnopqrstuvwxyz0123456789"), false, said);
    const listed = ((await (h.owner as Browser).get("/api/office/dead-letters")).body as DeadLetters).jobs.find((j) => j.id === id);
    assert.equal(JSON.stringify(listed).includes("hunter2hunter2"), false);
  });

  test("wake and wakePayload move deferred jobs forward immediately", async () => {
    let calls = 0;
    jobs.register({
      kind: "test.wake",
      deadlineMs: 5000,
      handle: async () => {
        calls += 1;
        if (calls <= 2) return { deferUntil: new Date(Date.now() + 3_600_000).toISOString() };
        return undefined;
      },
    });
    const a = await jobs.enqueue(accountId, "test.wake", "w-key", { tag: "t1" });
    const b = await jobs.enqueue(accountId, "test.wake", "w-payload", { tag: "t2" });
    await eventually(() => row(a.id), (r) => r?.state === "retry_wait");
    await eventually(() => row(b.id), (r) => r?.state === "retry_wait");
    assert.equal(await jobs.wake(accountId, "test.wake", ["w-key"]), 1);
    await eventually(() => row(a.id), (r) => r?.state === "done");
    assert.equal(await jobs.wakePayload(accountId, "test.wake", "tag", ["t2"]), 1);
    await eventually(() => row(b.id), (r) => r?.state === "done");
  });
});

