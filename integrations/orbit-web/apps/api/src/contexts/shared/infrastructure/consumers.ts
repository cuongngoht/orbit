// THE DISPATCHER: delivers the outbox journal to its consumers -- at least once, applied once. A consumer handles an
// event in ONE transaction with the row that says it did (`workforce.consumer_inbox`, primary key consumer × event):
// two replicas that pick the same event both write that row, the second waits for the first to commit and then finds
// it done, and does nothing. A rolled-back handling leaves the row as it was, so the event is delivered again.
//
// (0.8.2) What the dispatcher knows survives a restart. A handler that fails leaves its inbox row RETRYING -- how many
// times it failed, why, and when it is tried again (a growing pause with jitter); after MAX_ATTEMPTS it is DEAD,
// recorded on its account's chain and listed for the owner, who may try it again (recorded too). Neither ever holds up
// the events after it.
//
// Each consumer is REGISTERED once: the consumers 0.8.1 ran by the migration that brought this in (with what they had
// not handled yet), any other at the end of the journal as it stood when this process started -- a consumer a release
// adds begins with what happens from then on, and never replays history. Each keeps a CURSOR on the ids of the
// transactions that wrote the events: below it, every event of its kinds has its row. The cursor never passes the
// oldest transaction still open, so an event committed late can never land below it (a sequence number is taken at the
// insert, not at the commit, and promises no such thing). A pass reads what is past the cursor, and the retries that
// are due, instead of a window of days. (Events from before 0.8.2 carry no transaction id: a closed set, read past its
// own sequence number.)
//
// Rebuilding a read model never goes through here: consumers are the effects (claiming work, admitting runs, preparing
// sandboxes), and a read is computed from the write tables.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import type { IntegrationEvent, IntegrationEventType } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, type Row } from "../../../infra/db/db.js";
import { systemContext, type GovernanceContext } from "../../../modules/auth/principal.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { eventOf, Outbox } from "./outbox.js";
import { redactSecrets } from "../../../infra/security/redact.js";

export interface Consumer {
  id: string;
  types: readonly IntegrationEventType[];
  // Runs inside the transaction that records the event as handled.
  handle(event: IntegrationEvent): Promise<void>;
}

// An event a consumer gave up on, as the owner sees it: which consumer, which event, how often it failed and why.
export interface DeadDelivery {
  consumerId: string;
  eventId: string;
  eventType: string;
  missionId: string | null;
  attempts: number;
  error: string | null;
  failedAt: string;
}

export const MAX_ATTEMPTS = 8;
const BATCH = 50;
const POLL_MS = 500;

// The pause before try n+1: 0.5 s, 1 s, 2 s ... at most a minute, with a quarter of jitter either way.
export const retryDelayMs = (attempts: number, random: () => number = Math.random): number => Math.round(Math.min(60_000, 250 * 2 ** attempts) * (0.75 + random() * 0.5));

// What a failure said, with anything shaped like a credential masked (it is kept, logged and listed for the owner).
const brief = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500);

// A consumer's events still to take that it has no row for: past its cursor (or, from before 0.8.2, past its legacy
// sequence number), of its kinds. $1: the kinds, $2: the consumer.
const UNSEEN = `FROM workforce.events e, workforce.consumer_registrations r
  WHERE r.consumer_id = $2 AND e.type = ANY($1)
    AND ((e.txid IS NULL AND e.seq > r.legacy_seq) OR e.txid >= r.cursor_xid)
    AND NOT EXISTS (SELECT 1 FROM workforce.consumer_inbox i WHERE i.consumer_id = $2 AND i.event_id = e.id)
    AND ${notDeleting("e.account_id")}`;

