// WHAT A PERSON PLANS WITH A THING ON THEIR LIST (pure): pinned, a time set aside for it, put off, waiting for somebody. It
// is kept for one round of the thing -- what ended and came back is planned anew -- and a time in it counts until it is
// over. Every local time a person named becomes a moment here, in their own time zone.
import { NO_TODAY_PLAN, TODAY_PLAN_LIMITS, type ChangeTodayPlan, type TodayAgendaEntry, type TodayPlan, type TodaySlot, type TodaySnooze } from "@orbit-web/contracts";
import { unprocessable } from "../../shared/domain.js";
import { addDays, instantAt, isWorkDay, localOf, type WorkDays } from "./day.js";
import type { Entry } from "./entry.js";

const MINUTE = 60_000;
const DAY = 86_400_000;
const iso = (at: number): string => new Date(at).toISOString();

// As it is kept, with the times that are over: whether one had come is known by it.
export interface KeptPlan {
  // The round it is for.
  round: number;
  // Its place among the pinned, lowest first (null: it is not).
  position: number | null;
  slot: TodaySlot | null;
  snoozedUntil: string | null;
  waitingOn: TodayPlan["waitingOn"];
  version: number;
}

const ahead = (at: string | null, now: number): boolean => at !== null && Date.parse(at) > now;

// What of it holds at a moment.
export function planAt(k: KeptPlan, now: number): TodayPlan {
  return {
    pinned: k.position !== null,
    slot: ahead(k.slot?.end ?? null, now) ? k.slot : null,
    snoozedUntil: ahead(k.snoozedUntil, now) ? k.snoozedUntil : null,
    waitingOn: k.waitingOn,
    version: k.version,
  };
}

// Every thing with what is planned for it this time. `kept`: by the things' keys.
export function planned(entries: readonly Entry[], kept: ReadonlyMap<string, KeptPlan>, now: number): Entry[] {
  return entries.map((e) => {
    const k = kept.get(e.view.key);
    if (k === undefined) return e;
    if (k.round !== e.round) return { ...e, view: { ...e.view, plan: { ...NO_TODAY_PLAN, version: k.version } } };
    return { ...e, planned: k, view: { ...e.view, plan: planAt(k, now) } };
  });
}

// Whether the person put it off: until a time that has not come, or until somebody does something -- unless they chose
// when to look at it again, and that has come.
export const isPutOff = (e: Entry): boolean => e.view.plan.snoozedUntil !== null || (e.view.plan.waitingOn !== null && (e.planned?.snoozedUntil ?? null) === null);

// The same of a plan as it is kept, for whoever has no list: until when (null: until somebody does something), or that it is
// not put off this time of it.
export function putOffUntil(k: KeptPlan | undefined, round: number, now: number): { until: string | null; waits: boolean } | null {
  if (k === undefined || k.round !== round) return null;
  if (ahead(k.snoozedUntil, now)) return { until: k.snoozedUntil, waits: false };
  return k.waitingOn !== null && k.snoozedUntil === null ? { until: null, waits: true } : null;
}

// ---- a change of it ----------------------------------------------------------------------------------------------------

// The first working day after today, at the hour their day begins.
function nextWorkDay(p: WorkDays, now: number): number {
  let day = addDays(localOf(p.timezone, now).day, 1);
  for (let i = 0; i < TODAY_PLAN_LIMITS.aheadDays; i += 1, day = addDays(day, 1)) if (isWorkDay(p, day)) return instantAt(p.timezone, day, p.briefingAt);
  throw unprocessable("no_work_day", "There is no working day in the year ahead: choose a day and a time, or change your working days in Settings.");
}

function untilOf(s: TodaySnooze, p: WorkDays, now: number): number {
  if ("minutes" in s) return now + s.minutes * MINUTE;
  return "next" in s ? nextWorkDay(p, now) : instantAt(p.timezone, s.day, s.time);
}

// A time a person chose for something that is to come.
export function timely(at: number, now: number): number {
  if (at <= now) throw unprocessable("time_is_over", "That time is over already: choose one that is still to come.");
  if (at > now + TODAY_PLAN_LIMITS.aheadDays * DAY) throw unprocessable("time_too_far", `That is more than ${TODAY_PLAN_LIMITS.aheadDays} days ahead: choose a nearer time.`);
  return at;
}

function slotOf(s: { day: string; from: string; until: string }, p: WorkDays, now: number): TodaySlot {
  const [start, end] = [instantAt(p.timezone, s.day, s.from), timely(instantAt(p.timezone, s.day, s.until), now)];
  // An hour the clock skips that day is no time at all.
  if (end <= start) throw unprocessable("no_such_time", "The clock is moved forward over that time on that day: choose another.");
  return { start: iso(start), end: iso(end) };
}

const NOTHING: Omit<KeptPlan, "round" | "version"> = { position: null, slot: null, snoozedUntil: null, waitingOn: null };

// What a person's request makes of it. `last`: the place of the last pinned, which a thing pinned now comes after.
export function changedPlan(kept: KeptPlan | undefined, round: number, c: ChangeTodayPlan, p: WorkDays, now: number, last: number): KeptPlan {
  const before = kept !== undefined && kept.round === round ? kept : { ...NOTHING, round, version: kept?.version ?? 0 };
  return {
    round,
    position: c.pinned === undefined ? before.position : c.pinned ? (before.position ?? last + 1) : null,
    slot: c.slot === undefined ? before.slot : c.slot === null ? null : slotOf(c.slot, p, now),
    snoozedUntil: c.snooze === undefined ? before.snoozedUntil : c.snooze === null ? null : iso(timely(untilOf(c.snooze, p, now), now)),
    waitingOn: c.waitingOn === undefined ? before.waitingOn : c.waitingOn === null ? null : waits(before.waitingOn, c.waitingOn, now),
    version: before.version + 1,
  };
}

// Waiting for the same one goes on; for another it begins.
const waits = (before: TodayPlan["waitingOn"], who: string, now: number): TodayPlan["waitingOn"] => (before?.who === who ? before : { who, since: iso(now) });

// ---- the times set aside -------------------------------------------------------------------------------------------------

const overlap = (a: TodaySlot, b: TodaySlot): boolean => a.start < b.end && b.start < a.end;

// The times set aside that are not over, the next first, each with the others it runs into.
export function agendaOf(entries: readonly Entry[]): TodayAgendaEntry[] {
  const slots = entries.flatMap(({ view: { key, origin, label, title, plan, done } }) => (plan.slot === null || done !== null ? [] : [{ key, origin, label, title, ...plan.slot }]));
  return slots
    .map((s) => ({ ...s, overlaps: slots.filter((o) => o.key !== s.key && overlap(o, s)).map((o) => o.key) }))
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.key.localeCompare(b.key));
}
