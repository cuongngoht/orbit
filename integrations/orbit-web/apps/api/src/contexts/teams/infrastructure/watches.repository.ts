// WHAT TEAMS SOURCES LISTEN TO (teams.watches, one row for each), and how far each conversation was heard (teams.heard: one row
// for a chat, or for each thread of a channel).
//
// Two things have somebody look: Microsoft said that something was written -- the row of that conversation says since when,
// and when it is looked at -- and once a day, whatever was said or not. Nothing is looked at while the account is not read in
// Orbit Today: that is the one place where its person says whether Orbit Web reads it at all. It stays due until it is.
//
// Times here are this server's clock, except those of messages (began_at, read_to): they are Microsoft's.
import { Inject, Injectable } from "@nestjs/common";
import type { TeamsConversation, TodayConnectionState, TodayTalkType } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, type Row } from "../../../infra/db/db.js";
import { READ_AT_TEAMS } from "../../today/infrastructure/teams-subscriptions.repository.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export interface Watch {
  orbitId: string;
  sourceId: string;
  connectionId: string;
  // The address of the account, and how its connection stands.
  account: string;
  connectionState: TodayConnectionState;
  conversation: TeamsConversation;
  scopeKey: string;
  beganAt: string;
  wholeAt: string;
  lookedAt: string | null;
  failures: number;
  lastError: string | null;
}

export type NewWatch = Pick<Watch, "sourceId" | "connectionId" | "conversation" | "scopeKey" | "beganAt" | "wholeAt">;

// What is to be looked at now: one conversation of a source's, or (null) all of it.
export interface DueLook {
  orbitId: string;
  sourceId: string;
  objectKey: string | null;
}

export interface Heard {
  readTo: string | null;
  asks: number;
  dueAt: string | null;
}

const watchOf = (r: Row): Watch => ({
  orbitId: String(r.account_id),
  sourceId: String(r.source_id),
  connectionId: String(r.connection_id),
  account: String(r.login),
  connectionState: String(r.connection_state) as TodayConnectionState,
  conversation: { key: String(r.conversation_key), type: String(r.conversation_type) as TodayTalkType, name: String(r.conversation_name) },
  scopeKey: String(r.scope_key),
  beganAt: String(r.began_at),
  wholeAt: String(r.whole_at),
  lookedAt: maybe(r.looked_at),
  failures: Number(r.failures),
  lastError: maybe(r.last_error),
});

const WATCHES = `SELECT w.*, n.login, n.state AS connection_state FROM teams.watches w JOIN today.connections n ON n.account_id = w.account_id AND n.id = w.connection_id`;
// `w`, of a source that is not retired and whose account reads the place of it now, and is not asked to wait ($1: now) --
// and not of a company being deleted.
const LISTENING = `EXISTS (SELECT 1 FROM automation.event_sources e WHERE e.account_id = w.account_id AND e.id = w.source_id AND e.state <> 'retired')
  AND EXISTS (SELECT 1 FROM ${READ_AT_TEAMS.sources} WHERE s.account_id = w.account_id AND s.connection_id = w.connection_id AND s.scope_key = w.scope_key AND ${READ_AT_TEAMS.isRead} AND (c.wait_until IS NULL OR c.wait_until <= $1))
  AND ${notDeleting("w.account_id")}`;

