// THE READINGS OF THE ACCOUNTS' CONNECTIONS, as they are kept (today.sync_runs, and a row for each source a run read or was
// asked to read). A connection has one run at a time (a unique index says so), and whoever takes a run up again after its
// worker stopped gets a new number for it (`retries`): only the run's last worker writes how it ends.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayProvider, TodaySourceKind, TodaySourceReading, TodaySyncReason, TodaySyncRunView, TodaySyncSourceView, TodaySyncState, TodayTrouble } from "@orbit-web/contracts";
import { Db, type Param, type Row } from "../../../infra/db/db.js";
import { sourceTitle } from "../domain/scopes.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const trouble = (r: Row): TodayTrouble | null => (r.error_code === null ? null : { code: String(r.error_code), message: String(r.error ?? "") });
const cut = (t: TodayTrouble | null): [string | null, string | null] => [t?.code.slice(0, 60) ?? null, t?.message.slice(0, 500) ?? null];

const LIVE = "('queued', 'running')";

export interface SyncRun {
  orbitId: string;
  id: string;
  connectionId: string;
  reason: TodaySyncReason;
  state: TodaySyncState;
  correlationId: string;
  // Which of its workers is at it.
  retries: number;
}

const runOf = (r: Row): SyncRun => ({
  orbitId: String(r.account_id),
  id: String(r.id),
  connectionId: String(r.connection_id),
  reason: String(r.reason) as TodaySyncReason,
  state: String(r.state) as TodaySyncState,
  correlationId: String(r.correlation_id),
  retries: Number(r.retries),
});

const viewOf = (r: Row, sources: TodaySyncSourceView[]): TodaySyncRunView => ({
  id: String(r.id),
  connectionId: String(r.connection_id),
  provider: String(r.provider) as TodayProvider,
  reason: String(r.reason) as TodaySyncReason,
  state: String(r.state) as TodaySyncState,
  requestedBy: String(r.requested_by),
  requestedAt: String(r.requested_at),
  startedAt: maybe(r.started_at),
  finishedAt: maybe(r.finished_at),
  providerCalls: Number(r.provider_calls),
  retries: Number(r.retries),
  trouble: trouble(r),
  sources,
});

function sourceViewOf(r: Row): TodaySyncSourceView {
  const kind = String(r.kind) as TodaySourceKind;
  return {
    sourceId: String(r.source_id),
    title: sourceTitle({ kind, organization: String(r.organization), project: maybe(r.project), name: String(r.name) }),
    state: String(r.state) as TodaySourceReading,
    startedAt: maybe(r.started_at),
    finishedAt: maybe(r.finished_at),
    pages: Number(r.pages),
    seen: Number(r.seen),
    changed: Number(r.changed),
    trouble: trouble(r),
  };
}

export interface NewRun {
  orbitId: string;
  id: string;
  connectionId: string;
  reason: TodaySyncReason;
  by: string;
  correlationId: string;
  at: string;
}

// How the sources of a run stand: read, not read, and left over (still to read, or not come to); and how much of what they
// hold it found changed.
export interface RunTally {
  read: number;
  failed: number;
  left: number;
  changed: number;
}

