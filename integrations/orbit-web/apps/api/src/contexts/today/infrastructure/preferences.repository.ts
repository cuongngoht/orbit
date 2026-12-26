// HOW THE ACCOUNT'S DAY RUNS, as it is kept (today.preferences): one row per account, made by a person's first save. Every
// method takes the account first.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayPreferences } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { suggestedPreferences } from "../domain/preferences.js";

export interface KeptPreferences {
  preferences: TodayPreferences;
  // When the next briefing is due (null: none is), and the moment the schedule counts from.
  nextBriefingAt: string | null;
  scheduleFrom: string;
  updatedAt: string;
  version: number;
}

// What a save writes beside the preferences themselves.
export interface PreferenceSchedule {
  nextBriefingAt: string | null;
  scheduleFrom: string;
}

const kept = (r: Row): KeptPreferences => ({
  preferences: {
    timezone: String(r.timezone),
    workDays: (r.work_days as number[]).map(Number),
    daysOff: r.days_off as string[],
    discoveryOn: r.discovery_on === true,
    syncMinutes: Number(r.sync_minutes),
    briefingOn: r.briefing_on === true,
    briefingAt: String(r.briefing_at),
    remindersOn: r.reminders_on === true,
    quietHours: r.quiet_from === null ? null : { from: String(r.quiet_from), until: String(r.quiet_until) },
    reviewWaitHours: Number(r.review_wait_hours),
    staleDays: Number(r.stale_days),
    dueSoonHours: Number(r.due_soon_hours),
  },
  nextBriefingAt: r.next_briefing_at === null ? null : String(r.next_briefing_at),
  scheduleFrom: String(r.schedule_from),
  updatedAt: String(r.updated_at),
  version: Number(r.version),
});

// The columns a person's save sets, in the order `values` gives them.
const SET = ["timezone", "work_days", "days_off", "discovery_on", "sync_minutes", "briefing_on", "briefing_at", "reminders_on", "quiet_from", "quiet_until", "review_wait_hours", "stale_days", "due_soon_hours", "next_briefing_at", "schedule_from", "updated_at", "updated_by"] as const;
const values = (p: TodayPreferences, s: PreferenceSchedule, by: string, at: string) => [p.timezone, p.workDays, p.daysOff, p.discoveryOn, p.syncMinutes, p.briefingOn, p.briefingAt, p.remindersOn, p.quietHours?.from ?? null, p.quietHours?.until ?? null, p.reviewWaitHours, p.staleDays, p.dueSoonHours, s.nextBriefingAt, s.scheduleFrom, at, by];

@Injectable()
export class TodayPreferencesRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // `lock`: held to the end of the caller's transaction (what a briefing's own job writes there waits for it).
  async get(orbitId: string, lock = false): Promise<KeptPreferences | null> {
    const r = await this.db.one(`SELECT p.*, p.days_off::text[] AS days_off FROM today.preferences p WHERE p.account_id = $1${lock ? " FOR NO KEY UPDATE" : ""}`, [orbitId]);
    return r === null ? null : kept(r);
  }

  // How the account's day runs now: as a person saved it or, until they have, as Orbit suggests in the account's own zone.
  async inEffect(orbitId: string): Promise<TodayPreferences> {
    return (await this.get(orbitId))?.preferences ?? suggestedPreferences(await this.accountTimezone(orbitId));
  }

  // The first save. False: somebody saved first.
  async insert(orbitId: string, p: TodayPreferences, s: PreferenceSchedule, by: string, at: string): Promise<boolean> {
    const n = await this.db.run(
      `INSERT INTO today.preferences (account_id, ${SET.join(", ")}, created_at, version)
       VALUES ($1, ${SET.map((_, i) => `$${i + 2}`).join(", ")}, $${SET.length + 2}, 1) ON CONFLICT (account_id) DO NOTHING`,
      [orbitId, ...values(p, s, by, at), at],
    );
    return n > 0;
  }

  // A later one, made against the version a person read. False: it is another by now.
  async update(orbitId: string, expected: number, p: TodayPreferences, s: PreferenceSchedule, by: string, at: string): Promise<boolean> {
    const n = await this.db.run(
      `UPDATE today.preferences SET ${SET.map((c, i) => `${c} = $${i + 3}`).join(", ")}, version = version + 1 WHERE account_id = $1 AND version = $2`,
      [orbitId, expected, ...values(p, s, by, at)],
    );
    return n > 0;
  }

  // The newest local date a briefing was made for.
  async lastPeriod(orbitId: string): Promise<string | null> {
    const r = await this.db.one("SELECT max(period) AS period FROM today.briefings WHERE account_id = $1", [orbitId]);
    return r === null || r.period === null ? null : String(r.period);
  }

  // The account's own time zone: what is suggested before anybody says another.
  async accountTimezone(orbitId: string): Promise<string> {
    return String((await this.db.one("SELECT timezone FROM app.accounts WHERE id = $1", [orbitId]))?.timezone ?? "UTC");
  }
}
