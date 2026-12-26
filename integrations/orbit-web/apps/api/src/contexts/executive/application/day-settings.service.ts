// WHAT THE OWNER ALLOWS THEIR CEO OF THEIR DAY (Executive, application; 0.9.0, ADR 0067 F6): read, and changed by them
// alone. Until a first save the CEO is given nothing and plans nothing -- what is shown is what Orbit suggests -- and a save
// is made against the version that was read, 0 for the first.
//
// Saving with an AI named IS the act of giving it the day, so that AI must be the one the CEO runs on now -- nobody allows
// one they were not shown -- and the company's policy decides it. An AI that was allowed before stays allowed until the
// owner says otherwise: that the CEO runs on another by now is said to them, never settled for them.
import { Inject, Injectable } from "@nestjs/common";
import { checkCeoDaySettings, type CeoDayReceiver, type CeoDaySettings, type CeoDaySettingsView, type TodayPreferences } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, stale, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { instantAt, localOf } from "../../today/domain/day.js";
import { TodayPreferencesRepository } from "../../today/infrastructure/preferences.repository.js";
import { ConnectionsReader } from "../../workforce/infrastructure/connections.reader.js";
import { dayEnds, suggestedDay } from "../domain/day.js";
import { DayRepository, type KeptDaySettings } from "../infrastructure/day.repository.js";
import { DayGate, type OnDuty } from "./day-gate.js";
import { DayPlanner } from "./day-planner.js";
import { DayReading } from "./day-reading.js";

const RESOURCE = "today:ceo";
const STALE = "What your CEO is given was changed somewhere else since you read it: reload and try again.";

@Injectable()
export class DaySettingsService {
  constructor(
    @Inject(DayRepository) private readonly days: DayRepository,
    @Inject(DayReading) private readonly reading: DayReading,
    @Inject(DayGate) private readonly gate: DayGate,
    @Inject(DayPlanner) private readonly planner: DayPlanner,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(ConnectionsReader) private readonly connections: ConnectionsReader,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async get(actor: Actor): Promise<CeoDaySettingsView> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", RESOURCE);
    return this.view(actor.command.orbitId);
  }

  private async view(orbitId: string): Promise<CeoDaySettingsView> {
    const kept = await this.days.settings(orbitId);
    const preferences = await this.preferences.inEffect(orbitId);
    const connected = await this.reading.connected(orbitId);
    const { readsToday, providers, receiver, plansDay, planDays, planAt, runsADay, language } = kept ?? suggestedDay(connected, preferences);
    const duty = await this.gate.onDuty(orbitId);
    return {
      readsToday,
      providers,
      receiver,
      plansDay,
      planDays,
      planAt,
      runsADay,
      language,
      saved: kept !== null,
      updatedAt: kept?.updatedAt ?? null,
      version: kept?.version ?? 0,
      runsOn: duty.ok ? { ...duty.receiver, employeeId: duty.ceo.employeeId, name: duty.ceo.name, connectionName: (await this.connections.get(orbitId, duty.receiver.connectionId))?.label ?? null } : null,
      noneRuns: duty.ok ? null : duty.why,
      connected,
      briefing: { on: preferences.briefingOn, at: preferences.briefingAt },
    };
  }

  async save(actor: Actor, body: unknown, expected: number): Promise<CeoDaySettingsView> {
    assertPerson(actor, "chooses what their CEO is given of their day");
    const s = accepted(checkCeoDaySettings(body));
    const { orbitId, actor: by } = actor.command;
    await this.governance.command(actor, "executive.day.settings", orbitId, async () => {
      // The chain first: whoever holds it and then this row (a plan being asked for) and this save wait in turn.
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.plan.change", RESOURCE, { subject: "ceo" });
      const before = await this.days.settings(orbitId, "update");
      if ((before?.version ?? 0) !== expected) throw stale(STALE);
      if (s.readsToday && !stands(before, s.receiver)) await this.allow(actor, s.receiver as CeoDayReceiver);
      if (s.plansDay) inTime(s, await this.preferences.inEffect(orbitId), this.clock.now().getTime());
      const at = this.clock.now().toISOString();
      if (!(await this.days.save(orbitId, expected, s, s.plansDay ? (before?.plansSince ?? at) : null, by, at))) throw stale(STALE);
      await this.governance.recorded(actor, "executive.day.settings", "ceo_day_settings", orbitId, expected + 1, saidOf(s));
      await this.outbox.touched(orbitId, ["today"]);
    });
    // One that waits may not be wanted any more, and one that is due need not wait for the minute.
    await this.planner.look(orbitId);
    return this.view(orbitId);
  }

  private async allow(actor: Actor, receiver: CeoDayReceiver): Promise<void> {
    const duty: OnDuty = await this.gate.onDuty(actor.command.orbitId);
    if (!duty.ok) throw conflictWith(duty.why.code, duty.why.message);
    if (!same(duty.receiver, receiver)) throw conflictWith("ceo_runs_elsewhere", "Your CEO runs on another AI connection by now than the one this page showed: reload, and allow the one it shows then.");
    await this.reading.given(actor, receiver);
  }
}

const same = (a: CeoDayReceiver | null, b: CeoDayReceiver | null): boolean => a !== null && b !== null && a.runtime === b.runtime && a.connectionId === b.connectionId;

// Whether this very AI is allowed the day already.
const stands = (before: KeptDaySettings | null, receiver: CeoDayReceiver | null): boolean => before !== null && before.readsToday && same(before.receiver, receiver);

// A plan asked for once the day is over would never come.
function inTime({ planAt }: CeoDaySettings, p: TodayPreferences, now: number): void {
  if (planAt === null) return;
  const { day } = localOf(p.timezone, now);
  const ends = dayEnds(p, day);
  if (instantAt(p.timezone, day, planAt) >= ends) throw unprocessable("plan_too_late", `Your day ends at ${localOf(p.timezone, ends).time}, so a plan at ${planAt} would come too late: choose an earlier time, or change your quiet hours.`);
}

// What the account's record says of it: which, never anything of what waits.
const saidOf = (s: CeoDaySettings): string =>
  s.readsToday ? `given ${["Orbit", ...s.providers].join(", ")} on ${s.receiver?.runtime}; plans ${s.plansDay ? `on days ${s.planDays.join("")}${s.planAt === null ? "" : ` from ${s.planAt}`}` : "off"}; ${s.runsADay} run(s) a day` : "given nothing";
