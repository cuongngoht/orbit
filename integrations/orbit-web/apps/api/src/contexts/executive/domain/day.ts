// WHEN THE CEO PLANS ITS OWNER'S DAY (Executive, pure; 0.9.0, ADR 0067 F6): a plan follows the day's briefing -- it is made
// from the day as that found it -- on the days the owner chose, not before the time they chose, and never once their day is
// over. Every time of day is in the owner's own time zone (Today's day.ts).
import { TODAY_PROVIDERS, type CeoDaySettings, type TodayPreferences, type TodayProvider } from "@orbit-web/contracts";
import { instantAt, weekdayOf, type Period } from "../../today/domain/day.js";
import { nextBriefing } from "../../today/domain/preferences.js";
import type { TurnFailure } from "./conversation.js";

// What the owner said of the plans the CEO makes by itself, and since when they are made.
export type PlanRule = Pick<CeoDaySettings, "plansDay" | "planDays" | "planAt"> & { plansSince: string | null };

// Of the day's briefing, what a plan follows.
export interface BriefingMade {
  period: string;
  madeAt: string;
}

// What Orbit suggests before the owner allowed anything: nothing is given, and nothing is planned. Of the providers they are
// connected to, Teams is left out: a conversation is somebody else's words more than their work.
export const suggestedDay = (connected: readonly TodayProvider[], p: Pick<TodayPreferences, "workDays">): CeoDaySettings => ({
  readsToday: false,
  providers: TODAY_PROVIDERS.filter((x) => x !== "microsoft_teams" && connected.includes(x)),
  receiver: null,
  plansDay: false,
  planDays: [...p.workDays],
  planAt: null,
  runsADay: 2,
  language: "en",
});

const USUAL_END = "18:00";
const LAST = "23:55";
// How many working days ahead a day the owner chose is looked for.
const AHEAD = 370;

// When a day of theirs ends: as their quiet hours begin, else at the usual hour -- whichever of these is after the hour the
// day begins. (A day that begins in the evening ends with the date.)
export function dayEnds(p: TodayPreferences, day: string): number {
  const end = [p.quietHours?.from, USUAL_END].find((t) => t !== undefined && t > p.briefingAt);
  return instantAt(p.timezone, day, end ?? LAST);
}

const notBefore = (r: PlanRule, p: TodayPreferences, day: string): number => (r.planAt === null ? 0 : instantAt(p.timezone, day, r.planAt));

// When the plan that follows a day's briefing is due. Null: that day has none by itself.
export function planDue(r: PlanRule, b: BriefingMade, p: TodayPreferences): number | null {
  if (!r.plansDay || r.plansSince === null || Date.parse(b.madeAt) < Date.parse(r.plansSince) || !r.planDays.includes(weekdayOf(b.period))) return null;
  const due = Math.max(Date.parse(b.madeAt), notBefore(r, p, b.period));
  return due < dayEnds(p, b.period) ? due : null;
}

// The next the CEO makes by itself: today's while it is still to come (`tried`: it had its turn), else that of the next
// briefing on a day they chose. Null: none is to come.
export function nextPlan(r: PlanRule, p: TodayPreferences, now: number, newest: BriefingMade | null, tried: boolean): Period | null {
  const today = newest === null || tried ? null : planDue(r, newest, p);
  if (today !== null && now < dayEnds(p, (newest as BriefingMade).period)) return { period: (newest as BriefingMade).period, at: today };
  if (!r.plansDay) return null;
  let [after, made] = [now, newest?.period ?? null];
  for (let i = 0; i < AHEAD; i += 1) {
    const b = nextBriefing(p, after, made);
    if (b === null) return null;
    const at = Math.max(b.at, notBefore(r, p, b.period));
    if (r.planDays.includes(weekdayOf(b.period)) && at < dayEnds(p, b.period)) return { period: b.period, at };
    [after, made] = [b.at, b.period];
  }
  return null;
}

// ---- when none came -----------------------------------------------------------------------------------------------------

// Why none was prepared after all, though nothing went wrong.
export const NOT_NEEDED = { over: "Your day was over before it could be prepared.", nothing: "As far as Orbit knew, nothing waited for you any more when it was to be prepared." } as const;

// Why a run brought no plan, in the words Orbit Today shows; one that ends in a colon says the rest in the run's own.
const FAILURES: Readonly<Record<TurnFailure | "unusable", string>> = {
  ceo_changed: "The CEO changed before the plan was written.",
  ceo_unavailable: "Your CEO could not prepare it:",
  runtime_unsupported: "Your CEO runs on an AI CLI that Orbit cannot hold to working without tools:",
  governance: "Your company's policy did not let your CEO prepare it:",
  unschedulable: "It cannot start as resources are configured:",
  tool_refused: "The CEO's AI CLI tried to use a tool, which it is never given here, so it was stopped.",
  cli_error: "The CEO's AI CLI failed:",
  stopped: "It was stopped before it was ready.",
  server_restart: "Orbit Web restarted while it was prepared.",
  connection_disconnected: "The CEO's AI connection was disconnected while it was prepared.",
  time_limit: "It took longer than it may, and was stopped.",
  lost: "The process that prepared it was lost.",
  withdrawn: "What allowed your CEO to prepare it was taken back meanwhile, so nothing of it was kept.",
  unusable: "What your CEO wrote could not be used as a plan:",
};

export type DayFailure = keyof typeof FAILURES;

export const dayFailureWords = (code: DayFailure, detail: string | null): string => (detail === null ? FAILURES[code].replace(/:$/, ".") : FAILURES[code].endsWith(":") ? `${FAILURES[code]} ${detail}` : detail);

// What a run that brought none counts as. Cut off by no fault of its own, it is asked for again by itself: a server that
// stopped, a connection that was disconnected, a CEO who left. Anything else waits for the owner.
export function dayOutcomeOf(code: DayFailure): "failed" | "interrupted" | "cancelled" {
  if (["server_restart", "lost", "connection_disconnected", "ceo_changed"].includes(code)) return "interrupted";
  return code === "stopped" ? "cancelled" : "failed";
}
