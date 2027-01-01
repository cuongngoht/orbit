// WHAT GOES ON BY ITSELF, AS ITS OWNERS KEEP IT (Activity, infrastructure; ADR 0067): counts and times over their tables, for
// one account. Whatever an owner says of itself in more than a count -- how a source stands, what keeps a rule from starting
// anything, whether a plan can be prepared -- is asked of the owner and is not worked out here.
import { Inject, Injectable } from "@nestjs/common";
import type { ActivityQueueView } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { GIVEN_UP, type DeliveriesNow, type GivenUp, type RemindersNow, type SendingNow } from "../domain/standing.js";
import { newest, soonest } from "../domain/troubles.js";

// How many things that stand still are looked at: past that, the first of them say what there is to do.
const LIMIT = 100;

const textOr = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const count = (v: unknown): number => Number(v ?? 0);

// The id a job's payload (`j`) names in one of its fields.
const named = (field: string): string => `(CASE WHEN j.payload ->> '${field}' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (j.payload ->> '${field}')::uuid END)`;

// What a job (`j`) was for, while that still waits for it: a name for it, and the mission it is of. A job whose thing was done,
// called off or let go since stands in nobody's way, whatever became of the job.
const WAITS_STILL: Readonly<Record<string, string>> = {
  "trigger.evaluate": `SELECT s.name, NULL::uuid AS mission_id FROM automation.incoming_events e JOIN automation.event_sources s ON s.account_id = e.account_id AND s.id = e.source_id WHERE e.account_id = $1 AND e.id = ${named("eventId")} AND e.state = 'received'`,
  "trigger.dispatch": `SELECT r.name, NULL::uuid AS mission_id FROM automation.trigger_executions x JOIN automation.trigger_rules r ON r.account_id = x.account_id AND r.id = x.rule_id WHERE x.account_id = $1 AND x.id = ${named("executionId")} AND x.state = 'pending'`,
  // (One that was given and never spent stands as much as one nobody decided on.)
  "factory.approval.withdraw": `SELECT p.provider_target AS name, o.mission_id FROM factory.external_proposals p JOIN factory.orders o ON o.account_id = p.account_id AND o.id = p.order_id JOIN governance.approvals a ON a.account_id = p.account_id AND a.id = p.approval_key AND a.state IN ('pending', 'granted') AND a.expires_at > now() WHERE p.account_id = $1 AND p.id = ${named("proposalId")}`,
  "autonomy.approval.withdraw": `SELECT r.name, NULL::uuid AS mission_id FROM autonomy.occurrences o JOIN autonomy.responsibilities r ON r.account_id = o.account_id AND r.id = o.responsibility_id JOIN governance.approvals a ON a.account_id = o.account_id AND a.id = j.payload ->> 'approvalId' AND a.state IN ('pending', 'granted') AND a.expires_at > now() WHERE o.account_id = $1 AND o.id = ${named("occurrenceId")} AND (o.state <> 'WAITING_APPROVAL' OR o.approval_id <> a.id)`,
  "email.send": `SELECT m.title AS name, o.mission_id FROM email.outbound o LEFT JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id WHERE o.account_id = $1 AND o.id = ${named("outboundId")} AND o.state IN ('ready', 'sending')`,
  "teams.send": `SELECT m.title AS name, o.mission_id FROM teams.outbound o LEFT JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id WHERE o.account_id = $1 AND o.id = ${named("outboundId")} AND o.state IN ('ready', 'sending')`,
  "experience.unpublish": `SELECT x.title AS name, NULL::uuid AS mission_id FROM intelligence.experiences x WHERE x.account_id = $1 AND x.id = ${named("experienceId")} AND x.state NOT IN ('published', 'active')`,
  "objective.evaluate": `SELECT o.title AS name, NULL::uuid AS mission_id FROM objectives.objectives o WHERE o.account_id = $1 AND o.id = ${named("objectiveId")} AND o.state = 'active' AND o.next_eval_at <= now()`,
};

