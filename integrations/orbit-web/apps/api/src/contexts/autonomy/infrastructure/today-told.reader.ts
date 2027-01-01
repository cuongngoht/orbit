// WHAT ORBIT TODAY WROTE DOWN OF ITS OWNER'S THINGS (0.9.1, ADR 0069), read only, for a responsibility its owner lets read it.
// Of things at GitHub and Azure DevOps alone: nothing of a conversation is ever read here. Which of Today's sources may be
// asked is decided before (domain/today-reading.ts), and named to every query.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayEventType } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import type { Again, TodayTold } from "../domain/today-findings.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
// What is said of the thing itself: not that a message came, and not how Orbit Web's own access stands.
const OF_THE_THING = "e.type NOT IN ('message', 'access_lost', 'access_back')";

const toldOf = (r: Row): TodayTold => ({ itemId: s(r.item_id), type: s(r.type) as TodayEventType, detail: r.detail as TodayTold["detail"], at: iso(r.observed_at), after: r.after === null ? null : iso(r.after) });

@Injectable()
export class TodayToldReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // To which of the things these sources find something happened between two moments, in the order it was written down (and
  // everything of the last moment).
  async lately(orbitId: string, sources: readonly string[], from: string, until: string, page: number): Promise<{ itemId: string; at: string }[]> {
    const rows = await this.db.query(
      `SELECT e.item_id, e.observed_at FROM today.item_events e
        WHERE e.account_id = $1 AND e.observed_at >= $3 AND e.observed_at <= $4 AND ${OF_THE_THING}
          AND EXISTS (SELECT 1 FROM today.item_matches m JOIN today.items i ON i.account_id = m.account_id AND i.id = m.item_id AND i.kind <> 'conversation'
                       WHERE m.account_id = e.account_id AND m.item_id = e.item_id AND m.source_id = ANY($2::uuid[]) AND m.matching)
        ORDER BY e.observed_at FETCH FIRST $5 ROWS WITH TIES`,
      [orbitId, sources, from, until, page],
    );
    return rows.map((r) => ({ itemId: s(r.item_id), at: iso(r.observed_at) }));
  }

  // What was written down of each of these since then: of each the newest first, and no more than so many. A state was come to
  // after the one before it was read, or after the thing was first seen.
  async told(orbitId: string, itemIds: readonly string[], since: string, each: number): Promise<TodayTold[]> {
    if (itemIds.length === 0) return [];
    const rows = await this.db.query(
      `SELECT i.id AS item_id, x.type, x.detail, x.observed_at, CASE WHEN x.type = 'state' THEN COALESCE((SELECT max(p.observed_at) FROM today.item_events p WHERE p.account_id = i.account_id AND p.item_id = i.id AND p.type = 'state' AND p.seq < x.seq), i.first_seen_at) END AS after
         FROM today.items i
         CROSS JOIN LATERAL (SELECT e.seq, e.type, e.detail, e.observed_at FROM today.item_events e WHERE e.account_id = i.account_id AND e.item_id = i.id AND e.observed_at >= $3 AND ${OF_THE_THING} ORDER BY e.seq DESC LIMIT $4) x
        WHERE i.account_id = $1 AND i.id = ANY($2::uuid[]) AND i.kind <> 'conversation' ORDER BY i.id, x.seq DESC`,
      [orbitId, itemIds, since, each],
    );
    return rows.map(toldOf);
  }

  // When each of these was its owner's again after it had been closed: it was reopened in between.
  async again(orbitId: string, itemIds: readonly string[]): Promise<Again[]> {
    if (itemIds.length === 0) return [];
    const rows = await this.db.query(
      `SELECT r.item_id, r.ended_at, n.started_at FROM today.rounds r JOIN today.rounds n ON n.account_id = r.account_id AND n.item_id = r.item_id AND n.number = r.number + 1
        WHERE r.account_id = $1 AND r.item_id = ANY($2::uuid[]) AND r.ended_reason = 'closed' ORDER BY r.item_id, r.number`,
      [orbitId, itemIds],
    );
    return rows.map((r) => ({ itemId: s(r.item_id), after: iso(r.ended_at), at: iso(r.started_at) }));
  }

  // Of each of these, who its owner is at its provider, and when anything last happened to it.
  async whose(orbitId: string, itemIds: readonly string[]): Promise<Map<string, { owner: string; movedAt: string }>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT i.id, c.login, COALESCE((SELECT max(e.observed_at) FROM today.item_events e WHERE e.account_id = i.account_id AND e.item_id = i.id AND ${OF_THE_THING}), i.first_seen_at) AS moved_at
         FROM today.items i JOIN today.connections c ON c.account_id = i.account_id AND c.id = i.connection_id WHERE i.account_id = $1 AND i.id = ANY($2::uuid[])`,
      [orbitId, itemIds],
    );
    return new Map(rows.map((r) => [s(r.id), { owner: s(r.login), movedAt: iso(r.moved_at) }]));
  }
}
