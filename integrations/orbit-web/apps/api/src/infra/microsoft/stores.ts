// THE INSTALLATION'S MICROSOFT APP, AS IT IS KEPT (0.9.0, ADR 0067 F9): its two ids and who may sign in through it, and
// the certificates it is proved with. One row, the system account's: there is one app, whoever uses it. A certificate's
// private key is only ever held here sealed, and is gone from the row the moment another certificate takes its place.
import type { MicrosoftAudience, MicrosoftCertificateState, MicrosoftTrouble } from "@orbit-web/contracts";
import { SYSTEM_ACCOUNT_ID } from "../accounts/stores.js";
import type { Db, Row } from "../db/db.js";
import type { SecretBinding } from "../security/secret-box.js";

export interface MicrosoftAppIds {
  clientId: string;
  tenantId: string;
  audience: MicrosoftAudience;
}

export interface MicrosoftAppRecord {
  // Null: nobody entered one, or it was removed.
  app: MicrosoftAppIds | null;
  // Moves with every change of the app or its certificates. 0: nobody ever entered one.
  version: number;
}

export interface MicrosoftCertificateRecord {
  id: string;
  state: MicrosoftCertificateState;
  thumbprint: string;
  digest: string;
  keySealed: string | null;
  notBefore: string;
  notAfter: string;
  checkedAt: string | null;
  trouble: MicrosoftTrouble | null;
  createdAt: string;
  createdBy: string;
}

export interface NewMicrosoftCertificate {
  id: string;
  certificate: Buffer;
  thumbprint: string;
  digest: string;
  keySealed: string;
  notBefore: string;
  notAfter: string;
  createdAt: string;
  createdBy: string;
}

// What a certificate's sealed key opens for: this installation's app, and that certificate alone.
export const certificateKeyBinding = (certificateId: string): SecretBinding => ({ purpose: "microsoft.certificate-key", accountId: SYSTEM_ACCOUNT_ID, recordId: certificateId });

const COLUMNS = "id, state, thumbprint, digest, key_sealed, not_before, not_after, checked_at, error_code, last_error, created_at, created_by";
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const appOf = (r: Row | null): MicrosoftAppRecord => ({
  app: r === null || r.client === null ? null : { clientId: String(r.client), tenantId: String(r.tenant), audience: String(r.audience) as MicrosoftAudience },
  version: r === null ? 0 : Number(r.version),
});

const certificateOf = (r: Row): MicrosoftCertificateRecord => ({
  id: String(r.id),
  state: String(r.state) as MicrosoftCertificateState,
  thumbprint: String(r.thumbprint),
  digest: String(r.digest),
  keySealed: maybe(r.key_sealed),
  notBefore: String(r.not_before),
  notAfter: String(r.not_after),
  checkedAt: maybe(r.checked_at),
  trouble: r.error_code === null ? null : { code: String(r.error_code), message: String(r.last_error) },
  createdAt: String(r.created_at),
  createdBy: String(r.created_by),
});

export class MicrosoftAppStore {
  constructor(private readonly db: Db) {}

  async read(): Promise<MicrosoftAppRecord> {
    return appOf(await this.db.one("SELECT * FROM app.microsoft_app WHERE account_id = $1", [SYSTEM_ACCOUNT_ID]));
  }

