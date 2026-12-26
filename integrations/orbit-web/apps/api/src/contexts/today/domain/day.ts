// A PERSON'S DAY, as time (pure: no clock is read here, every instant is given). Their working days, their days off and
// the hour their briefing is made are local -- in their own IANA time zone, whose rules move with daylight saving -- so
// every instant is worked out from a local date and a local time by the one place that knows how (Work's schedule.ts:
// a local time a change skips is the first instant after the gap, one it repeats is its first).
//
// A briefing's PERIOD is the local date it is for: one briefing per account and period, whoever asks and however often.
import type { TodayPreferences } from "@orbit-web/contracts";
import { instantOf } from "../../work/domain/schedule.js";

const DAY = 86_400_000;
const pad = (n: number, w = 2): string => String(n).padStart(w, "0");

// What of the preferences says when a day begins.
export type WorkDays = Pick<TodayPreferences, "timezone" | "workDays" | "daysOff" | "briefingAt">;

export interface Period {
  // The local date (YYYY-MM-DD), and the instant its briefing is due.
  period: string;
  at: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (f === undefined) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    formatters.set(zone, f);
  }
  return f;
}

// The local date and time of day of an instant.
export function localOf(zone: string, at: number): { day: string; time: string } {
  const p = Object.fromEntries(formatter(zone).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return { day: `${pad(Number(p.year), 4)}-${p.month}-${p.day}`, time: `${pad(Number(p.hour) % 24)}:${p.minute}` };
}

// The instant of a local time on a local date.
export function instantAt(zone: string, day: string, time: string): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return instantOf(zone, { y, m, d, h: Number(time.slice(0, 2)), mi: Number(time.slice(3, 5)) });
}

const utcOf = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);
export const addDays = (day: string, n: number): string => new Date(utcOf(day) + n * DAY).toISOString().slice(0, 10);

// Which day of the week a date is, 1 (Monday) to 7 (Sunday).
export const weekdayOf = (day: string): number => ((new Date(utcOf(day)).getUTCDay() + 6) % 7) + 1;

export const isWorkDay = (p: WorkDays, day: string): boolean => p.workDays.includes(weekdayOf(day)) && !p.daysOff.includes(day);

const periodOn = (p: WorkDays, day: string): Period => ({ period: day, at: instantAt(p.timezone, day, p.briefingAt) });

// The next working day's briefing strictly after an instant. `made` is the newest period a briefing was made for: moving
// the hour or the zone never makes a second one for the same local date, so what comes next is a later one. Null: none in
// the year ahead (every working day is off).
export function nextPeriod(p: WorkDays, after: number, made: string | null = null): Period | null {
  // From the day before: a local time past a skipped midnight can fall on the next local date.
  let day = addDays(localOf(p.timezone, after).day, -1);
  for (let i = 0; i < 370; i += 1, day = addDays(day, 1)) {
    if (!isWorkDay(p, day) || (made !== null && day <= made)) continue;
    const at = periodOn(p, day);
    if (at.at > after) return at;
  }
  return null;
}

// The newest briefing due in (after, until] that was not made: what somebody away finds owed. Only the newest -- an older
// one would be a picture of a day that is over.
export function latestPeriod(p: WorkDays, after: number, until: number, made: string | null = null): Period | null {
  let day = addDays(localOf(p.timezone, until).day, 1);
  for (let i = 0; i < 370; i += 1, day = addDays(day, -1)) {
    if (!isWorkDay(p, day)) continue;
    const at = periodOn(p, day);
    if (at.at > until) continue;
    return at.at > after && (made === null || day > made) ? at : null;
  }
  return null;
}
