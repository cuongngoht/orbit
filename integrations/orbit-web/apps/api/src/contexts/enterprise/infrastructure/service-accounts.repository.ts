// SERVICE ACCOUNTS' ROWS (0.8.2): one row per service account (its name, state, the revision of its grant in force and
// its version), every revision of its grant kept whole and never changed (a trigger in the database refuses it), and its
// keys -- the SHA-256 of each secret, never the secret -- revoked with a reason, never deleted.
import { Inject, Injectable } from "@nestjs/common";
import { isEnterpriseScope, type ApiKeyState, type ApiKeyView, type ServiceAccountGrant, type ServiceAccountGrantView, type ServiceAccountLimits, type ServiceAccountState, type ServiceAccountView } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { keyPrefix } from "../../../infra/enterprise/api-keys.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// The keys a view shows: every live one, and the newest of the others.
const OTHER_KEYS_SHOWN = 20;

const CURRENT = `SELECT a.*, g.department_id, g.scopes, g.template_ids, g.limits, g.created_by AS grant_created_by, g.created_at AS grant_created_at
  FROM enterprise.service_accounts a
  JOIN enterprise.grants g ON g.account_id = a.account_id AND g.service_account_id = a.id AND g.revision = a.grant_revision`;

const LIVE = "c.revoked_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > $2::timestamptz)";

const limitsOf = (v: unknown): ServiceAccountLimits => {
  const o = (v ?? {}) as Record<string, unknown>;
  const n = (x: unknown): number | null => (typeof x === "number" ? x : null);
  return { missionsPerHour: n(o.missionsPerHour), missionsPerDay: n(o.missionsPerDay), openMissions: n(o.openMissions) };
};

const grantOf = (r: Row, revision: number, by: unknown, at: unknown): ServiceAccountGrantView => ({
  departmentId: s(r.department_id),
  scopes: (r.scopes as unknown[]).filter(isEnterpriseScope),
  templateIds: (r.template_ids as unknown[]).map(String),
  limits: limitsOf(r.limits),
  revision,
  createdBy: s(by),
  createdAt: s(at),
});

const stateOf = (r: Row, now: string): ApiKeyState => (r.revoked_at !== null ? "revoked" : r.expires_at !== null && Date.parse(s(r.expires_at)) <= Date.parse(now) ? "expired" : "live");

export const keyViewOf = (r: Row, now: string): ApiKeyView => ({
  id: s(r.id),
  prefix: keyPrefix(s(r.id)),
  state: stateOf(r, now),
  createdBy: s(r.created_by),
  createdAt: s(r.created_at),
  expiresAt: maybe(r.expires_at),
  revokedAt: maybe(r.revoked_at),
  revokedBy: maybe(r.revoked_by),
  revokeReason: maybe(r.revoke_reason),
  lastUsedAt: maybe(r.last_used_at),
});

const viewOf = (r: Row, keys: ApiKeyView[]): ServiceAccountView => ({
  id: s(r.id),
  name: s(r.name),
  description: s(r.description),
  state: s(r.state) as ServiceAccountState,
  grant: grantOf(r, Number(r.grant_revision), r.grant_created_by, r.grant_created_at),
  keys,
  createdBy: s(r.created_by),
  createdAt: s(r.created_at),
  updatedAt: s(r.updated_at),
  version: Number(r.version),
});

// The grant as a value two grants are compared by (the contracts' check already put it in its one order).
export const canonicalGrant = (g: ServiceAccountGrant): ServiceAccountGrant => ({ departmentId: g.departmentId, scopes: [...g.scopes], templateIds: [...g.templateIds].sort(), limits: { missionsPerHour: g.limits.missionsPerHour, missionsPerDay: g.limits.missionsPerDay, openMissions: g.limits.openMissions } });

export interface KeyRow {
  id: string;
  state: ApiKeyState;
}

