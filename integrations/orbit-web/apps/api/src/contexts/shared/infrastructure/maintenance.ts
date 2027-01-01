// MAINTENANCE (0.8.2): what keeps Orbit Web's own records in shape, done by Orbit Web itself for the deployment -- never
// a mission, never anything an employee does.
//
//   every minute       approvals past their time are expired (0.8.1 expired one only when somebody read it), so what
//                      waited on one ends when it should
//   once a UTC day     as durable jobs of the deployment (the system account), one per day however often it restarts:
//     maintenance.retention     removes what is kept only for a while: records of handled events after 30 days (only
//                               those below their consumer's cursor, which is never read again), idempotency keys past
//                               their expiry, finished jobs after 14 days, the Enterprise API's rate windows an hour
//                               past their minute, what an incoming event said (its fields) 30 days after it came --
//                               once nothing still to be carried out reads it, and but for the newest word on an issue
//                               or a work item that is open (0.9.1) -- and the event's row itself (with what
//                               its rules made of it) after 400 days: until then the row is what keeps the same event
//                               sent again from being taken twice (a GitHub delivery carries no time its signature
//                               covers). An event whose execution still waits, or whose mission is still open, is kept
//                               however old: its execution is what an automation grant counts as open, and what keeps a
//                               replay from making a second mission beside it. Mailbox sign-ins nobody finished, once
//                               they ran out (a start lets go of its own account's; this, of every account's). A mail an
//                               employee drafted and nobody proposed in EMAIL_LIMITS.outboundTextDays ends expired, and
//                               a settled mail's text is cleared that long after it was settled (its digest, addresses
//                               and subject stay: what was sent, and to whom, is still said); so are the text of a
//                               message to a Teams chat and the names of who was in it (0.9.0), and how far a source heard
//                               a conversation in which nothing was written for longer than it would start work with. Of
//                               Orbit Today (0.9.0): a
//                               reading of its sources 14 days after it ended; what changed of an issue or a pull request
//                               after 90 days; and, that long after one was handled -- or could no longer be seen -- what
//                               the provider had said of it (its row stays: what was done for it still names it); a
//                               briefing 90 days after it was made, with the CEO's plan of its day (never an account's
//                               newest: the next is counted from it), and a plan the CEO wrote in CEO Chat as long after
//                               (the answer it came with stays); a reminder that long after it was told or taken back; and what a person planned with
//                               something of Orbit's own, once nothing of that has held for as long. Never an office
//                               event, an audit record, a dead job or a dead delivery. What it removed is itself
//                               recorded.
//     maintenance.audit-verify  checks every audit chain from its first record and moves its checkpoint (a start checks
//                               only what was recorded since)
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import { EMAIL_LIMITS, EMAIL_OUTBOUND_ENDED, TEAMS_LIMITS, TEAMS_OUTBOUND_ENDED, TODAY_TALK_LIMITS } from "@orbit-web/contracts";
import { Db, type Param } from "../../../infra/db/db.js";
import { SYSTEM_ACCOUNT_ID } from "../../../infra/accounts/stores.js";
import { systemContext } from "../../../modules/auth/principal.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { EMPTY } from "../../today/infrastructure/keepings.repository.js";
import { JobQueue } from "./jobs.js";

