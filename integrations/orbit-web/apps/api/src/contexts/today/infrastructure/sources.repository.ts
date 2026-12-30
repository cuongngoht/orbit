// WHAT TODAY WATCHES, as it is kept (today.sources): one repository or project per row, under the connection it was chosen
// with. Every method takes the account first. A source's version counts what a person changed and what became of its
// access; a reading moves none.
import { Inject, Injectable } from "@nestjs/common";
import { PROVIDER_OF_SOURCE, TODAY_TEAMS_MINUTES, type TodaySourceCounts, type TodaySourceKind, type TodaySourceState, type TodaySourceView, type TodayStream, type TodayTrouble } from "@orbit-web/contracts";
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
  const names = { kind, organization: String(r.organization), project: maybe(r.project), name: String(r.name), scopeKey: String(r.scope_key) };
  return {
    view: {
      id: String(r.id),
      connectionId: String(r.connection_id),
      provider: PROVIDER_OF_SOURCE[kind],
      ...names,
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

// Where one kind of reading of a source stands (today.source_streams).
export interface SourceStream {
  // The pass under way, or the last one: its number, when it began, and the next page to read (null: none is under way).
  pass: number;
  passStartedAt: string | null;
  cursor: string | null;
  etag: string | null;
  // When a pass last came to the end of the list (null: never), and when its last page was read.
  lastSuccessAt: string | null;
  readAt: string | null;
}

const NOT_READ_YET: SourceStream = { pass: 0, passStartedAt: null, cursor: null, etag: null, lastSuccessAt: null, readAt: null };

// How often a source is read when it is not for its person to say (null: as the account's preferences do).
const paceOf = (kind: TodaySourceKind): number | null => (PROVIDER_OF_SOURCE[kind] === "microsoft_teams" ? TODAY_TEAMS_MINUTES : null);

// Whether something of a source is to be read by itself now. One whose last reading failed is read whole soon, and that
// brings these too.
const WOKEN = (now: string): string => `s.error_code IS NULL AND EXISTS (SELECT 1 FROM today.source_wakes w WHERE w.account_id = s.account_id AND w.source_id = s.id AND w.due_at <= ${now})`;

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
  async insert(orbitId: string, connectionId: string, s: ProviderScope, by: string, at: string): Promise<string> {
    const id = randomUUID();
    await this.db.run(
      `INSERT INTO today.sources (id, account_id, connection_id, kind, scope_key, organization, project, name, member, state, next_sync_at, created_at, created_by, updated_at, sync_minutes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', $10, $10, $11, $10, $12)`,
      [id, orbitId, connectionId, s.kind, s.scopeKey, s.organization, s.project, s.name, s.member, at, by, paceOf(s.kind)],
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

  // Read again from now on, as the provider has it now -- from the start: where its last reading stood says nothing of what
  // happened while it was not read.
  async activate(orbitId: string, id: string, s: ProviderScope, at: string): Promise<void> {
    await this.db.run(
      `UPDATE today.sources SET state = 'active', organization = $3, project = $4, name = $5, member = $6, next_sync_at = $7, failures = 0, error_code = NULL, last_error = NULL, updated_at = $7, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, s.organization, s.project, s.name, s.member, at],
    );
    await this.db.run("UPDATE today.source_streams SET cursor = NULL, etag = NULL, updated_at = $3 WHERE account_id = $1 AND source_id = $2", [orbitId, id, at]);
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

  // The account reads sooner from now on: so are those that go by its pace.
  async pacedByAccount(orbitId: string, latest: string): Promise<void> {
    await this.db.run("UPDATE today.sources SET next_sync_at = $2 WHERE account_id = $1 AND state = 'active' AND sync_minutes IS NULL AND next_sync_at > $2", [orbitId, latest]);
  }

  // ---- when they are read ---------------------------------------------------------------------------------------------

  // Due now, because somebody said so.
  async due(orbitId: string, ids: readonly string[], at: string): Promise<void> {
    await this.db.run("UPDATE today.sources SET next_sync_at = LEAST(next_sync_at, $3::timestamptz) WHERE account_id = $1 AND id = ANY($2::uuid[]) AND state = 'active'", [orbitId, ids, at]);
  }

  // The provider said that something happened in these scopes: they are read again now -- or, read a moment ago, a little
  // later (`rest` ms after that reading began), so that a burst of events is one reading. One that fails keeps to its own
  // pause. A scope is named by its key, or by Azure DevOps's id of the repository or the project, which no two share
  // whatever their organization. Returns each connection with something due now because of it.
  async woken(orbitId: string, scopes: { scopeKeys: readonly string[]; azureIds: readonly string[] }, now: string, rest: number): Promise<{ connectionId: string; sourceIds: string[] }[]> {
    const rows = await this.db.query(
      `UPDATE today.sources SET next_sync_at = LEAST(next_sync_at, GREATEST($4::timestamptz, coalesce(last_read_at + make_interval(secs => $5), $4::timestamptz)))
        WHERE account_id = $1 AND state = 'active' AND failures = 0 AND (scope_key = ANY($2::text[]) OR (kind IN ('azure_project', 'azure_repository') AND split_part(scope_key, ':', 4) = ANY($3::text[])))
        RETURNING id, connection_id, next_sync_at <= $4::timestamptz AS due`,
      [orbitId, scopes.scopeKeys, scopes.azureIds, now, rest / 1000],
    );
    const due = new Map<string, string[]>();
    for (const r of rows) if (r.due === true) due.set(String(r.connection_id), [...(due.get(String(r.connection_id)) ?? []), String(r.id)]);
    return [...due].map(([connectionId, sourceIds]) => ({ connectionId, sourceIds }));
  }

  // The connections of every account with something due that can be read now -- a source, or one thing of it -- the longest
  // overdue first, and that nobody reads already.
  async dueConnections(now: string, limit: number): Promise<{ orbitId: string; connectionId: string }[]> {
    const rows = await this.db.query(
      `WITH due AS (
         SELECT account_id, id, next_sync_at AS at FROM today.sources WHERE state = 'active' AND next_sync_at <= $1
         UNION ALL
         SELECT s.account_id, s.id, w.due_at FROM today.source_wakes w JOIN today.sources s ON s.account_id = w.account_id AND s.id = w.source_id AND s.error_code IS NULL WHERE w.due_at <= $1)
       SELECT s.account_id, s.connection_id, min(due.at) AS since FROM due
         JOIN today.sources s ON s.account_id = due.account_id AND s.id = due.id
         JOIN app.accounts a ON a.id = s.account_id AND a.status = 'active'
         JOIN today.connections c ON c.account_id = s.account_id AND c.id = s.connection_id AND c.state = 'connected' AND (c.wait_until IS NULL OR c.wait_until <= $1)
         LEFT JOIN today.preferences p ON p.account_id = s.account_id
        WHERE s.state = 'active' AND (s.lease_until IS NULL OR s.lease_until <= $1) AND coalesce(p.discovery_on, true)
          AND NOT EXISTS (SELECT 1 FROM today.sync_runs r WHERE r.account_id = s.account_id AND r.connection_id = s.connection_id AND r.state IN ('queued', 'running'))
        GROUP BY s.account_id, s.connection_id ORDER BY since, s.connection_id LIMIT $2`,
      [now, limit],
    );
    return rows.map((r) => ({ orbitId: String(r.account_id), connectionId: String(r.connection_id) }));
  }

  // ---- while one is read ----------------------------------------------------------------------------------------------

  // Takes one source of a connection that nobody reads: of those a run was asked for (`run`), then -- when what is due by
  // itself is read too (`all`) -- the longest overdue. From here on only `holder` writes what it brings. It is read WHOLE,
  // and its next such reading is a whole interval after this one began -- unless only single things of it are to be read,
  // which moves none of that. Null: there is none to take.
  async take(orbitId: string, connectionId: string, o: { run: string; all: boolean; holder: string; now: string; until: string; usualMinutes: number }): Promise<{ source: TodaySource; whole: boolean } | null> {
    const r = await this.db.one(
      `WITH picked AS MATERIALIZED (
         SELECT s.id, s.next_sync_at <= $4 OR NOT (${WOKEN("$4")}) AS whole FROM today.sources s
           LEFT JOIN today.sync_run_sources q ON q.account_id = s.account_id AND q.source_id = s.id AND q.run_id = $3 AND q.state = 'queued'
          WHERE s.account_id = $1 AND s.connection_id = $2 AND s.state = 'active' AND (s.lease_until IS NULL OR s.lease_until <= $4)
            AND (q.run_id IS NOT NULL OR ($8 AND (s.next_sync_at <= $4 OR ${WOKEN("$4")})))
          ORDER BY q.run_id IS NULL, s.next_sync_at, s.id LIMIT 1 FOR NO KEY UPDATE OF s SKIP LOCKED)
       UPDATE today.sources t SET lease_holder = $5, lease_until = $6, last_read_at = CASE WHEN p.whole THEN $4::timestamptz ELSE t.last_read_at END,
              next_sync_at = CASE WHEN p.whole THEN $4::timestamptz + make_interval(mins => coalesce(t.sync_minutes, $7)) ELSE t.next_sync_at END
         FROM picked p WHERE t.account_id = $1 AND t.id = p.id RETURNING t.*, p.whole`,
      [orbitId, connectionId, o.run, o.now, o.holder, o.until, o.usualMinutes, o.all],
    );
    return r === null ? null : { source: recordOf(r), whole: r.whole === true };
  }

  // Whether `holder` still reads it: its row is held to the end of the transaction, so nothing a reading writes there is
  // written once a person stopped it, or another reading took it. The lease goes on until `until`.
  async held(orbitId: string, id: string, holder: string, until: string): Promise<boolean> {
    return (await this.db.run("UPDATE today.sources SET lease_until = $4 WHERE account_id = $1 AND id = $2 AND lease_holder = $3 AND state = 'active'", [orbitId, id, holder, until])) > 0;
  }

  // Read to the end. `whole`: everything that had been there and was not listed was asked for too.
  async wasRead(orbitId: string, id: string, holder: string, whole: boolean, at: string): Promise<boolean> {
    const n = await this.db.run(
      `UPDATE today.sources SET lease_holder = NULL, lease_until = NULL, failures = 0, error_code = NULL, last_error = NULL, complete = true, last_success_at = $4, last_full_at = CASE WHEN $5 THEN $4 ELSE last_full_at END, updated_at = $4
        WHERE account_id = $1 AND id = $2 AND lease_holder = $3`,
      [orbitId, id, holder, at, whole],
    );
    return n > 0;
  }

  // It could not be read: said on it, and tried again at `nextAt`. Returns how often it failed in a row (0: not held).
  async wasNotRead(orbitId: string, id: string, holder: string, why: TodayTrouble, nextAt: string, at: string): Promise<number> {
    const r = await this.db.one(
      `UPDATE today.sources SET lease_holder = NULL, lease_until = NULL, failures = failures + 1, error_code = $4, last_error = $5, complete = false, next_sync_at = $6, updated_at = $7
        WHERE account_id = $1 AND id = $2 AND lease_holder = $3 RETURNING failures`,
      [orbitId, id, holder, why.code.slice(0, 60), why.message.slice(0, 500), nextAt, at],
    );
    return r === null ? 0 : Number(r.failures);
  }

  // The reading stopped before its end for a reason that is not the source's: it goes on where it stood, as soon as it can.
  async letGo(orbitId: string, id: string, holder: string, now: string): Promise<void> {
    await this.db.run("UPDATE today.sources SET lease_holder = NULL, lease_until = NULL, complete = false, next_sync_at = LEAST(next_sync_at, $4::timestamptz) WHERE account_id = $1 AND id = $2 AND lease_holder = $3", [orbitId, id, holder, now]);
  }

  // Only single things of it were read, or were to be: of the source as a whole that says nothing. False: it was no longer
  // this reading's.
  async released(orbitId: string, id: string, holder: string): Promise<boolean> {
    return (await this.db.run("UPDATE today.sources SET lease_holder = NULL, lease_until = NULL WHERE account_id = $1 AND id = $2 AND lease_holder = $3", [orbitId, id, holder])) > 0;
  }

  // Every reading of the connection that stopped without a word (its worker ended): what it held can be read again.
  async reclaim(orbitId: string, connectionId: string, now: string): Promise<void> {
    await this.db.run("UPDATE today.sources SET lease_holder = NULL, lease_until = NULL, next_sync_at = LEAST(next_sync_at, $3::timestamptz) WHERE account_id = $1 AND connection_id = $2 AND lease_holder IS NOT NULL AND state = 'active'", [orbitId, connectionId, now]);
  }

  // Nothing of the connection could be read: what is due is tried again sooner than its interval, later each time it fails
  // (domain/pace.ts, for them all at once), and says why.
  async failedAll(orbitId: string, connectionId: string, why: TodayTrouble, now: string, usualMinutes: number): Promise<void> {
    await this.db.run(
      `UPDATE today.sources s SET failures = failures + 1, complete = false, error_code = $3, last_error = $4, updated_at = $5,
              next_sync_at = $5::timestamptz + make_interval(secs => LEAST(60 * coalesce(sync_minutes, $6), 60 * power(2, LEAST(failures, 16))) * (0.75 + random() * 0.5))
        WHERE account_id = $1 AND connection_id = $2 AND state = 'active' AND (next_sync_at <= $5 OR ${WOKEN("$5")})`,
      [orbitId, connectionId, why.code.slice(0, 60), why.message.slice(0, 500), now, usualMinutes],
    );
  }

  // Nothing of the connection may be read now: what is due waits its whole interval -- the account's own, when its is a day:
  // that nothing may be read is asked here, and costs the provider nothing -- and says why.
  async refusedAll(orbitId: string, connectionId: string, why: TodayTrouble, now: string, usualMinutes: number): Promise<void> {
    await this.db.run(
      `UPDATE today.sources s SET next_sync_at = $5::timestamptz + make_interval(mins => CASE WHEN sync_minutes = $7 THEN $6 ELSE coalesce(sync_minutes, $6) END), complete = false, error_code = $3, last_error = $4, updated_at = $5
        WHERE account_id = $1 AND connection_id = $2 AND state = 'active' AND (next_sync_at <= $5 OR ${WOKEN("$5")})`,
      [orbitId, connectionId, why.code.slice(0, 60), why.message.slice(0, 500), now, usualMinutes, TODAY_TEAMS_MINUTES],
    );
  }

  // The source of the connection that watches a scope now (null: none does).
  async watching(orbitId: string, connectionId: string, scopeKey: string): Promise<string | null> {
    const r = await this.db.one("SELECT id FROM today.sources WHERE account_id = $1 AND connection_id = $2 AND scope_key = $3 AND state = 'active'", [orbitId, connectionId, scopeKey]);
    return r === null ? null : String(r.id);
  }

  // ---- where each kind of reading of one stands ------------------------------------------------------------------------

  async stream(orbitId: string, id: string, stream: TodayStream): Promise<SourceStream> {
    const r = await this.db.one("SELECT * FROM today.source_streams WHERE account_id = $1 AND source_id = $2 AND stream = $3", [orbitId, id, stream]);
    return r === null ? NOT_READ_YET : { pass: Number(r.pass), passStartedAt: maybe(r.pass_started_at), cursor: maybe(r.cursor), etag: maybe(r.etag), lastSuccessAt: maybe(r.last_success_at), readAt: maybe(r.updated_at) };
  }

  // `restarted`: a pass that had not ended was given up for this one.
  async advanced(orbitId: string, id: string, stream: TodayStream, s: SourceStream, restarted: boolean, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO today.source_streams (account_id, source_id, stream, pass, pass_started_at, cursor, etag, last_success_at, restarts, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (account_id, source_id, stream) DO UPDATE SET pass = $4, pass_started_at = $5, cursor = $6, etag = $7, last_success_at = $8, restarts = today.source_streams.restarts + $9, updated_at = $10`,
      [orbitId, id, stream, s.pass, s.passStartedAt, s.cursor, s.etag, s.lastSuccessAt, restarted ? 1 : 0, at],
    );
  }

  // The list a pass read is not all there is to say of the source: the next one is asked for whole.
  async forgetList(orbitId: string, id: string, stream: TodayStream): Promise<void> {
    await this.db.run("UPDATE today.source_streams SET etag = NULL WHERE account_id = $1 AND source_id = $2 AND stream = $3 AND etag IS NOT NULL", [orbitId, id, stream]);
  }
}
