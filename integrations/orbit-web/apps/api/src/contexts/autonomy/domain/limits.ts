// WHETHER ONE MORE PIECE OF AN EMPLOYEE'S OWN WORK MAY BEGIN NOW (pure): what its profile and its responsibility let it begin,
// against what it began. Nothing counts beside the work itself (infrastructure/autonomy.reader.ts). Where a limit says no,
// it says until when -- or that it ends when something else does: an attempt, a result somebody settles.
import type { AutonomyLimits, ResponsibilityLimits } from "@orbit-web/contracts";
import { reasonOf, type Reason, type ReasonCode } from "./reasons.js";

const HOUR = 3_600_000;

export interface EmployeeUse {
  // When each piece it began in the last hour began, earliest first.
  begunLastHour: readonly string[];
  startedToday: number;
  minutesToday: number;
  atWork: number;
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
export const OF_ITS_EMPLOYEE: readonly ReasonCode[] = ["limit_day", "limit_minutes", "limit_hour", "busy", "other_work_first"];

// `dayEnds`: when the employee's own day is over.
export function employeeHeld(l: AutonomyLimits, u: EmployeeUse, dayEnds: number, now: number): Held | null {
  if (u.startedToday >= l.dailyRuns) return { reason: reasonOf("limit_day", `It began ${u.startedToday} pieces of work by itself today, its limit.`), until: dayEnds };
  if (u.minutesToday >= l.dailyMinutes) return { reason: reasonOf("limit_minutes", `It worked ${u.minutesToday} minutes by itself today, and may ${l.dailyMinutes}.`), until: dayEnds };
  const hour = u.begunLastHour.filter((at) => now - Date.parse(at) < HOUR);
  if (hour.length >= l.hourlyRuns) return { reason: reasonOf("limit_hour", `It began ${hour.length} pieces of work by itself in the last hour, its limit.`), until: Date.parse(hour[hour.length - l.hourlyRuns] as string) + HOUR };
  if (u.atWork >= l.concurrentRuns) return { reason: reasonOf("busy", u.atWork === 1 ? "It is at work on something it began already." : `It is at work on ${u.atWork} things it began already.`), until: null };
  return null;
}

export function responsibilityHeld(l: ResponsibilityLimits, u: ResponsibilityUse, dayEnds: number): Held | null {
  if (u.resultsWaiting >= l.openResults) return { reason: reasonOf("results_waiting", `${u.resultsWaiting} of its results wait for you: it begins nothing new until one is settled.`), until: null };
  if (u.startedToday >= l.startsPerDay) return { reason: reasonOf("limit_responsibility", `It began ${u.startedToday} pieces of work today, its limit.`), until: dayEnds };
  return null;
}
