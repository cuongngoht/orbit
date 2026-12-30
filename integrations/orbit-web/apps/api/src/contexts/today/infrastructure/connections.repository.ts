// TODAY'S CONNECTIONS AS THEY ARE KEPT (today.connections): one live identity per account at GitHub and at Azure DevOps, one
// for each account a person has at Microsoft Teams, and the ended ones as records. Every method takes the account first.
// What using a sign-in learns is written only while that sign-in -- the id it was given when it began -- is still the one
// kept: a person's disconnect or new sign-in meanwhile wins, and `false` says so.
//
// A connection's version counts what a PERSON changed and a sign-in that ended: a check or a passing trouble moves none,
// so a person's disconnect is not refused for them.
import { Inject, Injectable } from "@nestjs/common";
import { TODAY_SOURCE_LIMITS, type TodayCliProvider, type TodayConnectionEnding, type TodayConnectionState, type TodayConnectionView, type TodayProvider, type TodayTrouble } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import type { ProviderIdentity } from "../application/provider.port.js";
import { microsoftUserOf } from "../domain/scopes.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const viewOf = (r: Row): TodayConnectionView => ({
  id: String(r.id),
  provider: String(r.provider) as TodayProvider,
  generation: Number(r.generation),
  login: String(r.login),
  displayName: maybe(r.display_name),
  tenant: maybe(r.tenant),
  state: String(r.state) as TodayConnectionState,
  canWrite: r.can_write === null ? null : r.can_write === true,
  checkedAt: maybe(r.checked_at),
  trouble: r.error_code === null ? null : { code: String(r.error_code), message: String(r.last_error ?? "") },
  waitUntil: maybe(r.wait_until),
  connectedAt: String(r.connected_at),
  connectedBy: String(r.connected_by),
  endedAt: maybe(r.ended_at),
  endedReason: maybe(r.ended_reason) as TodayConnectionEnding | null,
  version: Number(r.version),
});

// A connection as this context works with it: its view, whose identity it is, the id of its sign-in (which no view, event,
// job or record is ever given), and what that sign-in was asked to allow, where Orbit Web keeps it (Microsoft's).
export interface TodayConnection {
  orbitId: string;
  view: TodayConnectionView;
  identityKey: string;
  profile: string | null;
  granted: readonly string[];
}

// A sign-in to keep: its id, and what Orbit Web keeps of one no program of the provider's keeps (Microsoft's): the refresh
// token sealed, the app it was made through and what it was granted.
export interface NewSignIn {
  profile: string;
  sealed: SealedSignIn | null;
}

export interface SealedSignIn {
  client: string;
  scopes: readonly string[];
  refresh: string;
}

const sealedOf = (s: NewSignIn): [string | null, string | null, string[] | null] => [s.sealed?.refresh ?? null, s.sealed?.client ?? null, s.sealed === null ? null : [...s.sealed.scopes]];

const recordOf = (r: Row): TodayConnection => ({
  orbitId: String(r.account_id),
  view: viewOf(r),
  identityKey: String(r.identity_key),
  profile: maybe(r.profile),
  granted: r.scopes === null ? [] : (r.scopes as unknown[]).map(String),
});

const cut = (t: TodayTrouble): [string, string] => [t.code.slice(0, 60), t.message.slice(0, 500)];

