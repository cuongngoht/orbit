// MAINTENANCE (0.8.2): what keeps Orbit Web's own records in shape, done by Orbit Web itself for the deployment -- never
// a mission, never anything an employee does.
//
//   every minute       approvals past their time are expired (0.8.1 expired one only when somebody read it), so what
//                      waited on one ends when it should
//   once a UTC day     as durable jobs of the deployment (the system account), one per day however often it restarts:
//     maintenance.retention     removes what is kept only for a while: records of handled events after 30 days (only
//                               those below their consumer's cursor, which is never read again), idempotency keys past
//                               their expiry, finished jobs after 14 days, the Enterprise API's rate windows an hour
//                               past their minute -- never an office event, an audit record, a dead job or a dead
//                               delivery. What it removed is itself recorded.
//     maintenance.audit-verify  checks every audit chain from its first record and moves its checkpoint (a start checks
//                               only what was recorded since)
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import { Db, type Param } from "../../../infra/db/db.js";
import { SYSTEM_ACCOUNT_ID } from "../../../infra/accounts/stores.js";
import { systemContext } from "../../../modules/auth/principal.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { JobQueue } from "./jobs.js";

const DAY_MS = 86_400_000;
export const INBOX_KEPT_DAYS = 30;
export const JOBS_KEPT_DAYS = 14;
const RATE_WINDOWS_KEPT_MS = 3_600_000;
const TICK_MS = 60_000;
const BATCH = 5000;
// At most this many batches of one kind per run: what is left is removed the next day.
const MAX_BATCHES = 200;

export interface RetentionResult {
  inbox: number;
  idempotencyKeys: number;
  jobs: number;
  rateWindows: number;
}

const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);

@Injectable()
export class Maintenance implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("Maintenance");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: "maintenance.retention", deadlineMs: 15 * 60_000, maxAttempts: 3, handle: async () => void (await this.retention()) });
    this.jobs.register({ kind: "maintenance.audit-verify", deadlineMs: 30 * 60_000, maxAttempts: 3, handle: async () => void (await this.audit.checkEveryChainWhole()) });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.ticking?.catch(() => undefined);
  }

  // One round: the approvals due to expire, and today's daily jobs (enqueued once: their key is the day).
  async tick(now = new Date()): Promise<void> {
    if (this.ticking !== null) return this.ticking;
    this.ticking = this.round(now).finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private async round(now: Date): Promise<void> {
    try {
      for (let i = 0; i < 20 && (await this.approvals.expireDue(now.toISOString(), 100)) === 100; i += 1);
    } catch (err) {
      this.logger.error(`approvals past their time could not be expired: ${brief(err)}`);
    }
    try {
      const day = now.toISOString().slice(0, 10);
      await this.jobs.enqueue(SYSTEM_ACCOUNT_ID, "maintenance.retention", day, { day });
      await this.jobs.enqueue(SYSTEM_ACCOUNT_ID, "maintenance.audit-verify", day, { day });
    } catch (err) {
      this.logger.error(`today's maintenance could not be scheduled: ${brief(err)}`);
    }
  }

  // What is kept only for a while, removed in batches (never one long transaction).
  async retention(now = new Date()): Promise<RetentionResult> {
    const inboxBefore = new Date(now.getTime() - INBOX_KEPT_DAYS * DAY_MS).toISOString();
    const jobsBefore = new Date(now.getTime() - JOBS_KEPT_DAYS * DAY_MS).toISOString();
    // A handled event's record, once its consumer's cursor is past the event: nothing reads it again.
    const inbox = await this.batched(
      `DELETE FROM workforce.consumer_inbox WHERE (consumer_id, event_id) IN (
         SELECT i.consumer_id, i.event_id FROM workforce.consumer_inbox i
         JOIN workforce.consumer_registrations r ON r.consumer_id = i.consumer_id
         JOIN workforce.events e ON e.id = i.event_id
         WHERE i.outcome = 'done' AND i.processed_at < $1 AND ((e.txid IS NULL AND e.seq <= r.legacy_seq) OR e.txid < r.cursor_xid)
         LIMIT ${BATCH})`,
      [inboxBefore],
    );
    const idempotencyKeys = await this.batched(
      `DELETE FROM workforce.idempotency_keys WHERE (account_id, actor, operation, key) IN (
         SELECT account_id, actor, operation, key FROM workforce.idempotency_keys WHERE expires_at < $1 LIMIT ${BATCH})`,
      [now.toISOString()],
    );
    const jobs = await this.batched(`DELETE FROM workforce.jobs WHERE id IN (SELECT id FROM workforce.jobs WHERE state IN ('done', 'cancelled') AND finished_at < $1 LIMIT ${BATCH})`, [jobsBefore]);
    // A key's, an account's or an address's count of a minute long past: its next request starts a window again.
    const rateWindows = await this.batched(
      `DELETE FROM enterprise.rate_windows WHERE (account_id, key) IN (SELECT account_id, key FROM enterprise.rate_windows WHERE window_start < $1 LIMIT ${BATCH})`,
      [new Date(now.getTime() - RATE_WINDOWS_KEPT_MS).toISOString()],
    );
    const result = { inbox, idempotencyKeys, jobs, rateWindows };
    if (inbox + idempotencyKeys + jobs + rateWindows > 0) {
      this.logger.log(`retention removed ${inbox} handled-event record(s), ${idempotencyKeys} expired idempotency key(s), ${jobs} finished job(s), ${rateWindows} rate window(s)`);
      await this.audit.record(systemContext("orbit-web", null), { type: "maintenance.retention", outcome: "removed", accountId: null, data: { ...result, inboxBefore, jobsBefore } });
    }
    return result;
  }

  private async batched(sql: string, params: readonly Param[]): Promise<number> {
    let total = 0;
    for (let i = 0; i < MAX_BATCHES; i += 1) {
      const n = await this.db.run(sql, params);
      total += n;
      if (n < BATCH) break;
    }
    return total;
  }
}
