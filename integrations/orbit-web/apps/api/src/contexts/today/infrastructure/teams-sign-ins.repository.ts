// SIGN-INS AT MICROSOFT UNDER WAY (today.sign_ins): one row for each a person started in their browser and has not finished.
// Its state is kept only as a digest -- the state itself went to that browser alone, by way of Microsoft -- and its PKCE
// verifier only sealed. A sign-in is TAKEN, deleted as it is read, by the browser session that started it, once: a second
// finish, another session's, another account's or a late one finds nothing.
import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Db } from "../../../infra/db/db.js";

export interface TeamsSignIn {
  id: string;
  // The connection it signs in to again (null: another account), and what is asked for with it beside reading its chats:
  // channels, and sending what its person approved.
  connectionId: string | null;
  channels: boolean;
  sending: boolean;
  verifierSealed: string;
  expiresAt: string;
}

export interface NewTeamsSignIn extends TeamsSignIn {
  sessionId: string;
  stateDigest: string;
  createdBy: string;
  createdAt: string;
}

// What a sign-in's state is kept as (it is 256 random bits: a digest of it cannot be turned back).
export const stateDigestOf = (state: string): string => createHash("sha256").update("orbit-web/teams/sign-in-state\0").update(state).digest("hex");

@Injectable()
export class TeamsSignInRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The account's sign-ins that have not run out, once those that did are let go. Counted under the account's audit chain,
  // which whoever starts one holds.
  async open(orbitId: string, now: string): Promise<number> {
    await this.db.run("DELETE FROM today.sign_ins WHERE account_id = $1 AND expires_at <= $2", [orbitId, now]);
    return Number((await this.db.one("SELECT count(*) AS n FROM today.sign_ins WHERE account_id = $1", [orbitId]))?.n ?? 0);
  }

  async insert(orbitId: string, n: NewTeamsSignIn): Promise<void> {
    await this.db.run(
      `INSERT INTO today.sign_ins (id, account_id, session_id, connection_id, channels, sending, state_digest, verifier_sealed, created_by, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [n.id, orbitId, n.sessionId, n.connectionId, n.channels, n.sending, n.stateDigest, n.verifierSealed, n.createdBy, n.createdAt, n.expiresAt],
    );
  }

  // One that ran out is taken too, and answered as such.
  async take(orbitId: string, sessionId: string, stateDigest: string): Promise<TeamsSignIn | null> {
    const r = await this.db.one("DELETE FROM today.sign_ins WHERE state_digest = $1 AND account_id = $2 AND session_id = $3 RETURNING *", [stateDigest, orbitId, sessionId]);
    return r === null ? null : { id: String(r.id), connectionId: r.connection_id === null ? null : String(r.connection_id), channels: r.channels === true, sending: r.sending === true, verifierSealed: String(r.verifier_sealed), expiresAt: String(r.expires_at) };
  }
}
