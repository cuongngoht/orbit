// EVENT SOURCES' ROWS (0.8.2): one row per source (its name, kind, state, the revision of its settings in force, its
// signing secret SEALED -- and the one it replaced while that still verifies), every revision of its settings kept whole
// and never changed (a trigger in the database refuses it). When it last took an event is read off its events (an event
// never writes its source's row: a busy source's events would wait on each other).
import { Inject, Injectable } from "@nestjs/common";
import { HOOK_PATH_PREFIX, isWebhookKind, type EventSourceKind, type EventSourceRevisionView, type EventSourceSettings, type EventSourceState, type EventSourceView } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const DAY_MS = 86_400_000;
// A day's events are counted up to this many (a busy source's page stays as quick as a quiet one's).
export const DAY_COUNT_CAP = 10_000;

const CURRENT = `SELECT s.*, r.settings,
       (SELECT count(*) FROM (SELECT 1 FROM automation.incoming_events e WHERE e.account_id = s.account_id AND e.source_id = s.id AND e.received_at > $2::timestamptz LIMIT ${DAY_COUNT_CAP}) d) AS events_last_day,
       (SELECT count(*) FROM (SELECT 1 FROM automation.incoming_events e WHERE e.account_id = s.account_id AND e.source_id = s.id AND e.received_at > $2::timestamptz AND e.state = 'ignored' LIMIT ${DAY_COUNT_CAP}) d) AS ignored_last_day,
       (SELECT e.received_at FROM automation.incoming_events e WHERE e.account_id = s.account_id AND e.source_id = s.id ORDER BY e.received_at DESC LIMIT 1) AS last_event_at
  FROM automation.event_sources s
  JOIN automation.event_source_revisions r ON r.account_id = s.account_id AND r.source_id = s.id AND r.revision = s.revision`;

export const settingsOf = (v: unknown): EventSourceSettings => {
  const o = (v ?? {}) as Record<string, unknown>;
  return { maxBodyBytes: Number(o.maxBodyBytes), toleranceSeconds: Number(o.toleranceSeconds), matchesPerEvent: Number(o.matchesPerEvent), eventTypes: Array.isArray(o.eventTypes) ? o.eventTypes.map(String) : [] };
};

// The secret a newer one replaced, said only while it still verifies (as the contract says: null once none does).
const stillAccepted = (until: string | null, now: string): string | null => (until !== null && Date.parse(until) > Date.parse(now) ? until : null);

