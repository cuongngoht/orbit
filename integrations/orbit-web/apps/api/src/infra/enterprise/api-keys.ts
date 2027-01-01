// A SERVICE ACCOUNT'S KEYS, as an external system presents them and as Orbit Web keeps them (0.8.2).
//
// A key is `orbk_<key id>_<secret>`: the id names the key (it is no secret), the secret is 32 random bytes, base64url.
// Orbit Web keeps the SHA-256 of the secret under its own label, never the secret, and shows the whole key once, when it
// is issued. A presented key is the service account's only while it is live (not revoked, not past its time), its
// service account is active and its account is (and nobody is deleting its company): checked in one read, compared in
// constant time, and a failure never says which part failed.
//
// THE RATE WINDOWS: every request a key makes is counted, in the current minute, against the key and against its
// account, in one statement each -- so a burst at once is held to the limit as if it came one request after another.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { API_KEY_PREFIX, isEnterpriseScope, type EnterpriseScope } from "@orbit-web/contracts";
import { notDeleting } from "../db/company-fence.js";
import { Db } from "../db/db.js";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const API_KEY = new RegExp(`^${API_KEY_PREFIX}(${UUID})_([A-Za-z0-9_-]{43})$`);

export function parseApiKey(v: string): { credentialId: string; secret: string } | null {
  const m = API_KEY.exec(v);
  return m === null ? null : { credentialId: m[1] as string, secret: m[2] as string };
}

// Whether a value has the shape of a key (what a key presented where no key is taken is told by).
export const looksLikeApiKey = (v: string): boolean => API_KEY.test(v);

// Whether a text holds something shaped like a key anywhere in it (what is never taken into a mission's input: its
// employee reads that input).
const KEY_INSIDE = new RegExp(`${API_KEY_PREFIX}${UUID}_[A-Za-z0-9_-]{43}`, "i");
export const holdsApiKey = (text: string): boolean => KEY_INSIDE.test(text);

export const secretHash = (secret: string): string => createHash("sha256").update(`orbit-web/api-key/${secret}`).digest("hex");

// A new key for the key id given: the whole key (to show once) and what is kept of it.
export function newApiKey(credentialId: string): { key: string; hash: string } {
  const secret = randomBytes(32).toString("base64url");
  return { key: `${API_KEY_PREFIX}${credentialId}_${secret}`, hash: secretHash(secret) };
}

// What names a key without its secret.
export const keyPrefix = (credentialId: string): string => `${API_KEY_PREFIX}${credentialId.slice(0, 8)}`;

// The service account a live key is, as the API's principal: who, for which account, under which grant revision.
export interface PresentedKey {
  accountId: string;
  serviceAccountId: string;
  credentialId: string;
  name: string;
  departmentId: string;
  scopes: EnterpriseScope[];
  grantRevision: number;
}

const NO_HASH = Buffer.alloc(32);
const LAST_USED_EVERY_MS = 60_000;

export class ApiKeyStore {
  constructor(private readonly db: Db) {}

  // The key's service account when the key is live, its secret matches, and its service account and account are
  // active; null otherwise.
  async verify(key: string, now: string): Promise<PresentedKey | null> {
    const parsed = parseApiKey(key);
    if (parsed === null) return null;
    const row = await this.db.one(
      `SELECT c.account_id, c.service_account_id, c.secret_hash, c.expires_at, c.revoked_at, c.last_used_at, s.name, s.state, g.department_id, g.scopes, g.revision
         FROM enterprise.credentials c
         JOIN enterprise.service_accounts s ON s.account_id = c.account_id AND s.id = c.service_account_id
         JOIN enterprise.grants g ON g.account_id = s.account_id AND g.service_account_id = s.id AND g.revision = s.grant_revision
         JOIN app.accounts a ON a.id = c.account_id
        WHERE c.id = $1 AND a.kind = 'customer' AND a.status = 'active' AND ${notDeleting("c.account_id")}`,
      [parsed.credentialId],
    );
    const presented = Buffer.from(secretHash(parsed.secret), "hex");
    const kept = row === null ? NO_HASH : Buffer.from(String(row.secret_hash), "hex");
    const matches = timingSafeEqual(presented, kept.length === presented.length ? kept : NO_HASH) && row !== null;
    if (!matches || row === null) return null;
    const live = row.revoked_at === null && (row.expires_at === null || Date.parse(String(row.expires_at)) > Date.parse(now)) && String(row.state) === "active";
    if (!live) return null;
    if (row.last_used_at === null || Date.parse(String(row.last_used_at)) + LAST_USED_EVERY_MS <= Date.parse(now)) await this.db.query("UPDATE enterprise.credentials SET last_used_at = $3 WHERE account_id = $1 AND id = $2", [String(row.account_id), parsed.credentialId, now]);
    return {
      accountId: String(row.account_id),
      serviceAccountId: String(row.service_account_id),
      credentialId: parsed.credentialId,
      name: String(row.name),
      departmentId: String(row.department_id),
      scopes: (row.scopes as unknown[]).filter(isEnterpriseScope),
      grantRevision: Number(row.revision),
    };
  }
}

export interface RateRule {
  // Requests allowed in a window of `windowMs`.
  limit: number;
  windowMs: number;
}

// Whether the request may go ahead, how many the window has counted with it, and when the window ends.
export interface RateAnswer {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

export class ApiRateStore {
  constructor(private readonly db: Db) {}

  // COUNTS one request under the key (`key` of the account) and says whether it may go ahead: a fixed window, counted in
  // one statement.
  async count(accountId: string, key: string, now: string, rule: RateRule): Promise<RateAnswer> {
    const windowStart = new Date(Math.floor(Date.parse(now) / rule.windowMs) * rule.windowMs).toISOString();
    const row = await this.db.one(
      `INSERT INTO enterprise.rate_windows AS w (account_id, key, window_start, count) VALUES ($1, $2, $3::timestamptz, 1)
       ON CONFLICT (account_id, key) DO UPDATE SET
         count = CASE WHEN w.window_start < $3::timestamptz THEN 1 ELSE w.count + 1 END,
         window_start = GREATEST(w.window_start, $3::timestamptz)
       RETURNING count, window_start`,
      [accountId, key, windowStart],
    );
    const count = Number(row?.count ?? 1);
    const ends = Date.parse(String(row?.window_start ?? windowStart)) + rule.windowMs;
    return { allowed: count <= rule.limit, count, retryAfterSeconds: Math.max(1, Math.ceil((ends - Date.parse(now)) / 1000)) };
  }
}
