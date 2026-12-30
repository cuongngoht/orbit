// THE OWNER'S DAY AND THEIR CEO (Orbit Web 0.9.0, ADR 0067, F6): whether the CEO is given what waits for its owner on Orbit
// Today -- when they ask in CEO Chat, and to prepare a plan of the day by itself -- and what that plan is.
//
// Both are off until the owner turns them on, and what is turned on is exact: whose work goes along (each provider is a
// choice of its own), the one AI that may be given it, on which days and at what time, and how many runs a day it may take.
//
// The CEO has no tool. It writes which things to take in which order, why, how long each may take, and who could do it:
// ADVICE, and always shown as that. What a thing is called, when it is due, who waits for it, what could not be read and
// where a thing is found come from Orbit, as the plan is read. Taking a plan sets times aside in the owner's own day; it
// approves nothing, gives nothing to anybody and says nothing at a provider.
import { isRuntimeKind, type RuntimeKind } from "./ai-connections.js";
import { isLocalDay, isLocalTime, TODAY_PROVIDERS, type TodayProvider } from "./today.js";
import type { TodayBriefingView } from "./today-briefings.js";
import type { TodayClock, TodayItemView } from "./today-items.js";
import { isTodayKey, TODAY_PLAN_LIMITS, type TodayAgendaEntry } from "./today-plan.js";
import type { TodayTrouble } from "./today-sources.js";
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

export const CEO_DAY_LIMITS = {
  // Runs of the CEO's AI a day, for plans of the day: what Orbit suggests, and at most.
  runs: 2,
  runsMax: 10,
  // Things one plan names, and how long it may say that one of them takes.
  lines: 12,
  minutesMin: TODAY_PLAN_LIMITS.slotMinutesMin,
  minutesMax: 480,
  language: 35,
} as const;

// ---- what the owner allows ----------------------------------------------------------------------------------------------

// The AI that may be given the owner's day: the connection it answers through, and what that connection runs.
export interface CeoDayReceiver {
  runtime: RuntimeKind;
  connectionId: string;
}

export interface CeoDaySettings {
  // Whether the CEO is given what waits for the owner: with a question in CEO Chat, and for the plan below.
  readsToday: boolean;
  // Whose work goes along. What waits for the owner inside Orbit always does.
  providers: TodayProvider[];
  // The AI that may be given it. When the CEO comes to run on another, nothing is given until the owner allows that one:
  // Orbit never chooses another by itself.
  receiver: CeoDayReceiver | null;
  // Whether the CEO prepares a plan by itself: on these days (ISO weekdays, 1 Monday to 7 Sunday), once the day's briefing
  // is made and not before this local time (null: with the briefing).
  plansDay: boolean;
  planDays: number[];
  planAt: string | null;
  // How many runs of the AI a day all its plans may take, those the owner asks for among them.
  runsADay: number;
  // The language it writes the plan in (BCP 47). A question in CEO Chat is answered in its own.
  language: string;
}

export interface CeoDaySettingsView extends CeoDaySettings {
  // False until they were saved: what is shown is what Orbit suggests, and the CEO is given nothing.
  saved: boolean;
  updatedAt: string | null;
  // 0 before the first save: what the first save says it saw (If-Match: "0").
  version: number;
  // What the CEO runs on now: the only AI there is to allow. Null: there is none, and why.
  runsOn: (CeoDayReceiver & { employeeId: string; name: string; connectionName: string | null }) | null;
  noneRuns: { code: CeoDayBlock; message: string } | null;
  // The providers the owner is connected to now, and the briefing the plan follows.
  connected: TodayProvider[];
  briefing: { on: boolean; at: string };
}

// ---- the day --------------------------------------------------------------------------------------------------------------

// Why no plan can be prepared now. Each is worked out as it is asked, so what is put right needs no word to Orbit.
export const CEO_DAY_BLOCKS = ["off", "no_company", "no_ceo", "ceo_unavailable", "runtime_unsupported", "runtime_not_allowed", "policy", "briefing_off", "no_briefing", "day_over", "nothing_to_do", "budget_used"] as const;
export type CeoDayBlock = (typeof CEO_DAY_BLOCKS)[number];

