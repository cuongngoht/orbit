// TRIGGER EXECUTIONS' ROWS (0.8.2). An execution is one rule matching one event, kept once for ever: a second match of
// the same rule and event is not kept, whatever revision either is at. It is PENDING until its dispatch decides it, and
// then ends in one state. Its input is kept only while it waits for the owner's approval; its mission keeps its own.
import { Inject, Injectable } from "@nestjs/common";
import type { TemplateInput, TriggerExecutionState, TriggerExecutionView } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// What a reason keeps -- the column's own bound, in characters: a longer one (an input that names what each of its
// template's fields takes) is cut between two characters, and says it was.
const REASON_LENGTH = 1000;
const keptReason = (reason: string | null | undefined): string | null => {
  if (reason === null || reason === undefined || reason.length <= REASON_LENGTH) return reason ?? null;
  const end = /[\ud800-\udbff]/.test(reason.charAt(REASON_LENGTH - 2)) ? REASON_LENGTH - 2 : REASON_LENGTH - 1;
  return `${reason.slice(0, end)}…`;
};

export interface ExecutionRow {
  id: string;
  ruleId: string;
  ruleRevision: number;
  eventId: string;
  grantId: string;
  templateId: string;
  templateRevision: number;
  departmentId: string | null;
  causalDepth: number;
  input: TemplateInput | null;
  state: TriggerExecutionState;
  missionId: string | null;
  approvalId: string | null;
  decisionId: string | null;
  reasonCode: string | null;
  reason: string | null;
  decidedAt: string | null;
  createdAt: string;
  version: number;
}

const rowOf = (r: Row): ExecutionRow => ({
  id: s(r.id),
  ruleId: s(r.rule_id),
  ruleRevision: Number(r.rule_revision),
  eventId: s(r.incoming_event_id),
  grantId: s(r.grant_id),
  templateId: s(r.template_id),
  templateRevision: Number(r.template_revision),
  departmentId: text(r.department_id),
  causalDepth: Number(r.causal_depth),
  input: (r.input ?? null) as TemplateInput | null,
  state: s(r.state) as TriggerExecutionState,
  missionId: text(r.mission_id),
  approvalId: text(r.approval_id),
  decisionId: text(r.decision_id),
  reasonCode: text(r.reason_code),
  reason: text(r.reason),
  decidedAt: maybe(r.decided_at),
  createdAt: iso(r.created_at),
  version: Number(r.version),
});

// A new execution: matched and waiting for its dispatch -- or ended at once, skipped (more rules matched the event than
// its source lets one event start).
export interface NewExecution {
  id: string;
  ruleId: string;
  ruleRevision: number;
  eventId: string;
  grantId: string;
  templateId: string;
  templateRevision: number;
  causalDepth: number;
  skipped: { reasonCode: string; reason: string } | null;
}

// How an execution ended (or, waiting for an approval, how it stands).
export interface ExecutionEnd {
  state: Exclude<TriggerExecutionState, "pending">;
  departmentId?: string | null;
  input?: TemplateInput | null;
  missionId?: string | null;
  approvalId?: string | null;
  decisionId?: string | null;
  reasonCode?: string | null;
  reason?: string | null;
}

const WITH_NAMES = `SELECT x.*, t.name AS rule_name, e.event_type, e.source_id, src.name AS source_name, g.name AS grant_name
  FROM automation.trigger_executions x
  JOIN automation.trigger_rules t ON t.account_id = x.account_id AND t.id = x.rule_id
  JOIN automation.incoming_events e ON e.account_id = x.account_id AND e.id = x.incoming_event_id
  JOIN automation.event_sources src ON src.account_id = e.account_id AND src.id = e.source_id
  JOIN automation.grants g ON g.account_id = x.account_id AND g.id = x.grant_id`;

// The background work that carries a pending execution out, as its view shows it -- and when it last moved.
export interface DispatchWork {
  id: string;
  state: string;
  attempts: number;
  lastError: string | null;
  updatedAt: string;
}

const laterOf = (a: string, b: string): string => (Date.parse(b) > Date.parse(a) ? b : a);

