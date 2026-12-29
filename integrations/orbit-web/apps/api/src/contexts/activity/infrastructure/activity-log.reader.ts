// WHAT RAN, READ WHERE IT IS KEPT (Activity, infrastructure; ADR 0067). Nothing is written down for this log: a reading, a
// reminder, a rule's work, a step at a provider, a mail -- each is a row of its owner's already, and the log is all of them in
// one order. A part says where one kind of them is and what each column of the log is there; a page asks every part for as many
// as a page holds, by that part's own index, and keeps the newest of them all.
//
// (Every time a part goes by was written by this server to the millisecond, which is what a page's cursor says back.)
import { Inject, Injectable } from "@nestjs/common";
import { ACTIVITY_ENTRY_KINDS, type ActivityEntryKind, type ActivityEntryView, type ActivityFeature, type ActivityPage, type ActivityResult, type TodayProvider } from "@orbit-web/contracts";
import { Db, type Param, type Row } from "../../../infra/db/db.js";
import { AuditStore } from "../../../infra/governance/stores.js";
import { sentence } from "../../factory/domain/pull-request.js";
import { COMES_TO, statesOf } from "../domain/results.js";

// The columns of the log, each as SQL over the part's own tables: `x` is always the row it is about.
interface Part {
  from: string;
  // When it was asked for: what the log goes by, and what the part is indexed on.
  at: string;
  feature: string;
  provider?: string;
  name?: string;
  detail?: string;
  state: string;
  code?: string;
  why?: string;
  // When it was due, where that is not when its row was made.
  due?: string;
  began?: string;
  ended?: string;
  tries?: string;
  done?: string;
  whole?: string;
  made?: string;
  again?: string;
  correlation?: string;
  page: ActivityPage;
  place?: string;
  // Which of the rows are of the log ($1 the account, $2 now).
  only?: string;
}

const feature = (f: ActivityFeature): string => `'${f}'`;
// When one that says so nowhere was over: when it was last changed, once it is.
const overAt = (...states: string[]): string => `CASE WHEN x.state IN (${states.map((s) => `'${s}'`).join(", ")}) THEN x.updated_at END`;
// What an event started is recorded under the name the event brought with it, or else under the event's own
// (trigger-dispatch.service.ts).
const OF_EVENT = "coalesce(e.correlation_id, 'event:' || e.id)";
// What was recorded together with a decision of the policy's: the decision says under which name.
const decidedAs = (decision: string): string => `(SELECT a.correlation_id FROM governance.audit_events a WHERE a.decision_id = ${decision} AND a.account_id = x.account_id ORDER BY a.seq LIMIT 1)`;
// The sources one reading was asked for. Where only some of them could not be read, the reading has no refusal of its own:
// the first of theirs is told.
const OF_READING = "FROM today.sync_run_sources s WHERE s.account_id = x.account_id AND s.run_id = x.id";
const refused = (column: string): string => `coalesce(x.${column}, (SELECT s.${column} ${OF_READING} AND s.state = 'failed' ORDER BY s.finished_at, s.source_id LIMIT 1))`;

