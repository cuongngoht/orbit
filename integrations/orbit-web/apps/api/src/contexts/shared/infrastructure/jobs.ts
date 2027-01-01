// DURABLE JOBS (0.8.2): what Orbit Web does in the background and must not lose to a restart -- evaluating an incoming
// event, sending a delivery, syncing a mailbox, the daily maintenance -- kept as rows of workforce.jobs, never in memory.
//
// A job is ENQUEUED once per (account, kind, dedup key): enqueuing the same key again is no new job, so a replayed event
// or a doubled request makes one. Enqueued inside the caller's transaction, it exists exactly when what asked for it
// does. A worker CLAIMS due jobs with FOR UPDATE SKIP LOCKED (two workers never take one job) under a LEASE: a token of
// that claim and a time longer than the handler's deadline. Only the holder of the token settles the job, so an
// answer that comes after the deadline -- the job already given up on, or claimed again -- changes nothing.
//
// A try whose OUTCOME NOBODY KNOWS -- it outran its deadline (an abort is only a request: it may still be acting), its
// worker stopped (its lease ran out), or the owner tried again a job whose worker stopped -- makes the next try
// `reclaimed`: a handler with an effect outside Orbit Web keeps an ATTEMPT row of its own (in its owner's table),
// committed before the call and settled after, and a reclaimed try that finds an attempt with no outcome never sends
// again -- it leaves it for a person to reconcile. A try given up on keeps its worker's slot until it really ends.
//
// The dedup key holds while the job's row is kept: a finished job is removed by the retention sweep after a while, so
// what must happen once for ever is held by its owner's own record (an execution, a delivery), never by the job alone.
//
// A failure is tried again after a growing pause (with jitter); after its last attempt the job is DEAD: kept with its
// reason, recorded on its account's chain, listed for the owner, and tried again only by the owner's act (recorded too).
// What it was for is told so, in the same transaction (a handler's `dead`): nothing is left waiting for a job that will
// not run again by itself.
// A handler may also DEFER (a provider said "retry after"): no attempt is spent. Finished jobs are removed by the
// retention sweep after a while; a dead one stays until it is requeued.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { systemContext, type GovernanceContext } from "../../../modules/auth/principal.js";

export const JOB_STATES = ["ready", "leased", "retry_wait", "done", "dead", "cancelled"] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface JobRecord {
  id: string;
  accountId: string;
  kind: string;
  dedupKey: string;
  state: JobState;
  payload: Record<string, unknown>;
  runAt: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface JobContext {
  // Aborted at the handler's deadline: whatever it does after is not waited for, and settles nothing.
  signal: AbortSignal;
  // This try is the job's n-th (from 1).
  attempt: number;
  // Nobody knows how the try before this one ended (it outran its deadline, or its worker stopped): an effect it may
  // have started is the handler's to find in its own attempt rows -- never to repeat blindly.
  reclaimed: boolean;
}

// Done (nothing), or not now: tried again at `deferUntil`, the attempt not counted (a provider's "retry after").
export type JobOutcome = undefined | { deferUntil: string };

export interface JobHandler {
  kind: string;
  // (0.9.1) Whose work it is: the company's, unless it says it is the account's own. Nothing of a company being deleted is
  // begun (company-fence.ts), and its jobs go with it; the account's own go on.
  of?: "account";
  // The longest one try may take; the lease is longer.
  deadlineMs: number;
  maxAttempts?: number;
  handle(job: JobRecord, ctx: JobContext): Promise<JobOutcome | void>;
  // The job died (its last attempt failed, or its worker stopped during it): what it was for is moved on -- in the
  // transaction that makes it dead, once that is recorded -- never left waiting for a try that will not come. A failure
  // here is logged, and the job is dead and recorded all the same.
  dead?(job: JobRecord, why: string): Promise<void>;
}

export interface EnqueueOptions {
  runAt?: string;
  maxAttempts?: number;
}

const DEFAULT_MAX_ATTEMPTS = 8;
const SWEEP_MS = 1000;
const BATCH = 8;
const LEASE_MARGIN_MS = 30_000;
// How long a shutdown waits for tries still running (one given up on may ignore its abort).
const SHUTDOWN_GRACE_MS = 10_000;
const KIND = /^[a-z][a-z0-9_.-]{0,63}$/;
// A job somebody here may begin: one of the account's own kinds ($2), or any of a company nobody is deleting.
const THEIRS_TO_RUN = `(kind = ANY($2) OR ${notDeleting("jobs.account_id")})`;
// (The table allows twice as much: its check reads the payload as PostgreSQL prints it, with spaces.)
const MAX_PAYLOAD_BYTES = 8192;

// The pause before the next try: 5 s, 10 s, 20 s ... at most an hour, with a quarter of jitter either way.
export const backoffMs = (attempts: number, random: () => number = Math.random): number => Math.round(Math.min(3_600_000, 5000 * 2 ** Math.max(0, attempts - 1)) * (0.75 + random() * 0.5));

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
// What a failure said, with anything shaped like a credential masked: it is kept, logged and listed for the owner.
const brief = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 1000);
const isDeferral = (o: JobOutcome | void): o is { deferUntil: string } => o !== undefined && o !== null && typeof (o as { deferUntil?: unknown }).deferUntil === "string";

