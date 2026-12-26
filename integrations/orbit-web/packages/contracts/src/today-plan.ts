// HOW A PERSON PLANS WHAT WAITS FOR THEM (Orbit Web 0.9.0, ADR 0067, F4): pinned, and in an order of their own; a time set
// aside for it; put off until later; waiting for somebody. It is theirs alone. Nothing of it is said at a provider, no due
// date moves with it, and what Needs me or Governance asks of them stays asked there.
//
// A plan is for ONE ROUND of a thing: what ended and came back is planned anew.
//
// Every time of day a request names is in the person's own time zone (TodayPreferences.timezone), and is made a moment by
// the server: a page works out no time zone, and a browser with a wrong clock plans nothing wrong.
import { isLocalDay, isLocalTime } from "./today.js";
import type { TodayOrigin } from "./today-items.js";
import type { Checked } from "./validate.js";

export const TODAY_PLAN_LIMITS = {
  pins: 50,
  who: 200,
  // How far ahead a time may be, and how long a time set aside.
  aheadDays: 366,
  slotMinutesMin: 5,
  slotMinutesMax: 720,
  // Times set aside that one look brings.
  agenda: 50,
} as const;

export interface TodaySlot {
  start: string;
  end: string;
}

export interface TodayPlan {
  pinned: boolean;
  slot: TodaySlot | null;
  // Put off until then. Null: it is not, or its time has come.
  snoozedUntil: string | null;
  // Whom the person waits for with it, and since when.
  waitingOn: { who: string; since: string } | null;
  // How often it was changed: what the next change says it saw (If-Match). 0 before the first.
  version: number;
}

export const NO_TODAY_PLAN: TodayPlan = { pinned: false, slot: null, snoozedUntil: null, waitingOn: null, version: 0 };

// When what is put off comes back: in so many minutes, at a time of a day, or when the next working day's briefing is due.
export type TodaySnooze = { minutes: number } | { day: string; time: string } | { next: "work_day" };

// Only what is named changes; null takes it back.
export interface ChangeTodayPlan {
  pinned?: boolean;
  slot?: { day: string; from: string; until: string } | null;
  snooze?: TodaySnooze | null;
  waitingOn?: string | null;
}

// A time set aside, with what for.
export interface TodayAgendaEntry extends TodaySlot {
  key: string;
  origin: TodayOrigin;
  label: string | null;
  title: string;
  // The others it runs into, by their keys: said, and left to the person to sort out.
  overlaps: string[];
}

export interface TodayPlanChanged {
  key: string;
  plan: TodayPlan;
  // What else has a time set aside that the one set now runs into.
  overlaps: TodayAgendaEntry[];
}

// The pinned, in the order a person wants them.
export interface TodayPins {
  keys: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the request must be a JSON object"] };
const has = (v: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(v).length === keys.length && keys.every((k) => k in v);

const KEY = /^(item:[0-9a-f-]{36}|orbit:[a-z]+:[A-Za-z0-9-]{1,80})$/;
// What names one thing on a person's list.
export const isTodayKey = (v: unknown): v is string => typeof v === "string" && KEY.test(v);

const minutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

function slotErrors(v: unknown): string[] {
  if (v === null) return [];
  if (!isRecord(v) || !has(v, ["day", "from", "until"])) return ["slot must be null, or have day, from and until"];
  if (!isLocalDay(v.day) || !isLocalTime(v.from) || !isLocalTime(v.until)) return ["slot.day must be YYYY-MM-DD, slot.from and slot.until HH:MM"];
  const L = TODAY_PLAN_LIMITS;
  const long = minutes(v.until) - minutes(v.from);
  return long >= L.slotMinutesMin && long <= L.slotMinutesMax ? [] : [`slot.until must be ${L.slotMinutesMin} minutes to ${L.slotMinutesMax / 60} hours after slot.from, on the same day`];
}

function snoozeErrors(v: unknown): string[] {
  if (v === null) return [];
  if (isRecord(v)) {
    if (has(v, ["next"]) && v.next === "work_day") return [];
    if (has(v, ["minutes"]) && Number.isInteger(v.minutes) && (v.minutes as number) >= 1 && (v.minutes as number) <= TODAY_PLAN_LIMITS.aheadDays * 1440) return [];
    if (has(v, ["day", "time"]) && isLocalDay(v.day) && isLocalTime(v.time)) return [];
  }
  return [`snooze must be null, {minutes: 1-${TODAY_PLAN_LIMITS.aheadDays * 1440}}, {day: YYYY-MM-DD, time: HH:MM} or {next: "work_day"}`];
}

export function checkChangeTodayPlan(body: unknown): Checked<ChangeTodayPlan> {
  if (!isRecord(body)) return NOT_OBJECT;
  const named = Object.keys(body);
  const errors = named.filter((k) => !["pinned", "slot", "snooze", "waitingOn"].includes(k)).map((k) => `${k} is not a field of this request`);
  if (named.length === 0) errors.push("name what changes: pinned, slot, snooze or waitingOn");
  if ("pinned" in body && typeof body.pinned !== "boolean") errors.push("pinned must be true or false");
  if ("slot" in body) errors.push(...slotErrors(body.slot));
  if ("snooze" in body) errors.push(...snoozeErrors(body.snooze));
  const who = body.waitingOn;
  if ("waitingOn" in body && who !== null && (typeof who !== "string" || who.trim() === "" || who.trim().length > TODAY_PLAN_LIMITS.who)) errors.push(`waitingOn must be null, or whom it waits for in at most ${TODAY_PLAN_LIMITS.who} characters`);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { ...(body as ChangeTodayPlan), ...(typeof who === "string" ? { waitingOn: who.trim() } : {}) } };
}

export function checkTodayPins(body: unknown): Checked<TodayPins> {
  const keys = isRecord(body) && has(body, ["keys"]) ? body.keys : null;
  if (!Array.isArray(keys) || keys.length > TODAY_PLAN_LIMITS.pins || !keys.every(isTodayKey) || new Set(keys).size !== keys.length) return { ok: false, errors: [`the body must be {keys}: each pinned thing once, at most ${TODAY_PLAN_LIMITS.pins}, in the order they are wanted in`] };
  return { ok: true, value: { keys } };
}
