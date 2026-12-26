// THE REMINDERS OF AN ACCOUNT (today.reminders): each once for what it marks, whoever works them out and however often. One
// is scheduled, and then told or taken back; one that was taken back and is wanted again is the same one again; one that
// was told stays told.
//
// Whoever changes them holds the account's events first (HOLD_EVENTS), as a reading does that changes what they are about:
// between looking at a thing and telling of it, nothing about it changes.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayReminderKind } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { WantedReminder } from "../domain/reminders.js";
import { eventsLock, HOLD_EVENTS } from "./items.repository.js";

export interface KeptReminder extends WantedReminder {
  id: string;
  askedAt: string | null;
  toldAt: string | null;
}

export interface ScheduledReminder extends KeptReminder {
  // Of an item: whether the round it is about is still under way, as far as Orbit knows. True for what is Orbit's own: only
  // the list says.
  open: boolean;
}

const reminderOf = (r: Row): KeptReminder => ({
  id: String(r.id),
  subject: String(r.subject),
  itemId: r.item_id === null ? null : String(r.item_id),
  round: Number(r.round),
  kind: String(r.kind) as TodayReminderKind,
  mark: String(r.mark),
  dueAt: String(r.due_at),
  askedAt: r.asked_at === null ? null : String(r.asked_at),
  toldAt: r.state === "told" ? String(r.settled_at) : null,
});

@Injectable()
export class TodayReminderRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // Held to the end of the caller's transaction.
  async hold(orbitId: string): Promise<void> {
    await this.db.query(HOLD_EVENTS, [eventsLock(orbitId)]);
  }

  async scheduled(orbitId: string): Promise<ScheduledReminder[]> {
    const rows = await this.db.query(
      `SELECT r.*, (r.item_id IS NULL OR (i.round = r.round AND i.emptied_at IS NULL AND EXISTS (SELECT 1 FROM today.rounds x WHERE x.account_id = r.account_id AND x.item_id = r.item_id AND x.number = r.round AND x.ended_at IS NULL))) AS open
         FROM today.reminders r LEFT JOIN today.items i ON i.account_id = r.account_id AND i.id = r.item_id
        WHERE r.account_id = $1 AND r.state = 'scheduled' ORDER BY r.due_at, r.id`,
      [orbitId],
    );
    return rows.map((r) => ({ ...reminderOf(r), open: r.open === true }));
  }

  // These are wanted: a new one is scheduled, one whose moment moved moves, one that was taken back is there again. One that
  // was told is not told again.
  async want(orbitId: string, wanted: readonly WantedReminder[], at: string): Promise<number> {
    if (wanted.length === 0) return 0;
    return this.db.run(
      `INSERT INTO today.reminders AS r (id, account_id, subject, item_id, round, kind, mark, due_at, state, created_at)
       SELECT gen_random_uuid(), $1, w."subject", w."itemId", w."round", w."kind", w."mark", w."dueAt", 'scheduled', $3
         FROM jsonb_to_recordset($2::jsonb) AS w ("subject" text, "itemId" uuid, "round" integer, "kind" text, "mark" text, "dueAt" timestamptz)
       ON CONFLICT (account_id, subject, round, kind, mark) DO UPDATE SET due_at = excluded.due_at, state = 'scheduled', settled_at = NULL, settled_reason = NULL, asked_at = NULL
        WHERE r.state = 'cancelled' OR (r.state = 'scheduled' AND r.due_at <> excluded.due_at)`,
      [orbitId, jsonParam(wanted), at],
    );
  }

  // Taken back, with why.
  async cancel(orbitId: string, ids: readonly string[], why: string, at: string): Promise<number> {
    if (ids.length === 0) return 0;
    return this.db.run("UPDATE today.reminders SET state = 'cancelled', settled_at = $3, settled_reason = $4 WHERE account_id = $1 AND id = ANY($2::uuid[]) AND state = 'scheduled'", [orbitId, ids, at, why]);
  }

  async tell(orbitId: string, ids: readonly string[], at: string): Promise<number> {
    if (ids.length === 0) return 0;
    return this.db.run("UPDATE today.reminders SET state = 'told', settled_at = $3 WHERE account_id = $1 AND id = ANY($2::uuid[]) AND state = 'scheduled'", [orbitId, ids, at]);
  }

  // What these are about is being asked for.
  async asked(orbitId: string, ids: readonly string[], at: string): Promise<void> {
    if (ids.length === 0) return;
    await this.db.run("UPDATE today.reminders SET asked_at = $3 WHERE account_id = $1 AND id = ANY($2::uuid[]) AND state = 'scheduled'", [orbitId, ids, at]);
  }

  // ---- what the person sees of them ----------------------------------------------------------------------------------------

  // Told and not read, the last first.
  async unread(orbitId: string, limit: number): Promise<KeptReminder[]> {
    return (await this.db.query("SELECT * FROM today.reminders WHERE account_id = $1 AND state = 'told' AND read_at IS NULL ORDER BY settled_at DESC, id LIMIT $2", [orbitId, limit])).map(reminderOf);
  }

  async read(orbitId: string, ids: readonly string[], at: string): Promise<number> {
    return this.db.run("UPDATE today.reminders SET read_at = $3 WHERE account_id = $1 AND id = ANY($2::uuid[]) AND state = 'told' AND read_at IS NULL", [orbitId, ids, at]);
  }

  // The person looked at the thing itself: what was told of it is read.
  async readOf(orbitId: string, subject: string, at: string): Promise<number> {
    return this.db.run("UPDATE today.reminders SET read_at = $3 WHERE account_id = $1 AND subject = $2 AND state = 'told' AND read_at IS NULL", [orbitId, subject, at]);
  }

  // ---- whose are looked after ----------------------------------------------------------------------------------------------

  // The accounts that may have something to be reminded of, each with how often anything of its office has changed, and
  // whether one of its reminders is up: its time comes by `soon` -- and, past an hour after it, nothing was asked about it
  // since `asked`, so one whose source stays away is not looked at every minute. Whoever added a Teams account is told of
  // what is written to them, whether or not they said how their day runs -- unless they turned reminders off.
  async accounts(o: { soon: string; overAnHour: string; asked: string }): Promise<{ orbitId: string; version: number; up: boolean }[]> {
    const rows = await this.db.query(
      `SELECT a.id, coalesce(v.version, 0) AS version,
              EXISTS (SELECT 1 FROM today.reminders r WHERE r.account_id = a.id AND r.state = 'scheduled' AND r.due_at <= $1 AND (r.due_at > $2 OR r.asked_at IS NULL OR r.asked_at <= $3)) AS up
         FROM app.accounts a LEFT JOIN workforce.office_versions v ON v.account_id = a.id
        WHERE a.status = 'active' AND (EXISTS (SELECT 1 FROM today.preferences p WHERE p.account_id = a.id AND p.remind_from IS NOT NULL) OR EXISTS (SELECT 1 FROM today.reminders r WHERE r.account_id = a.id AND r.state = 'scheduled')
               OR (NOT EXISTS (SELECT 1 FROM today.preferences p WHERE p.account_id = a.id) AND EXISTS (SELECT 1 FROM today.connections c WHERE c.account_id = a.id AND c.provider = 'microsoft_teams' AND c.state <> 'ended')))
        ORDER BY a.id`,
      [o.soon, o.overAnHour, o.asked],
    );
    return rows.map((r) => ({ orbitId: String(r.id), version: Number(r.version), up: r.up === true }));
  }
}