@Injectable()
export class TodayRunRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // False: the connection has a run already.
  async insert(r: NewRun): Promise<boolean> {
    const n = await this.db.run(
      `INSERT INTO today.sync_runs (id, account_id, connection_id, reason, state, requested_by, correlation_id, requested_at) VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7)
       ON CONFLICT (account_id, connection_id) WHERE state IN ${LIVE} DO NOTHING`,
      [r.id, r.orbitId, r.connectionId, r.reason, r.by, r.correlationId, r.at],
    );
    return n > 0;
  }

  // The connection's run that is not over, its row held to the end of the caller's transaction: it does not end meanwhile.
  async live(orbitId: string, connectionId: string): Promise<SyncRun | null> {
    const r = await this.db.one(`SELECT * FROM today.sync_runs WHERE account_id = $1 AND connection_id = $2 AND state IN ${LIVE} FOR NO KEY UPDATE`, [orbitId, connectionId]);
    return r === null ? null : runOf(r);
  }

  async get(orbitId: string, id: string, lock = false): Promise<SyncRun | null> {
    const r = await this.db.one(`SELECT * FROM today.sync_runs WHERE account_id = $1 AND id = $2${lock ? " FOR NO KEY UPDATE" : ""}`, [orbitId, id]);
    return r === null ? null : runOf(r);
  }

  // Every account's runs that are not over.
  async allLive(): Promise<SyncRun[]> {
    return (await this.db.query(`SELECT * FROM today.sync_runs WHERE state IN ${LIVE} ORDER BY requested_at, id`)).map(runOf);
  }

  // These sources are to be read by it: one it reads right now is, one it has read is read again.
  async ask(orbitId: string, id: string, sourceIds: readonly string[]): Promise<void> {
    await this.db.run(
      `INSERT INTO today.sync_run_sources (account_id, run_id, source_id, state) SELECT $1, $2, v.id, 'queued' FROM unnest($3::uuid[]) AS v(id)
       ON CONFLICT (account_id, run_id, source_id) DO UPDATE SET state = 'queued', finished_at = NULL, error_code = NULL, error = NULL WHERE today.sync_run_sources.state <> 'running'`,
      [orbitId, id, sourceIds],
    );
  }

  // The connection ended: a run that waited to start does not. (Its row before its sources': the order whoever asks for a
  // run holds them in.)
  async cancelQueued(orbitId: string, connectionId: string, at: string): Promise<void> {
    await this.db.run("UPDATE today.sync_runs SET state = 'cancelled', finished_at = $3 WHERE account_id = $1 AND connection_id = $2 AND state = 'queued'", [orbitId, connectionId, at]);
  }

  // ---- while it runs --------------------------------------------------------------------------------------------------

  // A worker takes it up. Taken up before, that worker stopped: what it was reading is to be read again. Null: it is over.
  async begin(orbitId: string, id: string, at: string): Promise<SyncRun | null> {
    const r = await this.db.one(
      `UPDATE today.sync_runs SET retries = retries + (state = 'running')::int, state = 'running', started_at = coalesce(started_at, $3) WHERE account_id = $1 AND id = $2 AND state IN ${LIVE} RETURNING *`,
      [orbitId, id, at],
    );
    if (r === null) return null;
    await this.db.run("UPDATE today.sync_run_sources SET state = 'queued' WHERE account_id = $1 AND run_id = $2 AND state = 'running'", [orbitId, id]);
    return runOf(r);
  }

  async reading(run: SyncRun, sourceId: string, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO today.sync_run_sources (account_id, run_id, source_id, state, started_at) VALUES ($1, $2, $3, 'running', $4)
       ON CONFLICT (account_id, run_id, source_id) DO UPDATE SET state = 'running', started_at = $4, finished_at = NULL, error_code = NULL, error = NULL`,
      [run.orbitId, run.id, sourceId, at],
    );
  }

  async progressed(run: SyncRun, sourceId: string, n: { pages: number; seen: number; changed: number }): Promise<void> {
    await this.db.run("UPDATE today.sync_run_sources SET pages = pages + $4, seen = seen + $5, changed = changed + $6 WHERE account_id = $1 AND run_id = $2 AND source_id = $3", [run.orbitId, run.id, sourceId, n.pages, n.seen, n.changed]);
  }

  // What came of one source, written by the run's last worker only.
  async sourceEnded(run: SyncRun, sourceId: string, state: "completed" | "failed" | "skipped", why: TodayTrouble | null, at: string): Promise<void> {
    await this.db.run(
      `UPDATE today.sync_run_sources q SET state = $5, finished_at = $6, error_code = $7, error = $8 FROM today.sync_runs r
        WHERE q.account_id = $1 AND q.run_id = $2 AND q.source_id = $3 AND q.state = 'running' AND r.account_id = q.account_id AND r.id = q.run_id AND r.retries = $4`,
      [run.orbitId, run.id, sourceId, run.retries, state, at, ...cut(why)],
    );
  }

  // One its reading did not come to the end of, for a reason that is not the source's: it is still to be read.
  async sourceLeft(run: SyncRun, sourceId: string): Promise<void> {
    await this.db.run(
      `UPDATE today.sync_run_sources q SET state = 'queued' FROM today.sync_runs r
        WHERE q.account_id = $1 AND q.run_id = $2 AND q.source_id = $3 AND q.state = 'running' AND r.account_id = q.account_id AND r.id = q.run_id AND r.retries = $4`,
      [run.orbitId, run.id, sourceId, run.retries],
    );
  }

  // Something of a source that was read is to be read again now: the run takes it up once more.
  async again(run: SyncRun, sourceId: string): Promise<void> {
    await this.db.run(
      `UPDATE today.sync_run_sources q SET state = 'queued', finished_at = NULL FROM today.sync_runs r
        WHERE q.account_id = $1 AND q.run_id = $2 AND q.source_id = $3 AND q.state = 'completed' AND r.account_id = q.account_id AND r.id = q.run_id AND r.retries = $4`,
      [run.orbitId, run.id, sourceId, run.retries],
    );
  }

  // Of the sources that are still watched (one a person paused or removed meanwhile is not a reading that failed).
  async tally(orbitId: string, id: string): Promise<RunTally> {
    const r = (await this.db.one(
      `SELECT count(*) FILTER (WHERE q.state = 'completed') AS read, count(*) FILTER (WHERE q.state = 'failed') AS failed, count(*) FILTER (WHERE q.state IN ('queued', 'running') AND s.state = 'active') AS left, coalesce(sum(q.changed), 0) AS changed
         FROM today.sync_run_sources q JOIN today.sources s ON s.account_id = q.account_id AND s.id = q.source_id WHERE q.account_id = $1 AND q.run_id = $2`,
      [orbitId, id],
    )) as Row;
    return { read: Number(r.read), failed: Number(r.failed), left: Number(r.left), changed: Number(r.changed) };
  }

  // It is over; what it did not come to is said so.
  async finish(run: SyncRun, state: TodaySyncState, why: TodayTrouble | null, calls: number, at: string): Promise<void> {
    await this.db.run("UPDATE today.sync_runs SET state = $3, finished_at = $4, error_code = $5, error = $6, provider_calls = provider_calls + $7 WHERE account_id = $1 AND id = $2", [run.orbitId, run.id, state, at, ...cut(why), calls]);
    await this.db.run("UPDATE today.sync_run_sources SET state = 'skipped', finished_at = $3 WHERE account_id = $1 AND run_id = $2 AND state IN ('queued', 'running')", [run.orbitId, run.id, at]);
  }

  // ---- as they are shown ----------------------------------------------------------------------------------------------

  // The account's runs, the last asked for first: `limit` and one more, so the caller knows whether there are others.
  async page(orbitId: string, o: { connectionId: string | null; before: { at: string; id: string } | null; limit: number }): Promise<TodaySyncRunView[]> {
    const params: Param[] = [orbitId, o.limit + 1];
    const and: string[] = [];
    if (o.connectionId !== null) and.push(`r.connection_id = $${params.push(o.connectionId)}`);
    if (o.before !== null) and.push(`(r.requested_at, r.id) < ($${params.push(o.before.at)}::timestamptz, $${params.push(o.before.id)}::uuid)`);
    return this.views(`WHERE r.account_id = $1 ${and.map((a) => `AND ${a}`).join(" ")} ORDER BY r.requested_at DESC, r.id DESC LIMIT $2`, params, orbitId);
  }

  async view(orbitId: string, id: string): Promise<TodaySyncRunView | null> {
    return (await this.views("WHERE r.account_id = $1 AND r.id = $2", [orbitId, id], orbitId))[0] ?? null;
  }

  private async views(where: string, params: readonly Param[], orbitId: string): Promise<TodaySyncRunView[]> {
    const runs = await this.db.query(`SELECT r.*, c.provider FROM today.sync_runs r JOIN today.connections c ON c.account_id = r.account_id AND c.id = r.connection_id ${where}`, params);
    if (runs.length === 0) return [];
    const rows = await this.db.query(
      `SELECT q.*, s.kind, s.organization, s.project, s.name FROM today.sync_run_sources q JOIN today.sources s ON s.account_id = q.account_id AND s.id = q.source_id
        WHERE q.account_id = $1 AND q.run_id = ANY($2::uuid[]) ORDER BY s.organization, s.project NULLS FIRST, s.name, s.id`,
      [orbitId, runs.map((r) => String(r.id))],
    );
    return runs.map((r) => viewOf(r, rows.filter((q) => q.run_id === r.id).map(sourceViewOf)));
  }
}
