// WHEN THE CEO PREPARES A PLAN OF THE DAY (Executive, application; 0.9.0, ADR 0067 F6): by itself, once the day's briefing
// is made, on the days and not before the hour its owner chose -- or when they ask for one. At most one plan is prepared at
// a time, one by itself for a briefing, and never more runs of the AI a day than the owner allows; a run that was cut off
// by no fault of its own is asked for again within that.
//
// The clock of the installation says what is due (CLOCK), every minute, whether anybody has a page open or not; two
// servers do it once, since what was asked for is on the account's own records, and is looked at again with its audit chain
// held. While something is in the way nothing is written: it is looked at again a minute later, and Orbit Today says why.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import type { RuntimeKind } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { WorkerSignals } from "../../execution/application/worker-signals.js";
import { ConversationRunRepository, PENDING_CONVERSATION_STATES, type ConversationRunRecord } from "../../execution/infrastructure/conversation-runs.repository.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { KeptBriefing } from "../../today/infrastructure/briefings.repository.js";
import { TodayPreferencesRepository } from "../../today/infrastructure/preferences.repository.js";
import { dayEnds, planDue } from "../domain/day.js";
import { DayRepository, type DayTry, type DayTryFor, type KeptDaySettings } from "../infrastructure/day.repository.js";
import { DayGate, type DayStanding } from "./day-gate.js";
import { DAY_OVER, DayPlanRunner, dayActor } from "./day-plan-runner.js";
import { DAY_PLANS, DayReading } from "./day-reading.js";
import type { CeoForTurn } from "./turns.js";

const TICK_MS = 60_000;
// Accounts looked at in one round: the rest a minute later.
const A_ROUND = 200;

// What a run is asked for with: everything it needs is there.
interface Ready {
  settings: KeptDaySettings;
  briefing: KeptBriefing;
  ceo: CeoForTurn;
}