const PARTS: Record<ActivityEntryKind, Part> = {
  reading: {
    from: "today.sync_runs x JOIN today.connections c ON c.account_id = x.account_id AND c.id = x.connection_id",
    at: "x.requested_at",
    feature: `CASE c.provider WHEN 'microsoft_teams' THEN ${feature("teams")} ELSE ${feature("reading")} END`,
    provider: "c.provider",
    name: "c.login",
    detail: "x.reason",
    state: "x.state",
    code: refused("error_code"),
    why: refused("error"),
    began: "x.started_at",
    ended: "x.finished_at",
    done: `(SELECT count(*)::integer ${OF_READING} AND s.state = 'completed')`,
    whole: `(SELECT count(*)::integer ${OF_READING})`,
    made: "x.provider_calls",
    again: "x.retries",
    correlation: "x.correlation_id",
    page: "connections",
  },
  briefing: {
    from: "today.briefings x",
    at: "x.due_at",
    feature: feature("briefings"),
    name: "x.period",
    state: "'made'",
    began: "x.made_at",
    ended: "x.made_at",
    page: "briefing",
    place: "x.period",
  },
  reminder: {
    from: "today.reminders x",
    at: "x.due_at",
    feature: feature("reminders"),
    detail: "x.kind",
    state: "x.state",
    why: "x.settled_reason",
    began: "x.settled_at",
    ended: "x.settled_at",
    page: "today_item",
    place: "x.subject",
    only: "(x.state <> 'scheduled' OR x.due_at <= $2::timestamptz)",
  },
  plan: {
    from: "executive.day_tries x",
    at: "x.asked_at",
    feature: feature("ceo"),
    name: "x.day",
    detail: "x.asked_for",
    state: "coalesce(x.outcome, CASE WHEN x.began_at IS NULL THEN 'asked' ELSE 'begun' END)",
    code: "x.code",
    why: "x.detail",
    began: "x.began_at",
    ended: "x.ended_at",
    page: "plan",
    place: "CASE x.outcome WHEN 'made' THEN x.plan_id::text END",
  },
  event: {
    from: `automation.trigger_executions x
      JOIN automation.incoming_events e ON e.account_id = x.account_id AND e.id = x.incoming_event_id
      JOIN automation.trigger_rules r ON r.account_id = x.account_id AND r.id = x.rule_id
      JOIN automation.trigger_rule_revisions v ON v.account_id = x.account_id AND v.rule_id = x.rule_id AND v.revision = x.rule_revision`,
    at: "x.created_at",
    feature: `CASE WHEN v.review IS NULL THEN ${feature("rules")} ELSE ${feature("reviews")} END`,
    name: "r.name",
    state: "x.state",
    code: "x.reason_code",
    why: "x.reason",
    due: "e.received_at",
    began: "x.created_at",
    ended: "x.decided_at",
    correlation: OF_EVENT,
    page: "execution",
    place: "x.id::text",
  },
  review: {
    from: `pull_reviews.reviews x JOIN workforce.repository_catalog c ON c.account_id = x.account_id AND c.id = x.repository_id
      LEFT JOIN automation.incoming_events e ON e.account_id = x.account_id AND e.id = x.event_id`,
    at: "x.created_at",
    feature: feature("reviews"),
    provider: "CASE c.source WHEN 'azure' THEN 'azure_devops' ELSE 'github' END",
    name: "c.full_name || ' ' || x.label",
    state: "x.state",
    code: "x.reason_code",
    why: "x.reason",
    began: "x.created_at",
    ended: "coalesce(x.drafted_at, x.settled_at)",
    correlation: OF_EVENT,
    page: "today_item",
    place: "'item:' || x.item_id",
  },
  step: {
    from: `factory.external_attempts x
      JOIN factory.external_proposals p ON p.account_id = x.account_id AND p.id = x.proposal_id
      JOIN factory.orders o ON o.account_id = x.account_id AND o.id = x.order_id
      LEFT JOIN workforce.repository_catalog c ON c.account_id = p.account_id AND c.id = p.repository_id
      LEFT JOIN governance.approvals v ON v.account_id = p.account_id AND v.id = p.approval_key`,
    at: "x.started_at",
    feature: feature("deliveries"),
    provider: "CASE c.source WHEN 'azure' THEN 'azure_devops' WHEN 'github' THEN 'github' END",
    name: "p.provider_target",
    detail: "CASE x.step WHEN 'effect' THEN p.operation_kind ELSE x.step END",
    state: "x.state",
    why: "x.provider_payload ->> 'reason'",
    began: "x.started_at",
    ended: "x.ended_at",
    // (Its number counts the tries at every step of one pull request.)
    tries: "(SELECT count(*)::integer FROM factory.external_attempts t WHERE t.account_id = x.account_id AND t.intent_id = x.intent_id AND t.step = x.step AND t.attempt_no <= x.attempt_no)",
    correlation: decidedAs("coalesce(p.decision_key, v.decision_id)"),
    page: "mission",
    place: "o.mission_id::text",
  },
  mail: {
    from: "email.outbound x JOIN email.connections c ON c.account_id = x.account_id AND c.id = x.connection_id",
    at: "x.created_at",
    feature: feature("sending"),
    name: "c.mailbox",
    detail: "x.operation",
    state: "x.state",
    why: "x.reason",
    began: "x.sending_since",
    ended: `coalesce(x.accepted_at, ${overAt("failed", "refused", "rejected", "expired", "cancelled")})`,
    tries: "x.attempts",
    correlation: decidedAs("x.decision_id"),
    page: "connectors",
    // What an employee drafted and did not propose is no work of Orbit Web's.
    only: "x.state <> 'draft'",
  },
  message: {
    from: "teams.outbound x JOIN today.connections c ON c.account_id = x.account_id AND c.id = x.connection_id",
    at: "x.created_at",
    feature: feature("sending"),
    provider: "c.provider",
    name: "c.login",
    state: "x.state",
    why: "x.reason",
    began: "x.handed_at",
    ended: `coalesce(x.sent_at, ${overAt("failed", "refused", "rejected", "expired", "cancelled")})`,
    tries: "x.attempts",
    correlation: decidedAs("x.decision_id"),
    page: "connections",
  },
  result: {
    from: "delivery.deliveries x LEFT JOIN delivery.destinations d ON d.account_id = x.account_id AND d.id = x.destination_id",
    at: "x.created_at",
    feature: feature("sending"),
    name: "d.name",
    detail: "x.route",
    state: "x.state",
    why: "x.detail",
    began: "x.sending_since",
    ended: overAt("SENT", "ACCEPTED_BY_PROVIDER", "FAILED", "CANCELLED"),
    tries: "x.attempts",
    correlation: decidedAs("x.decision_id"),
    page: "mission",
    place: "x.mission_id::text",
    // What stays in the owner's own inbox goes nowhere.
    only: "x.route <> 'inbox'",
  },
};

