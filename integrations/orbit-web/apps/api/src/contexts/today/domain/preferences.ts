// HOW THE ACCOUNT'S DAY RUNS (pure): what Orbit suggests before a person has said anything, and when the next briefing is
// due under what they said.
import type { TodayPreferences } from "@orbit-web/contracts";
import { latestPeriod, nextPeriod, type Period } from "./day.js";

// The suggestion: a briefing at 08:00 on weekdays, sources read every half hour, nothing said between 19:00 and 07:30.
// Not in effect until a person saves it.
export const suggestedPreferences = (timezone: string): TodayPreferences => ({
  timezone,
  workDays: [1, 2, 3, 4, 5],
  daysOff: [],
  discoveryOn: true,
  syncMinutes: 30,
  briefingOn: true,
  briefingAt: "08:00",
  remindersOn: true,
  quietHours: { from: "19:00", until: "07:30" },
  reviewWaitHours: 4,
  staleDays: 5,
  dueSoonHours: 24,
});

// The next briefing under these preferences, from an instant on. `made`: the newest period one was made for. Null: none is
// due.
export const nextBriefing = (p: TodayPreferences, after: number, made: string | null = null): Period | null => (p.briefingOn ? nextPeriod(p, after, made) : null);

// The briefing owed at `now` by a schedule that counts from `from`, and the one after it. After a while away only the
// newest is owed.
export function owedBriefing(p: TodayPreferences, from: number, now: number, made: string | null = null): { owed: Period | null; next: Period | null } {
  if (!p.briefingOn) return { owed: null, next: null };
  const owed = latestPeriod(p, from, now, made);
  return { owed, next: nextPeriod(p, now, owed?.period ?? made) };
}
