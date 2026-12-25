// AUTOMATION GRANTS' ROWS (0.8.2). Each grant has one row: its name, state, the revision of its scope in force, its
// expiry and its revocation. Every revision of its scope is kept whole and never changes (a trigger in the database
// refuses that). What a grant has started is read off its executions, never counted into its row: two dispatches at once
// would wait on each other's counts.
import { Inject, Injectable } from "@nestjs/common";
import type { AutomationGrantLimits, AutomationGrantRevisionView, AutomationGrantScope, AutomationGrantState, AutomationGrantView } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const CURRENT = `SELECT g.*, r.source_ids, r.template_ids, r.department_ids, r.limits
  FROM automation.grants g
  JOIN automation.grant_revisions r ON r.account_id = g.account_id AND r.grant_id = g.id AND r.revision = g.revision`;

const limitsOf = (v: unknown): AutomationGrantLimits => {
  const o = (v ?? {}) as Record<string, unknown>;
  const n = (x: unknown): number | null => (typeof x === "number" ? x : null);
  return { missionsPerHour: n(o.missionsPerHour), missionsPerDay: n(o.missionsPerDay), openMissions: n(o.openMissions) };
};

const scopeOf = (r: Row): AutomationGrantScope => ({
  sourceIds: (r.source_ids as unknown[]).map(String),
  templateIds: (r.template_ids as unknown[]).map(String),
  departmentIds: (r.department_ids as unknown[]).map(String),
  limits: limitsOf(r.limits),
});

// The scope as two scopes are compared by: its ids in one order, its limits in one shape.
export const canonicalScope = (g: AutomationGrantScope): AutomationGrantScope => ({
  sourceIds: [...new Set(g.sourceIds)].sort(),
  templateIds: [...new Set(g.templateIds)].sort(),
  departmentIds: [...new Set(g.departmentIds)].sort(),
  limits: { missionsPerHour: g.limits.missionsPerHour, missionsPerDay: g.limits.missionsPerDay, openMissions: g.limits.openMissions },
});

export interface GrantUsage {
  lastHour: number;
  lastDay: number;
  open: number;
}
const NO_USAGE: GrantUsage = { lastHour: 0, lastDay: 0, open: 0 };

// Revoked for ever; expired once its time is past (it stays active in its row: a new expiry makes it live again).
export const grantStateOf = (state: string, expiresAt: string | null, now: string): AutomationGrantState =>
  state === "revoked" ? "revoked" : expiresAt !== null && Date.parse(expiresAt) <= Date.parse(now) ? "expired" : "active";

