// MAILBOX SIGN-INS' ROWS (0.8.2): one row per sign-in a person started and has not finished. Its state is kept only as a
// digest (the state itself went to the person's browser alone, through the provider), its PKCE verifier only sealed
// (bound to the account and the sign-in). A sign-in is TAKEN -- deleted as it is read -- by the browser session that
// started it, once: a second finish, another session's, another account's or a late one finds nothing.
import { Inject, Injectable } from "@nestjs/common";
import type { EmailProviderKind } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

export interface EmailSignInRecord {
  id: string;
  provider: EmailProviderKind;
  connectionId: string | null;
  send: boolean;
  verifierSealed: string;
  createdBy: string;
  expiresAt: string;
}

const recordOf = (r: Row): EmailSignInRecord => ({
  id: s(r.id),
  provider: s(r.provider) as EmailProviderKind,
  connectionId: r.connection_id === null || r.connection_id === undefined ? null : s(r.connection_id),
  send: r.send === true,
  verifierSealed: s(r.verifier_sealed),
  createdBy: s(r.created_by),
  expiresAt: iso(r.expires_at),
});

export interface NewEmailSignIn {
  id: string;
  sessionId: string;
  provider: EmailProviderKind;
  connectionId: string | null;
  send: boolean;
  stateDigest: string;
  verifierSealed: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
}

@Injectable()
export class EmailSignInRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The account's sign-ins that have not run out, counted under the account's lock (held to the end of the transaction),
  // after those that ran out are let go.
  async countOpenLocked(orbitId: string, now: string): Promise<number> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`email:sign-ins:${orbitId}`]);
    await this.db.run("DELETE FROM email.sign_ins WHERE account_id = $1 AND expires_at <= $2", [orbitId, now]);
    return Number((await this.db.one("SELECT count(*) AS n FROM email.sign_ins WHERE account_id = $1", [orbitId]))?.n ?? 0);
  }

  async insert(orbitId: string, n: NewEmailSignIn): Promise<void> {
    await this.db.query(
      `INSERT INTO email.sign_ins (id, account_id, session_id, provider, connection_id, send, state_digest, verifier_sealed, created_by, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [n.id, orbitId, n.sessionId, n.provider, n.connectionId, n.send, n.stateDigest, n.verifierSealed, n.createdBy, n.createdAt, n.expiresAt],
    );
  }

  // The sign-in this state was made for, taken: only by the account and the browser session that started it, and gone
  // whatever happens next. A sign-in that ran out is taken too (and answered as such).
  async take(orbitId: string, sessionId: string, stateDigest: string): Promise<EmailSignInRecord | null> {
    const r = await this.db.one("DELETE FROM email.sign_ins WHERE state_digest = $1 AND account_id = $2 AND session_id = $3 RETURNING *", [stateDigest, orbitId, sessionId]);
    return r === null ? null : recordOf(r);
  }
}