export const jobOf = (r: Row): JobRecord => ({
  id: String(r.id),
  accountId: String(r.account_id),
  kind: String(r.kind),
  dedupKey: String(r.dedup_key),
  state: String(r.state) as JobState,
  payload: r.payload as Record<string, unknown>,
  runAt: iso(r.run_at),
  attempts: Number(r.attempts),
  maxAttempts: Number(r.max_attempts),
  lastError: r.last_error === null ? null : String(r.last_error),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  finishedAt: isoOrNull(r.finished_at),
});

@Injectable()
export class JobQueue implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("Jobs");
  private readonly handlers = new Map<string, JobHandler>();
  private readonly running = new Set<Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  register(handler: JobHandler): void {
    if (!KIND.test(handler.kind)) throw new Error(`a job kind is a lowercase word: ${handler.kind}`);
    if (this.handlers.has(handler.kind)) throw new Error(`job kind ${handler.kind} is handled twice`);
    this.handlers.set(handler.kind, handler);
  }

  // Every kind of work somebody here does.
  kinds(): string[] {
    return [...this.handlers.keys()];
  }

  // Those that are the account's own, never its company's.
  accountKinds(): string[] {
    return [...this.handlers.values()].filter((h) => h.of === "account").map((h) => h.kind);
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => this.kick(), SWEEP_MS);
    this.timer.unref();
    this.kick();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    await this.sweeping?.catch(() => undefined);
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...this.running]), new Promise((r) => (grace = setTimeout(r, SHUTDOWN_GRACE_MS)))]);
    clearTimeout(grace);
  }

  // One job of `kind` for this key -- the one already there when the key was enqueued before (whatever became of it).
  // In the caller's transaction when there is one; the worker is woken once it commits.
  async enqueue(accountId: string, kind: string, dedupKey: string, payload: Record<string, unknown>, o: EnqueueOptions = {}): Promise<{ id: string; created: boolean }> {
    if (!KIND.test(kind)) throw new Error(`a job kind is a lowercase word: ${kind}`);
    if (dedupKey.length === 0 || dedupKey.length > 300) throw new Error("a job's dedup key is 1 to 300 characters");
    if (Buffer.byteLength(jsonParam(payload)) > MAX_PAYLOAD_BYTES) throw new Error(`a job's payload is at most ${MAX_PAYLOAD_BYTES} bytes: keep ids, never content`);
    const at = new Date().toISOString();
    const inserted = await this.db.one(
      `INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'ready', $5, $6, 0, $7, $8, $8) ON CONFLICT (account_id, kind, dedup_key) DO NOTHING RETURNING id`,
      [randomUUID(), accountId, kind, dedupKey, jsonParam(payload), o.runAt ?? at, o.maxAttempts ?? this.handlers.get(kind)?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, at],
    );
    this.db.afterCommit(() => this.kick());
    if (inserted !== null) return { id: String(inserted.id), created: true };
    const existing = await this.db.one("SELECT id FROM workforce.jobs WHERE account_id = $1 AND kind = $2 AND dedup_key = $3", [accountId, kind, dedupKey]);
    return { id: String(existing?.id), created: false };
  }

  // A job not yet started is not wanted any more (what it was for ended): cancelled. A job under way is left to end.
  async cancel(accountId: string, kind: string, dedupKey: string): Promise<boolean> {
    const n = await this.db.run("UPDATE workforce.jobs SET state = 'cancelled', finished_at = now(), updated_at = now() WHERE account_id = $1 AND kind = $2 AND dedup_key = $3 AND state IN ('ready', 'retry_wait')", [accountId, kind, dedupKey]);
    return n > 0;
  }

  // Deferred jobs whose wait condition cleared (e.g., an employee's desk became READY): run now instead of waiting out
  // their defer. Only touches retry_wait rows scheduled in the future; a leased or finished job is untouched.
  async wake(accountId: string, kind: string, dedupKeys: readonly string[]): Promise<number> {
    if (dedupKeys.length === 0) return 0;
    const n = await this.db.run("UPDATE workforce.jobs SET run_at = now(), updated_at = now() WHERE account_id = $1 AND kind = $2 AND dedup_key = ANY($3::text[]) AND state = 'retry_wait' AND run_at > now()", [accountId, kind, [...dedupKeys]]);
    if (n > 0) this.db.afterCommit(() => this.kick());
    return n;
  }

  // Same as wake, matching jobs by a top-level string field in payload (e.g. experienceId).
  async wakePayload(accountId: string, kind: string, field: string, values: readonly string[]): Promise<number> {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(field)) throw new Error(`invalid payload field: ${field}`);
    if (values.length === 0) return 0;
    const n = await this.db.run("UPDATE workforce.jobs SET run_at = now(), updated_at = now() WHERE account_id = $1 AND kind = $2 AND payload->>$3 = ANY($4::text[]) AND state = 'retry_wait' AND run_at > now()", [accountId, kind, field, [...values]]);
    if (n > 0) this.db.afterCommit(() => this.kick());
    return n;
  }

  // (0.9.1) How many of the account's company's are in a worker's hands now: none is begun of a company being deleted, and
  // those that had begun before are left to end.
  async companysUnderWay(accountId: string): Promise<number> {
    const row = await this.db.one("SELECT count(*) AS n FROM workforce.jobs WHERE account_id = $1 AND state = 'leased' AND lease_until > now() AND kind <> ALL($2)", [accountId, this.accountKinds()]);
    return Number(row?.n ?? 0);
  }

  // (0.9.1) Work that must never be left undone, and does no harm done twice at once: its job is due again now, with every
  // attempt, whatever became of it -- and, `taken`, even out of the hands of a worker (a process that is gone, at a start).
  async beginAgain(accountId: string, kind: string, dedupKey: string, taken = false): Promise<boolean> {
    const n = await this.db.run(
      `UPDATE workforce.jobs SET state = 'ready', attempts = 0, run_at = now(), lease_token = NULL, lease_until = NULL, finished_at = NULL, updated_at = now()
        WHERE account_id = $1 AND kind = $2 AND dedup_key = $3 AND state = ANY($4)`,
      [accountId, kind, dedupKey, ["done", "dead", "cancelled", ...(taken ? ["leased"] : [])]],
    );
    if (n > 0) this.db.afterCommit(() => this.kick());
    return n > 0;
  }

  async get(accountId: string, id: string): Promise<JobRecord | null> {
    const row = await this.db.one("SELECT * FROM workforce.jobs WHERE account_id = $1 AND id = $2", [accountId, id]);
    return row === null ? null : jobOf(row);
  }

  // The account's jobs of `kind` under these keys, by key (a key enqueued once is one job).
  async byKeys(accountId: string, kind: string, keys: readonly string[]): Promise<Map<string, JobRecord>> {
    if (keys.length === 0) return new Map();
    const rows = await this.db.query("SELECT * FROM workforce.jobs WHERE account_id = $1 AND kind = $2 AND dedup_key = ANY($3::text[])", [accountId, kind, [...keys]]);
    return new Map(rows.map((r) => [String(r.dedup_key), jobOf(r)]));
  }

  // The account's dead jobs, newest first.
  async dead(accountId: string, limit = 100): Promise<JobRecord[]> {
    return (await this.db.query("SELECT * FROM workforce.jobs WHERE account_id = $1 AND state = 'dead' ORDER BY updated_at DESC, id LIMIT $2", [accountId, limit])).map(jobOf);
  }

  // The owner tries a dead job again: its attempts start over, its last reason kept until the next try says otherwise.
  async requeue(ctx: GovernanceContext, accountId: string, id: string): Promise<JobRecord | null> {
    return this.db.tx(async () => {
      const row = await this.db.one("UPDATE workforce.jobs SET state = 'ready', attempts = 0, run_at = now(), updated_at = now(), finished_at = NULL WHERE account_id = $1 AND id = $2 AND state = 'dead' RETURNING *", [accountId, id]);
      if (row === null) return null;
      const job = jobOf(row);
      await this.audit.record(ctx, { type: "job.requeued", outcome: "requeued", accountId, data: { jobId: job.id, kind: job.kind } });
      this.db.afterCommit(() => this.kick());
      return job;
    });
  }

  // Runs a sweep now (or right after the one under way).
  kick(): void {
    if (this.stopped) return;
    if (this.sweeping !== null) {
      this.again = true;
      return;
    }
    this.sweeping = this.sweep()
      .catch((err: unknown) => this.logger.error(`a job sweep failed: ${brief(err)}`))
      .finally(() => {
        this.sweeping = null;
        if (this.again && !this.stopped) {
          this.again = false;
          this.kick();
        }
      });
  }

  // Resolves once no job of a handled kind is due or under way (tests; a clean shutdown).
  async drained(timeoutMs = 10_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      await this.sweeping;
      await Promise.allSettled([...this.running]);
      const row = await this.db.one("SELECT count(*) AS n FROM workforce.jobs WHERE kind = ANY($1) AND ((state IN ('ready', 'retry_wait') AND run_at <= now()) OR state = 'leased') AND " + THEIRS_TO_RUN, [[...this.handlers.keys()], this.accountKinds()]);
      if (Number(row?.n ?? 0) === 0 && this.running.size === 0) return;
      if (Date.now() > until) throw new Error("jobs are still due or under way");
      this.kick();
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  private async sweep(): Promise<void> {
    const kinds = [...this.handlers.keys()];
    if (kinds.length === 0) return;
    for (;;) {
      if (this.stopped) return;
      const free = BATCH - this.running.size;
      if (free <= 0) return;
      const claimed = await this.claim(kinds, free);
      if (claimed.length === 0) return;
      for (const c of claimed) this.start(c);
    }
  }

  // Due jobs -- ready, waiting out a pause, or leased by a worker whose lease ran out with an attempt left -- taken under
  // fresh leases (one token each). A job's lease outlives its handler's deadline, so only a stopped worker's job is ever
  // taken from a lease; one on its last attempt never is (the reap makes it dead).
  private async claim(kinds: string[], limit: number): Promise<{ job: JobRecord; token: string; reclaimed: boolean }[]> {
    await this.reap(kinds);
    const leaseSecs = kinds.map((k) => ((this.handlers.get(k)?.deadlineMs ?? 0) + LEASE_MARGIN_MS) / 1000);
    const rows = await this.db.query(
      `WITH due AS (
         SELECT id, kind, state AS was FROM workforce.jobs
         WHERE kind = ANY($1) AND ((state IN ('ready', 'retry_wait') AND run_at <= now()) OR (state = 'leased' AND lease_until < now() AND attempts < max_attempts)) AND ${THEIRS_TO_RUN}
         ORDER BY run_at, id LIMIT $3 FOR UPDATE SKIP LOCKED
       ), lease AS (SELECT * FROM unnest($1::text[], $4::double precision[]) AS l(kind, secs))
       UPDATE workforce.jobs j SET state = 'leased', lease_token = gen_random_uuid(), lease_until = now() + make_interval(secs => lease.secs),
         attempts = j.attempts + 1, updated_at = now()
       FROM due JOIN lease ON lease.kind = due.kind WHERE j.id = due.id RETURNING j.*, due.was`,
      [kinds, this.accountKinds(), limit, leaseSecs],
    );
    return rows.map((r) => ({ job: jobOf(r), token: String(r.lease_token), reclaimed: String(r.was) === "leased" || r.uncertain === true }));
  }

  // A job whose worker stopped during its LAST attempt is not run again: dead, for the owner to look at -- one at a time,
  // each with its record in the same transaction.
  private async reap(kinds: string[]): Promise<void> {
    const why = "its worker stopped during its last attempt";
    for (;;) {
      const reaped = await this.db.tx(async () => {
        const row = await this.db.one(
          `UPDATE workforce.jobs SET state = 'dead', lease_token = NULL, lease_until = NULL, updated_at = now(), last_error = $3, uncertain = true
           WHERE id = (SELECT id FROM workforce.jobs WHERE kind = ANY($1) AND state = 'leased' AND lease_until < now() AND attempts >= max_attempts AND ${THEIRS_TO_RUN} ORDER BY lease_until, id LIMIT 1 FOR UPDATE SKIP LOCKED)
           RETURNING *`,
          [kinds, this.accountKinds(), why],
        );
        if (row === null) return false;
        await this.recordDead(jobOf(row), why);
        await this.toldDead(jobOf(row), why);
        return true;
      });
      if (!reaped) return;
    }
  }

  private start(c: { job: JobRecord; token: string; reclaimed: boolean }): void {
    const p = this.run(c).finally(() => this.running.delete(p));
    this.running.add(p);
  }

  private async run({ job, token, reclaimed }: { job: JobRecord; token: string; reclaimed: boolean }): Promise<void> {
    const handler = this.handlers.get(job.kind) as JobHandler;
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<"deadline">((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve("deadline");
      }, handler.deadlineMs);
    });
    const handling = Promise.resolve().then(() => handler.handle(job, { signal: controller.signal, attempt: job.attempts, reclaimed }));
    const settleFailed = (why: string, uncertain: boolean) => this.failed(job, token, why, uncertain).catch((e: unknown) => this.logger.error(`job ${job.id} (${job.kind}) could not be settled: ${brief(e)}`));
    try {
      const first = await Promise.race([handling.then((outcome) => ({ outcome }), (err: unknown) => ({ err })), deadline]);
      if (first === "deadline") {
        // Given up on, and nobody knows what it did: the next try is told so. It keeps its slot until it really ends.
        await settleFailed(`it did not end within ${handler.deadlineMs} ms`, true);
        await handling.catch(() => undefined);
        return;
      }
      if ("err" in first) throw first.err;
      if (isDeferral(first.outcome)) await this.defer(job, token, first.outcome.deferUntil);
      else await this.done(job, token);
    } catch (err) {
      await settleFailed(brief(err), false);
    } finally {
      clearTimeout(timer);
    }
  }

  private async done(job: JobRecord, token: string): Promise<void> {
    await this.db.run("UPDATE workforce.jobs SET state = 'done', uncertain = false, lease_token = NULL, lease_until = NULL, finished_at = now(), updated_at = now() WHERE id = $1 AND lease_token = $2 AND state = 'leased'", [job.id, token]);
  }

  private async defer(job: JobRecord, token: string, until: string): Promise<void> {
    await this.db.run("UPDATE workforce.jobs SET state = 'retry_wait', uncertain = false, attempts = GREATEST(attempts - 1, 0), run_at = $3, lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1 AND lease_token = $2 AND state = 'leased'", [job.id, token, until]);
  }

  // A try failed: paused and tried again -- or, its last attempt spent, DEAD and recorded on its account's chain.
  // `uncertain`: nobody knows what the try did (it outran its deadline), which the next try is told.
  private async failed(job: JobRecord, token: string, why: string, uncertain: boolean): Promise<void> {
    if (job.attempts < job.maxAttempts) {
      const at = new Date(Date.now() + backoffMs(job.attempts)).toISOString();
      const n = await this.db.run("UPDATE workforce.jobs SET state = 'retry_wait', uncertain = $5, run_at = $3, last_error = $4, lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1 AND lease_token = $2 AND state = 'leased'", [job.id, token, at, why, uncertain]);
      if (n > 0) this.logger.warn(`job ${job.kind} ${job.id} failed (attempt ${job.attempts} of ${job.maxAttempts}), tried again at ${at}: ${why}`);
      return;
    }
    await this.db.tx(async () => {
      const n = await this.db.run("UPDATE workforce.jobs SET state = 'dead', uncertain = $4, last_error = $3, lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1 AND lease_token = $2 AND state = 'leased'", [job.id, token, why, uncertain]);
      if (n === 0) return;
      await this.recordDead(job, why);
      await this.toldDead(job, why);
    });
  }

  // What the dead job was for, told -- in a savepoint: a hook that fails leaves the job dead and recorded all the same.
  private async toldDead(job: JobRecord, why: string): Promise<void> {
    const handler = this.handlers.get(job.kind);
    const dead = handler?.dead;
    if (handler === undefined || dead === undefined) return;
    await this.db.tx(() => dead.call(handler, job, why)).catch((err: unknown) => this.logger.error(`job ${job.kind} ${job.id} died, and what it was for could not be told: ${brief(err)}`));
  }

  private async recordDead(job: JobRecord, why: string): Promise<void> {
    this.logger.error(`job ${job.kind} ${job.id} is dead after ${job.attempts} attempt(s): ${why}`);
    await this.audit.record(systemContext("orbit-web", job.accountId), { type: "job.dead", outcome: "dead", accountId: job.accountId, data: { jobId: job.id, kind: job.kind, attempts: job.attempts, cause: why.slice(0, 300) } });
  }
}
