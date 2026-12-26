// WHEN SOMETHING IS DUE, IN A PERSON'S OWN CALENDAR (pure). A provider gives a DAY, written as a moment: GitHub writes the
// day of a milestone in UTC; Azure Boards writes the midnight its day began at where it was picked, which is read in the
// person's own time zone. What waits inside Orbit has a real moment. Nothing without a date is given one.
import type { TodayChange, TodayDue, TodayProvider } from "@orbit-web/contracts";
import { localOf } from "./day.js";

export const dayAtProvider = (provider: TodayProvider, dueAt: string, timezone: string): string => localOf(provider === "github" ? "UTC" : timezone, Date.parse(dueAt)).day;

export const dueAtProvider = (provider: TodayProvider, dueAt: string | null, from: string | null, timezone: string): TodayDue | null =>
  dueAt === null ? null : { day: dayAtProvider(provider, dueAt, timezone), at: null, from };

// A date it was due, in what happened to an item, as on the list: the day it is.
export function inDays<E extends TodayChange>(e: E, provider: TodayProvider, timezone: string): E {
  if (e.type !== "due") return e;
  return { ...e, detail: Object.fromEntries(Object.entries(e.detail).map(([k, v]) => [k, typeof v === "string" ? dayAtProvider(provider, v, timezone) : v])) };
}

export const dueInOrbit = (at: string | null, timezone: string): TodayDue | null => (at === null ? null : { day: localOf(timezone, Date.parse(at)).day, at, from: null });