@Injectable()
export class EventDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("EventDispatcher");
  private readonly consumers: Consumer[] = [];
  private readonly registered = new Set<string>();
  // The oldest transaction open when this process first registered a consumer: where an unregistered one begins.
  private startXid: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Outbox) outbox: Outbox,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {
    outbox.onAppended(() => this.wake());
  }

  register(consumer: Consumer): void {
    if (this.consumers.some((c) => c.id === consumer.id)) throw new Error(`consumer ${consumer.id} is registered twice`);
    this.consumers.push(consumer);
  }

  // The consumers known at start are registered before the first request is served.
  async onApplicationBootstrap(): Promise<void> {
    await this.ensureRegistered().catch((err: unknown) => this.logger.error(`the consumers could not be registered yet: ${brief(err)}`));
    this.timer = setInterval(() => this.wake(), POLL_MS);
    this.timer.unref();
    this.wake();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    await this.running?.catch(() => undefined);
  }

  // Runs a pass now (or right after the one under way).
  wake(): void {
    if (this.stopped) return;
    if (this.running !== null) {
      this.again = true;
      return;
    }
    this.running = this.pass()
      .catch((err: unknown) => this.logger.error(`a dispatch pass failed: ${brief(err)}`))
      .finally(() => {
        this.running = null;
        if (this.again && !this.stopped) {
          this.again = false;
          this.wake();
        }
      });
  }

  // Resolves once no event waits for any consumer -- a retry waiting out its pause still waits (tests; a clean shutdown).
  async drained(timeoutMs = 10_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      await this.running;
      if ((await this.pending()) === 0) return;
      if (Date.now() > until) throw new Error("events are still waiting for their consumers");
      this.wake();
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  // The account's deliveries a consumer gave up on, newest first.
  async dead(accountId: string, limit = 100): Promise<DeadDelivery[]> {
    const rows = await this.db.query(
      `SELECT i.consumer_id, i.event_id, e.type, e.mission_id, i.attempts, i.error, i.processed_at FROM workforce.consumer_inbox i
       JOIN workforce.events e ON e.id = i.event_id WHERE i.account_id = $1 AND i.outcome = 'dead' ORDER BY i.processed_at DESC, i.event_id LIMIT $2`,
      [accountId, limit],
    );
    return rows.map((r) => ({ consumerId: String(r.consumer_id), eventId: String(r.event_id), eventType: String(r.type), missionId: r.mission_id === null ? null : String(r.mission_id), attempts: Number(r.attempts), error: r.error === null ? null : String(r.error), failedAt: String(r.processed_at) }));
  }

  // The owner has a dead delivery tried again: its attempts start over (its last reason kept until the next try says
  // otherwise). False when there is no such dead delivery of the account, or no consumer of that name runs here.
  async requeue(ctx: GovernanceContext, accountId: string, consumerId: string, eventId: string): Promise<boolean> {
    if (!this.consumers.some((c) => c.id === consumerId)) return false;
    return this.db.tx(async () => {
      const row = await this.db.one(
        `UPDATE workforce.consumer_inbox i SET outcome = 'retrying', attempts = 0, next_attempt_at = now(), processed_at = now()
         FROM workforce.events e WHERE e.id = i.event_id AND i.account_id = $1 AND i.consumer_id = $2 AND i.event_id = $3 AND i.outcome = 'dead' RETURNING e.type`,
        [accountId, consumerId, eventId],
      );
      if (row === null) return false;
      await this.audit.record(ctx, { type: "dispatch.requeued", outcome: "requeued", accountId, data: { consumerId, eventId, eventType: String(row.type) } });
      this.db.afterCommit(() => this.wake());
      return true;
    });
  }

  // Each consumer registered once (a row already there is kept as it is). A new consumer takes the events of every
  // transaction not yet finished when it was registered -- from the oldest one still open (the snapshot's xmin) -- so it
  // never misses one that commits later; an event of such a transaction that committed a moment before is taken too
  // (what "from now on" can promise without missing any).
  private async ensureRegistered(): Promise<void> {
    const missing = this.consumers.filter((c) => !this.registered.has(c.id));
    if (missing.length === 0) return;
    this.startXid ??= String((await this.db.one("SELECT pg_snapshot_xmin(pg_current_snapshot()) AS x"))?.x);
    for (const c of missing) {
      const n = await this.db.run(
        `INSERT INTO workforce.consumer_registrations (consumer_id, registered_at, legacy_seq, from_xid, cursor_xid)
         SELECT $1, now(), COALESCE(max(seq), 0), $2::xid8, $2::xid8 FROM workforce.events WHERE txid IS NULL ON CONFLICT (consumer_id) DO NOTHING`,
        [c.id, this.startXid],
      );
      if (n > 0) this.logger.log(`consumer ${c.id} is new: it takes the events from now on`);
      this.registered.add(c.id);
    }
  }

  private async pending(): Promise<number> {
    await this.ensureRegistered();
    let n = 0;
    for (const c of this.consumers) {
      const row = await this.db.one(`SELECT (SELECT count(*) ${UNSEEN}) + (SELECT count(*) FROM workforce.consumer_inbox i WHERE i.consumer_id = $2 AND i.outcome = 'retrying' AND ${notDeleting("i.account_id")}) AS n`, [[...c.types], c.id]);
      n += Number(row?.n ?? 0);
    }
    return n;
  }

  private async pass(): Promise<void> {
    await this.ensureRegistered();
    for (const c of this.consumers) {
      if (this.stopped) return;
      for (const row of await this.retriesDue(c)) await this.deliver(c, eventOf(row), Number(row.failed_attempts));
      for (const row of await this.db.query(`SELECT e.* ${UNSEEN} ORDER BY e.seq LIMIT ${BATCH}`, [[...c.types], c.id])) await this.deliver(c, eventOf(row), 0);
      await this.advance(c);
    }
  }

  // The deliveries that failed before and whose pause is over, wherever they are in the journal.
  private retriesDue(c: Consumer): Promise<Row[]> {
    return this.db.query(
      `SELECT e.*, i.attempts AS failed_attempts FROM workforce.consumer_inbox i JOIN workforce.events e ON e.id = i.event_id
       WHERE i.consumer_id = $1 AND i.outcome = 'retrying' AND i.next_attempt_at <= now() AND ${notDeleting("i.account_id")} ORDER BY i.next_attempt_at, e.seq LIMIT ${BATCH}`,
      [c.id],
    );
  }

  // The cursor moves up to the first event of its kinds it has no row for -- never past the oldest transaction still
  // open (every one below has ended, so all it wrote is visible to this one statement). The legacy sequence number does
  // the same over the closed set of events from before 0.8.2. An event of a company being deleted goes to nobody, so the
  // cursor never waits for one.
  private async advance(c: Consumer): Promise<void> {
    await this.db.run(
      `UPDATE workforce.consumer_registrations r SET
         cursor_xid = GREATEST(r.cursor_xid, LEAST(pg_snapshot_xmin(pg_current_snapshot()), COALESCE(
           (SELECT min(e.txid) FROM workforce.events e WHERE e.txid >= r.cursor_xid AND e.type = ANY($2)
              AND NOT EXISTS (SELECT 1 FROM workforce.consumer_inbox i WHERE i.consumer_id = r.consumer_id AND i.event_id = e.id) AND ${notDeleting("e.account_id")}),
           pg_snapshot_xmin(pg_current_snapshot())))),
         legacy_seq = GREATEST(r.legacy_seq, COALESCE(
           (SELECT min(e.seq) - 1 FROM workforce.events e WHERE e.txid IS NULL AND e.seq > r.legacy_seq AND e.type = ANY($2)
              AND NOT EXISTS (SELECT 1 FROM workforce.consumer_inbox i WHERE i.consumer_id = r.consumer_id AND i.event_id = e.id) AND ${notDeleting("e.account_id")}),
           (SELECT max(e.seq) FROM workforce.events e WHERE e.txid IS NULL), r.legacy_seq))
       WHERE r.consumer_id = $1`,
      [c.id, [...c.types]],
    );
  }

  private async deliver(c: Consumer, event: IntegrationEvent, failedBefore: number): Promise<void> {
    const attempts = failedBefore + 1;
    try {
      await this.db.tx(async () => {
        // Done -- unless somebody else (another replica) already settled it: then nothing happens.
        const n = await this.db.run(
          `INSERT INTO workforce.consumer_inbox (account_id, consumer_id, event_id, processed_at, outcome, attempts) VALUES ($1, $2, $3, now(), 'done', $4)
           ON CONFLICT (consumer_id, event_id) DO UPDATE SET outcome = 'done', processed_at = now(), attempts = EXCLUDED.attempts, next_attempt_at = NULL
           WHERE workforce.consumer_inbox.outcome = 'retrying'`,
          [event.accountId, c.id, event.id, attempts],
        );
        if (n === 0) return;
        await c.handle(event);
      });
    } catch (err) {
      await this.failed(c, event, attempts, brief(err)).catch((e: unknown) => this.logger.error(`${c.id} could not record its failure on ${event.id}: ${brief(e)}`));
    }
  }

  // A failed handling: tried again after a pause -- or, its last attempt spent, DEAD and recorded on the account's chain.
  private async failed(c: Consumer, event: IntegrationEvent, attempts: number, why: string): Promise<void> {
    if (attempts < MAX_ATTEMPTS) {
      const delay = retryDelayMs(attempts);
      await this.db.run(
        `INSERT INTO workforce.consumer_inbox (account_id, consumer_id, event_id, processed_at, outcome, error, attempts, next_attempt_at)
         VALUES ($1, $2, $3, now(), 'retrying', $4, $5, now() + make_interval(secs => $6::double precision))
         ON CONFLICT (consumer_id, event_id) DO UPDATE SET error = EXCLUDED.error, attempts = EXCLUDED.attempts, next_attempt_at = EXCLUDED.next_attempt_at, processed_at = now()
         WHERE workforce.consumer_inbox.outcome = 'retrying'`,
        [event.accountId, c.id, event.id, why, attempts, delay / 1000],
      );
      this.logger.warn(`${c.id} failed on ${event.type} ${event.id} (attempt ${attempts}, tried again in ${delay} ms): ${why}`);
      return;
    }
    await this.db.tx(async () => {
      const n = await this.db.run(
        `INSERT INTO workforce.consumer_inbox (account_id, consumer_id, event_id, processed_at, outcome, error, attempts) VALUES ($1, $2, $3, now(), 'dead', $4, $5)
         ON CONFLICT (consumer_id, event_id) DO UPDATE SET outcome = 'dead', error = EXCLUDED.error, attempts = EXCLUDED.attempts, next_attempt_at = NULL, processed_at = now()
         WHERE workforce.consumer_inbox.outcome = 'retrying'`,
        [event.accountId, c.id, event.id, why, attempts],
      );
      if (n === 0) return;
      this.logger.error(`${c.id} gave up on ${event.type} ${event.id} after ${attempts} attempts: ${why}`);
      await this.audit.record(systemContext("orbit-web", event.accountId), { type: "dispatch.dead", outcome: "dead", accountId: event.accountId, data: { consumerId: c.id, eventId: event.id, eventType: event.type, attempts, cause: why.slice(0, 300) } });
    });
  }
}
