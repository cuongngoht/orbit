// WHAT WAS FOUND ON ITS OWNER'S ORBIT TODAY, AND LET GO OF THERE (0.9.1, ADR 0069). A title, an address, a name was read with its
// owner's right to read it: when Today lets go of that text, what was kept of it here goes with it, in the same transaction
// (today/application/writings.port.ts). What stays is that something was found -- its key, when, and what became of it. What
// its owner let a piece of work begin with stays with that work, as with one they made of it by hand.
import { Inject, Injectable } from "@nestjs/common";
import { Db, jsonParam } from "../../../infra/db/db.js";
import type { TodayWritings } from "../../today/application/writings.port.js";
import { eventsLock } from "../../today/infrastructure/items.repository.js";
import { TODAY } from "../domain/today-findings.js";
import { ReadingsRepository } from "./readings.repository.js";

const LET_GO = { title: "Something that was on your Orbit Today", url: null, facts: {} };
// Shared: whoever writes the account's things waits until this transaction ends, and whoever only asks this does not.
const NOBODY_LETS_GO = "SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))";

@Injectable()
export class TodayFindings implements TodayWritings {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ReadingsRepository) private readonly readings: ReadingsRepository,
  ) {}

  // Those of these things whose text Today keeps now, and as long as this transaction goes on: what was read of one that was
  // let go of meanwhile is not written down any more. (Asked before anything found is held: whoever lets go holds Today's
  // things first, and then what was found of them.)
  async kept(orbitId: string, itemIds: readonly string[]): Promise<Set<string>> {
    if (itemIds.length === 0) return new Set();
    await this.db.query(NOBODY_LETS_GO, [eventsLock(orbitId)]);
    const rows = await this.db.query("SELECT id FROM today.items WHERE account_id = $1 AND id = ANY($2::uuid[]) AND emptied_at IS NULL", [orbitId, itemIds]);
    return new Set(rows.map((r) => String(r.id)));
  }

  // What is open of it is looked at again at once: there is nothing to do about it any more. What an AI wrote of it goes too.
  async forget(orbitId: string, itemIds: readonly string[], at: string): Promise<void> {
    await this.db.query(
      `UPDATE autonomy.occurrences SET title = $3, url = NULL, facts = '{}', updated_at = $4, version = version + 1, due_at = CASE WHEN state IN ('DISCOVERED', 'DEFERRED', 'READY', 'BLOCKED') THEN LEAST(due_at, $4::timestamptz) ELSE due_at END
        WHERE account_id = $1 AND id IN (SELECT id FROM autonomy.occurrences WHERE account_id = $1 AND source = '${TODAY}' AND entry = ANY($2) AND title <> $3 ORDER BY id FOR NO KEY UPDATE)`,
      [orbitId, itemIds, LET_GO.title, at],
    );
    await this.db.query(
      `UPDATE autonomy.occurrences o SET version = version + 1,
              gathered = jsonb_set(o.gathered, '{items}', (SELECT jsonb_agg(CASE WHEN x.item -> 'facts' ->> 'today' = ANY($2::text[]) THEN x.item || $3::jsonb ELSE x.item END ORDER BY x.n) FROM jsonb_array_elements(o.gathered -> 'items') WITH ORDINALITY AS x (item, n)))
        WHERE o.account_id = $1 AND o.id IN (
          SELECT g.id FROM autonomy.occurrences g WHERE g.account_id = $1 AND g.gathered IS NOT NULL
             AND EXISTS (SELECT 1 FROM jsonb_array_elements(g.gathered -> 'items') AS x (item) WHERE x.item -> 'facts' ->> 'today' = ANY($2::text[])) ORDER BY g.id FOR NO KEY UPDATE)`,
      [orbitId, itemIds, jsonParam(LET_GO)],
    );
    await this.readings.forget(orbitId, itemIds, at);
  }
}