const viewOf = (now: string) => (r: Row): EventSourceView => ({
  id: s(r.id),
  name: s(r.name),
  description: s(r.description),
  kind: s(r.kind) as EventSourceKind,
  state: s(r.state) as EventSourceState,
  revision: Number(r.revision),
  settings: settingsOf(r.settings),
  hookPath: isWebhookKind(s(r.kind) as EventSourceKind) ? `${HOOK_PATH_PREFIX}${s(r.id)}` : null,
  // An email source's is the email context's to say, a Teams source's the Teams context's (EventSourcesService reads it there).
  mailbox: null,
  conversation: null,
  secretSetAt: maybe(r.secret_set_at),
  previousSecretUntil: stillAccepted(maybe(r.previous_secret_until), now),
  lastEventAt: maybe(r.last_event_at),
  eventsLastDay: Number(r.events_last_day ?? 0),
  ignoredLastDay: Number(r.ignored_last_day ?? 0),
  createdBy: s(r.created_by),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

// What the intake reads of a source a request names (by its id alone: a hook's address names no account).
export interface HookSource {
  id: string;
  accountId: string;
  kind: EventSourceKind;
  state: EventSourceState;
  revision: number;
  settings: EventSourceSettings;
  secretSealed: string | null;
  previousSecretSealed: string | null;
  previousSecretUntil: string | null;
}

// An account's active internal source of one kind of Orbit Web's own facts.
export interface InternalSource {
  id: string;
  revision: number;
  settings: EventSourceSettings;
}

// An account's source that takes what Orbit Web itself found for it -- a mail, a message in Teams: active, or paused (its
// event is kept ignored).
export interface TakingSource {
  id: string;
  revision: number;
  state: EventSourceState;
}

export interface SourceChange {
  name: string;
  description: string;
  state: EventSourceState;
  // A new revision of its settings (null: they did not change).
  settings: EventSourceSettings | null;
}

@Injectable()
export class EventSourceRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async list(orbitId: string, now: string): Promise<EventSourceView[]> {
    return (await this.db.query(`${CURRENT} WHERE s.account_id = $1 ORDER BY lower(s.name), s.id`, [orbitId, dayBefore(now)])).map(viewOf(now));
  }

  async get(orbitId: string, id: string, now: string, lock?: "update"): Promise<EventSourceView | null> {
    // Locked for a change that keeps its key: the events its intake keeps meanwhile (which only share its key) do not wait.
    const r = await this.db.one(`${CURRENT} WHERE s.account_id = $1 AND s.id = $3${lock === "update" ? " FOR NO KEY UPDATE OF s" : ""}`, [orbitId, dayBefore(now), id]);
    return r === null ? null : viewOf(now)(r);
  }

  // Sealed secrets of a source the owner changes (to rotate them).
  async secrets(orbitId: string, id: string): Promise<{ secretSealed: string | null; previousSecretSealed: string | null; previousSecretUntil: string | null } | null> {
    const r = await this.db.one("SELECT secret_sealed, previous_secret_sealed, previous_secret_until FROM automation.event_sources WHERE account_id = $1 AND id = $2", [orbitId, id]);
    return r === null ? null : { secretSealed: maybe(r.secret_sealed), previousSecretSealed: maybe(r.previous_secret_sealed), previousSecretUntil: maybe(r.previous_secret_until) };
  }

  async revisions(orbitId: string, id: string): Promise<EventSourceRevisionView[]> {
    const rows = await this.db.query("SELECT * FROM automation.event_source_revisions WHERE account_id = $1 AND source_id = $2 ORDER BY revision DESC", [orbitId, id]);
    return rows.map((r) => ({ revision: Number(r.revision), settings: settingsOf(r.settings), createdBy: s(r.created_by), createdAt: iso(r.created_at) }));
  }

  // What each of `ids` is, of those that are sources of this account (0.9.1): without counting its events.
  async named(orbitId: string, ids: readonly string[]): Promise<{ id: string; name: string; kind: EventSourceKind; state: EventSourceState }[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.query("SELECT id, name, kind, state FROM automation.event_sources WHERE account_id = $1 AND id = ANY($2::uuid[]) ORDER BY lower(name), id", [orbitId, ids]);
    return rows.map((r) => ({ id: s(r.id), name: s(r.name), kind: s(r.kind) as EventSourceKind, state: s(r.state) as EventSourceState }));
  }

  // The state of each of `ids` that is a source of this account (a grant and a rule name sources by id).
  async states(orbitId: string, ids: readonly string[]): Promise<Map<string, EventSourceState>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.query("SELECT id, state FROM automation.event_sources WHERE account_id = $1 AND id = ANY($2::uuid[])", [orbitId, ids]);
    return new Map(rows.map((r) => [s(r.id), s(r.state) as EventSourceState]));
  }

  // The account's sources, counted while no other change of its sources can count them (its count is a limit).
  async countLocked(orbitId: string): Promise<number> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`automation:event-sources:${orbitId}`]);
    return Number((await this.db.one("SELECT count(*) AS n FROM automation.event_sources WHERE account_id = $1 AND state <> 'retired'", [orbitId]))?.n ?? 0);
  }

  async insert(orbitId: string, id: string, req: { name: string; description: string; kind: EventSourceKind; settings: EventSourceSettings }, secretSealed: string | null, by: string, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO automation.event_sources (id, account_id, name, description, kind, state, revision, secret_sealed, secret_set_at, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'active', 1, $6, $7, $8, $9, $9)`,
      [id, orbitId, req.name, req.description, req.kind, secretSealed, secretSealed === null ? null : at, by, at],
    );
    await this.keepRevision(orbitId, id, 1, req.settings, by, at);
  }

  // Its name, description and state, and -- when its settings changed -- a new revision of them. Its version moves.
  async update(current: EventSourceView, orbitId: string, change: SourceChange, by: string, at: string): Promise<number> {
    const revision = change.settings === null ? current.revision : current.revision + 1;
    if (change.settings !== null) await this.keepRevision(orbitId, current.id, revision, change.settings, by, at);
    await this.db.query(
      "UPDATE automation.event_sources SET name = $3, description = $4, state = $5, revision = $6, updated_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2",
      [orbitId, current.id, change.name, change.description, change.state, revision, at],
    );
    return revision;
  }

  // A new secret; the one it replaces verifies until `previousUntil` (null: from now on only the new one does).
  async rotate(orbitId: string, id: string, sealed: string, previous: { sealed: string; until: string } | null, at: string): Promise<void> {
    await this.db.query(
      `UPDATE automation.event_sources SET secret_sealed = $3, secret_set_at = $4, previous_secret_sealed = $5, previous_secret_until = $6, updated_at = $4, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, sealed, at, previous?.sealed ?? null, previous?.until ?? null],
    );
  }

  // A source a hook's address names, whatever account it is of -- an account that is active: one that is suspended takes
  // no event at any address, and neither does a company being deleted.
  async forHook(id: string): Promise<HookSource | null> {
    const r = await this.db.one(
      `SELECT s.id, s.account_id, s.kind, s.state, s.revision, s.secret_sealed, s.previous_secret_sealed, s.previous_secret_until, r.settings
         FROM automation.event_sources s
         JOIN automation.event_source_revisions r ON r.account_id = s.account_id AND r.source_id = s.id AND r.revision = s.revision
         JOIN app.accounts a ON a.id = s.account_id AND a.kind = 'customer' AND a.status = 'active'
        WHERE s.id = $1 AND ${notDeleting("s.account_id")}`,
      [id],
    );
    if (r === null) return null;
    return {
      id: s(r.id),
      accountId: s(r.account_id),
      kind: s(r.kind) as EventSourceKind,
      state: s(r.state) as EventSourceState,
      revision: Number(r.revision),
      settings: settingsOf(r.settings),
      secretSealed: maybe(r.secret_sealed),
      previousSecretSealed: maybe(r.previous_secret_sealed),
      previousSecretUntil: maybe(r.previous_secret_until),
    };
  }

  // The account's active internal sources that take one kind of its own facts -- of those made by the time the fact
  // happened: a source takes what happens from when it is made, never what happened before.
  async internal(orbitId: string, eventType: string, occurredAt: string): Promise<InternalSource[]> {
    // Held first (FOR SHARE, in id order, until the caller's transaction ends), read after: an owner's change and the
    // events being kept wait for each other, and a source changed just before is read as it now is (a read that had
    // waited on its row would pair its new revision with the settings of the one before).
    await this.db.query("SELECT id FROM automation.event_sources WHERE account_id = $1 AND kind = 'internal' AND state = 'active' ORDER BY id FOR SHARE", [orbitId]);
    const rows = await this.db.query(
      `SELECT s.id, s.revision, r.settings FROM automation.event_sources s
         JOIN automation.event_source_revisions r ON r.account_id = s.account_id AND r.source_id = s.id AND r.revision = s.revision
        WHERE s.account_id = $1 AND s.kind = 'internal' AND s.state = 'active' AND r.settings -> 'eventTypes' ? $2 AND s.created_at <= $3::timestamptz
        ORDER BY s.id`,
      [orbitId, eventType, occurredAt],
    );
    return rows.map((r) => ({ id: s(r.id), revision: Number(r.revision), settings: settingsOf(r.settings) }));
  }

  // Of these email sources -- those that watch the folder a mail arrived in -- the ones still taking mail of one event
  // type (not retired), of those made by the time the mail was received. Held and read as internal() holds and reads.
  async mail(orbitId: string, ids: readonly string[], eventType: string, receivedAt: string): Promise<TakingSource[]> {
    if (ids.length === 0) return [];
    await this.db.query("SELECT id FROM automation.event_sources WHERE account_id = $1 AND id = ANY($2::uuid[]) AND kind = 'email' AND state <> 'retired' ORDER BY id FOR SHARE", [orbitId, [...ids]]);
    const rows = await this.db.query(
      `SELECT s.id, s.revision, s.state FROM automation.event_sources s
         JOIN automation.event_source_revisions r ON r.account_id = s.account_id AND r.source_id = s.id AND r.revision = s.revision
        WHERE s.account_id = $1 AND s.id = ANY($2::uuid[]) AND s.kind = 'email' AND s.state <> 'retired' AND r.settings -> 'eventTypes' ? $3 AND s.created_at <= $4::timestamptz
        ORDER BY s.id`,
      [orbitId, [...ids], eventType, receivedAt],
    );
    return rows.map((r) => ({ id: s(r.id), revision: Number(r.revision), state: s(r.state) as EventSourceState }));
  }

  // One source of the kind that still takes what is found for it (null: it is retired, or is none), held as internal()
  // holds.
  async taking(orbitId: string, id: string, kind: EventSourceKind): Promise<TakingSource | null> {
    const r = await this.db.one("SELECT id, revision, state FROM automation.event_sources WHERE account_id = $1 AND id = $2 AND kind = $3 AND state <> 'retired' FOR SHARE", [orbitId, id, kind]);
    return r === null ? null : { id: s(r.id), revision: Number(r.revision), state: s(r.state) as EventSourceState };
  }

  // A source's state (and its kind) as it stands, held (FOR SHARE) until the caller's transaction ends: an owner's change
  // waits for the event being kept or the work being started, and one kept after a change is kept under it (null: the
  // source is gone).
  async held(orbitId: string, id: string): Promise<{ state: EventSourceState; kind: EventSourceKind } | null> {
    const r = await this.db.one("SELECT state, kind FROM automation.event_sources WHERE account_id = $1 AND id = $2 FOR SHARE", [orbitId, id]);
    return r === null ? null : { state: s(r.state) as EventSourceState, kind: s(r.kind) as EventSourceKind };
  }

  private async keepRevision(orbitId: string, id: string, revision: number, settings: EventSourceSettings, by: string, at: string): Promise<void> {
    await this.db.query("INSERT INTO automation.event_source_revisions (account_id, source_id, revision, settings, created_by, created_at) VALUES ($1, $2, $3, $4::jsonb, $5, $6)", [orbitId, id, revision, jsonParam(settings), by, at]);
  }
}

const dayBefore = (now: string): string => new Date(Date.parse(now) - DAY_MS).toISOString();
