// WHAT IS TO BE READ BY ITSELF (today.source_wakes): a conversation the provider said that something was written in, one a
// reminder is about to be told of, one its person came to look at -- and whatever its person is about to give away. Reading
// a whole source for one of them would ask far more than there is to know, and Microsoft lets nobody do that all day.
//
// Asked for, it is kept first and read next, so nothing that happens to a server in between loses it. A reading settles
// what it had SEEN asked for: `asks` counts, so what is asked while it reads is read again. Something read a moment ago
// rests a little before it is read again: a burst of messages is one reading, not one for each.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";

export interface Wake {
  objectKey: string;
  asks: number;
}

@Injectable()
export class TodayWakeRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // These are to be read: now, or `rest` ms after they last were. Returns when the first of them is.
  async ask(orbitId: string, sourceId: string, objectKeys: readonly string[], now: string, rest: number): Promise<string> {
    const r = await this.db.one(
      `WITH asked AS (
         INSERT INTO today.source_wakes AS w (account_id, source_id, object_key, due_at) SELECT DISTINCT $1::uuid, $2::uuid, v.key, $4::timestamptz FROM unnest($3::text[]) AS v(key)
         ON CONFLICT (account_id, source_id, object_key) DO UPDATE SET asks = w.asks + 1, due_at = coalesce(w.due_at, GREATEST($4::timestamptz, w.read_at + make_interval(secs => $5)))
         RETURNING due_at)
       SELECT coalesce(min(due_at), $4::timestamptz) AS due FROM asked`,
      [orbitId, sourceId, objectKeys, now, rest / 1000],
    );
    return String(r?.due ?? now);
  }

  // Whether one is being read now, or will be in a moment: it is asked for, and the connection it is read with has a run.
  async underWay(orbitId: string, w: { connectionId: string; sourceId: string; objectKey: string }): Promise<boolean> {
    const r = await this.db.one(
      `SELECT EXISTS (SELECT 1 FROM today.source_wakes WHERE account_id = $1 AND source_id = $3 AND object_key = $4 AND due_at IS NOT NULL)
          AND EXISTS (SELECT 1 FROM today.sync_runs WHERE account_id = $1 AND connection_id = $2 AND state IN ('queued', 'running')) AS under_way`,
      [orbitId, w.connectionId, w.sourceId, w.objectKey],
    );
    return r?.under_way === true;
  }

  // Those to be read by then (null: whenever), the one that has waited longest first.
  async toRead(orbitId: string, sourceId: string, by: string | null, limit: number): Promise<Wake[]> {
    const rows = await this.db.query(
      "SELECT object_key, asks FROM today.source_wakes WHERE account_id = $1 AND source_id = $2 AND due_at IS NOT NULL AND ($3::timestamptz IS NULL OR due_at <= $3) ORDER BY due_at, object_key LIMIT $4",
      [orbitId, sourceId, by, limit],
    );
    return rows.map((r) => ({ objectKey: String(r.object_key), asks: Number(r.asks) }));
  }

  // Read, as they had been asked for then: one that was asked for again since is read again, after its rest.
  async settled(orbitId: string, sourceId: string, read: readonly Wake[], now: string, rest: number): Promise<void> {
    if (read.length === 0) return;
    await this.db.run(
      `UPDATE today.source_wakes w SET read_at = $5, due_at = CASE WHEN w.asks = v.asks THEN NULL ELSE $5::timestamptz + make_interval(secs => $6) END
         FROM unnest($3::text[], $4::int[]) AS v(key, asks) WHERE w.account_id = $1 AND w.source_id = $2 AND w.object_key = v.key`,
      [orbitId, sourceId, read.map((w) => w.objectKey), read.map((w) => w.asks), now, rest / 1000],
    );
  }

  async areDue(orbitId: string, sourceId: string, now: string): Promise<boolean> {
    return (await this.db.one("SELECT 1 FROM today.source_wakes WHERE account_id = $1 AND source_id = $2 AND due_at <= $3 LIMIT 1", [orbitId, sourceId, now])) !== null;
  }

  // When the next of those that rest is to be read, whoever's it is (null: none rests).
  async next(now: string): Promise<string | null> {
    const r = await this.db.one("SELECT min(due_at) AS due FROM today.source_wakes WHERE due_at > $1", [now]);
    return r === null || r.due === null ? null : String(r.due);
  }

  // Those that were read, and have rested: nothing is left to say of them.
  async rested(orbitId: string, sourceId: string, before: string): Promise<void> {
    await this.db.run("DELETE FROM today.source_wakes WHERE account_id = $1 AND source_id = $2 AND due_at IS NULL AND read_at <= $3", [orbitId, sourceId, before]);
  }
}
