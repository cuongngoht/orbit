// DESTINATIONS' ROWS (0.8.2): one row per destination (its name, kind, state, the revision in force, a webhook's signing
// secret SEALED -- and the one it replaced while that still signs beside it), every revision of where it delivers to kept
// whole and never changed (a trigger in the database refuses it): an inbox's addresses, a webhook's origin with its
// address SEALED, an email destination's mailbox connection and recipients. An email destination's mailbox, and how its
// connection stands, are read from the connection as it is now.
import { Inject, Injectable } from "@nestjs/common";
import type { DestinationKind, DestinationRevisionView, DestinationSettingsView, DestinationState, DestinationView, EmailConnectionState } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

const CURRENT = `SELECT d.*, r.settings, r.connection_id, c.mailbox AS connection_mailbox, c.state AS connection_state
  FROM delivery.destinations d
  JOIN delivery.destination_revisions r ON r.account_id = d.account_id AND r.destination_id = d.id AND r.revision = d.revision
  LEFT JOIN email.connections c ON c.account_id = r.account_id AND c.id = r.connection_id`;

// Where a revision delivers to, as it is kept: what is shown (a webhook's address only by its origin), the address
// itself SEALED (a webhook's), and the mailbox connection (an email destination's).
export interface StoredRevision {
  settings: { kind: "inbox"; addresses: string[] } | { kind: "webhook"; origin: string; private: boolean } | { kind: "email"; recipients: string[] };
  urlSealed: string | null;
  connectionId: string | null;
}

export const settingsViewOf = (r: Row): DestinationSettingsView => {
  const o = (r.settings ?? {}) as Record<string, unknown>;
  if (o.kind === "webhook") return { kind: "webhook", origin: s(o.origin), private: o.private === true };
  if (o.kind === "email") return { kind: "email", connectionId: s(r.connection_id), mailbox: maybe(r.connection_mailbox), connectionState: maybe(r.connection_state) as EmailConnectionState | null, recipients: strings(o.recipients) };
  return { kind: "inbox", addresses: strings(o.addresses) };
};

// The secret a newer one replaced, said only while it still signs beside it (null once none does).
const stillSigning = (until: string | null, now: string): string | null => (until !== null && Date.parse(until) > Date.parse(now) ? until : null);

