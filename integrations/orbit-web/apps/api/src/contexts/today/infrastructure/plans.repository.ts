// WHAT A PERSON KEEPS OF THEIR OWN ABOUT A THING ON THEIR LIST (today.personal_states): what they plan with it, and how far
// they have seen what happened to it. It says nothing of the thing itself, and nothing outside hears of it.
import { Inject, Injectable } from "@nestjs/common";
import { Db, type Row } from "../../../infra/db/db.js";
import { itemKey } from "../domain/entry.js";
import type { KeptPlan } from "../domain/plan.js";

const PLAN = "subject, round, position, slot_start, slot_end, snoozed_until, waiting_on, waiting_since, version";

const planOf = (r: Row): KeptPlan => ({
  round: Number(r.round),
  position: r.position === null ? null : Number(r.position),
  slot: r.slot_start === null ? null : { start: String(r.slot_start), end: String(r.slot_end) },
  snoozedUntil: r.snoozed_until === null ? null : String(r.snoozed_until),
  waitingOn: r.waiting_on === null ? null : { who: String(r.waiting_on), since: String(r.waiting_since) },
  version: Number(r.version),
});

@Injectable()
export class TodayPlanRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // Everything the person ever planned something with, by the things' keys -- or of these things only.
  async all(orbitId: string, only: readonly string[] | null = null): Promise<Map<string, KeptPlan>> {
    const rows = await this.db.query(`SELECT ${PLAN} FROM today.personal_states WHERE account_id = $1 AND version > 0 AND ($2::text[] IS NULL OR subject = ANY($2))`, [orbitId, only]);
    return new Map(rows.map((r) => [String(r.subject), planOf(r)]));
  }

  // The place of the last that is pinned (0: nothing is).
  async lastPinned(orbitId: string): Promise<number> {
    return Number((await this.db.one("SELECT max(position) AS last FROM today.personal_states WHERE account_id = $1", [orbitId]))?.last ?? 0);
  }

  // Writes a plan made against the version before it. False: it is another by now.
  async save(orbitId: string, subject: string, itemId: string | null, p: KeptPlan, at: string): Promise<boolean> {
    const n = await this.db.run(
      `INSERT INTO today.personal_states AS s (account_id, subject, item_id, round, pinned, position, slot_start, slot_end, snoozed_until, waiting_on, waiting_since, updated_at, version)
       VALUES ($1, $2, $3, $4, $5::integer IS NOT NULL, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (account_id, subject) DO UPDATE SET round = excluded.round, pinned = excluded.pinned, position = excluded.position, slot_start = excluded.slot_start, slot_end = excluded.slot_end,
         snoozed_until = excluded.snoozed_until, waiting_on = excluded.waiting_on, waiting_since = excluded.waiting_since, updated_at = excluded.updated_at, version = excluded.version
        WHERE s.version = excluded.version - 1`,
      [orbitId, subject, itemId, p.round, p.position, p.slot?.start ?? null, p.slot?.end ?? null, p.snoozedUntil, p.waitingOn?.who ?? null, p.waitingOn?.since ?? null, at, p.version],
    );
    return n > 0;
  }

  // The pinned, in this order from now on. What a plan says does not change by it: its version stays.
  async ordered(orbitId: string, subjects: readonly string[], at: string): Promise<void> {
    await this.db.run(
      `UPDATE today.personal_states s SET position = o.n, updated_at = $3 FROM unnest($2::text[]) WITH ORDINALITY AS o (subject, n)
        WHERE s.account_id = $1 AND s.subject = o.subject AND s.position IS NOT NULL`,
      [orbitId, subjects, at],
    );
  }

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