// How a line of a plan stands in the day as it is now.
//   free     nothing stands in its way: while the plan can be taken, this time is proposed for it
//   planned  the owner set a time aside for it already: theirs stands
//   no_room  nothing long enough is left of the day
//   over     it ended, or it does not wait for the owner any more
//   hidden   nothing proves now that the owner may see it
export const CEO_PLAN_STANDINGS = ["free", "planned", "no_room", "over", "hidden"] as const;
export type CeoPlanStanding = (typeof CEO_PLAN_STANDINGS)[number];

// A time of the owner's own day, in their time zone.
export interface CeoPlanSlot {
  day: string;
  from: string;
  until: string;
}

// What a line stands on beside its own thing: other work of theirs, a record, a mission -- each one that Orbit gave the
// CEO for this plan.
export interface CeoPlanEvidence {
  kind: "work" | "record" | "mission";
  // The thing's key on Orbit Today, or the id of the record or the mission.
  id: string;
  // What it is called now (null: it may not be shown any more).
  title: string | null;
}

export interface CeoPlanLineView {
  key: string;
  // The thing as it is now (null: it may not be shown, or it left the list).
  item: TodayItemView | null;
  // The CEO's own: why it stands here, how long it may take, who could do it (null: it named nobody, or a department that
  // is gone).
  why: string | null;
  minutes: number;
  department: { id: string; name: string } | null;
  evidence: CeoPlanEvidence[];
  // Orbit's: whether there is a time for it in the day as it is now, and which.
  standing: CeoPlanStanding;
  slot: CeoPlanSlot | null;
}

export const CEO_PLAN_ENDINGS = ["applied", "dismissed"] as const;
export type CeoPlanEnding = (typeof CEO_PLAN_ENDINGS)[number];

export interface CeoPlanView {
  id: string;
  // The local day it is for, and the time zone its times are in.
  period: string;
  timezone: string;
  // Who wrote it, as it was then; when; and the conversation it was asked for in (null: the CEO prepared it by itself).
  author: { employeeId: string; name: string };
  madeAt: string;
  conversationId: string | null;
  // THE CEO'S WORDS. Null, with every line's reason: something they stood on may not be shown any more, so they are not.
  summary: string | null;
  unclear: string[];
  lines: CeoPlanLineView[];
  // The owner's other times of that day, which no line is about: what a time of theirs may run into. Empty once the plan
  // cannot be taken any more.
  busy: TodayAgendaEntry[];
  // ORBIT'S OWN: how many of the things that waited the CEO was given; the providers whose work the owner kept back; what
  // had not been read; and what Orbit left out of the CEO's answer.
  given: number;
  waited: number;
  withheld: TodayProvider[];
  sources: TodayBriefingView["sources"];
  complete: boolean;
  notes: string[];
  // Whether it can be taken now: its day is not over, and nobody settled it.
  open: boolean;
  settled: { how: CeoPlanEnding; at: string } | null;
  version: number;
  asOf: string;
}

export interface CeoDayView extends TodayClock {
  // Whether the owner ever said what their CEO is given; until they do, nothing is.
  chosen: boolean;
  // Whether the CEO is given what waits for the owner when they ask in CEO Chat now.
  readsToday: boolean;
  plansDay: boolean;
  ceo: { employeeId: string; name: string } | null;
  // Why none can be prepared now (null: one can).
  blocked: { code: CeoDayBlock; message: string } | null;
  // The next the CEO prepares by itself: when, and the local day it is for (null: none is to come).
  next: { at: string; period: string } | null;
  // The one being prepared, and why it waits.
  preparing: { askedAt: string; running: boolean; waiting: string | null } | null;
  // Why the last run brought no plan, when nothing newer did.
  failed: (TodayTrouble & { at: string }) | null;
  // The newest of the day that the owner did not put away, else the newest.
  plan: CeoPlanView | null;
  runs: { used: number; allowed: number };
  asOf: string;
}