// An execution as it is shown, with the work that carries it out while it is pending. Its time is when what it says last
// moved: the execution, or that work (a try, a retry, giving up) -- the later of the two, so a copy read before either is
// known to be the older one.
export const viewOf = (r: Row, work: DispatchWork | null): TriggerExecutionView => {
  const x = rowOf(r);
  const updatedAt = iso(r.updated_at);
  return {
    id: x.id,
    ruleId: x.ruleId,
    ruleName: s(r.rule_name),
    ruleRevision: x.ruleRevision,
    eventId: x.eventId,
    eventType: s(r.event_type),
    sourceId: s(r.source_id),
    sourceName: s(r.source_name),
    grantId: x.grantId,
    grantName: s(r.grant_name),
    templateId: x.templateId,
    templateRevision: x.templateRevision,
    departmentId: x.departmentId,
    causalDepth: x.causalDepth,
    state: x.state,
    missionId: x.missionId,
    approvalId: x.approvalId,
    decisionId: x.decisionId,
    reason: x.reasonCode === null ? null : { code: x.reasonCode, message: x.reason ?? "" },
    job: work === null ? null : { id: work.id, state: work.state, attempts: work.attempts, lastError: work.lastError },
    decidedAt: x.decidedAt,
    createdAt: x.createdAt,
    updatedAt: work === null ? updatedAt : laterOf(updatedAt, work.updatedAt),
  };
};

@Injectable()
export class TriggerExecutionRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // Kept once per rule and event (false: that rule already matched that event).
  async insert(orbitId: string, x: NewExecution, at: string): Promise<boolean> {
    const r = await this.db.one(
      `INSERT INTO automation.trigger_executions (id, account_id, rule_id, rule_revision, incoming_event_id, grant_id, template_id, template_revision, causal_depth, state, reason_code, reason, decided_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
       ON CONFLICT (account_id, rule_id, incoming_event_id) DO NOTHING RETURNING id`,
      [x.id, orbitId, x.ruleId, x.ruleRevision, x.eventId, x.grantId, x.templateId, x.templateRevision, x.causalDepth, x.skipped === null ? "pending" : "skipped", x.skipped?.reasonCode ?? null, keptReason(x.skipped?.reason), x.skipped === null ? null : at, at],
    );
    return r !== null;
  }

  // The execution, held for its dispatch (or an approval's end) until the transaction ends.
  async locked(orbitId: string, id: string): Promise<ExecutionRow | null> {
    const r = await this.db.one("SELECT * FROM automation.trigger_executions WHERE account_id = $1 AND id = $2 FOR UPDATE", [orbitId, id]);
    return r === null ? null : rowOf(r);
  }

  async byApproval(orbitId: string, approvalId: string, lock = false): Promise<ExecutionRow | null> {
    const r = await this.db.one(`SELECT * FROM automation.trigger_executions WHERE account_id = $1 AND approval_id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, approvalId]);
    return r === null ? null : rowOf(r);
  }

  // When the rule last started work (null: never).
  async lastStarted(orbitId: string, ruleId: string): Promise<string | null> {
    const r = await this.db.one("SELECT max(decided_at) AS at FROM automation.trigger_executions WHERE account_id = $1 AND rule_id = $2 AND state IN ('started', 'awaiting_approval')", [orbitId, ruleId]);
    return maybe(r?.at);
  }

  // It is decided: ended in a state (or waiting for the owner's approval). The time it was decided is kept once: an
  // approval's end does not move it (it counts when it started work).
  async settle(orbitId: string, id: string, to: ExecutionEnd, at: string): Promise<void> {
    await this.db.query(
      `UPDATE automation.trigger_executions
          SET state = $3, department_id = COALESCE($4::uuid, department_id), input = $5::jsonb, mission_id = $6, approval_id = COALESCE($7, approval_id),
              decision_id = COALESCE($8, decision_id), reason_code = $9, reason = $10, decided_at = COALESCE(decided_at, $11::timestamptz), updated_at = $11, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, to.state, to.departmentId ?? null, to.input === undefined || to.input === null ? null : jsonParam(to.input), to.missionId ?? null, to.approvalId ?? null, to.decisionId ?? null, to.reasonCode ?? null, keptReason(to.reason), at],
    );
  }

  async view(orbitId: string, id: string): Promise<Row | null> {
    return this.db.one(`${WITH_NAMES} WHERE x.account_id = $1 AND x.id = $2`, [orbitId, id]);
  }

  // Newest first, a page at a time (`cursor`: the last execution of the page before).
  async page(orbitId: string, q: { ruleId: string | null; eventId: string | null; state: TriggerExecutionState | null; cursor: { at: string; id: string } | null; limit: number }): Promise<Row[]> {
    return this.db.query(
      `${WITH_NAMES}
        WHERE x.account_id = $1 AND ($2::uuid IS NULL OR x.rule_id = $2::uuid) AND ($3::uuid IS NULL OR x.incoming_event_id = $3::uuid) AND ($4::text IS NULL OR x.state = $4::text)
          AND ($5::timestamptz IS NULL OR (x.created_at, x.id) < ($5::timestamptz, $6::uuid))
        ORDER BY x.created_at DESC, x.id DESC LIMIT $7`,
      [orbitId, q.ruleId, q.eventId, q.state, q.cursor?.at ?? null, q.cursor?.id ?? null, q.limit],
    );
  }
}
