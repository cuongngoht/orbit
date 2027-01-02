// EMPLOYEE AUTONOMY (Orbit Web 0.9.1, ADR 0069): whether one AI employee may BEGIN work by itself, how far, and when. It
// belongs to an employee, never to the company: a CEO and a manager have a profile of their own like everybody else.
//
// OFF IS WHAT EVERYTHING UNKNOWN MEANS. An employee without a profile is off, and so is one whose profile cannot be read.
// Nothing else ever switches one on but a person, on that employee, by name (POST .../autonomy/enable). Switching an
// employee on switches on none of its responsibilities (responsibilities.ts): each is a second act, on what it says then.
//
// A MODE IS A CEILING, NEVER A PERMISSION. What an employee may reach and do stays what its access, its department, the
// account's policy and each responsibility's own grant let it: a wider mode gives none of these.
import type { EffectiveAccessView } from "./access.js";
import { isOutsideAction, type ResponsibilityAction, type ResponsibilityCounts } from "./responsibilities.js";
import { isLocalDay, isLocalTime, todayInstant } from "./today.js";
import type { Checked } from "./validate.js";
import { isTimeZone } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[], of = "this request"): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of ${of}`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };

// What an employee that is on may do with what it finds:
//   observe            look, and write down what it found: no mission, and no run of its own
//   recommend          also say what it would do about it, and ask a person before it begins
//   internal           begin work inside Orbit Web: analysis, files and tests in its own sandbox, drafts, parts for its team
//   governed_external  also act outside where its responsibility's grant says so -- through the same approvals as anybody
// (Off is no mode: it is `enabled: false`.)
export const AUTONOMY_MODES = ["observe", "recommend", "internal", "governed_external"] as const;
export type AutonomyMode = (typeof AUTONOMY_MODES)[number];
export const isAutonomyMode = (v: unknown): v is AutonomyMode => typeof v === "string" && (AUTONOMY_MODES as readonly string[]).includes(v);
// Whether work of its own, once begun in a mode, may reach an action at all: where nothing begins, none; outside Orbit Web,
// only governed_external. (That it is reached allows nothing: the policy, its access and its responsibility's grant do.)
export const modeReaches = (mode: AutonomyMode | null, a: ResponsibilityAction): boolean => mode !== null && mode !== "observe" && (mode === "governed_external" || !isOutsideAction(a));

// The least, the usual and the most each limit of a profile may be.
export const AUTONOMY_BOUNDS = {
  // Pieces of its own work at once (one attempt of an employee runs at a time whatever this is).
  concurrentRuns: { min: 1, usual: 1, max: 3 },
  hourlyRuns: { min: 1, usual: 4, max: 60 },
  dailyRuns: { min: 1, usual: 10, max: 200 },
  // Minutes its own work may run in a day, all attempts together.
  dailyMinutes: { min: 10, usual: 240, max: 1440 },
  retryAttempts: { min: 0, usual: 3, max: 5 },
  revisionCycles: { min: 0, usual: 2, max: 5 },
} as const;
export type AutonomyLimitName = keyof typeof AUTONOMY_BOUNDS;
export const AUTONOMY_LIMIT_NAMES = Object.keys(AUTONOMY_BOUNDS) as AutonomyLimitName[];
export type AutonomyLimits = Record<AutonomyLimitName, number>;

export const AUTONOMY_LIMITS = { daysOff: 60, reasonLength: 300, pauseDaysMax: 365, historyPage: 100 } as const;

// Local times of a day, "HH:MM". `until` before `from` is the next morning (22:00 until 06:00).
export interface LocalHours {
  from: string;
  until: string;
}

// What a person sets for an employee. None of it switches it on.
export interface AutonomySettings {
  mode: AutonomyMode;
  // It may begin work without asking first, in a mode that begins work. Without it every start is asked about.
  backgroundAllowed: boolean;
  // What waits for it -- reviews, revisions, work people gave it -- comes before anything it finds by itself. (What its team
  // handed in and waits for its decision always does, whatever this says: others go on once that is decided.)
  reviewFirst: boolean;
  // It may look at the owner's own Orbit Today for what its responsibilities watch: a person's own work, so it is asked
  // for by itself.
  readsToday: boolean;
  timezone: string;
  // 1 Monday .. 7 Sunday.
  workingDays: number[];
  // When on those days it may begin work (null: the whole day).
  workingHours: LocalHours | null;
  // When nothing begins, whatever the day (null: never quiet).
  quietHours: LocalHours | null;
  // Days it does not work on, as "YYYY-MM-DD".
  daysOff: string[];
  limits: AutonomyLimits;
  effectiveFrom: string | null;
  expiresAt: string | null;
}

export const usualLimits = (): AutonomyLimits => Object.fromEntries(AUTONOMY_LIMIT_NAMES.map((n) => [n, AUTONOMY_BOUNDS[n].usual])) as AutonomyLimits;

export const usualAutonomySettings = (timezone: string): AutonomySettings => ({
  mode: "observe",
  backgroundAllowed: false,
  reviewFirst: true,
  readsToday: false,
  timezone,
  workingDays: [1, 2, 3, 4, 5],
  workingHours: { from: "08:00", until: "18:00" },
  quietHours: null,
  daysOff: [],
  limits: usualLimits(),
  effectiveFrom: null,
  expiresAt: null,
});

// HOW AN EMPLOYEE'S AUTONOMY STANDS NOW, one word, worked out every time it is asked (never kept):
//   off          not switched on, never set up, or its profile cannot be read
//   stopped      on, and the company's emergency stop holds everybody
//   expired · not_yet   on, and past its end, or before its beginning
//   paused       on, and a person paused it
//   away         on, and the employee does not work now (suspended, left, not ready)
//   resting      on, and it is not its working time
//   on           it may look, and begin what its mode and its responsibilities let it
export const AUTONOMY_STANDINGS = ["off", "stopped", "expired", "not_yet", "paused", "away", "resting", "on"] as const;
export type AutonomyStanding = (typeof AUTONOMY_STANDINGS)[number];

export interface AutonomyStandingView {
  state: AutonomyStanding;
  // One sentence.
  words: string;
  // When it changes by itself (null: a person has to, or never).
  until: string | null;
}

export interface AutonomyPause {
  since: string;
  // Null: until somebody resumes it.
  until: string | null;
  reason: string;
}

// What the employee's own work used so far: read from the work itself, never counted beside it. A day is the employee's.
export interface AutonomyUse {
  // In the last 60 minutes, whatever the hour: no more than the limit in any hour there is.
  startedLastHour: number;
  startedToday: number;
  // All the attempts of it, the parts it gave its team included: giving work away gives no more time.
  minutesToday: number;
  // Its own work going on now, and its results nobody has looked at.
  atWork: number;
  resultsWaiting: number;
}

// Who can have a profile: the company's permanent employees but the Software Factory's engineer. Why this one cannot.
export type NoAutonomyReason = "assistant" | "factory" | "left";

export interface EmployeeAutonomyView {
  employeeId: string;
  employeeName: string;
  role: "ceo" | "manager" | null;
  // Null: it can have one.
  cannot: NoAutonomyReason | null;
  // Whether anybody ever set it up (false: `settings` are the usual ones, and nothing is kept).
  configured: boolean;
  enabled: boolean;
  settings: AutonomySettings;
  // What of a kept profile could not be read: any of it is OFF.
  problems: string[];
  pause: AutonomyPause | null;
  standing: AutonomyStandingView;
  responsibilities: ResponsibilityCounts;
  // What it found that waits: for a person's yes, and for its turn.
  approvalsWaiting: number;
  occurrencesWaiting: number;
  blocked: number;
  use: AutonomyUse;
  nextLookAt: string | null;
  // 0: none is kept yet.
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

// What an employee could do by itself now, and what says so: for each action of its work, whether its mode reaches it, whether
// it holds anything to do it with, and what the account's policy answers for it (asked as its work is, recording nothing);
// and what it holds of every resource. A responsibility of it can only ever use less.
export interface AutonomyActionView {
  action: ResponsibilityAction;
  // It reaches outside Orbit Web: only the mode governed_external does.
  external: boolean;
  inMode: boolean;
  // Null: it needs nothing of the kind.
  holds: boolean | null;
  policy: "allow" | "require_approval" | "deny";
  reasonCodes: string[];
  // The policy has rules of its own for particular resources: what is said here is what it says of any other.
  byResource: boolean;
}

export interface EffectiveAutonomyView {
  employeeId: string;
  mode: AutonomyMode | null;
  // Whether work of its own may begin at all: the policy's answer to autonomy.execute.
  begins: { policy: "allow" | "require_approval" | "deny"; reasonCodes: string[] };
  actions: AutonomyActionView[];
  resources: EffectiveAccessView[];
}

// THE EMERGENCY STOP of a company: while it holds, no employee looks for work or begins any by itself, whatever its own
// profile says -- and what one began before does nothing more that is decided about: it may hand in what it has. It switches
// nobody on when it is lifted: everybody is as they were.
export interface AutonomyStopView {
  stopped: boolean;
  since: string | null;
  by: string | null;
  reason: string;
  version: number;
}

// What was done to an employee's autonomy: who did it, when, and what it was set to from then on.
export const AUTONOMY_ACTS = ["saved", "enabled", "disabled", "paused", "resumed", "left"] as const;
export type AutonomyAct = (typeof AUTONOMY_ACTS)[number];
export interface AutonomyHistoryEntry {
  version: number;
  act: AutonomyAct;
  enabled: boolean;
  settings: AutonomySettings;
  reason: string;
  by: string;
  at: string;
}
export interface AutonomyHistory {
  employeeId: string;
  // Newest first.
  items: AutonomyHistoryEntry[];
}

// PUT /api/employees/:id/autonomy (If-Match, "0" while none is kept): all of an employee's settings. Never switches it on.
export type SaveAutonomyRequest = AutonomySettings;

// POST .../autonomy/pause (If-Match)
export interface PauseAutonomyRequest {
  // Null or absent: until it is resumed.
  until: string | null;
  reason: string;
}

// POST /api/autonomy/stop
export interface StopAutonomyRequest {
  reason: string;
  // Also stop the work that began by itself and is going on now. Never anybody's other work.
  stopWork: boolean;
}

// ---- checks --------------------------------------------------------------------------------------------------------

const isWeekday = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 7;
const reasonOf = (v: unknown): string | null => {
  if (v === undefined || v === null) return "";
  const t = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : null;
  return t !== null && t.length <= AUTONOMY_LIMITS.reasonLength && !CONTROL.test(t) ? t : null;
};

export function checkLocalHours(v: unknown, at: string): Checked<LocalHours | null> {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (!isRecord(v)) return { ok: false, errors: [`${at} must be { from: "HH:MM", until: "HH:MM" } or null`] };
  const errors = unknownFields(v, ["from", "until"], at);
  if (!isLocalTime(v.from) || !isLocalTime(v.until)) errors.push(`${at} must be { from: "HH:MM", until: "HH:MM" } or null`);
  else if (v.from === v.until) errors.push(`${at} begins and ends at the same time: use null for the whole day`);
  return checked(errors, () => ({ from: v.from as string, until: v.until as string }));
}

export function checkAutonomyLimits(v: unknown): Checked<AutonomyLimits> {
  if (!isRecord(v)) return { ok: false, errors: ["limits must be a JSON object"] };
  const errors = unknownFields(v, AUTONOMY_LIMIT_NAMES, "limits");
  for (const n of AUTONOMY_LIMIT_NAMES) {
    const { min, max } = AUTONOMY_BOUNDS[n];
    const x = v[n];
    if (!Number.isInteger(x) || (x as number) < min || (x as number) > max) errors.push(`limits.${n} must be a whole number from ${min} to ${max}`);
  }
  if (errors.length === 0 && (v.hourlyRuns as number) > (v.dailyRuns as number)) errors.push("limits.hourlyRuns cannot be more than limits.dailyRuns");
  return checked(errors, () => Object.fromEntries(AUTONOMY_LIMIT_NAMES.map((n) => [n, v[n]])) as AutonomyLimits);
}

// An employee's settings, whole and in one form: every field is named, and a field nobody knows is refused.
export function checkAutonomySettings(body: unknown): Checked<AutonomySettings> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["mode", "backgroundAllowed", "reviewFirst", "readsToday", "timezone", "workingDays", "workingHours", "quietHours", "daysOff", "limits", "effectiveFrom", "expiresAt"]);
  if (!isAutonomyMode(body.mode)) errors.push(`mode must be one of ${AUTONOMY_MODES.join(", ")}`);
  for (const f of ["backgroundAllowed", "reviewFirst", "readsToday"] as const) if (typeof body[f] !== "boolean") errors.push(`${f} must be true or false`);
  if (!isTimeZone(body.timezone)) errors.push("timezone must be an IANA time zone (Asia/Ho_Chi_Minh)");
  const days = body.workingDays;
  if (!Array.isArray(days) || days.length === 0 || days.length > 7 || !days.every(isWeekday) || new Set(days).size !== days.length) errors.push("workingDays must be at least one day of the week, each once: 1 (Monday) to 7");
  const working = checkLocalHours(body.workingHours, "workingHours");
  const quiet = checkLocalHours(body.quietHours, "quietHours");
  const limits = checkAutonomyLimits(body.limits);
  for (const part of [working, quiet, limits]) if (!part.ok) errors.push(...part.errors);
  const off = body.daysOff;
  if (!Array.isArray(off) || off.length > AUTONOMY_LIMITS.daysOff || !off.every(isLocalDay)) errors.push(`daysOff must be at most ${AUTONOMY_LIMITS.daysOff} days, as YYYY-MM-DD`);
  const [from, until] = [todayInstant(body.effectiveFrom), todayInstant(body.expiresAt)];
  if (body.effectiveFrom !== null && from === null) errors.push("effectiveFrom must be an ISO time or null");
  if (body.expiresAt !== null && until === null) errors.push("expiresAt must be an ISO time or null");
  if (from !== null && until !== null && until <= from) errors.push("expiresAt must be after effectiveFrom");
  return checked(errors, () => ({
    mode: body.mode as AutonomyMode,
    backgroundAllowed: body.backgroundAllowed as boolean,
    reviewFirst: body.reviewFirst as boolean,
    readsToday: body.readsToday as boolean,
    timezone: body.timezone as string,
    workingDays: [...(days as number[])].sort((a, b) => a - b),
    workingHours: (working as { value: LocalHours | null }).value,
    quietHours: (quiet as { value: LocalHours | null }).value,
    daysOff: [...new Set(off as string[])].sort(),
    limits: (limits as { value: AutonomyLimits }).value,
    effectiveFrom: from,
    expiresAt: until,
  }));
}

// `now`: a pause ends later than that, and within AUTONOMY_LIMITS.pauseDaysMax.
export function checkPauseAutonomy(body: unknown, now: number): Checked<PauseAutonomyRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["until", "reason"]);
  const asked = body.until ?? null;
  const until = todayInstant(asked);
  const reason = reasonOf(body.reason);
  if (asked !== null && until === null) errors.push("until must be an ISO time, or null until it is resumed");
  else if (until !== null && (Date.parse(until) <= now || Date.parse(until) > now + AUTONOMY_LIMITS.pauseDaysMax * 86_400_000)) errors.push(`until must be a time to come, at most ${AUTONOMY_LIMITS.pauseDaysMax} days from now`);
  if (reason === null) errors.push(`reason must be at most ${AUTONOMY_LIMITS.reasonLength} printable characters`);
  return checked(errors, () => ({ until, reason: reason as string }));
}

// A command that takes nothing but its version: no body, or an empty one.
export function checkNothing(body: unknown): Checked<Record<string, never>> {
  const b = body === undefined || body === null ? {} : body;
  return isRecord(b) ? checked(unknownFields(b, []), () => ({})) : NOT_OBJECT;
}

export function checkStopAutonomy(body: unknown): Checked<StopAutonomyRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["reason", "stopWork"]);
  const reason = reasonOf(body.reason);
  if (reason === null) errors.push(`reason must be at most ${AUTONOMY_LIMITS.reasonLength} printable characters`);
  if (typeof body.stopWork !== "boolean") errors.push("stopWork must be true or false");
  return checked(errors, () => ({ reason: reason as string, stopWork: body.stopWork as boolean }));
}
