// WHETHER A PLAN OF THE OWNER'S DAY CAN BE PREPARED NOW (Executive, application; 0.9.0, ADR 0067 F6) -- or the first thing
// in its way, as the owner reads it. Worked out from how things stand each time it is asked, and nothing of it is kept or
// recorded: what is put right needs no word to Orbit.
//
// The things in the way are looked at in the order in which a person would deal with them: that they allowed it, that there
// is a CEO, that it runs on the AI they allowed, that the company's policy lets it, that the day has a briefing to plan
// from and is not over, that something waits -- and that what they let a day cost is not spent.
import { Inject, Injectable } from "@nestjs/common";
import type { CeoDayBlock, CeoDayReceiver, CeoDayView, RuntimeKind, TodayPreferences } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { DomainError } from "../../shared/domain.js";
import { isWorkDay, localOf } from "../../today/domain/day.js";
import { TodayBriefingRepository, type KeptBriefing } from "../../today/infrastructure/briefings.repository.js";
import { TodayPreferencesRepository } from "../../today/infrastructure/preferences.repository.js";
import { OfficeRepository } from "../../workforce/infrastructure/repositories.js";
import { dayEnds, dayFailureWords, nextPlan, type DayFailure } from "../domain/day.js";
import { DayRepository, type DayTry, type KeptDaySettings } from "../infrastructure/day.repository.js";
import { DayReading, NOT_ALLOWED, WHERE, type DayAllowed } from "./day-reading.js";
import { ExecutiveTurns, type CeoForTurn } from "./turns.js";

export interface InTheWay {
  code: CeoDayBlock;
  message: string;
}

// The CEO in office, and the AI it runs on -- or why there is none to ask.
export type OnDuty = { ok: true; ceo: CeoForTurn; receiver: CeoDayReceiver } | { ok: false; why: InTheWay };

export interface DayStanding {
  now: number;
  settings: KeptDaySettings | null;
  preferences: TodayPreferences;
  // The owner's local date, and when that day of theirs ends.
  day: string;
  ends: number;
  duty: OnDuty;
  // Whether the CEO is given what waits for the owner when they ask.
  readsToday: boolean;
  // The newest briefing, whichever day it is for.
  briefing: KeptBriefing | null;
  // The run under way; the last that was asked for today; and how many the day had.
  live: DayTry | null;
  last: DayTry | null;
  used: number;
  blocked: InTheWay | null;
}

const NO_CEO_CODES: Readonly<Record<string, CeoDayBlock>> = { no_ceo: "no_ceo", runtime_unsupported: "runtime_unsupported" };

@Injectable()
export class DayGate {
  constructor(
    @Inject(DayRepository) private readonly days: DayRepository,
    @Inject(DayReading) private readonly reading: DayReading,
    @Inject(ExecutiveTurns) private readonly turns: ExecutiveTurns,
    @Inject(OfficeRepository) private readonly offices: OfficeRepository,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(TodayBriefingRepository) private readonly briefings: TodayBriefingRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async standing(orbitId: string): Promise<DayStanding> {
    const now = this.clock.now().getTime();
    const settings = await this.days.settings(orbitId);
    const preferences = await this.preferences.inEffect(orbitId);
    const day = localOf(preferences.timezone, now).day;
    const duty = await this.onDuty(orbitId);
    const allowed = duty.ok ? await this.reading.allows(orbitId, duty.receiver) : null;
    const s = {
      now,
      settings,
      preferences,
      day,
      ends: dayEnds(preferences, day),
      duty,
      readsToday: allowed?.ok === true,
      briefing: await this.briefings.newest(orbitId),
      live: await this.days.live(orbitId),
      last: await this.days.lastTry(orbitId, day),
      used: await this.days.used(orbitId, day),
    };
    return { ...s, blocked: await this.firstInTheWay(orbitId, s, allowed) };
  }

  async onDuty(orbitId: string): Promise<OnDuty> {
    if ((await this.offices.get(orbitId)) === null) return { ok: false, why: { code: "no_company", message: "You have no company yet, so there is no CEO to plan your day: create one in the Office." } };
    try {
      const ceo = await this.turns.ceo(orbitId);
      const { runtime, connectionId } = ceo.execution;
      if (connectionId === null) return { ok: false, why: { code: "ceo_unavailable", message: `${ceo.name} has no AI connection: choose one on the profile, or connect one in Settings → AI Connections.` } };
      return { ok: true, ceo, receiver: { runtime: runtime as RuntimeKind, connectionId } };
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      return { ok: false, why: { code: NO_CEO_CODES[err.code] ?? "ceo_unavailable", message: err.message } };
    }
  }

  private async firstInTheWay(orbitId: string, s: Omit<DayStanding, "blocked">, allowed: DayAllowed | null): Promise<InTheWay | null> {
    if (s.settings === null || !s.settings.readsToday) return { code: "off", message: NOT_ALLOWED };
    if (!s.duty.ok) return s.duty.why;
    if (allowed !== null && !allowed.ok) return { code: allowed.code, message: allowed.message };
    const denied = await this.reading.planning(orbitId);
    if (denied !== null) return { code: "policy", message: denied };
    if (s.briefing === null || s.briefing.period !== s.day) return { code: s.preferences.briefingOn ? "no_briefing" : "briefing_off", message: withoutBriefing(s.preferences, s.day) };
    if (s.now >= s.ends) return { code: "day_over", message: `Your day is over: it ended at ${localOf(s.preferences.timezone, s.ends).time}.` };
    if ((await this.reading.count(orbitId, s.settings)) === 0) return { code: "nothing_to_do", message: "As far as Orbit knows, nothing that your CEO may be given waits for you now, so there is nothing to plan." };
    if (s.used >= s.settings.runsADay) return { code: "budget_used", message: `Your CEO's AI ran ${s.used === 1 ? "once" : `${s.used} times`} for plans of today, which is all you allow a day. You can allow more in ${WHERE}.` };
    return null;
  }
}

// The next the CEO prepares by itself.
export function nextOf({ settings, preferences, now, briefing, day, last }: DayStanding): CeoDayView["next"] {
  if (settings === null) return null;
  const today = briefing !== null && briefing.period === day;
  const next = nextPlan(settings, preferences, now, briefing, today && last !== null && last.outcome !== "interrupted");
  return next === null ? null : { at: new Date(next.at).toISOString(), period: next.period };
}

// Why the last run brought none, unless one came since (`madeAt`: when the newest of the day was made).
export function failedOf({ last }: DayStanding, madeAt: string | null): CeoDayView["failed"] {
  if (last === null || last.endedAt === null || last.outcome === "made" || (madeAt !== null && madeAt > last.askedAt)) return null;
  return { code: last.code ?? "failed", message: dayFailureWords((last.code ?? "cli_error") as DayFailure, last.detail), at: last.endedAt };
}

const IN_CHAT = "You can ask your CEO to plan your day in CEO Chat.";

// Why the day has no briefing to make a plan from.
function withoutBriefing(p: TodayPreferences, day: string): string {
  if (!p.briefingOn) return `A plan is made from the day's briefing, and yours is off: turn it on in Settings → Today. ${IN_CHAT}`;
  if (!isWorkDay(p, day)) return `Today is no working day of yours, so it has no briefing to make a plan from. ${IN_CHAT}`;
  return `A plan is made from the day's briefing, and today's is not made yet. ${IN_CHAT}`;
}
