// WHAT TODAY WATCHES, as it is kept (today.sources): one repository or project per row, under the connection it was chosen
// with. Every method takes the account first. A source's version counts what a person changed and what became of its
// access; a reading moves none.
import { Inject, Injectable } from "@nestjs/common";
import { PROVIDER_OF_SOURCE, type TodaySourceCounts, type TodaySourceKind, type TodaySourceState, type TodaySourceView, type TodayTrouble } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, type Row } from "../../../infra/db/db.js";
import type { ProviderScope } from "../application/provider.port.js";
import { sourceUrl } from "../domain/scopes.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export interface TodaySource {
  view: TodaySourceView;
  // The id the connection's identity has inside the source's organization (Azure DevOps).
  member: string | null;
}

const recordOf = (r: Row): TodaySource => {
  const kind = String(r.kind) as TodaySourceKind;
  const names = { kind, organization: String(r.organization), project: maybe(r.project), name: String(r.name) };
  return {
    view: {
      id: String(r.id),
      connectionId: String(r.connection_id),
      provider: PROVIDER_OF_SOURCE[kind],
      ...names,
      scopeKey: String(r.scope_key),
      url: sourceUrl(names),
      state: String(r.state) as TodaySourceState,
      syncMinutes: r.sync_minutes === null ? null : Number(r.sync_minutes),
      nextSyncAt: maybe(r.next_sync_at),
      lastSuccessAt: maybe(r.last_success_at),
      lastFullAt: maybe(r.last_full_at),
      complete: r.complete === true,
      failures: Number(r.failures),
      trouble: r.error_code === null ? null : { code: String(r.error_code), message: String(r.last_error ?? "") },
      createdAt: String(r.created_at),
      createdBy: String(r.created_by),
      version: Number(r.version),
    },
    member: maybe(r.member),
  };
};

export const NO_SOURCES: TodaySourceCounts = { active: 0, paused: 0, unconfirmed: 0, accessLost: 0, failing: 0 };

