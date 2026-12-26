// WHEN ORBIT MAY REMIND A PERSON OF SOMETHING BY ITSELF (pure): on their working days, outside the hours they want quiet.
// What comes at another time waits for the first moment after it that is neither.
import type { TodayPreferences } from "@orbit-web/contracts";
import { addDays, instantAt, isWorkDay, localOf, type WorkDays } from "./day.js";

export type SpeakingDays = WorkDays & Pick<TodayPreferences, "quietHours">;

const MIDNIGHT = "00:00";
// How far ahead it is looked for: a year with no working day in it has no such moment.
const DAYS = 370;

// The local times of a day in which nothing is quiet, as moments (from, until).
function openHours(p: SpeakingDays, day: string): [number, number][] {
  const at = (time: string): number => instantAt(p.timezone, day, time);
  const ends = instantAt(p.timezone, addDays(day, 1), MIDNIGHT);
  const quiet = p.quietHours;
  if (quiet === null) return [[at(MIDNIGHT), ends]];
  // Over midnight: the day is open between the two. Within the day: before and after them.
  if (quiet.from > quiet.until) return [[at(quiet.until), at(quiet.from)]];
  return [
    [at(MIDNIGHT), at(quiet.from)],
    [at(quiet.until), ends],
  ];
}

// The first moment from `at` on at which it may (null: there is none in the year ahead).
export function speaksFrom(p: SpeakingDays, at: number): number | null {
  let { day } = localOf(p.timezone, at);
  for (let i = 0; i < DAYS; i += 1, day = addDays(day, 1)) {
    const open = isWorkDay(p, day) ? openHours(p, day).find(([, until]) => at < until) : undefined;
    if (open !== undefined) return Math.max(at, open[0]);
  }
  return null;
}
