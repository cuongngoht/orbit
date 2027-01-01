// WHEN A TIME IT WAITS FOR COMES (pure: every instant is given, none is read). A rule names times in its own time zone --
// its employee's, unless it names another -- and its employee's working time says which of them can be kept:
//
//   a time of day                       comes at that time on a day its employee works; before its hours, when they begin;
//                                       after them, not that day
//   one day, of a month, of a quarter   comes even so: when its employee works next
//   every few minutes, every hour       within its employee's hours only
//   the edges of a working day          are its employee's, in its employee's time zone, whatever zone the rule names
//
// A time has a NAME (`key`) that says which time it is and not when it was worked out, so what is begun for it is begun
// once, whoever asks. A local time that the change of the clocks skips comes right after the gap; one it repeats, once.
import type { TimeRule } from "@orbit-web/contracts";
import { addDays, dateIn, instantOf, iso, wallAt, weekday, type Day } from "../../work/domain/schedule.js";
import { AHEAD_DAYS, spansOn, worksFrom, worksOn, type Span, type WorkingTime } from "./working-time.js";

export interface Due {
  at: number;
  key: string;
}

const MINUTE = 60_000;
// The employee's own days and hours are in the employee's own time zone.
const OWN: readonly TimeRule["kind"][] = ["working_days", "day_begins", "day_ends"];
// In which zone the times of a rule are named. (`zone`: the one it names; `own`: its employee's.)
export const zoneOf = (rule: TimeRule, zone: string | null, own: string): string => (zone === null || OWN.includes(rule.kind) ? own : zone);

const next = (d: Day, n = 1): Day => addDays(d.y, d.m, d.d, n);
const named = (d: Day): string => iso(d.y, d.m, d.d);
const at = (zone: string, d: Day, time: string): number => instantOf(zone, { ...d, h: Number(time.slice(0, 2)), mi: Number(time.slice(3, 5)) });
const first = (spans: readonly Span[], nominal: number): number | null => {
  const open = spans.find(([, until]) => until > nominal);
  return open === undefined ? null : Math.max(nominal, open[0]);
};

// The first moment from a time on that its employee works in, of the day that has it (null: it works no more that day). What
// comes in a shift that began the evening before comes in it.
function thatDay(t: WorkingTime, nominal: number): number | null {
  const day = dateIn(t.timezone, nominal);
  return spansOn(t, next(day, -1)).some(([from, until]) => from <= nominal && nominal < until) ? nominal : first(spansOn(t, day), nominal);
}

// What a rule asks for on one local day of its zone (null: nothing), and when that comes.
function ofDay(rule: TimeRule, zone: string, t: WorkingTime, d: Day): Due | null {
  const due = (when: number | null, key: string): Due | null => (when === null ? null : { at: when, key });
  const timed = (time: string, still: boolean): Due | null => {
    const nominal = at(zone, d, time);
    return due(thatDay(t, nominal) ?? (still ? worksFrom(t, nominal) : null), `${named(d)}T${time}`);
  };
  if (rule.kind === "day_begins" || rule.kind === "day_ends") {
    const spans = spansOn(t, d);
    const [opens, closes] = [spans[0]?.[0], spans.at(-1)?.[1]];
    if (opens === undefined || closes === undefined) return null;
    if (rule.kind === "day_begins") return due(first(spans, opens + rule.after * MINUTE), `${named(d)}/begins+${rule.after}`);
    return due(first(spans, Math.max(opens, closes - Math.max(rule.before, 1) * MINUTE)), `${named(d)}/ends-${rule.before}`);
  }
  if (rule.kind === "daily") return timed(rule.at, false);
  if (rule.kind === "working_days") return worksOn(t, d) ? timed(rule.at, false) : null;
  if (rule.kind === "weekdays") return rule.days.includes(weekday(d.y, d.m, d.d)) ? timed(rule.at, false) : null;
  if (rule.kind === "monthly") return d.d === rule.day ? timed(rule.at, true) : null;
  if (rule.kind === "quarterly") return d.d === rule.day && (d.m - 1) % 3 === 0 ? timed(rule.at, true) : null;
  return null;
}

// Every few minutes, counted from each local midnight.
function everyFrom(zone: string, minutes: number): (from: number) => number {
  let [begins, ends] = [0, 0];
  return (from) => {
    if (from < begins || from >= ends) {
      const d = dateIn(zone, from);
      [begins, ends] = [at(zone, d, "00:00"), at(zone, next(d), "00:00")];
    }
    return Math.min(begins + Math.ceil((from - begins) / (minutes * MINUTE)) * minutes * MINUTE, ends);
  };
}
// At one minute of every hour.
const hourlyFrom = (zone: string, minute: number) => (from: number): number => {
  const up = Math.ceil(from / MINUTE) * MINUTE;
  return up + ((minute - new Date(wallAt(zone, up)).getUTCMinutes() + 60) % 60) * MINUTE;
};
function* inHours(t: WorkingTime, after: number, step: (from: number) => number): Generator<Due> {
  let day = next(dateIn(t.timezone, after), -1);
  for (let i = 0; i < AHEAD_DAYS; i += 1, day = next(day)) {
    for (const [from, until] of spansOn(t, day)) {
      for (let when = step(Math.max(from, after + 1)); when < until; when = step(when + 1)) yield { at: when, key: `${new Date(when).toISOString().slice(0, 16)}Z` };
    }
  }
}

// The times of a rule after an instant, in order, for as long as somebody asks (at most as far ahead as anything is looked
// for: a year and its days off).
export function* duesAfter(rule: TimeRule, zone: string | null, t: WorkingTime, after: number): Generator<Due> {
  const own = zoneOf(rule, zone, t.timezone);
  if (rule.kind === "every") return yield* inHours(t, after, everyFrom(own, rule.minutes));
  if (rule.kind === "hourly") return yield* inHours(t, after, hourlyFrom(own, rule.minute));
  if (rule.kind === "once") {
    const [y, m, d] = rule.on.split("-").map(Number) as [number, number, number];
    const when = worksFrom(t, at(own, { y, m, d }, rule.at));
    return when !== null && when > after ? yield { at: when, key: `${rule.on}T${rule.at}` } : undefined;
  }
  // (A day of a month may have been put off, by all the days off there may be: what was named before may still come.)
  let day = next(dateIn(own, after), rule.kind === "monthly" || rule.kind === "quarterly" ? -70 : -1);
  for (let i = 0; i < AHEAD_DAYS; i += 1, day = next(day)) {
    const due = ofDay(rule, own, t, day);
    if (due !== null && due.at > after) yield due;
  }
}

// The first few of them.
export function nextDues(rule: TimeRule, zone: string | null, t: WorkingTime, after: number, count: number): Due[] {
  const out: Due[] = [];
  for (const due of duesAfter(rule, zone, t, after)) {
    if (out.length === count) break;
    out.push(due);
  }
  return out;
}
