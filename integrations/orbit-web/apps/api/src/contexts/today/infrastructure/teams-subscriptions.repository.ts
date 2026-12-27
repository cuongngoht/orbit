// WHAT MICROSOFT IS ASKED TO SAY AS IT HAPPENS (today.teams_subscriptions). Microsoft keeps ONE subscription of an app for
// each person's chats and for each channel, whoever asked for it. So one counts for its PLACE (a source's scope key): of
// the sources that watch it -- one account's, or two colleagues' -- one has it asked for, and all of them are told by it.
// Each then reads with its own sign-in: a call says that something was written somewhere, which is nobody's secret to
// those who watch that place, and nothing of what.
//
// A row says what is to be done next and when; whoever does it moves that on first, so of two servers one does it. What is
// asked of Microsoft is written before it is asked, and only an answer to THAT question counts: a source that was paused
// meanwhile, or asked for again elsewhere, wins. Each method is one statement, or one after another that each can be done
// again.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayTrouble } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export interface TeamsSubscription {
  orbitId: string;
  sourceId: string;
  connectionId: string;
  // The place it is of.
  scopeKey: string;
  // wanted · asking · active · ended (the table says what each is).
  state: "wanted" | "asking" | "active" | "ended";
  // The last word of the address Microsoft calls, and what the secret it sends there digests to.
  address: string | null;
  secretDigest: string | null;
  // Microsoft's own id of it.
  remote: string | null;
  expiresAt: string | null;
  failures: number;
}

const recordOf = (r: Row): TeamsSubscription => ({
  orbitId: String(r.account_id),
  sourceId: String(r.source_id),
  connectionId: String(r.connection_id),
  scopeKey: String(r.scope_key),
  state: String(r.state) as TeamsSubscription["state"],
  address: maybe(r.address),
  secretDigest: maybe(r.secret_digest),
  remote: maybe(r.remote),
  expiresAt: maybe(r.expires_at),
  failures: Number(r.failures),
});

export interface PlacedSource {
  orbitId: string;
  connectionId: string;
  sourceId: string;
}

// How one source of an account hears.
export interface HearingSource {
  connectionId: string;
  scopeKey: string;
  // It is read by itself, and so is to be told of.
  wanted: boolean;
  // Microsoft says of its place now, through this source's own or another's.
  told: boolean;
  toldAt: string | null;
  trouble: TodayTrouble | null;
}

// The sources at Teams with what says whether each is read by itself: watched, with a sign-in that works, of an account
// that reads at all.
const SOURCES = `today.sources s JOIN today.connections c ON c.account_id = s.account_id AND c.id = s.connection_id
         JOIN app.accounts a ON a.id = s.account_id LEFT JOIN today.preferences p ON p.account_id = s.account_id`;
const IS_READ = "s.kind IN ('teams_chats', 'teams_channel') AND s.state = 'active' AND c.state = 'connected' AND a.status = 'active' AND coalesce(p.discovery_on, true)";
// The same, for whoever else reads a place only while its person has it read here: `s` is the source, `c` its connection.
export const READ_AT_TEAMS = { sources: SOURCES, isRead: IS_READ } as const;
// Whether the source of `t` is one of them -- and whether Microsoft can call this installation at all ($2).
const NEEDED = `($2::boolean AND EXISTS (SELECT 1 FROM ${SOURCES} WHERE s.account_id = t.account_id AND s.id = t.source_id AND ${IS_READ}))`;
// Whether Microsoft still calls the address of `t`, as far as anybody here knows.
const CALLED = (t: string, now: string): string => `(${t}.remote IS NOT NULL AND ${t}.expires_at > ${now})`;

