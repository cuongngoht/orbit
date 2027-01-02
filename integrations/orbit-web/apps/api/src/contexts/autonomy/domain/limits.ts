// WHETHER ONE MORE PIECE OF AN EMPLOYEE'S OWN WORK MAY BEGIN NOW (pure): what its profile and its responsibility let it begin,
// and what its department and its company let everybody begin together, against what was begun. Nothing counts beside the work
// itself (infrastructure/autonomy.reader.ts, own-use.reader.ts). Where a limit says no, it says until when -- or that it ends
// when something else does: an attempt, a result somebody settles.
//
// A DAY'S MINUTES are spoken for before they are worked: what goes on was given a time when it started, and may take all of it;
// what was begun and has no place yet will be given one. Fewer than are worth starting with are none left -- and what somebody
// was given and did not take is free again when they are done.
import { RESOURCE_BOUNDS, type AutonomyLimits, type OwnWorkCeiling, type ResponsibilityLimits } from "@orbit-web/contracts";
import { leastMinutes } from "../../execution/domain/own-work.js";
import { reasonOf, type Reason, type ReasonCode } from "./reasons.js";

const HOUR = 3_600_000;

// A piece of its own work is going on while its root is in one of these: not while it waits for a person, for its team or
// for what blocks it, which takes nobody's time.
export const AT_WORK = ["QUEUED", "ASSIGNED", "RUNNING", "REVIEWING", "ANSWERING", "RECOVERING", "CANCELLING"] as const;

// Of a day's minutes: what was worked, what goes on may still take, and what waits for a place will.
export interface OwnMinutes {
  worked: number;
  running: number;
  waiting: number;
}
export const NO_MINUTES: OwnMinutes = { worked: 0, running: 0, waiting: 0 };

// What somebody began by themselves -- or everybody of a department, or of the company, together.
export interface OwnWorkUsed {
  startedToday: number;
  atWork: number;
  minutes: OwnMinutes;
}
export interface EmployeeUse extends OwnWorkUsed {
  // When each piece it began in the last hour began, earliest first.
  begunLastHour: readonly string[];
}
export interface ResponsibilityUse {
  startedToday: number;
  resultsWaiting: number;
}
export interface Held {
  reason: Reason;
  // (null: nobody can say when.)
  until: number | null;
}

// What everything of an employee waits for alike: whoever asks for one of its findings asks for all that wait for these.
export const OF_ITS_EMPLOYEE: readonly ReasonCode[] = ["limit_day", "limit_minutes", "limit_hour", "busy", "limit_department", "limit_company", "connection_limited", "other_work_first"];

export const minutesLeft = (most: number, { worked, running, waiting }: OwnMinutes): number => Math.max(0, Math.floor(most - worked - running - waiting));
// Whether they are too few to start anything with. (A whole day never is.)
const isSpent = (most: number, m: OwnMinutes, least: number = RESOURCE_BOUNDS.timeoutMinutes.min): boolean => minutesLeft(most, m) < Math.min(least, most);
const ofTheRest = (m: OwnMinutes): string => (m.running + m.waiting >= 1 ? ": what goes on may take the rest" : "");

// `dayEnds`: when the employee's own day is over.
export function employeeHeld(l: AutonomyLimits, u: EmployeeUse, dayEnds: number, now: number): Held | null {
  if (u.startedToday >= l.dailyRuns) return { reason: reasonOf("limit_day", `It began ${u.startedToday} pieces of work by itself today, its limit.`), until: dayEnds };
  if (isSpent(l.dailyMinutes, u.minutes)) return { reason: reasonOf("limit_minutes", `It worked ${Math.round(u.minutes.worked)} minutes by itself today, and may ${l.dailyMinutes}${ofTheRest(u.minutes)}.`), until: dayEnds };
  const hour = u.begunLastHour.filter((at) => now - Date.parse(at) < HOUR);
  if (hour.length >= l.hourlyRuns) return { reason: reasonOf("limit_hour", `It began ${hour.length} pieces of work by itself in the last hour, its limit.`), until: Date.parse(hour[hour.length - l.hourlyRuns] as string) + HOUR };
  if (u.atWork >= l.concurrentRuns) return { reason: reasonOf("busy", u.atWork === 1 ? "It is at work on something it began already." : `It is at work on ${u.atWork} things it began already.`), until: null };
  return null;
}

// What holds everybody of a department, or of the company, together (`who`, as a sentence begins with them). `dayEnds`: when the
// company's own day is over.
export function togetherHeld(code: "limit_department" | "limit_company", who: string, l: OwnWorkCeiling, u: OwnWorkUsed, dayEnds: number): Held | null {
  if (l.dailyRuns !== null && u.startedToday >= l.dailyRuns) return { reason: reasonOf(code, `${who} began ${u.startedToday} pieces of work by themselves today, all they may together.`), until: dayEnds };
  if (l.dailyMinutes !== null && isSpent(l.dailyMinutes, u.minutes)) return { reason: reasonOf(code, `${who} worked ${Math.round(u.minutes.worked)} minutes by themselves today, and may ${l.dailyMinutes} together${ofTheRest(u.minutes)}.`), until: dayEnds };
  if (l.concurrentRuns !== null && u.atWork >= l.concurrentRuns) return { reason: reasonOf(code, `${who} are at work on ${u.atWork} ${u.atWork === 1 ? "thing" : "things"} they began by themselves, all they may be together.`), until: null };
  return null;
}

// The minutes of a day that an attempt is taken from: its employee's own, and those its department or its company has together
// (`who`: as a sentence says that they have them).
export interface OfADay {
  who: string;
  most: number;
  minutes: OwnMinutes;
}

// What is left today for one more attempt at something that was begun already, and why that is too little to start one with
// (null: it is enough).
export function leftForAnother(of: readonly OfADay[], perAttempt: number): { left: number; words: string | null } {
  const spent = of.find((d) => isSpent(d.most, d.minutes, leastMinutes(perAttempt)));
  const left = Math.min(...of.map((d) => minutesLeft(d.most, d.minutes)));
  return { left, words: spent === undefined ? null : `${spent.who} ${minutesLeft(spent.most, spent.minutes)} left of the ${spent.most} minutes of today for work nobody gave, and this is given ${perAttempt} at a time.` };
}

// `day`: what its employee may work by itself in a day, and did.
export function responsibilityHeld(l: ResponsibilityLimits, u: ResponsibilityUse, day: { most: number; minutes: OwnMinutes }, dayEnds: number): Held | null {
  if (u.resultsWaiting >= l.openResults) return { reason: reasonOf("results_waiting", `${u.resultsWaiting} of its results wait for you: it begins nothing new until one is settled.`), until: null };
  if (u.startedToday >= l.startsPerDay) return { reason: reasonOf("limit_responsibility", `It began ${u.startedToday} pieces of work today, its limit.`), until: dayEnds };
  if (isSpent(day.most, day.minutes, leastMinutes(l.minutesPerAttempt))) return { reason: reasonOf("limit_minutes", `It is given ${l.minutesPerAttempt} minutes at a time, and its employee has ${minutesLeft(day.most, day.minutes)} left of its ${day.most} today.`), until: dayEnds };
  return null;
}
