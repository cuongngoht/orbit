// HOW THE ACCOUNT'S DAY RUNS: read, and changed by its owner. Before a first save nothing is scheduled -- what is shown is
// a suggestion -- and a save is made against the version that was read, 0 for the first, so of two pages that open Today's
// setup at once one saves and the other is told.
//
// A change of the hour, the zone or the days concerns what is still to come: a briefing already made is never made again
// (one per account and local date), and a day whose briefing was not made yet gets it at its new hour -- at once, when that
// hour is behind. A source that goes by the account's pace is read by the new one from now on.
import { Inject, Injectable } from "@nestjs/common";
import { checkTodayPreferences, type TodayPreferences, type TodayPreferencesView } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../shared/application/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { nextPeriod } from "../domain/day.js";
import { owedBriefing, suggestedPreferences } from "../domain/preferences.js";
import { TodayPreferencesRepository, type KeptPreferences, type PreferenceSchedule } from "../infrastructure/preferences.repository.js";
import { TodaySourceRepository } from "../infrastructure/sources.repository.js";

const RESOURCE = "today:preferences";
const iso = (ms: number): string => new Date(ms).toISOString();

// The local date the briefing due at an instant is for.
const periodAt = (p: TodayPreferences, at: string): { at: string; period: string } | null => {
  const found = nextPeriod(p, Date.parse(at) - 1);
  return found === null ? null : { at, period: found.period };
};

const viewOf = (k: KeptPreferences): TodayPreferencesView => ({
  ...k.preferences,
  saved: true,
  nextBriefing: k.nextBriefingAt === null ? null : periodAt(k.preferences, k.nextBriefingAt),
  updatedAt: k.updatedAt,
  version: k.version,
});

@Injectable()
export class TodayPreferencesService {
  constructor(
    @Inject(TodayPreferencesRepository) private readonly repo: TodayPreferencesRepository,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async get(actor: Actor): Promise<TodayPreferencesView> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", RESOURCE);
    return this.view(actor.command.orbitId);
  }

  private async view(orbitId: string): Promise<TodayPreferencesView> {
    const k = await this.repo.get(orbitId);
    if (k !== null) return viewOf(k);
    return { ...suggestedPreferences(await this.repo.accountTimezone(orbitId)), saved: false, nextBriefing: null, updatedAt: null, version: 0 };
  }

  async save(actor: Actor, body: unknown, expected: number): Promise<TodayPreferencesView> {
    assertPerson(actor, "chooses how Orbit Today runs");
    const p = accepted(checkTodayPreferences(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "today.preferences.save", orbitId, async () => {
      // The chain first: whoever holds it and then this row (a briefing being made) and this save wait in turn.
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.plan.change", RESOURCE, { subject: "preferences" });
      const before = await this.repo.get(orbitId, true);
      if ((before?.version ?? 0) !== expected) throw stale("How Orbit Today runs was changed somewhere else since you read it: reload and try again.");
      const schedule = this.scheduleOf(p, before, await this.repo.lastPeriod(orbitId));
      const at = new Date().toISOString();
      const saved = before === null ? await this.repo.insert(orbitId, p, schedule, actor.command.actor, at) : await this.repo.update(orbitId, expected, p, schedule, actor.command.actor, at);
      if (!saved) throw stale("How Orbit Today runs was changed somewhere else since you read it: reload and try again.");
      await this.sources.pacedByAccount(orbitId, iso(this.clock.now().getTime() + p.syncMinutes * 60_000));
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.preferences.save", "today_preferences", orbitId, expected + 1, `${p.timezone}, briefing ${p.briefingOn ? p.briefingAt : "off"}, sources ${p.discoveryOn ? `every ${p.syncMinutes} min` : "off"}, reminders ${p.remindersOn ? "on" : "off"}`);
    });
    return this.view(orbitId);
  }

  // What is due next under what a person just said. The schedule goes on counting from where it did while briefings were
  // on, and from now when they were not: nothing is owed for the time they were off. So do Orbit's own reminders.
  private scheduleOf(p: TodayPreferences, before: KeptPreferences | null, made: string | null): PreferenceSchedule {
    const now = this.clock.now().getTime();
    const from = before !== null && before.preferences.briefingOn ? Math.min(Date.parse(before.scheduleFrom), now) : now;
    const { owed, next } = owedBriefing(p, from, now, made);
    const due = owed ?? next;
    return { nextBriefingAt: due === null ? null : iso(due.at), scheduleFrom: iso(from), remindFrom: p.remindersOn ? (before?.remindFrom ?? iso(now)) : null };
  }
}