@Injectable()
export class TeamsSubscriptionRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // Makes the rows what they are to be, over the whole installation: one for each source that is read, and of any other
  // only what Microsoft is still to be told. `may`: it can call this installation. `resting`: whoever waits for longer than
  // that for another source's, which is gone, waits no more.
  async arrange(now: string, may: boolean, resting: string): Promise<void> {
    await this.db.run(`DELETE FROM today.teams_subscriptions t WHERE (t.remote IS NULL OR t.expires_at <= $1) AND NOT ${NEEDED}`, [now, may]);
    await this.db.run(`UPDATE today.teams_subscriptions t SET state = 'ended', next_at = $1, failures = 0, error_code = NULL, last_error = NULL, updated_at = $1 WHERE t.state = 'active' AND NOT ${NEEDED}`, [now, may]);
    // One that ended and is wanted again goes on where it was: that it is still there is seen by renewing it.
    await this.db.run(
      `INSERT INTO today.teams_subscriptions AS t (account_id, source_id, state, next_at, created_at, updated_at) SELECT s.account_id, s.id, 'wanted', $1, $1, $1 FROM ${SOURCES} WHERE $2::boolean AND ${IS_READ}
       ON CONFLICT (account_id, source_id) DO UPDATE SET state = 'active', next_at = $1, failures = 0, updated_at = $1 WHERE t.state = 'ended'`,
      [now, may],
    );
    await this.db.run(
      `UPDATE today.teams_subscriptions t SET next_at = $1 FROM today.sources s
        WHERE s.account_id = t.account_id AND s.id = t.source_id AND t.state = 'wanted' AND t.error_code IS NULL AND t.next_at > $2
          AND NOT EXISTS (SELECT 1 FROM today.sources o JOIN today.teams_subscriptions x ON x.account_id = o.account_id AND x.source_id = o.id WHERE o.scope_key = s.scope_key AND ${CALLED("x", "$1")})`,
      [now, resting],
    );
  }

  // Those something is to be done for by now, for whoever asks first: nobody else is given them before `until`.
  async due(now: string, until: string, limit: number): Promise<TeamsSubscription[]> {
    const rows = await this.db.query(
      `UPDATE today.teams_subscriptions t SET next_at = $2
         FROM (SELECT account_id, source_id FROM today.teams_subscriptions WHERE next_at <= $1 ORDER BY next_at, source_id LIMIT $3 FOR UPDATE SKIP LOCKED) d
         JOIN today.sources s ON s.account_id = d.account_id AND s.id = d.source_id
        WHERE t.account_id = d.account_id AND t.source_id = d.source_id RETURNING t.*, s.connection_id, s.scope_key`,
      [now, until, limit],
    );
    return rows.map(recordOf);
  }

  // Until when another source's says of the same place (null: none does).
  async toldBy(t: TeamsSubscription, now: string): Promise<string | null> {
    const r = await this.db.one(
      `SELECT max(x.expires_at) AS until FROM today.teams_subscriptions x JOIN today.sources s ON s.account_id = x.account_id AND s.id = x.source_id
        WHERE s.scope_key = $3 AND NOT (x.account_id = $1 AND x.source_id = $2) AND ${CALLED("x", "$4")}`,
      [t.orbitId, t.sourceId, t.scopeKey, now],
    );
    return maybe(r?.until);
  }

  // ---- what became of one -----------------------------------------------------------------------------------------------------
  // Each says what it moves on from: true when that is still so.

  // Another source's tells of its place: it is looked at again then.
  async rests(t: TeamsSubscription, nextAt: string, now: string): Promise<boolean> {
    return this.moved(t, "state = 'wanted', failures = 0, error_code = NULL, last_error = NULL, next_at = $4", "state IN ('wanted', 'asking')", now, [nextAt]);
  }

  // Microsoft is about to be asked: this is the address it will call first.
  async asking(t: TeamsSubscription, o: { address: string; secretDigest: string }, now: string): Promise<boolean> {
    return this.moved(t, "state = 'asking', address = $4, secret_digest = $5", "state IN ('wanted', 'asking')", now, [o.address, o.secretDigest]);
  }

  // It agreed, to what was asked with that address.
  async agreed(t: TeamsSubscription, address: string, o: { remote: string; expiresAt: string; nextAt: string }, now: string): Promise<boolean> {
    return this.moved(t, "state = 'active', remote = $5, expires_at = $6, next_at = $7, failures = 0, error_code = NULL, last_error = NULL", "state = 'asking' AND address = $4", now, [address, o.remote, o.expiresAt, o.nextAt]);
  }

  async prolonged(t: TeamsSubscription, o: { expiresAt: string; nextAt: string }, now: string): Promise<boolean> {
    return this.moved(t, "expires_at = $5, next_at = $6, failures = 0, error_code = NULL, last_error = NULL", "state = 'active' AND remote = $4", now, [t.remote, o.expiresAt, o.nextAt]);
  }

  // Microsoft has it no more: it is to be asked for again.
  async lost(t: TeamsSubscription, now: string): Promise<boolean> {
    return this.moved(t, "state = 'wanted', remote = NULL, expires_at = NULL, next_at = $3", "state = 'active' AND remote = $4", now, [t.remote]);
  }

  // It is seen to now, whatever its time.
  async soon(t: TeamsSubscription, now: string): Promise<boolean> {
    return this.moved(t, "next_at = $3", "state = 'active'", now, []);
  }

  // What was to be done could not be, and is tried again then.
  async failed(t: TeamsSubscription, why: TodayTrouble, nextAt: string, now: string): Promise<boolean> {
    return this.moved(t, "failures = failures + 1, error_code = $4, last_error = $5, next_at = $6", "state <> 'ended'", now, [why.code.slice(0, 60), why.message.slice(0, 500), nextAt]);
  }

  // One that ended could not be taken back at Microsoft: tried again then.
  async leftFor(t: TeamsSubscription, nextAt: string, now: string): Promise<boolean> {
    return this.moved(t, "failures = failures + 1, next_at = $4", "state = 'ended'", now, [nextAt]);
  }

  // One that ended was taken back: nothing is left of it.
  async gone(t: TeamsSubscription): Promise<void> {
    await this.db.run("DELETE FROM today.teams_subscriptions WHERE account_id = $1 AND source_id = $2 AND state = 'ended' AND remote = $3", [t.orbitId, t.sourceId, t.remote]);
  }

  // $1 and $2 name the row, $3 is now; the rest are the caller's.
  private async moved(t: TeamsSubscription, set: string, still: string, now: string, params: readonly (string | null)[]): Promise<boolean> {
    return (await this.db.run(`UPDATE today.teams_subscriptions SET ${set}, updated_at = $3 WHERE account_id = $1 AND source_id = $2 AND ${still}`, [t.orbitId, t.sourceId, now, ...params])) > 0;
  }

  // Which of these addresses a row names, whoever's it is.
  async named(addresses: readonly string[]): Promise<Set<string>> {
    if (addresses.length === 0) return new Set();
    return new Set((await this.db.query("SELECT address FROM today.teams_subscriptions WHERE address = ANY($1::text[])", [addresses])).map((r) => String(r.address)));
  }

  // Those of a connection that Microsoft is still to be told are over.
  async ended(orbitId: string, connectionId: string): Promise<TeamsSubscription[]> {
    const rows = await this.db.query(
      `SELECT t.*, s.connection_id, s.scope_key FROM today.teams_subscriptions t JOIN today.sources s ON s.account_id = t.account_id AND s.id = t.source_id
        WHERE t.account_id = $1 AND s.connection_id = $2 AND t.state = 'ended' ORDER BY t.source_id`,
      [orbitId, connectionId],
    );
    return rows.map(recordOf);
  }

  // ---- when Microsoft calls ---------------------------------------------------------------------------------------------------

  // Whose address it is, while a call to it is one Microsoft was asked for. One that ended is still called for the others
  // that watch its place, until Microsoft lets it go.
  async at(address: string, now: string): Promise<TeamsSubscription | null> {
    const r = await this.db.one(
      `SELECT t.*, s.connection_id, s.scope_key FROM today.teams_subscriptions t JOIN today.sources s ON s.account_id = t.account_id AND s.id = t.source_id
        WHERE t.address = $1 AND (t.state = 'asking' OR ${CALLED("t", "$2")})`,
      [address, now],
    );
    return r === null ? null : recordOf(r);
  }

  // Every source that watches a place and is read by itself.
  async watching(scopeKey: string): Promise<PlacedSource[]> {
    const rows = await this.db.query(`SELECT s.account_id, s.connection_id, s.id FROM ${SOURCES} WHERE s.scope_key = $1 AND ${IS_READ} ORDER BY s.account_id, s.id`, [scopeKey]);
    return rows.map((r) => ({ orbitId: String(r.account_id), connectionId: String(r.connection_id), sourceId: String(r.id) }));
  }

  async told(t: TeamsSubscription, now: string): Promise<void> {
    await this.moved(t, "told_at = $3", "true", now, []);
  }

  // How each source at Teams of an account hears.
  async hearing(orbitId: string, now: string): Promise<HearingSource[]> {
    const rows = await this.db.query(
      `SELECT s.connection_id, s.scope_key, (${IS_READ}) AS wanted, h.told_at, coalesce(h.called, false) AS called, own.error_code, own.last_error FROM ${SOURCES}
         LEFT JOIN LATERAL (SELECT max(x.told_at) AS told_at, bool_or(${CALLED("x", "$2")}) AS called FROM today.sources o JOIN today.teams_subscriptions x ON x.account_id = o.account_id AND x.source_id = o.id WHERE o.scope_key = s.scope_key) h ON true
         LEFT JOIN today.teams_subscriptions own ON own.account_id = s.account_id AND own.source_id = s.id
        WHERE s.account_id = $1 AND s.kind IN ('teams_chats', 'teams_channel') AND s.state <> 'removed' ORDER BY s.kind, s.id`,
      [orbitId, now],
    );
    return rows.map((r) => ({
      connectionId: String(r.connection_id),
      scopeKey: String(r.scope_key),
      wanted: r.wanted === true,
      told: r.called === true,
      toldAt: maybe(r.told_at),
      trouble: r.error_code === null ? null : { code: String(r.error_code), message: String(r.last_error) },
    }));
  }
}