const DAY_MS = 86_400_000;
export const INBOX_KEPT_DAYS = 30;
export const JOBS_KEPT_DAYS = 14;
export const EVENT_FIELDS_KEPT_DAYS = 30;
export const EVENTS_KEPT_DAYS = 400;
export const TODAY_RUNS_KEPT_DAYS = 14;
export const TODAY_HISTORY_KEPT_DAYS = 90;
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
  eventFields: number;
  events: number;
  signIns: number;
  outboundDrafts: number;
  outboundTexts: number;
  teamsTexts: number;
  teamsHeard: number;
  grantUses: number;
  todayRuns: number;
  todayEvents: number;
  todayItems: number;
  todayBriefings: number;
  todayReminders: number;
  todayPlans: number;
  ceoPlans: number;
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
    this.jobs.register({ kind: "maintenance.retention", of: "account", deadlineMs: 15 * 60_000, maxAttempts: 3, handle: async () => void (await this.retention()) });
    this.jobs.register({ kind: "maintenance.audit-verify", of: "account", deadlineMs: 30 * 60_000, maxAttempts: 3, handle: async () => void (await this.audit.checkEveryChainWhole()) });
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
    // What an incoming event said, once no execution still to be carried out (nor its evaluation) reads it: an execution
    // waiting for the owner keeps its own input. The newest word on an issue or a work item that is open stays as long as
    // it is that: how long something has been open is asked of it (0.9.1).
    const eventFields = await this.batched(
      `UPDATE automation.incoming_events x SET projection = NULL, projection_cleared_at = COALESCE(x.projection_cleared_at, $2), news = CASE WHEN o.stays THEN x.news END
         FROM (SELECT * FROM (
                 SELECT e.account_id, e.id, e.projection IS NOT NULL AS fields, e.news IS NOT NULL AS word,
                        e.news IS NOT NULL AND (e.news->>'open')::boolean AND e.news->>'kind' IN ('issue', 'work_item')
                          AND NOT EXISTS (SELECT 1 FROM automation.incoming_events n WHERE n.account_id = e.account_id AND n.source_id = e.source_id AND n.thing = e.thing AND n.news IS NOT NULL AND (n.thing_at, n.received_at, n.id) > (e.thing_at, e.received_at, e.id)) AS stays
                   FROM automation.incoming_events e
                  WHERE e.received_at < $1 AND (e.projection IS NOT NULL OR e.news IS NOT NULL) AND e.state <> 'received'
                    AND NOT EXISTS (SELECT 1 FROM automation.trigger_executions x WHERE x.account_id = e.account_id AND x.incoming_event_id = e.id AND x.state = 'pending')) old
                WHERE fields OR (word AND NOT stays) LIMIT ${BATCH}) o
        WHERE x.account_id = o.account_id AND x.id = o.id`,
      [new Date(now.getTime() - EVENT_FIELDS_KEPT_DAYS * DAY_MS).toISOString(), now.toISOString()],
    );
    // The event's row (and what its rules made of it) once it is past the time a sender might send it again -- and once
    // nothing it made is still under way: an execution still to be carried out, or a mission still open. What an
    // automation grant counts as open is read off the same rows (its executions' missions, and its executions waiting for
    // the owner), so removing one would hand the grant back a mission still running, and let a replay of the event make
    // a second one beside it.
    const events = await this.batched(
      `DELETE FROM automation.incoming_events WHERE (account_id, id) IN (
         SELECT e.account_id, e.id FROM automation.incoming_events e
          WHERE e.received_at < $1 AND e.state <> 'received'
            AND NOT EXISTS (
              SELECT 1 FROM automation.trigger_executions x
                LEFT JOIN workforce.missions m ON m.account_id = x.account_id AND m.id = x.mission_id
               WHERE x.account_id = e.account_id AND x.incoming_event_id = e.id
                 AND (x.state IN ('pending', 'awaiting_approval') OR m.state = 'open'))
          LIMIT ${BATCH})`,
      [new Date(now.getTime() - EVENTS_KEPT_DAYS * DAY_MS).toISOString()],
    );
    // A sign-in to a mailbox (0.8.2) or a Teams account (0.9.0) nobody finished, once it ran out: nothing finishes it any more.
    let signIns = 0;
    for (const table of ["email.sign_ins", "today.sign_ins"]) signIns += await this.batched(`DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE expires_at <= $1 LIMIT ${BATCH})`, [now.toISOString()]);
    // A mail an employee drafted that nobody proposed in time, and the text of a mail long settled (0.8.2). The state is
    // read again on the row each update locks, so a draft proposed meanwhile is not ended.
    const outboundBefore = new Date(now.getTime() - EMAIL_LIMITS.outboundTextDays * DAY_MS).toISOString();
    const outboundDrafts = await this.batched(
      `UPDATE email.outbound SET state = 'expired', reason = 'Nobody proposed it in time.', updated_at = $2, version = version + 1
        WHERE state = 'draft' AND created_at < $1 AND (account_id, id) IN (SELECT account_id, id FROM email.outbound WHERE state = 'draft' AND created_at < $1 LIMIT ${BATCH})`,
      [outboundBefore, now.toISOString()],
    );
    const outboundTexts = await this.batched(
      `UPDATE email.outbound SET body_text = NULL, body_cleared_at = $2
        WHERE body_text IS NOT NULL AND updated_at < $1 AND state = ANY($3::text[])
          AND (account_id, id) IN (SELECT account_id, id FROM email.outbound WHERE body_text IS NOT NULL AND updated_at < $1 AND state = ANY($3::text[]) LIMIT ${BATCH})`,
      [outboundBefore, now.toISOString(), [...EMAIL_OUTBOUND_ENDED]],
    );
    const teamsTexts = await this.batched(
      `UPDATE teams.outbound SET body_text = NULL, people = NULL, cleared_at = $2
        WHERE cleared_at IS NULL AND updated_at < $1 AND state = ANY($3::text[])
          AND (account_id, id) IN (SELECT account_id, id FROM teams.outbound WHERE cleared_at IS NULL AND updated_at < $1 AND state = ANY($3::text[]) LIMIT ${BATCH})`,
      [new Date(now.getTime() - TEAMS_LIMITS.textDays * DAY_MS).toISOString(), now.toISOString(), [...TEAMS_OUTBOUND_ENDED]],
    );
    // How far a conversation was heard, once nothing written since could be new to its source: a day more than a message is
    // young enough to start work.
    const teamsHeard = await this.batched(
      `DELETE FROM teams.heard WHERE due_at IS NULL AND (account_id, source_id, object_key) IN (SELECT account_id, source_id, object_key FROM teams.heard WHERE due_at IS NULL AND updated_at < $1 LIMIT ${BATCH})`,
      [new Date(now.getTime() - (TODAY_TALK_LIMITS.days + 1) * DAY_MS).toISOString()],
    );
    // Grant-use traces of long-ended missions (never while the mission is still open or its hand-ins could still settle).
    const grantUses = await this.batched(
      `DELETE FROM intelligence.grant_uses WHERE (account_id, run_id, scope) IN (
         SELECT g.account_id, g.run_id, g.scope FROM intelligence.grant_uses g
         JOIN workforce.assignments a ON a.account_id = g.account_id AND a.id = g.assignment_id
         JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
         WHERE g.first_used_at < $1 AND m.state <> 'open'
         LIMIT ${BATCH})`,
      [new Date(now.getTime() - EVENTS_KEPT_DAYS * DAY_MS).toISOString()],
    );
    // Orbit Today's readings that are over (each with what it read of each source), what changed of what it found, and the
    // text of what was handled long ago. An object being written right now is left for the next day.
    const todayRuns = await this.batched(
      `DELETE FROM today.sync_runs WHERE id IN (SELECT id FROM today.sync_runs WHERE finished_at < $1 LIMIT ${BATCH})`,
      [new Date(now.getTime() - TODAY_RUNS_KEPT_DAYS * DAY_MS).toISOString()],
    );
    const todayBefore = new Date(now.getTime() - TODAY_HISTORY_KEPT_DAYS * DAY_MS).toISOString();
    const todayEvents = await this.batched(`DELETE FROM today.item_events WHERE seq IN (SELECT seq FROM today.item_events WHERE observed_at < $1 LIMIT ${BATCH})`, [todayBefore]);
    const todayItems = await this.batched(
      `UPDATE today.items SET ${EMPTY}, emptied_at = $2, version = version + 1 WHERE id IN (
         SELECT id FROM today.items WHERE status NOT IN ('open', 'unknown') AND status_at < $1 AND emptied_at IS NULL LIMIT ${BATCH} FOR NO KEY UPDATE SKIP LOCKED)`,
      [todayBefore, now.toISOString()],
    );
    const todayBriefings = await this.batched(
      `DELETE FROM today.briefings WHERE id IN (
         SELECT b.id FROM today.briefings b WHERE b.made_at < $1 AND EXISTS (SELECT 1 FROM today.briefings n WHERE n.account_id = b.account_id AND n.period > b.period) LIMIT ${BATCH})`,
      [todayBefore],
    );
    // Every reminder is told, or let go, well within that time: none is made again for having been forgotten.
    const todayReminders = await this.batched(`DELETE FROM today.reminders WHERE id IN (SELECT id FROM today.reminders WHERE settled_at < $1 LIMIT ${BATCH})`, [todayBefore]);
    const todayPlans = await this.batched(
      `DELETE FROM today.personal_states WHERE (account_id, subject) IN (
         SELECT account_id, subject FROM today.personal_states
          WHERE item_id IS NULL AND NOT pinned AND waiting_on IS NULL AND updated_at < $1 AND coalesce(slot_end < $1, true) AND coalesce(snoozed_until < $1, true) LIMIT ${BATCH})`,
      [todayBefore],
    );
    // The CEO's plan of a briefing's day went with the briefing.
    const ceoPlans = await this.batched(`DELETE FROM executive.day_plans WHERE id IN (SELECT id FROM executive.day_plans WHERE message_id IS NOT NULL AND created_at < $1 LIMIT ${BATCH})`, [todayBefore]);
    const result = { inbox, idempotencyKeys, jobs, rateWindows, eventFields, events, signIns, outboundDrafts, outboundTexts, teamsTexts, teamsHeard, grantUses, todayRuns, todayEvents, todayItems, todayBriefings, todayReminders, todayPlans, ceoPlans };
    if (Object.values(result).some((n) => n > 0)) {
      this.logger.log(
        `retention removed ${inbox} handled-event record(s), ${idempotencyKeys} expired idempotency key(s), ${jobs} finished job(s), ${rateWindows} rate window(s), the fields of ${eventFields} incoming event(s), ${events} incoming event(s), ${signIns} unfinished sign-in(s) to a mailbox or a Teams account, the text of ${outboundTexts} settled mail(s) and of ${teamsTexts} settled message(s) to Teams chats, how far ${teamsHeard} quiet conversation(s) had been heard, ended ${outboundDrafts} draft(s) nobody proposed, and removed ${grantUses} old grant-use record(s), ${todayRuns} reading(s) of Today's sources, ${todayEvents} change(s) of what Today found, the text of ${todayItems} thing(s) handled long ago, ${todayBriefings} briefing(s), ${todayReminders} settled reminder(s), ${todayPlans} plan(s) nothing holds of and ${ceoPlans} plan(s) of days long past the CEO wrote`,
      );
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
