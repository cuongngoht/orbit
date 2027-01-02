// WHEN AN EMPLOYEE WORKS BY ITSELF (pure: every instant is given, none is read). Its working days, less its days off; on
// those, its hours; and never in its quiet hours. Everything is of its own time zone, over a change of the clocks too: an
// hour that is skipped is not waited for, and one that comes twice is one span of time.
import { daysInWords, type AutonomySettings, type LocalHours } from "@orbit-web/contracts";
import { addDays, dateIn, instantOf, iso, wallAt, weekday, type Day } from "../../work/domain/schedule.js";

export type WorkingTime = Pick<AutonomySettings, "timezone" | "workingDays" | "workingHours" | "quietHours" | "daysOff">;
// [from, until): milliseconds.
export type Span = readonly [from: number, until: number];

// How far ahead anything is looked for: a year, and its days off.
export const AHEAD_DAYS = 430;

const next = (d: Day, n = 1): Day => addDays(d.y, d.m, d.d, n);
const at = (zone: string, d: Day, time: string): number => instantOf(zone, { ...d, h: Number(time.slice(0, 2)), mi: Number(time.slice(3, 5)) });
// These hours of a local day (null: all of it).
export const spanOf = (zone: string, d: Day, h: LocalHours | null): Span => (h === null ? [at(zone, d, "00:00"), at(zone, next(d), "00:00")] : [at(zone, d, h.from), at(zone, h.until > h.from ? d : next(d), h.until)]);
const without = ([from, until]: Span, [off, on]: Span): Span[] => [[from, Math.min(until, off)] as const, [Math.max(from, on), until] as const].filter(([a, b]) => a < b);

export const worksOn = (t: WorkingTime, d: Day): boolean => t.workingDays.includes(weekday(d.y, d.m, d.d)) && !t.daysOff.includes(iso(d.y, d.m, d.d));

// The times it works in that began on a local day, earliest first (none: it is no working day, or all of it is quiet).
export function spansOn(t: WorkingTime, d: Day): Span[] {
  if (!worksOn(t, d)) return [];
  const quiet = t.quietHours;
  const cuts = quiet === null ? [] : [-1, 0, 1].map((n) => spanOf(t.timezone, next(d, n), quiet));
  return cuts.reduce<Span[]>((spans, cut) => spans.flatMap((s) => without(s, cut)), [spanOf(t.timezone, d, t.workingHours)]).filter(([from, until]) => from < until);
}

// Whether it works through all of a span of time.
export function worksAllOf(t: WorkingTime, span: Span): boolean {
  let left: Span[] = [span];
  for (let d = next(dateIn(t.timezone, span[0]), -1); left.length > 0 && at(t.timezone, d, "00:00") < span[1]; d = next(d)) left = spansOn(t, d).reduce((rest, works) => rest.flatMap((s) => without(s, works)), left);
  return left.length === 0;
}

// When it works from `now` on: now, when it works now; else when it does next (null: not within a year).
export function worksFrom(t: WorkingTime, now: number): number | null {
  let day = next(dateIn(t.timezone, now), -1);
  for (let i = 0; i < AHEAD_DAYS; i += 1, day = next(day)) {
    const open = spansOn(t, day).find(([, until]) => until > now);
    if (open !== undefined) return Math.max(now, open[0]);
  }
  return null;
}

// Until when it works, working at `now` (null: it does not work then).
export function worksUntil(t: WorkingTime, now: number): number | null {
  const today = dateIn(t.timezone, now);
  return [next(today, -1), today].flatMap((d) => spansOn(t, d)).find(([from, until]) => from <= now && now < until)?.[1] ?? null;
}

// The same local time of day, `n` of its working days later: what it was given on a Friday is two working days old on
// Tuesday. (Where that day has no such time, the first moment after.)
export function workingDaysLater(t: WorkingTime, from: number, n: number): number {
  let day = dateIn(t.timezone, from);
  let left = n;
  for (let i = 0; i < AHEAD_DAYS && left > 0; i += 1) {
    day = next(day);
    if (worksOn(t, day)) left -= 1;
  }
  const wall = new Date(wallAt(t.timezone, from));
  return instantOf(t.timezone, { ...day, h: wall.getUTCHours(), mi: wall.getUTCMinutes() });
}

// How many of its working days went by since then, counted up to `most`. (The same time on another day is never less than
// 22 hours away, whatever the clocks do.)
export function workingDaysSince(t: WorkingTime, from: number, now: number, most: number): number {
  if (now - from < 22 * 3_600_000) return 0;
  let n = 0;
  while (n < most && workingDaysLater(t, from, n + 1) <= now) n += 1;
  return n;
}

// The local day something happened on, as "YYYY-MM-DD".
export function localDay(zone: string, at: number): string {
  const d = dateIn(zone, at);
  return iso(d.y, d.m, d.d);
}

// When the local day `now` is in began.
export const dayBegan = (zone: string, now: number): number => at(zone, dateIn(zone, now), "00:00");
// (A day is never as long as this, and never half of it.)
const INTO_THE_NEXT_MS = 30 * 3_600_000;
// When the day is over that it is then.
export const dayEnds = (zone: string, now: number): number => dayBegan(zone, dayBegan(zone, now) + INTO_THE_NEXT_MS);

// ---- in words ------------------------------------------------------------------------------------------------------

// "Monday to Friday, 08:00 to 18:00 (Asia/Ho_Chi_Minh)".
export const inWords = (t: WorkingTime): string => `${daysInWords(t.workingDays)}, ${t.workingHours === null ? "the whole day" : `${t.workingHours.from} to ${t.workingHours.until}`} (${t.timezone})`;