@Injectable()
export class ServiceAccountRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async list(orbitId: string, now: string): Promise<ServiceAccountView[]> {
    const rows = await this.db.query(`${CURRENT} WHERE a.account_id = $1 ORDER BY lower(a.name), a.id`, [orbitId]);
    const keys = await this.keysOf(orbitId, null, now);
    return rows.map((r) => viewOf(r, keys.get(s(r.id)) ?? []));
  }

  // `lock`: "update" takes the service account to change it (its grant, its keys), so two changes are one after the other.
  async get(orbitId: string, id: string, now: string, lock: "update" | null = null): Promise<ServiceAccountView | null> {
    const r = await this.db.one(`${CURRENT} WHERE a.account_id = $1 AND a.id = $2${lock === "update" ? " FOR UPDATE OF a" : ""}`, [orbitId, id]);
    if (r === null) return null;
    return viewOf(r, (await this.keysOf(orbitId, id, now)).get(id) ?? []);
  }

  async grants(orbitId: string, id: string): Promise<ServiceAccountGrantView[]> {
    const rows = await this.db.query("SELECT * FROM enterprise.grants WHERE account_id = $1 AND service_account_id = $2 ORDER BY revision DESC", [orbitId, id]);
    return rows.map((r) => grantOf(r, Number(r.revision), r.created_by, r.created_at));
  }

  // Service accounts the account has (counted under a lock, so two creations at once are counted one after the other).
  async countLocked(orbitId: string): Promise<number> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`enterprise:service-accounts:${orbitId}`]);
    return Number((await this.db.one("SELECT count(*) AS n FROM enterprise.service_accounts WHERE account_id = $1", [orbitId]))?.n ?? 0);
  }

  async insert(orbitId: string, id: string, req: { name: string; description: string; grant: ServiceAccountGrant }, by: string, at: string): Promise<void> {
    await this.db.query("INSERT INTO enterprise.service_accounts (id, account_id, name, description, state, grant_revision, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, 'active', 1, $5, $6, $6)", [id, orbitId, req.name, req.description, by, at]);
    await this.keepGrant(orbitId, id, 1, req.grant, by, at);
  }

  // Its name, description and state, and -- when its grant changed -- a new revision of it. Its version moves either way.
  async update(a: ServiceAccountView, orbitId: string, change: { name: string; description: string; state: ServiceAccountState; grant: ServiceAccountGrant | null }, by: string, at: string): Promise<number> {
    const revision = change.grant === null ? a.grant.revision : a.grant.revision + 1;
    if (change.grant !== null) await this.keepGrant(orbitId, a.id, revision, change.grant, by, at);
    await this.db.query("UPDATE enterprise.service_accounts SET name = $3, description = $4, state = $5, grant_revision = $6, updated_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, a.id, change.name, change.description, change.state, revision, at]);
    return revision;
  }

  // A change to its keys is a change to it: its version moves (a view read before shows keys that changed).
  async touched(orbitId: string, id: string, at: string): Promise<void> {
    await this.db.query("UPDATE enterprise.service_accounts SET updated_at = $3, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, at]);
  }

  async liveKeys(orbitId: string, id: string, now: string): Promise<number> {
    return Number((await this.db.one(`SELECT count(*) AS n FROM enterprise.credentials c WHERE c.account_id = $1 AND c.service_account_id = $3 AND ${LIVE}`, [orbitId, now, id]))?.n ?? 0);
  }

  async insertKey(orbitId: string, serviceAccountId: string, key: { id: string; hash: string; expiresAt: string | null }, by: string, at: string): Promise<ApiKeyView> {
    const r = await this.db.one("INSERT INTO enterprise.credentials (id, account_id, service_account_id, secret_hash, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *", [key.id, orbitId, serviceAccountId, key.hash, by, at, key.expiresAt]);
    return keyViewOf(r as Row, at);
  }

  // One key of the service account, taken to change it.
  async key(orbitId: string, serviceAccountId: string, keyId: string, now: string): Promise<ApiKeyView | null> {
    const r = await this.db.one("SELECT * FROM enterprise.credentials WHERE account_id = $1 AND service_account_id = $2 AND id = $3 FOR UPDATE", [orbitId, serviceAccountId, keyId]);
    return r === null ? null : keyViewOf(r, now);
  }

  async revokeKey(orbitId: string, keyId: string, by: string, reason: string, at: string): Promise<ApiKeyView> {
    const r = await this.db.one("UPDATE enterprise.credentials SET revoked_at = $3, revoked_by = $4, revoke_reason = $5 WHERE account_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING *", [orbitId, keyId, at, by, reason]);
    return keyViewOf(r as Row, at);
  }

  private async keepGrant(orbitId: string, id: string, revision: number, grant: ServiceAccountGrant, by: string, at: string): Promise<void> {
    const g = canonicalGrant(grant);
    await this.db.query("INSERT INTO enterprise.grants (account_id, service_account_id, revision, department_id, scopes, template_ids, limits, created_by, created_at) VALUES ($1, $2, $3, $4, $5::text[], $6::uuid[], $7::jsonb, $8, $9)", [orbitId, id, revision, g.departmentId, g.scopes, g.templateIds, jsonParam(g.limits), by, at]);
  }

  // Each service account's keys (one's, or the account's): every live key, and the newest others.
  private async keysOf(orbitId: string, serviceAccountId: string | null, now: string): Promise<Map<string, ApiKeyView[]>> {
    const rows = await this.db.query(
      `SELECT * FROM (
         SELECT c.*, ${LIVE} AS live,
                row_number() OVER (PARTITION BY c.service_account_id, (${LIVE}) ORDER BY c.created_at DESC, c.id DESC) AS n
           FROM enterprise.credentials c
          WHERE c.account_id = $1 AND ($3::uuid IS NULL OR c.service_account_id = $3::uuid)
       ) k WHERE k.live OR k.n <= ${OTHER_KEYS_SHOWN}
       ORDER BY k.created_at DESC, k.id DESC`,
      [orbitId, now, serviceAccountId],
    );
    const out = new Map<string, ApiKeyView[]>();
    for (const r of rows) {
      const list = out.get(s(r.service_account_id)) ?? [];
      list.push(keyViewOf(r, now));
      out.set(s(r.service_account_id), list);
    }
    return out;
  }
}
