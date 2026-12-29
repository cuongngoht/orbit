// WHAT ORBIT KEPT OF THE OUTSIDE, AND WHEN IT LETS GO OF IT. A title, an address or a name was read with a person's right
// to read it: when the connection that proved the right ends -- or nobody watches the place any more -- the text goes,
// and what stays is that there was something (its key, its dates, the missions made from it), which the account's record
// needs to stay whole. What somebody wrote from that text goes with it (writings.port.ts).
//
// Each method holds the account's items (items.repository.ts) before it touches one, as every writer of them does.
import { Inject, Injectable } from "@nestjs/common";
import { Db, type Row } from "../../../infra/db/db.js";
import { TODAY_WRITINGS, type TodayWritings } from "../application/writings.port.js";
import { eventsLock, HOLD_EVENTS } from "./items.repository.js";

// What letting go of an object's text sets (Maintenance does it too, long after the object was handled).
export const EMPTY = "label = '', title = '', url = '', place = '', item_type = NULL, author = NULL, assignee = NULL, due_from = NULL, base_ref = NULL, talk_excerpt = NULL";

@Injectable()
export class TodayKeepings {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TODAY_WRITINGS) private readonly writings: TodayWritings,
  ) {}

  // A connection ended: what was read with it is emptied, its open rounds end, its reminders are not told, and its
  // person's plans of it go. So does what was to be read by itself.
  async connectionEnded(orbitId: string, connectionId: string, at: string): Promise<void> {
    const items = "SELECT id FROM today.items WHERE account_id = $1 AND connection_id = $2";
    await this.db.run("DELETE FROM today.source_wakes WHERE account_id = $1 AND source_id IN (SELECT id FROM today.sources WHERE account_id = $1 AND connection_id = $2)", [orbitId, connectionId]);
    await this.db.query(HOLD_EVENTS, [eventsLock(orbitId)]);
    await this.db.run(`UPDATE today.rounds SET ended_at = $3, ended_reason = 'connection_ended' WHERE account_id = $1 AND ended_at IS NULL AND item_id IN (${items})`, [orbitId, connectionId, at]);
    await this.db.run(`UPDATE today.reminders SET state = 'cancelled', settled_at = $3, settled_reason = 'its connection ended' WHERE account_id = $1 AND state = 'scheduled' AND item_id IN (${items})`, [orbitId, connectionId, at]);
    await this.db.run(`DELETE FROM today.personal_states WHERE account_id = $1 AND item_id IN (${items})`, [orbitId, connectionId]);
    await this.db.run(`DELETE FROM today.item_events WHERE account_id = $1 AND item_id IN (${items})`, [orbitId, connectionId]);
    await this.db.run(`UPDATE today.items SET ${EMPTY}, emptied_at = $3, version = version + 1 WHERE account_id = $1 AND connection_id = $2 AND emptied_at IS NULL`, [orbitId, connectionId, at]);
    await this.forget(orbitId, await this.db.query(items, [orbitId, connectionId]), at);
  }

  // What was written from these goes: from those too whose own text went long ago, for its age (Maintenance), which what was
  // written from it outlives.
  private async forget(orbitId: string, rows: readonly Row[], at: string): Promise<void> {
    if (rows.length > 0) await this.writings.forget(orbitId, rows.map((r) => String(r.id)), at);
  }

  // A source was removed: what only it had found is emptied. Its round goes on: chosen again, it is the same work.
  async unwatched(orbitId: string, connectionId: string, at: string): Promise<number> {
    await this.db.query(HOLD_EVENTS, [eventsLock(orbitId)]);
    const nobodyWatches = `i.account_id = $1 AND i.connection_id = $2
          AND NOT EXISTS (SELECT 1 FROM today.item_matches m JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id WHERE m.account_id = i.account_id AND m.item_id = i.id AND s.state <> 'removed')`;
    const emptied = await this.db.run(`UPDATE today.items i SET ${EMPTY}, emptied_at = $3, version = version + 1 WHERE ${nobodyWatches} AND i.emptied_at IS NULL`, [orbitId, connectionId, at]);
    await this.forget(orbitId, await this.db.query(`SELECT i.id FROM today.items i WHERE ${nobodyWatches}`, [orbitId, connectionId]), at);
    return emptied;
  }

  // The provider no longer lets the identity read these sources: what no other source finds is hidden, not ended -- its
  // round stays as it is, and it is asked for again when the source is read again. Returns how many that was.
  async accessLost(orbitId: string, sourceIds: readonly string[], at: string): Promise<number> {
    if (sourceIds.length === 0) return 0;
    await this.db.query(HOLD_EVENTS, [eventsLock(orbitId)]);
    return this.db.run(
      `WITH hidden AS (
         UPDATE today.items i SET status = 'access_lost', status_at = $3, talk_excerpt = NULL, version = version + 1
          WHERE i.account_id = $1 AND i.status IN ('open', 'unknown')
            AND EXISTS (SELECT 1 FROM today.item_matches m WHERE m.account_id = i.account_id AND m.item_id = i.id AND m.matching AND m.source_id = ANY($2::uuid[]))
            AND NOT EXISTS (SELECT 1 FROM today.item_matches m JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id AND s.state = 'active' WHERE m.account_id = i.account_id AND m.item_id = i.id AND m.matching)
          RETURNING i.id, i.round)
       INSERT INTO today.item_events (account_id, item_id, round, type, observed_at) SELECT $1, id, round, 'access_lost', $3 FROM hidden`,
      [orbitId, sourceIds, at],
    );
  }
}
