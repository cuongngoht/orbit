// EMAIL CONNECTIONS' ROWS (0.8.2): one row per mailbox a person of the account connected -- its provider, its address,
// what the sign-in granted, whether it works, and while it works the sign-in's refresh token SEALED (bound to the account
// and the connection: a sealed token copied onto another row does not open). A connection is never deleted: a
// disconnected one keeps its record and nothing of its sign-in. A view never carries the sealed token.
import { Inject, Injectable } from "@nestjs/common";
import type { EmailConnectionState, EmailConnectionView, EmailProviderKind } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

// The listing's bound: live connections are at most EMAIL_LIMITS.connections, and disconnected ones are records kept.
export const CONNECTIONS_LISTED = 100;

const viewOf = (r: Row): EmailConnectionView => ({
  id: s(r.id),
  provider: s(r.provider) as EmailProviderKind,
  mailbox: s(r.mailbox),
  displayName: maybe(r.display_name),
  state: s(r.state) as EmailConnectionState,
  canRead: r.can_read === true,
  canSend: r.can_send === true,
  scopes: strings(r.scopes),
  checkedAt: maybe(r.checked_at),
  lastError: maybe(r.last_error),
  connectedAt: iso(r.connected_at),
  connectedBy: s(r.connected_by),
  disconnectedAt: maybe(r.disconnected_at),
  disconnectedBy: maybe(r.disconnected_by),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

// A connection as the email context works with it: its view, whose mailbox it is, and its sealed sign-in.
export interface EmailConnectionRecord {
  view: EmailConnectionView;
  subject: string;
  refreshSealed: string | null;
}

const recordOf = (r: Row): EmailConnectionRecord => ({ view: viewOf(r), subject: s(r.subject), refreshSealed: maybe(r.refresh_sealed) });

// What a finished sign-in leaves on a connection.
export interface SignedIn {
  subject: string;
  mailbox: string;
  displayName: string | null;
  scopes: string[];
  canRead: boolean;
  canSend: boolean;
  refreshSealed: string;
}

@Injectable()
export class EmailConnectionRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // Live connections first, newest first; then disconnected ones.
  async list(orbitId: string): Promise<EmailConnectionView[]> {
    const rows = await this.db.query(`SELECT * FROM email.connections WHERE account_id = $1 ORDER BY (state = 'disconnected'), connected_at DESC, id LIMIT ${CONNECTIONS_LISTED}`, [orbitId]);
    return rows.map(viewOf);
  }

  // `update`: a change of the connection itself (a sign-in, a disconnect); `share`: what holds it as it is while a
  // grant on it is written (a disconnect waits for that grant, then revokes it).
  async get(orbitId: string, id: string, lock?: "update" | "share"): Promise<EmailConnectionRecord | null> {
    const r = await this.db.one(`SELECT * FROM email.connections WHERE account_id = $1 AND id = $2${lock === "update" ? " FOR NO KEY UPDATE" : lock === "share" ? " FOR SHARE" : ""}`, [orbitId, id]);
    return r === null ? null : recordOf(r);
  }

  // The live connections of the account, counted while no other change of them may add one (the account's lock, held to
  // the end of the transaction).
  async countLiveLocked(orbitId: string): Promise<number> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`email:connections:${orbitId}`]);
    return Number((await this.db.one("SELECT count(*) AS n FROM email.connections WHERE account_id = $1 AND state <> 'disconnected'", [orbitId]))?.n ?? 0);
  }

  // The account's live connection to this mailbox, if it has one.
  async liveOf(orbitId: string, provider: EmailProviderKind, subject: string): Promise<EmailConnectionView | null> {
    const r = await this.db.one("SELECT * FROM email.connections WHERE account_id = $1 AND provider = $2 AND subject = $3 AND state <> 'disconnected'", [orbitId, provider, subject]);
    return r === null ? null : viewOf(r);
  }

  // Whether a connection -- of ANY account of the installation, other than `exceptId` (null: none set aside) -- holds a
  // working sign-in to the same mailbox. Asked only to decide whether ending a sign-in at its provider would end another's
  // (one provider grant serves them all); what it found is never said to anybody.
  async sharedElsewhere(provider: EmailProviderKind, subject: string, exceptId: string | null): Promise<boolean> {
    return (await this.db.one("SELECT 1 AS x FROM email.connections WHERE provider = $1 AND subject = $2 AND id IS DISTINCT FROM $3::uuid AND state = 'connected' LIMIT 1", [provider, subject, exceptId])) !== null;
  }

  // Over the whole installation, whoever's they are: how many mailboxes of a provider are kept.
  async countOf(provider: EmailProviderKind): Promise<number> {
    return Number((await this.db.one("SELECT count(*) AS n FROM email.connections WHERE provider = $1 AND state <> 'disconnected'", [provider]))?.n ?? 0);
  }

  async insert(orbitId: string, id: string, provider: EmailProviderKind, signedIn: SignedIn, by: string, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO email.connections (id, account_id, provider, subject, mailbox, display_name, scopes, can_read, can_send, state, refresh_sealed, checked_at, connected_at, connected_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'connected', $10, $11, $11, $12, $11, $11)`,
      [id, orbitId, provider, signedIn.subject, signedIn.mailbox, signedIn.displayName, signedIn.scopes, signedIn.canRead, signedIn.canSend, signedIn.refreshSealed, at, by],
    );
  }

  // A sign-in again to a connection's own mailbox: it works again, with what this sign-in granted.
  async signedInAgain(orbitId: string, id: string, signedIn: SignedIn, by: string, at: string): Promise<void> {
    await this.db.query(
      `UPDATE email.connections SET mailbox = $3, display_name = $4, scopes = $5, can_read = $6, can_send = $7, state = 'connected', refresh_sealed = $8,
              checked_at = $9, last_error = NULL, connected_at = $9, connected_by = $10, updated_at = $9, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, signedIn.mailbox, signedIn.displayName, signedIn.scopes, signedIn.canRead, signedIn.canSend, signedIn.refreshSealed, at, by],
    );
  }

  async disconnect(orbitId: string, id: string, by: string, at: string): Promise<void> {
    await this.db.query(
      `UPDATE email.connections SET state = 'disconnected', refresh_sealed = NULL, disconnected_at = $3, disconnected_by = $4, updated_at = $3, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, at, by],
    );
  }

  // ---- what using a sign-in learns (Orbit Web's own writes: only while the sign-in used is still the one kept) --------
  // A connection's version counts what a PERSON changed (a sign-in, a disconnect) and the sign-in lost: a renewal or a
  // passing trouble moves only when it was last checked, so a person's disconnect is not refused as stale for them.

  // The provider renewed the sign-in: a new refresh token when it issued one, and what it says the sign-in grants.
  async renewed(orbitId: string, id: string, used: string, renewal: { refreshSealed: string | null; scopes: string[] | null; canRead: boolean; canSend: boolean }, at: string): Promise<boolean> {
    const n = await this.db.run(
      `UPDATE email.connections SET refresh_sealed = COALESCE($4, refresh_sealed), scopes = COALESCE($5, scopes), can_read = $6, can_send = $7, checked_at = $8, last_error = NULL,
              updated_at = $8
        WHERE account_id = $1 AND id = $2 AND state = 'connected' AND refresh_sealed = $3`,
      [orbitId, id, used, renewal.refreshSealed, renewal.scopes, renewal.canRead, renewal.canSend, at],
    );
    return n > 0;
  }

  // The provider no longer honours the sign-in: forgotten, and a person signs in again.
  async lost(orbitId: string, id: string, used: string, why: string, at: string): Promise<boolean> {
    const n = await this.db.run(
      `UPDATE email.connections SET state = 'reauth_required', refresh_sealed = NULL, checked_at = $4, last_error = $5, updated_at = $4, version = version + 1
        WHERE account_id = $1 AND id = $2 AND state = 'connected' AND refresh_sealed = $3`,
      [orbitId, id, used, at, why.slice(0, 500)],
    );
    return n > 0;
  }

  // The provider could not be asked, or refused this once: said on the connection, which still holds its sign-in.
  async troubled(orbitId: string, id: string, used: string, why: string, at: string): Promise<void> {
    await this.db.run(
      `UPDATE email.connections SET checked_at = $4, last_error = $5, updated_at = $4
        WHERE account_id = $1 AND id = $2 AND state = 'connected' AND refresh_sealed = $3`,
      [orbitId, id, used, at, why.slice(0, 500)],
    );
  }
}