@Injectable()
export class TodayConnectionRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async live(orbitId: string): Promise<TodayConnection[]> {
    return (await this.db.query("SELECT * FROM today.connections WHERE account_id = $1 AND state <> 'ended' ORDER BY provider, created_at, id", [orbitId])).map(recordOf);
  }

  async ended(orbitId: string): Promise<TodayConnectionView[]> {
    return (await this.db.query(`SELECT * FROM today.connections WHERE account_id = $1 AND state = 'ended' ORDER BY ended_at DESC, id LIMIT ${TODAY_SOURCE_LIMITS.endedListed}`, [orbitId])).map(viewOf);
  }

  // `lock`: held to the end of the caller's transaction.
  async get(orbitId: string, id: string, lock: "update" | "share" | null = null): Promise<TodayConnection | null> {
    const r = await this.db.one(`SELECT * FROM today.connections WHERE account_id = $1 AND id = $2${lock === "update" ? " FOR NO KEY UPDATE" : lock === "share" ? " FOR SHARE" : ""}`, [orbitId, id]);
    return r === null ? null : recordOf(r);
  }

  async liveOf(orbitId: string, provider: TodayCliProvider, lock = false): Promise<TodayConnection | null> {
    const r = await this.db.one(`SELECT * FROM today.connections WHERE account_id = $1 AND provider = $2 AND state <> 'ended'${lock ? " FOR NO KEY UPDATE" : ""}`, [orbitId, provider]);
    return r === null ? null : recordOf(r);
  }

  // A new identity's connection, one generation after the account's last there.
  async insert(orbitId: string, id: string, provider: TodayProvider, who: ProviderIdentity, signIn: NewSignIn, by: string, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO today.connections (id, account_id, provider, generation, identity_key, login, display_name, tenant, state, profile, can_write, checked_at, connected_at, connected_by, created_at, updated_at, refresh_sealed, client, scopes)
       SELECT $2, $1, $3, coalesce(max(c.generation), 0) + 1, $4, $5, $6, $7, 'connected', $8, $9, $10, $10, $11, $10, $10, $12, $13, $14 FROM today.connections c WHERE c.account_id = $1 AND c.provider = $3`,
      [orbitId, id, provider, who.key, who.login.slice(0, 320), who.displayName?.slice(0, 200) ?? null, who.tenant, signIn.profile, who.canWrite, at, by, ...sealedOf(signIn)],
    );
  }

  // The same identity signed in again: its new sign-in takes the old one's place.
  async signedInAgain(orbitId: string, id: string, who: ProviderIdentity, signIn: NewSignIn, by: string, at: string): Promise<void> {
    await this.db.run(
      `UPDATE today.connections SET state = 'connected', profile = $3, login = $4, display_name = $5, can_write = $6, checked_at = $7, error_code = NULL, last_error = NULL, wait_until = NULL,
              connected_at = $7, connected_by = $8, updated_at = $7, version = version + 1, refresh_sealed = $9, client = $10, scopes = $11
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, signIn.profile, who.login.slice(0, 320), who.displayName?.slice(0, 200) ?? null, who.canWrite, at, by, ...sealedOf(signIn)],
    );
  }

  async end(orbitId: string, id: string, reason: TodayConnectionEnding, by: string, at: string): Promise<void> {
    await this.db.run(
      `UPDATE today.connections SET state = 'ended', profile = NULL, refresh_sealed = NULL, client = NULL, scopes = NULL, error_code = NULL, last_error = NULL, wait_until = NULL, ended_at = $3, ended_by = $4, ended_reason = $5, updated_at = $3, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, at, by, reason],
    );
  }

  // Its person takes back that it may write: the scope goes from what its sign-in is used for, and is not asked for again.
  async writesNoMore(orbitId: string, id: string, scope: string, at: string): Promise<void> {
    await this.db.run("UPDATE today.connections SET can_write = false, scopes = array_remove(scopes, $3), updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, scope, at]);
  }

  // ---- what using a sign-in learns ------------------------------------------------------------------------------------

  // The provider answered as who it is; what it said is refreshed -- what it said nothing of stays as it was -- and a passing
  // trouble is over.
  async verified(orbitId: string, id: string, used: string, who: ProviderIdentity, at: string): Promise<boolean> {
    const n = await this.db.run(
      `UPDATE today.connections SET login = $4, display_name = $5, can_write = coalesce($6, can_write), checked_at = $7, error_code = NULL, last_error = NULL, wait_until = NULL, updated_at = $7
        WHERE account_id = $1 AND id = $2 AND profile = $3`,
      [orbitId, id, used, who.login.slice(0, 320), who.displayName?.slice(0, 200) ?? null, who.canWrite, at],
    );
    return n > 0;
  }

  // The provider no longer honours the sign-in: it is forgotten, and a person signs in again.
  async lost(orbitId: string, id: string, used: string, why: TodayTrouble, at: string): Promise<boolean> {
    const n = await this.db.run(
      `UPDATE today.connections SET state = 'reauth_required', profile = NULL, refresh_sealed = NULL, client = NULL, scopes = NULL, checked_at = $4, error_code = $5, last_error = $6, wait_until = NULL, updated_at = $4, version = version + 1
        WHERE account_id = $1 AND id = $2 AND profile = $3`,
      [orbitId, id, used, at, ...cut(why)],
    );
    return n > 0;
  }

  // A trouble that leaves the sign-in as it is; `waitUntil`: the provider asked to wait.
  async troubled(orbitId: string, id: string, used: string, why: TodayTrouble, waitUntil: string | null, at: string): Promise<boolean> {
    const n = await this.db.run(
      "UPDATE today.connections SET checked_at = $4, error_code = $5, last_error = $6, wait_until = coalesce($7, wait_until), updated_at = $4 WHERE account_id = $1 AND id = $2 AND profile = $3",
      [orbitId, id, used, at, ...cut(why), waitUntil],
    );
    return n > 0;
  }

  // Every sign-in a live connection of the installation keeps (what a sweep of the CLIs' directories leaves alone).
  async profiles(): Promise<Set<string>> {
    return new Set((await this.db.query("SELECT profile FROM today.connections WHERE profile IS NOT NULL")).map((r) => String(r.profile)));
  }

  // ---- the sign-ins kept here (Microsoft's) -------------------------------------------------------------------------------

  // One, with the connection it is of. Null: no connection keeps it any more.
  async signIn(orbitId: string, profile: string): Promise<{ connection: TodayConnection; sealed: SealedSignIn } | null> {
    const r = await this.db.one("SELECT * FROM today.connections WHERE account_id = $1 AND profile = $2 AND refresh_sealed IS NOT NULL", [orbitId, profile]);
    if (r === null) return null;
    const connection = recordOf(r);
    return { connection, sealed: { client: String(r.client), scopes: connection.granted, refresh: String(r.refresh_sealed) } };
  }

  // Microsoft gave another refresh token in the place of the one used. False: the sign-in changed meanwhile.
  async resealed(orbitId: string, profile: string, used: string, refresh: string, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE today.connections SET refresh_sealed = $4, updated_at = $5 WHERE account_id = $1 AND profile = $2 AND refresh_sealed = $3", [orbitId, profile, used, refresh, at])) > 0;
  }

  // The ids at Microsoft of all the accounts a person has there: what any of them wrote is theirs.
  async teamsPeople(orbitId: string): Promise<ReadonlySet<string>> {
    const rows = await this.db.query("SELECT identity_key FROM today.connections WHERE account_id = $1 AND provider = 'microsoft_teams' AND state <> 'ended'", [orbitId]);
    return new Set(rows.map((r) => microsoftUserOf(String(r.identity_key)).objectId));
  }

  // Over the whole installation, whoever's they are.
  async teamsAccounts(): Promise<number> {
    return Number((await this.db.one("SELECT count(*) AS n FROM today.connections WHERE provider = 'microsoft_teams' AND state <> 'ended'"))?.n ?? 0);
  }

  // The live connections, of every account, that were not made through this app (null: there is none, so all of them). One
  // that waits for its person to sign in again names no app.
  async notThrough(client: string | null): Promise<{ orbitId: string; id: string }[]> {
    const rows = await this.db.query("SELECT account_id, id FROM today.connections WHERE provider = 'microsoft_teams' AND state <> 'ended' AND ($1::uuid IS NULL OR client <> $1) ORDER BY account_id, created_at, id", [client]);
    return rows.map((r) => ({ orbitId: String(r.account_id), id: String(r.id) }));
  }
}
