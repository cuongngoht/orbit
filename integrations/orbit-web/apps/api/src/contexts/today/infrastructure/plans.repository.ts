// WHAT A PERSON KEEPS OF THEIR OWN ABOUT A THING ON THEIR LIST (today.personal_states): how far they have seen what happened
// to it. It says nothing of the thing itself, and nothing outside hears of it.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import { itemKey } from "../domain/entry.js";

@Injectable()
export class TodayPlanRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The person has seen an item's history up to `upTo` -- never further than it goes, and never less than before. False:
  // they had already.
  async seen(orbitId: string, itemId: string, upTo: number, at: string): Promise<boolean> {
    const n = await this.db.run(
      `INSERT INTO today.personal_states AS p (account_id, subject, item_id, read_seq, read_at, updated_at)
       SELECT $1, $5, $2, LEAST($3::bigint, coalesce(max(e.seq), 0)), $4, $4 FROM today.item_events e WHERE e.account_id = $1 AND e.item_id = $2
       ON CONFLICT (account_id, subject) DO UPDATE SET read_seq = excluded.read_seq, read_at = excluded.read_at, updated_at = excluded.updated_at
        WHERE p.read_at IS NULL OR excluded.read_seq > p.read_seq`,
      [orbitId, itemId, upTo, at, itemKey(itemId)],
    );
    return n > 0;
  }
}