// What the owner takes of a plan, as they left it: each thing with the time set aside for it, against the version of their
// own plan of it they read (TodayPlan.version).
export interface ApplyCeoPlan {
  lines: { key: string; version: number; slot: CeoPlanSlot }[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the request must be a JSON object"] };
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const inRange = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

// A language as a browser names it, in its one spelling (null: it is none).
export function languageTag(v: unknown): string | null {
  if (typeof v !== "string" || v.length < 2 || v.length > CEO_DAY_LIMITS.language) return null;
  try {
    return Intl.getCanonicalLocales(v)[0] ?? null;
  } catch {
    return null;
  }
}

const SETTINGS_FIELDS = ["readsToday", "providers", "receiver", "plansDay", "planDays", "planAt", "runsADay", "language"] as const;
const isProvider = (v: unknown): v is TodayProvider => (TODAY_PROVIDERS as readonly unknown[]).includes(v);
const isReceiver = (v: unknown): v is CeoDayReceiver => isRecord(v) && Object.keys(v).length === 2 && isRuntimeKind(v.runtime) && isWorkforceId(v.connectionId);

// The whole of them, replaced at once: a field left out is a mistake, never a default nobody chose.
export function checkCeoDaySettings(body: unknown): Checked<CeoDaySettings> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, SETTINGS_FIELDS);
  for (const k of ["readsToday", "plansDay"] as const) if (typeof body[k] !== "boolean") errors.push(`${k} must be true or false`);
  if (!Array.isArray(body.providers) || !body.providers.every(isProvider)) errors.push(`providers must be a list of ${TODAY_PROVIDERS.join(", ")}`);
  if (body.receiver !== null && !isReceiver(body.receiver)) errors.push("receiver must be null, or have runtime and connectionId");
  if (body.readsToday === true && body.receiver === null) errors.push("receiver must name the AI that may be given it");
  if (body.plansDay === true && body.readsToday !== true) errors.push("plansDay needs readsToday: a plan is made from what waits for you");
  if (!Array.isArray(body.planDays) || body.planDays.length === 0 || !body.planDays.every((d) => inRange(d, 1, 7))) errors.push("planDays must list at least one day, 1 (Monday) to 7 (Sunday)");
  if (body.planAt !== null && !isLocalTime(body.planAt)) errors.push("planAt must be null, or HH:MM");
  if (!inRange(body.runsADay, 1, CEO_DAY_LIMITS.runsMax)) errors.push(`runsADay must be a whole number from 1 to ${CEO_DAY_LIMITS.runsMax}`);
  const language = languageTag(body.language);
  if (language === null) errors.push("language must be a language tag (en, vi-VN)");
  if (errors.length > 0) return { ok: false, errors };
  const receiver = body.receiver as CeoDayReceiver | null;
  return {
    ok: true,
    value: {
      readsToday: body.readsToday as boolean,
      providers: TODAY_PROVIDERS.filter((p) => (body.providers as TodayProvider[]).includes(p)),
      receiver: receiver === null ? null : { runtime: receiver.runtime, connectionId: receiver.connectionId },
      plansDay: body.plansDay as boolean,
      planDays: [...new Set(body.planDays as number[])].sort((a, b) => a - b),
      planAt: body.planAt as string | null,
      runsADay: body.runsADay as number,
      language: language as string,
    },
  };
}

const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

// How long a time set aside is, in minutes.
export const slotMinutes = (s: Pick<CeoPlanSlot, "from" | "until">): number => minutesOf(s.until) - minutesOf(s.from);

const isSlot = (v: unknown): v is CeoPlanSlot =>
  isRecord(v) && Object.keys(v).length === 3 && isLocalDay(v.day) && isLocalTime(v.from) && isLocalTime(v.until) && inRange(slotMinutes(v as unknown as CeoPlanSlot), TODAY_PLAN_LIMITS.slotMinutesMin, TODAY_PLAN_LIMITS.slotMinutesMax);
const isTaken = (v: unknown): v is ApplyCeoPlan["lines"][number] => isRecord(v) && Object.keys(v).length === 3 && isTodayKey(v.key) && inRange(v.version, 0, 2 ** 31 - 1) && isSlot(v.slot);

export function checkApplyCeoPlan(body: unknown): Checked<ApplyCeoPlan> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["lines"]);
  const lines = body.lines;
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > CEO_DAY_LIMITS.lines || !lines.every(isTaken)) errors.push(`lines must be 1 to ${CEO_DAY_LIMITS.lines} of {key, version, slot: {day, from, until}}, each time at least ${TODAY_PLAN_LIMITS.slotMinutesMin} minutes long and on one day`);
  else if (new Set(lines.map((l) => l.key)).size !== lines.length) errors.push("each thing can be named once");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { lines: lines as ApplyCeoPlan["lines"] } };
}