  // The same, held to the end of the caller's transaction: two changes of the app are made one after the other, the first
  // one ever too.
  async held(): Promise<MicrosoftAppRecord> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended('orbit-web:microsoft-app', 0))");
    return this.read();
  }

  async write(app: MicrosoftAppIds | null, by: string, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO app.microsoft_app (account_id, client, tenant, audience, updated_at, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (account_id) DO UPDATE SET client = $2, tenant = $3, audience = $4, updated_at = $5, updated_by = $6, version = microsoft_app.version + 1`,
      [SYSTEM_ACCOUNT_ID, app?.clientId ?? null, app?.tenantId ?? null, app?.audience ?? null, at, by],
    );
  }

  // Its certificates changed: whoever read the app before reads it again.
  async moved(by: string, at: string): Promise<void> {
    await this.db.run("UPDATE app.microsoft_app SET updated_at = $2, updated_by = $3, version = version + 1 WHERE account_id = $1", [SYSTEM_ACCOUNT_ID, at, by]);
  }

  // ---- its certificates -----------------------------------------------------------------------------------------------

  // The one waiting and the one in use, then the last `retired` that were, newest first.
  async certificates(retired: number): Promise<MicrosoftCertificateRecord[]> {
    const now = await this.db.query(`SELECT ${COLUMNS} FROM app.microsoft_certificates WHERE account_id = $1 AND state <> 'retired' ORDER BY created_at DESC, id`, [SYSTEM_ACCOUNT_ID]);
    const before = retired === 0 ? [] : await this.db.query(`SELECT ${COLUMNS} FROM app.microsoft_certificates WHERE account_id = $1 AND state = 'retired' ORDER BY retired_at DESC, id LIMIT ${retired}`, [SYSTEM_ACCOUNT_ID]);
    return [...now, ...before].map(certificateOf);
  }

  async inUse(): Promise<MicrosoftCertificateRecord | null> {
    const r = await this.db.one(`SELECT ${COLUMNS} FROM app.microsoft_certificates WHERE account_id = $1 AND state = 'in_use'`, [SYSTEM_ACCOUNT_ID]);
    return r === null ? null : certificateOf(r);
  }

  // The certificate itself: what a person uploads.
  async file(id: string): Promise<Buffer | null> {
    const r = await this.db.one("SELECT encode(certificate, 'base64') AS der FROM app.microsoft_certificates WHERE account_id = $1 AND id = $2 AND state <> 'retired'", [SYSTEM_ACCOUNT_ID, id]);
    return r === null ? null : Buffer.from(String(r.der), "base64");
  }

  async insert(c: NewMicrosoftCertificate): Promise<void> {
    await this.db.run(
      `INSERT INTO app.microsoft_certificates (id, account_id, state, certificate, thumbprint, digest, key_sealed, not_before, not_after, created_at, created_by)
       VALUES ($1, $2, 'waiting', decode($3, 'base64'), $4, $5, $6, $7, $8, $9, $10)`,
      [c.id, SYSTEM_ACCOUNT_ID, c.certificate.toString("base64"), c.thumbprint, c.digest, c.keySealed, c.notBefore, c.notAfter, c.createdAt, c.createdBy],
    );
  }

  // The one waiting is not wanted any more: it was never used, and nothing remembers it.
  async dropWaiting(): Promise<void> {
    await this.db.run("DELETE FROM app.microsoft_certificates WHERE account_id = $1 AND state = 'waiting'", [SYSTEM_ACCOUNT_ID]);
  }

  // The one in use leaves its place, and its key goes with it.
  async retire(at: string): Promise<void> {
    await this.db.run("UPDATE app.microsoft_certificates SET state = 'retired', key_sealed = NULL, retired_at = $2 WHERE account_id = $1 AND state = 'in_use'", [SYSTEM_ACCOUNT_ID, at]);
  }

  // Microsoft said the app has the one that was waiting: it is the one in use now.
  async use(id: string, at: string): Promise<void> {
    await this.db.run("UPDATE app.microsoft_certificates SET state = 'in_use', checked_at = $3, error_code = NULL, last_error = NULL WHERE account_id = $1 AND id = $2 AND state = 'waiting'", [SYSTEM_ACCOUNT_ID, id, at]);
  }

  async checked(id: string, trouble: MicrosoftTrouble | null, at: string): Promise<void> {
    await this.db.run("UPDATE app.microsoft_certificates SET checked_at = $3, error_code = $4, last_error = $5 WHERE account_id = $1 AND id = $2", [SYSTEM_ACCOUNT_ID, id, at, trouble?.code.slice(0, 60) ?? null, trouble?.message.slice(0, 500) ?? null]);
  }

  // Its app was removed: every certificate goes, and every key with them.
  async clear(): Promise<void> {
    await this.db.run("DELETE FROM app.microsoft_certificates WHERE account_id = $1", [SYSTEM_ACCOUNT_ID]);
  }
}