@Injectable()
export class DayPlanner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("CeoDay");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(DayGate) private readonly gate: DayGate,
    @Inject(DayReading) private readonly reading: DayReading,
    @Inject(DayRepository) private readonly days: DayRepository,
    @Inject(DayPlanRunner) private readonly plans: DayPlanRunner,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(WorkerSignals) private readonly signals: WorkerSignals,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.ticking;
  }

  // One round at a time; asked for during one, it is that one's answer.
  tick(): Promise<void> {
    this.ticking ??= this.round()
      .catch((err: unknown) => this.logger.error(`the plans that are due could not be looked at: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async round(): Promise<void> {
    for (const orbitId of await this.days.waiting()) await this.tried(orbitId, () => this.stillWanted(orbitId));
    for (const orbitId of await this.days.owed(A_ROUND)) await this.tried(orbitId, () => this.byItself(orbitId));
  }

  // One account now: the owner changed what they allow.
  async look(orbitId: string): Promise<void> {
    await this.tried(orbitId, async () => {
      await this.stillWanted(orbitId);
      await this.byItself(orbitId);
    });
  }

  // An account whose plan cannot be looked at keeps no other waiting.
  private async tried(orbitId: string, what: () => Promise<void>): Promise<void> {
    try {
      await what();
    } catch (err) {
      this.logger.error(`the plan of account ${orbitId} could not be looked at: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ---- one that was asked for -------------------------------------------------------------------------------------------

  private async stillWanted(orbitId: string): Promise<void> {
    const asked = await this.days.live(orbitId);
    if (asked === null) return;
    const run = await this.runs.get(orbitId, asked.runId);
    // Its run ended, and the process that was to say so is gone.
    if (run === null || run.endedAt !== null) return this.plans.interrupted(orbitId, asked.runId, "server_restart");
    const why = await this.notWanted(run, asked);
    if (why !== null && (await this.runs.requestStop(orbitId, run.id, why))) this.signals.kick();
  }

  // Why it is stopped (null: it goes on): the owner took back what it needs, or turned the plans off that the CEO makes by
  // itself; or it waited until the day was over.
  private async notWanted(run: ConversationRunRecord, asked: DayTry): Promise<string | null> {
    const { orbitId, requested, state } = run;
    const allowed = await this.reading.allows(orbitId, { runtime: requested.runtime as RuntimeKind, connectionId: requested.connectionId ?? "" });
    if (!allowed.ok || (await this.reading.planning(orbitId)) !== null) return "withdrawn";
    if (asked.askedFor !== "person" && !allowed.settings.plansDay) return "stopped";
    return PENDING_CONVERSATION_STATES.includes(state) && this.clock.now().getTime() >= dayEnds(await this.preferences.inEffect(orbitId), asked.day) ? DAY_OVER : null;
  }

  // ---- one that is due, or that is asked for --------------------------------------------------------------------------------

  private async byItself(orbitId: string): Promise<void> {
    const s = await this.gate.standing(orbitId);
    if (s.blocked === null && dueByItself(s)) await this.asked(dayActor(orbitId, s.day), null);
  }

  // The owner asks for one now, whether the day has one or not.
  ask(actor: Actor): Promise<void> {
    return this.asked(actor, "person");
  }

  // Its run asked for, with everything looked at again under the account's audit chain. What is in the way refuses the
  // owner's word; the CEO's own is let be.
  private asked(actor: Actor, by: "person" | null): Promise<void> {
    const { orbitId } = actor.command;
    return this.governance.command(actor, "executive.day.prepare", DAY_PLANS, async () => {
      await this.governance.holdChain(actor);
      await this.days.settings(orbitId, "share");
      const s = await this.gate.standing(orbitId);
      const ready = readyOf(s);
      if (by === "person" && s.live !== null) throw conflictWith("already_preparing", "Your CEO is preparing a plan of your day already.");
      if (by === "person" && s.blocked !== null) throw conflictWith(s.blocked.code, s.blocked.message);
      if (ready === null || s.live !== null || s.blocked !== null || (by === null && !dueByItself(s))) return;
      await this.request(actor, s, ready, by ?? (s.last === null ? "briefing" : "again"));
    });
  }

  private async request(actor: Actor, { day, now }: DayStanding, { settings, briefing, ceo }: Ready, askedFor: DayTryFor): Promise<void> {
    const { orbitId } = actor.command;
    const at = new Date(now).toISOString();
    await this.governance.authorize(actor, "executive.plan.prepare", DAY_PLANS, { period: briefing.period, employee: ceo.employeeId, briefing: briefing.id });
    const planId = await this.days.forBriefing(orbitId, briefing, at);
    const run = await this.runs.request({ orbitId, employeeId: ceo.employeeId, requested: { ...ceo.execution, appointmentId: ceo.appointmentId, appointmentRevision: ceo.appointmentRevision }, purpose: "day_plan" });
    await this.days.addTry(orbitId, { planId, runId: run.id, askedFor, settingsVersion: settings.version, day, askedAt: at });
    await this.governance.recorded(actor, "executive.day.prepare", "day_plan", planId, 1, `${briefing.period}: ${askedFor === "person" ? "the owner asked" : askedFor === "again" ? "again, after a run that was cut off" : "by itself, from the day's briefing"}`);
    await this.outbox.touched(orbitId, ["today"]);
    this.db.afterCommit(() => this.signals.kick());
  }
}

const readyOf = ({ settings, briefing, duty }: DayStanding): Ready | null => (settings === null || briefing === null || !duty.ok ? null : { settings, briefing, ceo: duty.ceo });

// Whether the CEO prepares one by itself now: the day's briefing is made and its hour has come, and none was tried -- or
// only runs that were cut off. (Between two of them everything a run needs was there again: the gate says so. How many
// there may be is bounded by what a day may cost, and a run that never began costs nothing.)
function dueByItself({ settings, briefing, preferences, day, now, last }: DayStanding): boolean {
  if (settings === null || briefing === null || briefing.period !== day) return false;
  const due = planDue(settings, briefing, preferences);
  return due !== null && now >= due && (last === null || last.outcome === "interrupted");
}