@Injectable()
export class TodaySourceRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The sources of the account's live connections, by their names.
  async list(orbitId: string): Promise<TodaySource[]> {
    const rows = await this.db.query(
      `SELECT s.* FROM today.sources s JOIN today.connections c ON c.account_id = s.account_id AND c.id = s.connection_id
        WHERE s.account_id = $1 AND s.state <> 'removed' AND c.state <> 'ended' ORDER BY s.organization, s.project NULLS FIRST, s.name, s.id`,
      [orbitId],
    );
    return rows.map(recordOf);
  }

  async get(orbitId: string, id: string, lock = false): Promise<TodaySource | null> {
    const r = await this.db.one(`SELECT * FROM today.sources WHERE account_id = $1 AND id = $2${lock ? " FOR NO KEY UPDATE" : ""}`, [orbitId, id]);
    return r === null ? null : recordOf(r);
  }

  // A connection's sources that are not removed.
  async of(orbitId: string, connectionId: string, lock = false): Promise<TodaySource[]> {
    return (await this.db.query(`SELECT * FROM today.sources WHERE account_id = $1 AND connection_id = $2 AND state <> 'removed' ORDER BY id${lock ? " FOR NO KEY UPDATE" : ""}`, [orbitId, connectionId])).map(recordOf);
  }

  async counts(orbitId: string): Promise<Map<string, TodaySourceCounts>> {
    const rows = await this.db.query(
      `SELECT connection_id, count(*) FILTER (WHERE state = 'active') AS active, count(*) FILTER (WHERE state = 'paused') AS paused, count(*) FILTER (WHERE state = 'unconfirmed') AS unconfirmed,
              count(*) FILTER (WHERE state = 'access_lost') AS access_lost, count(*) FILTER (WHERE state = 'active' AND error_code IS NOT NULL) AS failing
         FROM today.sources WHERE account_id = $1 AND state <> 'removed' GROUP BY connection_id`,
      [orbitId],
    );
    return new Map(rows.map((r) => [String(r.connection_id), { active: Number(r.active), paused: Number(r.paused), unconfirmed: Number(r.unconfirmed), accessLost: Number(r.access_lost), failing: Number(r.failing) }]));
  }

  async count(orbitId: string): Promise<number> {
    return Number((await this.db.one("SELECT count(*) AS n FROM today.sources s JOIN today.connections c ON c.account_id = s.account_id AND c.id = s.connection_id WHERE s.account_id = $1 AND s.state <> 'removed' AND c.state <> 'ended'", [orbitId]))?.n ?? 0);
  }

  // A scope a person chose, read for the first time as soon as it can be (`dueAt`).
  async insert(orbitId: string, connectionId: string, s: ProviderScope, by: string, at: string, dueAt: string): Promise<string> {
    const id = randomUUID();
    await this.db.run(
      `INSERT INTO today.sources (id, account_id, connection_id, kind, scope_key, organization, project, name, member, state, next_sync_at, created_at, created_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', $10, $11, $12, $11)`,
      [id, orbitId, connectionId, s.kind, s.scopeKey, s.organization, s.project, s.name, s.member, dueAt, at, by],
    );
    return id;
  }

  // The scopes an identity had chosen, waiting at the one that took its place until a person confirms each: nothing of
  // how they were read comes along.
  async carryUnconfirmed(orbitId: string, from: string, to: string, by: string, at: string): Promise<number> {
    return this.db.run(
      `INSERT INTO today.sources (id, account_id, connection_id, kind, scope_key, organization, project, name, state, created_at, created_by, updated_at)
       SELECT gen_random_uuid(), account_id, $3, kind, scope_key, organization, project, name, 'unconfirmed', $4, $5, $4 FROM today.sources WHERE account_id = $1 AND connection_id = $2 AND state <> 'removed'`,
      [orbitId, from, to, at, by],
    );
  }

  // Read again from now on, as the provider has it now.
  async activate(orbitId: string, id: string, s: ProviderScope, at: string, dueAt: string): Promise<void> {
    await this.db.run(
      `UPDATE today.sources SET state = 'active', organization = $3, project = $4, name = $5, member = $6, next_sync_at = $7, failures = 0, error_code = NULL, last_error = NULL, updated_at = $8, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, s.organization, s.project, s.name, s.member, dueAt, at],
    );
  }

  // Its names as the provider has them now (shown, and sent in a request's path; never what it is known by).
  async renamed(orbitId: string, id: string, s: ProviderScope, at: string): Promise<void> {
    await this.db.run(
      `UPDATE today.sources SET organization = $3, project = $4, name = $5, member = $6, updated_at = $7
        WHERE account_id = $1 AND id = $2 AND (organization, project, name, member) IS DISTINCT FROM ($3, $4, $5, $6)`,
      [orbitId, id, s.organization, s.project, s.name, s.member, at],
    );
  }

  // Not read any more: paused by a person, gone at the provider, or removed. A reading under way loses its hold, so
  // nothing it still brings is written.
  async stop(orbitId: string, id: string, state: "paused" | "access_lost" | "removed", why: TodayTrouble | null, at: string): Promise<void> {
    await this.db.run(
      `UPDATE today.sources SET state = $3, next_sync_at = NULL, lease_holder = NULL, lease_until = NULL, error_code = $4, last_error = $5, updated_at = $6, version = version + 1
        WHERE account_id = $1 AND id = $2 AND state <> $3`,
      [orbitId, id, state, why?.code.slice(0, 60) ?? null, why?.message.slice(0, 500) ?? null, at],
    );
  }

  async removeAll(orbitId: string, connectionId: string, at: string): Promise<number> {
    return this.db.run(
      `UPDATE today.sources SET state = 'removed', next_sync_at = NULL, lease_holder = NULL, lease_until = NULL, error_code = NULL, last_error = NULL, updated_at = $3, version = version + 1
        WHERE account_id = $1 AND connection_id = $2 AND state <> 'removed'`,
      [orbitId, connectionId, at],
    );
  }

  // How often it is read: its own, or (null) the account's. A shorter time counts at once.
  async paced(orbitId: string, id: string, syncMinutes: number | null, latest: string, at: string): Promise<void> {
    await this.db.run(
      "UPDATE today.sources SET sync_minutes = $3, next_sync_at = LEAST(next_sync_at, $4::timestamptz), updated_at = $5, version = version + 1 WHERE account_id = $1 AND id = $2",
      [orbitId, id, syncMinutes, latest, at],
    );
  }
}
