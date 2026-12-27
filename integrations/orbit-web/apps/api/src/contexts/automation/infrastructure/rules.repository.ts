// TRIGGER RULES' ROWS (0.8.2). Each rule has one row: its name, state and the revision of its document in force. Every
// revision of its document is kept whole and never changes (a trigger in the database refuses that). When it last
// started work is read off its executions.
import { Inject, Injectable } from "@nestjs/common";
import type { ConditionGroup, InputSource, ReviewTerms, TriggerRuleDocument, TriggerRuleRevisionView, TriggerRuleState, TriggerRuleView } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

// What a rule started -- a mission, or an approval asked of the owner -- counts for its cooldown and its grant's limits.
export const STARTED_STATES = "('started', 'awaiting_approval')";

const CURRENT = `SELECT t.*, r.source_id, r.event_types, r.conditions, r.input_mapping, r.template_id, r.template_revision, r.grant_id, r.cooldown_seconds, r.review,
       (SELECT max(x.decided_at) FROM automation.trigger_executions x WHERE x.account_id = t.account_id AND x.rule_id = t.id AND x.state IN ${STARTED_STATES}) AS last_started_at
  FROM automation.trigger_rules t
  JOIN automation.trigger_rule_revisions r ON r.account_id = t.account_id AND r.rule_id = t.id AND r.revision = t.revision`;

export const documentOf = (r: Row): TriggerRuleDocument => ({
  sourceId: s(r.source_id),
  eventTypes: (r.event_types as unknown[]).map(String),
  conditions: r.conditions as ConditionGroup,
  templateId: s(r.template_id),
  templateRevision: Number(r.template_revision),
  input: r.input_mapping as Record<string, InputSource>,
  grantId: s(r.grant_id),
  cooldownSeconds: Number(r.cooldown_seconds),
  review: r.review as ReviewTerms | null,
});

const viewOf = (r: Row): TriggerRuleView => ({
  id: s(r.id),
  name: s(r.name),
  description: s(r.description),
  state: s(r.state) as TriggerRuleState,
  revision: Number(r.revision),
  document: documentOf(r),
  lastStartedAt: maybe(r.last_started_at),
  createdBy: s(r.created_by),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

// A rule as an event is evaluated under it: the revision of its document in force when the event was received.
export interface RuleForEvent {
  id: string;
  revision: number;
  document: TriggerRuleDocument;
}

export interface RuleChange {
  name: string;
  description: string;
  state: TriggerRuleState;
  // A new revision of its document (null: it did not change).
  document: TriggerRuleDocument | null;
}

@Injectable()
export class TriggerRuleRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async list(orbitId: string): Promise<TriggerRuleView[]> {
    return (await this.db.query(`${CURRENT} WHERE t.account_id = $1 ORDER BY lower(t.name), t.id`, [orbitId])).map(viewOf);
  }

  // `lock`: "update" holds the rule for an owner's change (it keeps its key, so executions that name it are kept
  // meanwhile); "share" holds it for a dispatch -- an owner's change waits for the dispatches under way, and a dispatch
  // after it reads the rule as it now is.
  async get(orbitId: string, id: string, lock: "update" | "share" | null = null): Promise<TriggerRuleView | null> {
    if (lock !== null) await this.db.query(`SELECT 1 FROM automation.trigger_rules WHERE account_id = $1 AND id = $2 ${lock === "update" ? "FOR NO KEY UPDATE" : "FOR SHARE"}`, [orbitId, id]);
    // Read after it is held, in a statement of its own: a rule changed just before is read as it now is.
    const r = await this.db.one(`${CURRENT} WHERE t.account_id = $1 AND t.id = $2`, [orbitId, id]);
    return r === null ? null : viewOf(r);
  }

  async revisions(orbitId: string, id: string): Promise<TriggerRuleRevisionView[]> {
    const rows = await this.db.query("SELECT * FROM automation.trigger_rule_revisions WHERE account_id = $1 AND rule_id = $2 ORDER BY revision DESC", [orbitId, id]);
    return rows.map((r) => ({ revision: Number(r.revision), document: documentOf(r), createdBy: s(r.created_by), createdAt: iso(r.created_at) }));
  }

  // The rules the account has (not retired), counted while no other change of its rules can count them.
  async countLocked(orbitId: string): Promise<number> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`automation:rules:${orbitId}`]);
    return Number((await this.db.one("SELECT count(*) AS n FROM automation.trigger_rules WHERE account_id = $1 AND state <> 'retired'", [orbitId]))?.n ?? 0);
  }

  async insert(orbitId: string, id: string, req: { name: string; description: string; state: TriggerRuleState; document: TriggerRuleDocument }, by: string, at: string): Promise<void> {
    await this.db.query("INSERT INTO automation.trigger_rules (id, account_id, name, description, state, revision, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $7)", [id, orbitId, req.name, req.description, req.state, by, at]);
    await this.keepRevision(orbitId, id, 1, req.document, by, at);
  }

  async update(current: TriggerRuleView, orbitId: string, change: RuleChange, by: string, at: string): Promise<number> {
    const revision = change.document === null ? current.revision : current.revision + 1;
    if (change.document !== null) await this.keepRevision(orbitId, current.id, revision, change.document, by, at);
    await this.db.query("UPDATE automation.trigger_rules SET name = $3, description = $4, state = $5, revision = $6, updated_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, current.id, change.name, change.description, change.state, revision, at]);
    return revision;
  }

  // The rules that take an event of this source and type, in the order they were made: each enabled now, made by the
  // time the event was received (a rule takes events from when it is made), as its document stood then.
  async forEvent(orbitId: string, sourceId: string, eventType: string, receivedAt: string): Promise<RuleForEvent[]> {
    const rows = await this.db.query(
      `SELECT t.id, r.*
         FROM automation.trigger_rules t
         JOIN LATERAL (
           SELECT * FROM automation.trigger_rule_revisions rr
            WHERE rr.account_id = t.account_id AND rr.rule_id = t.id AND rr.created_at <= $4::timestamptz
            ORDER BY rr.revision DESC LIMIT 1
         ) r ON true
        WHERE t.account_id = $1 AND t.state = 'enabled' AND t.created_at <= $4::timestamptz AND r.source_id = $2 AND $3 = ANY (r.event_types)
        ORDER BY t.created_at, t.id`,
      [orbitId, sourceId, eventType, receivedAt],
    );
    return rows.map((r) => ({ id: s(r.id), revision: Number(r.revision), document: documentOf(r) }));
  }

  private async keepRevision(orbitId: string, id: string, revision: number, d: TriggerRuleDocument, by: string, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO automation.trigger_rule_revisions (account_id, rule_id, revision, source_id, event_types, conditions, input_mapping, template_id, template_revision, grant_id, cooldown_seconds, review, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5::text[], $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12::jsonb, $13, $14)`,
      [orbitId, id, revision, d.sourceId, d.eventTypes, jsonParam(d.conditions), jsonParam(d.input), d.templateId, d.templateRevision, d.grantId, d.cooldownSeconds, d.review === null ? null : jsonParam(d.review), by, at],
    );
  }
}
