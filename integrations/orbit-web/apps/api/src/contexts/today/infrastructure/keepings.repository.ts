// WHAT ORBIT KEPT OF THE OUTSIDE, AND WHEN IT LETS GO OF IT. A title, an address or a name was read with a person's right
// to read it: when the connection that proved the right ends -- or nobody watches the place any more -- the text goes,
// and what stays is that there was something (its key, its dates, the missions made from it), which the account's record
// needs to stay whole.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";

const EMPTY = "label = '', title = '', url = '', place = '', item_type = NULL, author = NULL, assignee = NULL, due_from = NULL, base_ref = NULL";

@Injectable()
export class TodayKeepings {
  constructor(@Inject(Db) private readonly db: Db) {}

  // A connection ended: what was read with it is emptied, its open rounds end, its reminders are not told, its person's
  // plans of it go, and a reading that waited to start does not.
  async connectionEnded(orbitId: string, connectionId: string, at: string): Promise<void> {
    const items = "SELECT id FROM today.items WHERE account_id = $1 AND connection_id = $2";
    await this.db.run("UPDATE today.sync_runs SET state = 'cancelled', finished_at = $3 WHERE account_id = $1 AND connection_id = $2 AND state = 'queued'", [orbitId, connectionId, at]);
    await this.db.run(`UPDATE today.rounds SET ended_at = $3, ended_reason = 'connection_ended' WHERE account_id = $1 AND ended_at IS NULL AND item_id IN (${items})`, [orbitId, connectionId, at]);
    await this.db.run(`UPDATE today.reminders SET state = 'cancelled', settled_at = $3, settled_reason = 'connection_ended' WHERE account_id = $1 AND state = 'scheduled' AND item_id IN (${items})`, [orbitId, connectionId, at]);
    await this.db.run(`DELETE FROM today.personal_states WHERE account_id = $1 AND item_id IN (${items})`, [orbitId, connectionId]);
    await this.db.run(`DELETE FROM today.item_events WHERE account_id = $1 AND item_id IN (${items})`, [orbitId, connectionId]);
    await this.db.run(`UPDATE today.items SET ${EMPTY}, emptied_at = $3, version = version + 1 WHERE account_id = $1 AND connection_id = $2 AND emptied_at IS NULL`, [orbitId, connectionId, at]);
  }

  // A source was removed: what only it had found is emptied. Its round goes on: chosen again, it is the same work.
  async unwatched(orbitId: string, connectionId: string, at: string): Promise<number> {
    return this.db.run(
      `UPDATE today.items i SET ${EMPTY}, emptied_at = $3, version = version + 1
        WHERE i.account_id = $1 AND i.connection_id = $2 AND i.emptied_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM today.item_matches m JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id WHERE m.account_id = i.account_id AND m.item_id = i.id AND s.state <> 'removed')`,
      [orbitId, connectionId, at],
    );
  }
}