@Injectable()
export class WatchRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async insert(orbitId: string, w: NewWatch, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO teams.watches (account_id, source_id, connection_id, conversation_key, conversation_type, conversation_name, scope_key, began_at, whole_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [orbitId, w.sourceId, w.connectionId, w.conversation.key, w.conversation.type, w.conversation.name, w.scopeKey, w.beganAt, w.wholeAt, at],
    );
  }

  async of(orbitId: string, sourceIds: readonly string[]): Promise<Watch[]> {
    if (sourceIds.length === 0) return [];
    return (await this.db.query(`${WATCHES} WHERE w.account_id = $1 AND w.source_id = ANY($2::uuid[])`, [orbitId, sourceIds])).map(watchOf);
  }

  // ---- what Microsoft says ----------------------------------------------------------------------------------------------------

  // Something was written in these conversations, at this place: whoever listens to one of them looks at `soon`, and with more
  // written meanwhile a while after the last of it -- never later than so long after the first nobody has looked at yet.
  async asked(scopeKey: string, objectKeys: readonly string[], o: { now: string; soon: string; longestMs: number }): Promise<void> {
    await this.db.run(
      `INSERT INTO teams.heard AS h (account_id, source_id, object_key, asks, asked_at, due_at, updated_at)
       SELECT w.account_id, w.source_id, k.key, 1, $3::timestamptz, $4::timestamptz, $3::timestamptz
         FROM teams.watches w JOIN automation.event_sources e ON e.account_id = w.account_id AND e.id = w.source_id AND e.state <> 'retired' CROSS JOIN unnest($2::text[]) AS k(key)
        WHERE w.scope_key = $1 AND w.conversation_key IN (k.key, w.scope_key) ORDER BY w.account_id, w.source_id, k.key
       ON CONFLICT (account_id, source_id, object_key) DO UPDATE SET asks = h.asks + 1, asked_at = coalesce(h.asked_at, $3::timestamptz), updated_at = $3::timestamptz,
         due_at = least(coalesce(h.asked_at, $3::timestamptz) + $5 * interval '1 millisecond', $4::timestamptz)`,
      [scopeKey, objectKeys, o.now, o.soon, o.longestMs],
    );
  }

  // Something may have been, and nobody was told: all that is listened to there is looked through now.
  async missed(scopeKey: string, now: string): Promise<void> {
    await this.db.run("UPDATE teams.watches SET whole_at = $2 WHERE scope_key = $1 AND whole_at > $2", [scopeKey, now]);
  }

  // ---- looking ----------------------------------------------------------------------------------------------------------------

  async due(now: string, limit: number): Promise<DueLook[]> {
    const rows = await this.db.query(
      `(SELECT w.account_id, w.source_id, h.object_key, h.due_at AS at FROM teams.heard h JOIN teams.watches w ON w.account_id = h.account_id AND w.source_id = h.source_id WHERE h.due_at <= $1 AND ${LISTENING} ORDER BY h.due_at LIMIT $2)
       UNION ALL (SELECT w.account_id, w.source_id, NULL, w.whole_at FROM teams.watches w WHERE w.whole_at <= $1 AND ${LISTENING} ORDER BY w.whole_at LIMIT $2) ORDER BY at LIMIT $2`,
      [now, limit],
    );
    return rows.map((r) => ({ orbitId: String(r.account_id), sourceId: String(r.source_id), objectKey: maybe(r.object_key) }));
  }

  // One that is looked at now, if it still is to be.
  async listening(orbitId: string, sourceId: string, now: string): Promise<Watch | null> {
    const r = await this.db.one(`${WATCHES} WHERE w.account_id = $2 AND w.source_id = $3 AND ${LISTENING}`, [now, orbitId, sourceId]);
    return r === null ? null : watchOf(r);
  }

  // How far it was heard, by conversation. `hold`: whoever else would write that of this source waits for the caller.
  async heard(orbitId: string, sourceId: string, hold = false): Promise<Map<string, Heard>> {
    if (hold) await this.db.query("SELECT source_id FROM teams.watches WHERE account_id = $1 AND source_id = $2 FOR NO KEY UPDATE", [orbitId, sourceId]);
    const rows = await this.db.query("SELECT object_key, read_to, asks, due_at FROM teams.heard WHERE account_id = $1 AND source_id = $2", [orbitId, sourceId]);
    return new Map(rows.map((r) => [String(r.object_key), { readTo: maybe(r.read_to), asks: Number(r.asks), dueAt: maybe(r.due_at) }]));
  }

  // It was heard up to then, by a look that began when it had been asked for `asks` times. Asked for again since, what is
  // new is a turn of its own.
  async heardTo(orbitId: string, sourceId: string, objectKey: string, o: { readTo: string; asks: number; began: string; soon: string; now: string }): Promise<void> {
    await this.db.run(
      `INSERT INTO teams.heard AS h (account_id, source_id, object_key, read_to, updated_at) VALUES ($1, $2, $3, $4, $8)
       ON CONFLICT (account_id, source_id, object_key) DO UPDATE SET read_to = greatest(h.read_to, $4), updated_at = $8,
         asked_at = CASE WHEN h.due_at IS NOT NULL AND h.asks > $5 THEN $6::timestamptz END, due_at = CASE WHEN h.due_at IS NOT NULL AND h.asks > $5 THEN $7::timestamptz END`,
      [orbitId, sourceId, objectKey, o.readTo, o.asks, o.began, o.soon, o.now],
    );
  }

  // It is not looked at for what was asked: nothing is there any more, or nothing this account can see.
  async settled(orbitId: string, sourceId: string, objectKey: string, now: string): Promise<void> {
    await this.db.run("UPDATE teams.heard SET asked_at = NULL, due_at = NULL, updated_at = $4 WHERE account_id = $1 AND source_id = $2 AND object_key = $3", [orbitId, sourceId, objectKey, now]);
  }

  // Looked at. `wholeAt`: all of it was, and is again then. True: it had not gone well before.
  async looked(w: Watch, now: string, wholeAt: string | null): Promise<boolean> {
    await this.db.run("UPDATE teams.watches SET looked_at = $3, whole_at = coalesce($4::timestamptz, whole_at), failures = 0, last_error = NULL WHERE account_id = $1 AND source_id = $2", [w.orbitId, w.sourceId, now, wholeAt]);
    return w.failures > 0;
  }

  // Not looked at, and why: tried again at `next`, the conversation it was about, or (null) all of it.
  async troubled(w: Watch, objectKey: string | null, why: string, next: string, now: string): Promise<void> {
    await this.db.run("UPDATE teams.watches SET failures = failures + 1, last_error = $3, whole_at = coalesce($4::timestamptz, whole_at) WHERE account_id = $1 AND source_id = $2", [w.orbitId, w.sourceId, why.slice(0, 500), objectKey === null ? next : null]);
    if (objectKey !== null) await this.db.run("UPDATE teams.heard SET due_at = $4, updated_at = $5 WHERE account_id = $1 AND source_id = $2 AND object_key = $3 AND due_at IS NOT NULL", [w.orbitId, w.sourceId, objectKey, next, now]);
  }
}