@Injectable()
export class StandingReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The connections whose sources are being read now.
  async beingRead(orbitId: string): Promise<Set<string>> {
    return new Set((await this.db.query("SELECT connection_id FROM today.sync_runs WHERE account_id = $1 AND state = 'running'", [orbitId])).map((r) => String(r.connection_id)));
  }

  async reminders(orbitId: string): Promise<Pick<RemindersNow, "scheduled" | "lastAt" | "nextAt">> {
    const r = await this.db.one("SELECT count(*) FILTER (WHERE state = 'scheduled') AS scheduled, min(due_at) FILTER (WHERE state = 'scheduled') AS next_at, max(settled_at) FILTER (WHERE state = 'told') AS last_at FROM today.reminders WHERE account_id = $1", [orbitId]);
    return { scheduled: count(r?.scheduled), lastAt: textOr(r?.last_at), nextAt: textOr(r?.next_at) };
  }

  async reviews(orbitId: string): Promise<{ atWork: boolean; lastAt: string | null }> {
    const r = await this.db.one("SELECT count(*) FILTER (WHERE state IN ('preparing', 'asked', 'working', 'checking')) AS under_way, max(drafted_at) AS last_at FROM pull_reviews.reviews WHERE account_id = $1", [orbitId]);
    return { atWork: count(r?.under_way) > 0, lastAt: textOr(r?.last_at) };
  }

  // ---- the Software Factory's pull requests -----------------------------------------------------------------------------------

  async deliveries(orbitId: string): Promise<DeliveriesNow> {
    // (It goes on while somebody is at work there: its engineer may be suspended, or have left, from the roster as well. One
    // that was turned off has no engineer any more, and its department is put away.)
    const place = await this.db.one(
      `SELECT p.employee_id IS NOT NULL OR d.archived_at IS NOT NULL AS was_on,
              p.suspended_at IS NULL AND d.archived_at IS NULL AND e.employment IN ('probation', 'active')
                AND NOT EXISTS (SELECT 1 FROM workforce.appointments m WHERE m.account_id = p.account_id AND m.department_id = p.department_id AND m.role = 'manager' AND m.state = 'suspended') AS goes_on
         FROM factory.positions p JOIN workforce.departments d ON d.account_id = p.account_id AND d.id = p.department_id
         LEFT JOIN workforce.employees e ON e.account_id = p.account_id AND e.id = p.employee_id
        WHERE p.account_id = $1`,
      [orbitId],
    );
    const followed = await this.db.one("SELECT count(*) AS n, min(check_due_at) AS next_at FROM factory.pull_requests WHERE account_id = $1 AND check_due_at IS NOT NULL", [orbitId]);
    const checked = await this.db.one("SELECT max(checked_at) AS last_at FROM factory.pull_requests WHERE account_id = $1", [orbitId]);
    const tried = await this.db.one("SELECT max(ended_at) AS last_at, count(*) FILTER (WHERE state = 'in_flight') AS under_way FROM factory.external_attempts WHERE account_id = $1", [orbitId]);
    const steps = await this.db.one("SELECT min(due_at) AS next_at FROM factory.dispatch_intents WHERE account_id = $1 AND due_at IS NOT NULL", [orbitId]);
    return {
      on: place?.goes_on === true ? true : place?.was_on === true ? false : null,
      atWork: count(tried?.under_way) > 0,
      followed: count(followed?.n),
      lastAt: newest([textOr(checked?.last_at), textOr(tried?.last_at)]),
      nextAt: soonest([textOr(followed?.next_at), textOr(steps?.next_at)]),
      unread: (await this.unread(orbitId)).map((r) => ({ name: `${String(r.full_name)} ${r.provider === "azure_devops" ? "!" : "#"}${String(r.number)}`, missionId: String(r.mission_id), why: String(r.check_problem), passes: r.check_problem_passes === true, since: textOr(r.checked_at), dueAt: textOr(r.check_due_at) })),
      unsettled: (await this.unsettledSteps(orbitId)).map((r) => ({ name: String(r.provider_target), missionId: String(r.mission_id), why: textOr(r.error_detail), since: String(r.since), dueAt: r.state === "unknown" ? textOr(r.due_at) : null })),
    };
  }

  private unread(orbitId: string): Promise<Row[]> {
    return this.db.query(
      `SELECT r.provider, r.number, r.check_problem, r.check_problem_passes, r.checked_at, r.check_due_at, c.full_name, o.mission_id
         FROM factory.pull_requests r
         JOIN factory.orders o ON o.account_id = r.account_id AND o.id = r.order_id
         JOIN workforce.repository_catalog c ON c.account_id = r.account_id AND c.id = r.repository_id
        WHERE r.account_id = $1 AND r.check_due_at IS NOT NULL AND r.check_problem IS NOT NULL ORDER BY r.id LIMIT $2`,
      [orbitId, LIMIT],
    );
  }

  private unsettledSteps(orbitId: string): Promise<Row[]> {
    return this.db.query(
      `SELECT i.state, i.error_detail, i.due_at, p.provider_target, o.mission_id,
              coalesce((SELECT max(t.started_at) FROM factory.external_attempts t WHERE t.account_id = i.account_id AND t.intent_id = i.id), i.updated_at) AS since
         FROM factory.dispatch_intents i
         JOIN factory.external_proposals p ON p.account_id = i.account_id AND p.id = i.proposal_id
         JOIN factory.orders o ON o.account_id = i.account_id AND o.id = i.order_id
        WHERE i.account_id = $1 AND i.state IN ('unknown', 'needs_human_reconciliation') ORDER BY i.updated_at, i.id LIMIT $2`,
      [orbitId, LIMIT],
    );
  }

  // ---- what is on its way out ----------------------------------------------------------------------------------------------------

  async sending(orbitId: string): Promise<SendingNow> {
    const ways = await this.ways(orbitId);
    const destinations = await this.db.one("SELECT count(*) AS n FROM delivery.destinations WHERE account_id = $1 AND state = 'active'", [orbitId]);
    const mail = await this.db.one("SELECT count(*) FILTER (WHERE state IN ('ready', 'sending')) AS on_its_way, count(*) FILTER (WHERE state = 'sending') AS under_way, max(accepted_at) AS last_at FROM email.outbound WHERE account_id = $1", [orbitId]);
    const messages = await this.db.one("SELECT count(*) FILTER (WHERE state IN ('ready', 'sending')) AS on_its_way, count(*) FILTER (WHERE state = 'sending') AS under_way, max(sent_at) AS last_at FROM teams.outbound WHERE account_id = $1", [orbitId]);
    const results = await this.db.one("SELECT count(*) FILTER (WHERE state IN ('PENDING', 'READY', 'SENDING', 'RETRY_WAIT')) AS on_its_way, count(*) FILTER (WHERE state = 'SENDING') AS under_way, max(updated_at) FILTER (WHERE state IN ('SENT', 'ACCEPTED_BY_PROVIDER')) AS last_at FROM delivery.deliveries WHERE account_id = $1 AND route <> 'inbox'", [orbitId]);
    const due = await this.db.one("SELECT min(run_at) AS next_at FROM workforce.jobs WHERE account_id = $1 AND kind = ANY($2::text[]) AND state IN ('ready', 'retry_wait')", [orbitId, ["email.send", "teams.send", "delivery.send"]]);
    const all = [mail, messages, results];
    const lastAt = newest(all.map((r) => textOr(r?.last_at)));
    return {
      on: ways.length > 0 || count(destinations?.n) > 0 ? true : lastAt === null ? null : false,
      atWork: all.some((r) => count(r?.under_way) > 0),
      onTheirWay: all.reduce((n, r) => n + count(r?.on_its_way), 0),
      lastAt,
      nextAt: textOr(due?.next_at),
      signedOut: ways.filter((w) => w.state === "reauth_required").map(({ kind, id, name }) => ({ kind, id, name })),
      unsettled: (await this.unsettled(orbitId)).map((r) => ({ kind: String(r.kind) as "mail" | "message" | "result", name: textOr(r.name), missionId: textOr(r.mission_id), why: null, since: String(r.since), dueAt: textOr(r.look_at) })),
    };
  }

  // The mailboxes and the Teams accounts somebody is let send by.
  private async ways(orbitId: string): Promise<{ kind: "mailbox" | "account"; id: string; name: string; state: string }[]> {
    const mailboxes = await this.db.query(
      `SELECT c.id, c.mailbox AS name, c.state FROM email.connections c
        WHERE c.account_id = $1 AND c.state <> 'disconnected' AND c.can_send
          AND EXISTS (SELECT 1 FROM email.mailbox_grants g WHERE g.account_id = c.account_id AND g.connection_id = c.id AND (g.may_send OR g.may_reply) AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()))`,
      [orbitId],
    );
    const accounts = await this.db.query(
      `SELECT c.id, c.login AS name, c.state FROM today.connections c
        WHERE c.account_id = $1 AND c.provider = 'microsoft_teams' AND c.state <> 'ended' AND c.can_write
          AND EXISTS (SELECT 1 FROM teams.grants g WHERE g.account_id = c.account_id AND g.connection_id = c.id AND g.may_propose AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()))`,
      [orbitId],
    );
    const way = (kind: "mailbox" | "account") => (r: Row) => ({ kind, id: String(r.id), name: String(r.name), state: String(r.state) });
    return [...mailboxes.map(way("mailbox")), ...accounts.map(way("account"))];
  }

  // What was handed over and nobody knows the fate of; `look_at`: when it is looked for again by itself.
  private unsettled(orbitId: string): Promise<Row[]> {
    return this.db.query(
      `(SELECT 'mail' AS kind, m.title AS name, o.mission_id, coalesce(o.sending_since, o.updated_at) AS since, NULL::timestamptz AS look_at
          FROM email.outbound o LEFT JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id
         WHERE o.account_id = $1 AND o.state IN ('unknown', 'needs_reconciliation') ORDER BY o.updated_at, o.id LIMIT $2)
       UNION ALL
       (SELECT 'message', m.title, o.mission_id, coalesce(o.handed_at, o.updated_at), o.look_at
          FROM teams.outbound o LEFT JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id
         WHERE o.account_id = $1 AND o.state = 'unknown' ORDER BY o.updated_at, o.id LIMIT $2)
       UNION ALL
       (SELECT 'result', m.title, d.mission_id, coalesce(d.sending_since, d.updated_at), NULL
          FROM delivery.deliveries d JOIN workforce.missions m ON m.account_id = d.account_id AND m.id = d.mission_id
         WHERE d.account_id = $1 AND d.state = 'NEEDS_RECONCILIATION' ORDER BY d.updated_at, d.id LIMIT $2)`,
      [orbitId, LIMIT],
    );
  }

  // ---- what Orbit Web gave up on ---------------------------------------------------------------------------------------------------

  async givenUp(orbitId: string): Promise<GivenUp[]> {
    return [...(await this.deadJobs(orbitId)), ...(await this.deadEvents(orbitId))];
  }

  // (Such a job stays until somebody asks for it again. So the first of those that something still waits for are looked for:
  // however many are over, they hide none that is not.)
  private async deadJobs(orbitId: string): Promise<GivenUp[]> {
    const told = Object.keys(GIVEN_UP).filter((k) => GIVEN_UP[k] !== null);
    const kinds = await this.db.query("SELECT DISTINCT kind FROM workforce.jobs WHERE account_id = $1 AND state = 'dead' AND kind = ANY($2::text[]) ORDER BY kind", [orbitId, told]);
    const found: GivenUp[] = [];
    for (const kind of kinds.map((r) => String(r.kind))) {
      const waiting = await this.db.query(
        `SELECT j.id, j.attempts, j.last_error, j.updated_at, w.name, w.mission_id FROM workforce.jobs j CROSS JOIN LATERAL (${WAITS_STILL[kind]}) w
          WHERE j.account_id = $1 AND j.state = 'dead' AND j.kind = $2 ORDER BY j.updated_at DESC, j.id LIMIT $3`,
        [orbitId, kind, LIMIT],
      );
      for (const r of waiting) found.push({ again: { kind: "job", jobId: String(r.id) }, code: kind, name: textOr(r.name), missionId: textOr(r.mission_id), why: textOr(r.last_error), tries: count(r.attempts), since: String(r.updated_at) });
    }
    return found;
  }

  private async deadEvents(orbitId: string): Promise<GivenUp[]> {
    const rows = await this.db.query(
      `SELECT i.consumer_id, i.event_id, i.attempts, i.error, i.processed_at, e.type, e.mission_id, m.title
         FROM workforce.consumer_inbox i JOIN workforce.events e ON e.id = i.event_id LEFT JOIN workforce.missions m ON m.account_id = e.account_id AND m.id = e.mission_id
        WHERE i.account_id = $1 AND i.outcome = 'dead' ORDER BY i.processed_at DESC, i.event_id LIMIT $2`,
      [orbitId, LIMIT],
    );
    return rows.map((r) => ({ again: { kind: "delivery", consumerId: String(r.consumer_id), eventId: String(r.event_id) }, code: `${String(r.consumer_id)}:${String(r.type)}`, name: textOr(r.title), missionId: textOr(r.mission_id), why: textOr(r.error), tries: count(r.attempts), since: String(r.processed_at) }));
  }

  // ---- what waits for its turn --------------------------------------------------------------------------------------------------------

  async queue(orbitId: string): Promise<ActivityQueueView> {
    const jobs = await this.db.one(
      `SELECT count(*) FILTER (WHERE state = 'ready' AND run_at <= now()) AS waiting, count(*) FILTER (WHERE state = 'leased') AS running,
              count(*) FILTER (WHERE state = 'retry_wait') AS retrying, count(*) FILTER (WHERE state = 'ready' AND run_at > now()) AS later,
              min(run_at) FILTER (WHERE state IN ('ready', 'retry_wait') AND run_at <= now()) AS oldest_at
         FROM workforce.jobs WHERE account_id = $1 AND state IN ('ready', 'retry_wait', 'leased')`,
      [orbitId],
    );
    const events = await this.db.one("SELECT count(*) AS n FROM workforce.consumer_inbox WHERE account_id = $1 AND outcome = 'retrying'", [orbitId]);
    const budget = await this.db.one("SELECT running, max_concurrent FROM workforce.budgets WHERE account_id = $1", [orbitId]);
    const runs = await this.db.one(
      `SELECT count(*) AS waiting, min(since) AS oldest_at FROM (
         SELECT coalesce(waiting_since, created_at) AS since FROM workforce.runs WHERE account_id = $1 AND state IN ('requested', 'waiting_for_resources', 'unschedulable')
         UNION ALL SELECT waiting_since FROM workforce.conversation_runs WHERE account_id = $1 AND state IN ('requested', 'waiting')) w`,
      [orbitId],
    );
    return {
      waiting: count(jobs?.waiting),
      running: count(jobs?.running),
      retrying: count(jobs?.retrying) + count(events?.n),
      later: count(jobs?.later),
      oldestAt: textOr(jobs?.oldest_at),
      ai: { running: count(budget?.running), waiting: count(runs?.waiting), oldestAt: textOr(runs?.oldest_at), atOnce: budget === null ? null : Number(budget.max_concurrent) },
    };
  }
}