const viewOf = (now: string) => (r: Row): DestinationView => ({
  id: s(r.id),
  name: s(r.name),
  description: s(r.description),
  kind: s(r.kind) as DestinationKind,
  state: s(r.state) as DestinationState,
  revision: Number(r.revision),
  settings: settingsViewOf(r),
  secretSetAt: maybe(r.secret_set_at),
  previousSecretUntil: stillSigning(maybe(r.previous_secret_until), now),
  createdBy: s(r.created_by),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

export interface DestinationChange {
  name: string;
  description: string;
  state: DestinationState;
  // A new revision of where it delivers to (null: it did not change).
  revision: StoredRevision | null;
}

@Injectable()
export class DestinationRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async list(orbitId: string, now: string): Promise<DestinationView[]> {
    return (await this.db.query(`${CURRENT} WHERE d.account_id = $1 ORDER BY lower(d.name), d.id`, [orbitId])).map(viewOf(now));
  }

  async get(orbitId: string, id: string, now: string, lock?: "update"): Promise<DestinationView | null> {
    // Locked for a change that keeps its key: a row that only names it (a delivery's foreign key) does not wait. A delivery
    // being decided shares the row (FOR SHARE) until it ends, which this lock waits for and the other way round -- so
    // both hold the account's audit chain first and take their turns. The row alone is locked, and only then read with
    // the revision in force: a change that committed while this one waited (a new revision among them) is what is read,
    // never a revision it replaced.
    if (lock === "update" && (await this.db.one("SELECT 1 AS held FROM delivery.destinations WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [orbitId, id])) === null) return null;
    const r = await this.db.one(`${CURRENT} WHERE d.account_id = $1 AND d.id = $2`, [orbitId, id]);
    return r === null ? null : viewOf(now)(r);
  }

  async revisions(orbitId: string, id: string): Promise<DestinationRevisionView[]> {
    const rows = await this.db.query(
      `SELECT r.*, c.mailbox AS connection_mailbox, c.state AS connection_state FROM delivery.destination_revisions r
         LEFT JOIN email.connections c ON c.account_id = r.account_id AND c.id = r.connection_id
        WHERE r.account_id = $1 AND r.destination_id = $2 ORDER BY r.revision DESC`,
      [orbitId, id],
    );
    return rows.map((r) => ({ revision: Number(r.revision), settings: settingsViewOf(r), createdBy: s(r.created_by), createdAt: iso(r.created_at) }));
  }

  // A webhook revision's address, sealed (null: not a webhook's revision).
  async urlSealed(orbitId: string, id: string, revision: number): Promise<string | null> {
    return maybe((await this.db.one("SELECT url_sealed FROM delivery.destination_revisions WHERE account_id = $1 AND destination_id = $2 AND revision = $3", [orbitId, id, revision]))?.url_sealed);
  }

  // The sealed signing secret of a destination the owner changes (to rotate it).
  async secretSealed(orbitId: string, id: string): Promise<string | null> {
    return maybe((await this.db.one("SELECT secret_sealed FROM delivery.destinations WHERE account_id = $1 AND id = $2", [orbitId, id]))?.secret_sealed);
  }

  // The state of each of `ids` that is a destination of this account, held (FOR SHARE) until the caller's transaction
  // ends: a template that names them is saved while none of them is being retired.
  async heldStates(orbitId: string, ids: readonly string[]): Promise<Map<string, DestinationState>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.query("SELECT id, state FROM delivery.destinations WHERE account_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR SHARE", [orbitId, [...ids]]);
    return new Map(rows.map((r) => [s(r.id), s(r.state) as DestinationState]));
  }

  // The account's destinations, counted while no other change of them can count them (its count is a limit).
  async countLocked(orbitId: string): Promise<number> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`delivery:destinations:${orbitId}`]);
    return Number((await this.db.one("SELECT count(*) AS n FROM delivery.destinations WHERE account_id = $1 AND state <> 'retired'", [orbitId]))?.n ?? 0);
  }

  // Of these addresses, those of a person of the account whose email is verified and who may still sign in (lower case).
  async verifiedPeople(orbitId: string, addresses: readonly string[]): Promise<Set<string>> {
    if (addresses.length === 0) return new Set();
    const rows = await this.db.query("SELECT lower(email) AS email FROM app.users WHERE account_id = $1 AND lower(email) = ANY($2::text[]) AND email_verified_at IS NOT NULL AND disabled_at IS NULL", [orbitId, [...addresses]]);
    return new Set(rows.map((r) => s(r.email)));
  }

  // A mailbox connection of the account, held (FOR SHARE) while a destination is made to send from it (null: none).
  async heldConnection(orbitId: string, id: string): Promise<{ state: EmailConnectionState; canSend: boolean } | null> {
    const r = await this.db.one("SELECT state, can_send FROM email.connections WHERE account_id = $1 AND id = $2 FOR SHARE", [orbitId, id]);
    return r === null ? null : { state: s(r.state) as EmailConnectionState, canSend: r.can_send === true };
  }

  async insert(orbitId: string, id: string, head: { name: string; description: string; kind: DestinationKind }, revision: StoredRevision, secretSealed: string | null, by: string, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO delivery.destinations (id, account_id, name, description, kind, state, revision, secret_sealed, secret_set_at, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'enabled', 1, $6, $7, $8, $9, $9)`,
      [id, orbitId, head.name, head.description, head.kind, secretSealed, secretSealed === null ? null : at, by, at],
    );
    await this.keepRevision(orbitId, id, head.kind, 1, revision, by, at);
  }

  // Its name, description and state, and -- when where it delivers to changed -- a new revision. Its version moves. A
  // destination retired forgets its signing secrets: it sends nothing again.
  async update(current: DestinationView, orbitId: string, change: DestinationChange, by: string, at: string): Promise<number> {
    const revision = change.revision === null ? current.revision : current.revision + 1;
    if (change.revision !== null) await this.keepRevision(orbitId, current.id, current.kind, revision, change.revision, by, at);
    const forget = change.state === "retired" ? ", secret_sealed = NULL, secret_set_at = NULL, previous_secret_sealed = NULL, previous_secret_until = NULL" : "";
    await this.db.query(
      `UPDATE delivery.destinations SET name = $3, description = $4, state = $5, revision = $6, updated_at = $7, version = version + 1${forget} WHERE account_id = $1 AND id = $2`,
      [orbitId, current.id, change.name, change.description, change.state, revision, at],
    );
    return revision;
  }

  // A new signing secret; the one it replaces signs beside it until `previous.until` (null: from now on only the new one).
  async rotate(orbitId: string, id: string, sealed: string, previous: { sealed: string; until: string } | null, at: string): Promise<void> {
    await this.db.query(
      `UPDATE delivery.destinations SET secret_sealed = $3, secret_set_at = $4, previous_secret_sealed = $5, previous_secret_until = $6, updated_at = $4, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, sealed, at, previous?.sealed ?? null, previous?.until ?? null],
    );
  }

  private async keepRevision(orbitId: string, id: string, kind: DestinationKind, revision: number, r: StoredRevision, by: string, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO delivery.destination_revisions (account_id, destination_id, revision, kind, settings, url_sealed, connection_id, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
      [orbitId, id, revision, kind, jsonParam(r.settings), r.urlSealed, r.connectionId, by, at],
    );
  }
}
