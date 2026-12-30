// WHAT HAPPENED TO WHAT WAS FOUND (today.item_events), as a briefing and a reminder count it. An account's events are in the
// order they were committed in, so "everything up to one" leaves nothing out that comes later. That Orbit lost its access to
// an item, or has it again, is no change of the item: it is said of its source.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayChange, TodayEventType } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { ItemNews } from "../domain/briefing.js";

const NOT_OF_THE_ITEM = "('access_lost', 'access_back')";
// How many of an item's events are named.
const NAMED = 5;

export const changeOf = (r: Row): TodayChange => ({ seq: Number(r.seq), round: Number(r.round), type: String(r.type) as TodayEventType, detail: r.detail as TodayChange["detail"], at: String(r.observed_at) });

@Injectable()
export class TodayHappeningsReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The last event of the account there is (0: none).
  async upTo(orbitId: string): Promise<number> {
    return Number((await this.db.one("SELECT max(seq) AS upto FROM today.item_events WHERE account_id = $1", [orbitId]))?.upto ?? 0);
  }

  // What happened since then to what is the person's, this time it is theirs, that they have not seen: by item, the first
  // first.
  async unseen(orbitId: string, since: string): Promise<Map<string, TodayChange[]>> {
    const rows = await this.db.query(
      `SELECT e.* FROM today.item_events e
         JOIN today.items i ON i.account_id = e.account_id AND i.id = e.item_id AND i.round = e.round AND i.status IN ('open', 'unknown')
         LEFT JOIN today.personal_states p ON p.account_id = e.account_id AND p.item_id = e.item_id
        WHERE e.account_id = $1 AND e.observed_at >= $2 AND e.type NOT IN ${NOT_OF_THE_ITEM} AND e.seq > coalesce(p.read_seq, 0) ORDER BY e.seq`,
      [orbitId, since],
    );
    const by = new Map<string, TodayChange[]>();
    for (const r of rows) by.set(String(r.item_id), [...(by.get(String(r.item_id)) ?? []), changeOf(r)]);
    return by;
  }

  // What happened to each item since a briefing could last show it. `seen`: how far the things of each source had been told
  // of; an item that several find, as far as the one that was told of last.
  async news(orbitId: string, seen: Readonly<Record<string, number>>): Promise<Map<string, ItemNews>> {
    const rows = await this.db.query(
      `WITH told AS (SELECT m.item_id, max(k.v::bigint) AS upto FROM jsonb_each_text($2::jsonb) AS k (source_id, v) JOIN today.item_matches m ON m.account_id = $1 AND m.source_id = k.source_id::uuid GROUP BY m.item_id)
       SELECT e.item_id, bool_or(e.type IN ('found', 'round_started')) AS began, count(*) FILTER (WHERE e.type NOT IN ('found', 'round_started', 'round_ended')) AS changes,
              (array_agg(e.seq::text ORDER BY e.seq DESC))[1:${NAMED}] AS events
         FROM told JOIN today.item_events e ON e.account_id = $1 AND e.item_id = told.item_id AND e.seq > told.upto
        WHERE e.type NOT IN ${NOT_OF_THE_ITEM} GROUP BY e.item_id`,
      [orbitId, jsonParam(seen)],
    );
    return new Map(rows.map((r) => [String(r.item_id), { began: r.began === true, changes: Number(r.changes), events: (r.events as string[]).map(Number) }]));
  }

  // When anything last happened to each of these: what is kept of it, or the last word in a conversation; else when Orbit
  // first saw it.
  async lastMoved(orbitId: string, itemIds: readonly string[]): Promise<Map<string, string>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT i.id, coalesce(GREATEST((SELECT max(e.observed_at) FROM today.item_events e WHERE e.account_id = i.account_id AND e.item_id = i.id AND e.type NOT IN ${NOT_OF_THE_ITEM}), i.talk_last_at), i.first_seen_at) AS at
         FROM today.items i WHERE i.account_id = $1 AND i.id = ANY($2::uuid[])`,
      [orbitId, itemIds],
    );
    return new Map(rows.map((r) => [String(r.id), String(r.at)]));
  }

  // These, by their numbers: as long as they are kept.
  async events(orbitId: string, seqs: readonly number[]): Promise<Map<number, TodayChange>> {
    if (seqs.length === 0) return new Map();
    const rows = await this.db.query("SELECT * FROM today.item_events WHERE account_id = $1 AND seq = ANY($2::bigint[])", [orbitId, seqs]);
    return new Map(rows.map((r) => [Number(r.seq), changeOf(r)]));
  }
}