const COLUMNS = ["feature", "provider", "name", "detail", "state", "code", "why", "due", "began", "ended", "tries", "done", "whole", "made", "again", "correlation", "place"] as const;
// (What a part does not say is said to be of this type, so that every part of the union has the same columns.)
const NOTHING: Partial<Record<(typeof COLUMNS)[number], string>> = { due: "NULL::timestamptz", began: "NULL::timestamptz", ended: "NULL::timestamptz", tries: "NULL::integer", done: "NULL::integer", whole: "NULL::integer", made: "NULL::integer", again: "NULL::integer" };

// One line of it, and the time the log has it at.
export interface LoggedEntry {
  at: string;
  entry: ActivityEntryView;
}

export interface LogQuery {
  features: readonly ActivityFeature[];
  result: ActivityResult | null;
  cursor: { at: string; id: string } | null;
  limit: number;
  now: string;
}

@Injectable()
export class ActivityLogReader {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AuditStore) private readonly audit: AuditStore,
  ) {}

  // The newest of it, one more than was asked for when there is more.
  async page(orbitId: string, q: LogQuery): Promise<LoggedEntry[]> {
    const params: Param[] = [orbitId, q.now, q.cursor?.at ?? null, q.cursor?.id ?? null, q.limit + 1, [...q.features]];
    const parts = ACTIVITY_ENTRY_KINDS.flatMap((kind) => {
      const states = statesOf(kind, q.result);
      if (states.length === 0) return [];
      params.push(states);
      return [selected(kind, PARTS[kind], params.length)];
    });
    if (parts.length === 0) return [];
    const rows = await this.db.query(`SELECT * FROM (${parts.join("\nUNION ALL\n")}) log ORDER BY at DESC, id DESC LIMIT $5`, params);
    return this.leading(orbitId, rows.map(loggedOf));
  }

  // A line leads to what was recorded with it only where anything was.
  private async leading(orbitId: string, lines: LoggedEntry[]): Promise<LoggedEntry[]> {
    const recorded = await this.audit.recordedUnder(orbitId, lines.flatMap(({ entry }) => entry.correlationId ?? []));
    return lines.map(({ at, entry }) => ({ at, entry: { ...entry, correlationId: recorded.has(entry.correlationId ?? "") ? entry.correlationId : null } }));
  }
}

const textOr = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function loggedOf(r: Row): LoggedEntry {
  const kind = String(r.kind) as ActivityEntryKind;
  const at = String(r.at);
  return {
    at,
    entry: {
      id: String(r.id),
      feature: String(r.feature) as ActivityFeature,
      kind,
      provider: textOr(r.provider) as TodayProvider | null,
      name: textOr(r.name),
      detail: textOr(r.detail),
      result: COMES_TO[kind][String(r.state)] as ActivityResult,
      code: textOr(r.code),
      // (Some owners keep a clause, some a sentence.)
      why: r.why === null ? null : sentence(String(r.why)),
      askedAt: textOr(r.due) ?? at,
      beganAt: textOr(r.began),
      endedAt: textOr(r.ended),
      tries: r.tries === null ? null : Number(r.tries),
      parts: r.whole === null ? null : { done: Number(r.done), all: Number(r.whole) },
      requests: r.made === null ? null : { made: Number(r.made), again: Number(r.again ?? 0) },
      place: { page: String(r.page) as ActivityPage, id: textOr(r.place) },
      correlationId: textOr(r.correlation),
    },
  };
}

const selected = (kind: ActivityEntryKind, p: Part, states: number): string => {
  const said = COLUMNS.map((c) => `${p[c] ?? NOTHING[c] ?? "NULL::text"} AS ${c}`).join(", ");
  const only = p.only === undefined ? "" : ` AND ${p.only}`;
  return `(SELECT x.id, '${kind}' AS kind, ${p.at} AS at, '${p.page}' AS page, ${said}
     FROM ${p.from}
    WHERE x.account_id = $1${only} AND ${p.at} <= $2::timestamptz AND ($3::timestamptz IS NULL OR (${p.at}, x.id) < ($3::timestamptz, $4::uuid))
      AND ${p.state} = ANY($${states}::text[]) AND (${p.feature}) = ANY($6::text[])
    ORDER BY ${p.at} DESC, x.id DESC LIMIT $5)`;
};