const viewOf = (r: Row, usage: GrantUsage, now: string): AutomationGrantView => ({
  id: s(r.id),
  name: s(r.name),
  description: s(r.description),
  state: grantStateOf(s(r.state), maybe(r.expires_at), now),
  revision: Number(r.revision),
  scope: scopeOf(r),
  expiresAt: maybe(r.expires_at),
  revokedAt: maybe(r.revoked_at),
  revokedBy: r.revoked_by === null ? null : s(r.revoked_by),
  revokeReason: r.revoke_reason === null ? null : s(r.revoke_reason),
  usage,
  createdBy: s(r.created_by),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

export interface GrantChange {
  name: string;
  description: string;
  // A new revision of its scope (null: it did not change).
  scope: AutomationGrantScope | null;
  expiresAt: string | null;
}

@Injectable()
export class AutomationGrantRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async list(orbitId: string, now: string): Promise<AutomationGrantView[]> {
    const rows = await this.db.query(`${CURRENT} WHERE g.account_id = $1 ORDER BY lower(g.name), g.id`, [orbitId]);
    const usage = await this.usage(orbitId, null, now);
    return rows.map((r) => viewOf(r, usage.get(s(r.id)) ?? NO_USAGE, now));
  }

  // `lock`: "update" holds the grant for a change that keeps its key (an owner's, a dispatch's count), so two of them are
  // one after the other while executions that only name it (FOR KEY SHARE) are kept meanwhile.
  async get(orbitId: string, id: string, now: string, lock: "update" | null = null): Promise<AutomationGrantView | null> {
    if (lock === "update") await this.db.query("SELECT 1 FROM automation.grants WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [orbitId, id]);
    // Read after it is held, in a statement of its own: a grant changed just before is read as it now is.
    const r = await this.db.one(`${CURRENT} WHERE g.account_id = $1 AND g.id = $2`, [orbitId, id]);
    if (r === null) return null;
    return viewOf(r, (await this.usage(orbitId, id, now)).get(id) ?? NO_USAGE, now);
  }

  async revisions(orbitId: string, id: string): Promise<AutomationGrantRevisionView[]> {
    const rows = await this.db.query("SELECT * FROM automation.grant_revisions WHERE account_id = $1 AND grant_id = $2 ORDER BY revision DESC", [orbitId, id]);
    return rows.map((r) => ({ revision: Number(r.revision), scope: scopeOf(r), createdBy: s(r.created_by), createdAt: iso(r.created_at) }));
  }

  // The grants the account keeps (revoked ones too: they are kept for ever), counted while no other change of its grants
  // can count them.
  async countLocked(orbitId: string): Promise<number> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`automation:grants:${orbitId}`]);
    return Number((await this.db.one("SELECT count(*) AS n FROM automation.grants WHERE account_id = $1 AND state <> 'revoked'", [orbitId]))?.n ?? 0);
  }

  async insert(orbitId: string, id: string, req: { name: string; description: string; scope: AutomationGrantScope; expiresAt: string | null }, by: string, at: string): Promise<void> {
    await this.db.query(
      "INSERT INTO automation.grants (id, account_id, name, description, state, revision, expires_at, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, 'active', 1, $5, $6, $7, $7)",
      [id, orbitId, req.name, req.description, req.expiresAt, by, at],
    );
    await this.keepRevision(orbitId, id, 1, req.scope, by, at);
  }

  async update(current: AutomationGrantView, orbitId: string, change: GrantChange, by: string, at: string): Promise<number> {
    const revision = change.scope === null ? current.revision : current.revision + 1;
    if (change.scope !== null) await this.keepRevision(orbitId, current.id, revision, change.scope, by, at);
    await this.db.query(
      "UPDATE automation.grants SET name = $3, description = $4, revision = $5, expires_at = $6, updated_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2",
      [orbitId, current.id, change.name, change.description, revision, change.expiresAt, at],
    );
    return revision;
  }

  async revoke(orbitId: string, id: string, by: string, reason: string, at: string): Promise<void> {
    await this.db.query(
      "UPDATE automation.grants SET state = 'revoked', revoked_at = $3, revoked_by = $4, revoke_reason = $5, updated_at = $3, version = version + 1 WHERE account_id = $1 AND id = $2 AND state = 'active'",
      [orbitId, id, at, by, reason],
    );
  }

  // What each grant (one, or every grant of the account) started in the last hour and day -- a mission, or an approval
  // asked of the owner -- and what it has open now: its missions not yet ended, and its approvals still asked.
  async usage(orbitId: string, grantId: string | null, now: string): Promise<Map<string, GrantUsage>> {
    const hourAgo = new Date(Date.parse(now) - HOUR_MS).toISOString();
    const dayAgo = new Date(Date.parse(now) - DAY_MS).toISOString();
    const started = await this.db.query(
      `SELECT x.grant_id, count(*) FILTER (WHERE x.decided_at > $2::timestamptz) AS last_hour, count(*) AS last_day
         FROM automation.trigger_executions x
        WHERE x.account_id = $1 AND x.state IN ('started', 'awaiting_approval') AND x.decided_at > $3::timestamptz AND ($4::uuid IS NULL OR x.grant_id = $4::uuid)
        GROUP BY x.grant_id`,
      [orbitId, hourAgo, dayAgo, grantId],
    );
    const open = await this.db.query(
      `SELECT o.grant_id, count(*) AS open FROM (
         SELECT x.grant_id FROM workforce.missions m
           JOIN automation.trigger_executions x ON x.account_id = m.account_id AND x.mission_id = m.id
          WHERE m.account_id = $1 AND m.origin_kind = 'trigger' AND m.state = 'open' AND ($2::uuid IS NULL OR x.grant_id = $2::uuid)
         UNION ALL
         SELECT x.grant_id FROM automation.trigger_executions x
          WHERE x.account_id = $1 AND x.state = 'awaiting_approval' AND ($2::uuid IS NULL OR x.grant_id = $2::uuid)
       ) o GROUP BY o.grant_id`,
      [orbitId, grantId],
    );
    const out = new Map<string, GrantUsage>();
    for (const r of started) out.set(s(r.grant_id), { ...NO_USAGE, lastHour: Number(r.last_hour), lastDay: Number(r.last_day) });
    for (const r of open) out.set(s(r.grant_id), { ...(out.get(s(r.grant_id)) ?? NO_USAGE), open: Number(r.open) });
    return out;
  }

  private async keepRevision(orbitId: string, id: string, revision: number, scope: AutomationGrantScope, by: string, at: string): Promise<void> {
    const g = canonicalScope(scope);
    await this.db.query(
      "INSERT INTO automation.grant_revisions (account_id, grant_id, revision, source_ids, template_ids, department_ids, limits, created_by, created_at) VALUES ($1, $2, $3, $4::uuid[], $5::uuid[], $6::uuid[], $7::jsonb, $8, $9)",
      [orbitId, id, revision, g.sourceIds, g.templateIds, g.departmentIds, jsonParam(g.limits), by, at],
    );
  }
}
