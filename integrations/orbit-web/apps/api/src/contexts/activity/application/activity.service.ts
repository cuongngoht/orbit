// WHAT ORBIT WEB DOES BY ITSELF, TOLD TO ITS OWNER (Activity, application; 0.9.0, ADR 0067): each thing that goes on while
// nobody looks, what stands in its way and where that is put right, what waits, what of an allowance is used -- and the log of
// what ran. It asks the owners of those things and decides nothing for them; it writes nothing.
//
// What Orbit Today holds is a person's own and is shown as the policy lets it be read. A page that follows the account asks
// again and again, so a "no" is no refusal to record here: the features it covers are named as withheld, and nothing else is
// said of them.
import { Inject, Injectable } from "@nestjs/common";
import { ACTIVITY_FEATURES, ACTIVITY_RESULTS, type ActivityAllowanceView, type ActivityFeature, type ActivityLogPage, type ActivityView, type AutomationGrantView, type EventSourceView, type TodayPreferences, type TriggerRuleView } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { EventSourcesService } from "../../automation/application/event-sources.service.js";
import { TriggerRulesService } from "../../automation/application/trigger-rules.service.js";
import { AutomationGrantRepository } from "../../automation/infrastructure/grants.repository.js";
import { DayGate, failedOf, nextOf, type DayStanding } from "../../executive/application/day-gate.js";
import { DayRepository } from "../../executive/infrastructure/day.repository.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { nextCursorOf, pageOf, stateFilter } from "../../shared/application/paging.js";
import { TodayBoardService } from "../../today/application/board.service.js";
import { TeamsSubscriptionsService } from "../../today/application/teams-subscriptions.service.js";
import { sourceTitle } from "../../today/domain/scopes.js";
import { TodayBriefingRepository } from "../../today/infrastructure/briefings.repository.js";
import { TodayConnectionRepository } from "../../today/infrastructure/connections.repository.js";
import { TodayPreferencesRepository } from "../../today/infrastructure/preferences.repository.js";
import { briefingsOf, deliveriesOf, featureOf, givenUpOf, hearingTroubles, plansOf, readingOf, remindersOf, rulesOf, sendingOf, type RuleNow, type Standing } from "../domain/standing.js";
import { troublesOf } from "../domain/troubles.js";
import { ActivityLogReader } from "../infrastructure/activity-log.reader.js";
import { StandingReader } from "../infrastructure/standing.reader.js";

// What Orbit Today holds, and what is made of it.
const OF_TODAY: readonly ActivityFeature[] = ["reading", "teams", "briefings", "reminders", "ceo", "reviews"];

export interface LogAsked {
  feature?: unknown;
  result?: unknown;
  cursor?: unknown;
  limit?: unknown;
}

@Injectable()
export class ActivityService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TeamsSubscriptionsService) private readonly subscriptions: TeamsSubscriptionsService,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(TodayBriefingRepository) private readonly briefings: TodayBriefingRepository,
    @Inject(DayGate) private readonly gate: DayGate,
    @Inject(DayRepository) private readonly days: DayRepository,
    @Inject(TriggerRulesService) private readonly rules: TriggerRulesService,
    @Inject(EventSourcesService) private readonly sources: EventSourcesService,
    @Inject(AutomationGrantRepository) private readonly grants: AutomationGrantRepository,
    @Inject(StandingReader) private readonly reader: StandingReader,
    @Inject(ActivityLogReader) private readonly entries: ActivityLogReader,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async standing(actor: Actor): Promise<ActivityView> {
    const { orbitId } = actor.command;
    const withheld = await this.withheld(actor);
    return this.db.snapshot(async () => {
      const now = this.clock.now().getTime();
      const own = withheld.length > 0 ? null : await this.ofToday(orbitId, now);
      const automation = await this.ofAutomation(orbitId, own !== null);
      const deliveries = deliveriesOf(await this.reader.deliveries(orbitId));
      const sending = sendingOf(await this.reader.sending(orbitId));
      const standings = [...(own?.standings ?? []), ...automation.standings, deliveries, sending];
      const order = (s: Standing): number => ACTIVITY_FEATURES.indexOf(s.feature);
      return {
        // (Mail, messages and results are given their next try by this server's clock.)
        features: standings.sort((a, b) => order(a) - order(b)).map((s) => featureOf(s, s.feature === "sending" ? Date.now() : now)),
        withheld,
        troubles: troublesOf([...standings, ...givenUpOf(await this.reader.givenUp(orbitId))]),
        queue: await this.reader.queue(orbitId),
        allowances: [...(own?.allowances ?? []), ...automation.allowances],
        asOf: new Date(now).toISOString(),
      };
    });
  }

  async log(actor: Actor, q: LogAsked): Promise<ActivityLogPage> {
    const { limit, cursor } = pageOf(q);
    const feature = stateFilter(q.feature, ACTIVITY_FEATURES, "feature");
    const result = stateFilter(q.result, ACTIVITY_RESULTS, "result");
    const withheld = await this.withheld(actor);
    const now = this.clock.now().getTime();
    const features = ACTIVITY_FEATURES.filter((f) => !withheld.includes(f) && (feature === null || f === feature));
    const found = features.length === 0 ? [] : await this.db.snapshot(() => this.entries.page(actor.command.orbitId, { features, result, cursor, limit, now: new Date(Math.max(now, Date.now())).toISOString() }));
    const page = found.slice(0, limit);
    const last = page.at(-1);
    return { entries: page.map((e) => e.entry), nextCursor: nextCursorOf(found.length > limit, last === undefined ? undefined : { at: last.at, id: last.entry.id }), withheld, asOf: new Date(now).toISOString() };
  }

  private async withheld(actor: Actor): Promise<ActivityFeature[]> {
    return (await this.governance.mayRead(actor, "today.read", "today:activity")) ? [] : [...OF_TODAY];
  }

  // ---- what is the person's own ---------------------------------------------------------------------------------------------

  private async ofToday(orbitId: string, now: number): Promise<{ standings: Standing[]; allowances: ActivityAllowanceView[] }> {
    const kept = await this.preferences.get(orbitId);
    const day = await this.gate.standing(orbitId);
    const [reading, teams] = await this.readings(orbitId, day.preferences, now);
    const newest = await this.briefings.newest(orbitId);
    const briefings = briefingsOf({ on: kept === null ? null : kept.preferences.briefingOn, lastAt: newest?.madeAt ?? null, nextAt: kept?.nextBriefingAt ?? null });
    const reminders = remindersOf({ on: kept === null ? null : kept.preferences.remindersOn, listens: teams.state === "on", ...(await this.reader.reminders(orbitId)) });
    return { standings: [reading, teams, briefings, reminders, await this.plans(orbitId, day)], allowances: allowedADay(day) };
  }

  private async readings(orbitId: string, preferences: TodayPreferences, now: number): Promise<[Standing, Standing]> {
    const sources = (await this.board.watching(orbitId)).map((s) => ({ ...s.view, name: sourceTitle(s.view), standing: s.standing }));
    const connections = (await this.connections.live(orbitId)).map((c) => c.view);
    const beingRead = await this.reader.beingRead(orbitId);
    const [cli, microsoft] = [connections.filter((c) => c.provider !== "microsoft_teams"), connections.filter((c) => c.provider === "microsoft_teams")];
    const of = (feature: "reading" | "teams", list: typeof connections): Standing =>
      readingOf(feature, { on: preferences.discoveryOn, atWork: list.some((c) => beingRead.has(c.id)), connections: list, sources: sources.filter((s) => list.some((c) => c.id === s.connectionId)), now: new Date(now).toISOString() });
    const teams = of("teams", microsoft);
    if (teams.state === "on") teams.troubles.push(...hearingTroubles(microsoft, await this.subscriptions.hearing(orbitId)));
    return [of("reading", cli), teams];
  }

  private async plans(orbitId: string, day: DayStanding): Promise<Standing> {
    const madeAt = await this.days.lastMade(orbitId, day.day);
    return plansOf({
      on: day.settings === null ? null : day.settings.plansDay,
      atWork: day.live !== null && day.live.beganAt !== null,
      blocked: day.blocked,
      failed: failedOf(day, madeAt),
      lastAt: await this.days.lastMade(orbitId),
      nextAt: nextOf(day)?.at ?? null,
    });
  }

  // ---- what a rule starts -----------------------------------------------------------------------------------------------------

  private async ofAutomation(orbitId: string, withReviews: boolean): Promise<{ standings: Standing[]; allowances: ActivityAllowanceView[] }> {
    const rules = (await this.rules.list(orbitId)).filter((r) => r.state !== "retired" && (withReviews || r.document.review === null));
    const sources = new Map((await this.sources.list(orbitId)).map((s) => [s.id, s]));
    const stands = async (all: readonly TriggerRuleView[]): Promise<RuleNow[]> => {
      const out: RuleNow[] = [];
      for (const r of all) out.push(await this.ruleNow(orbitId, r, sources));
      return out;
    };
    const plain = rulesOf("rules", await stands(rules.filter((r) => r.document.review === null)));
    const reviews = withReviews ? [rulesOf("reviews", await stands(rules.filter((r) => r.document.review !== null)), await this.reader.reviews(orbitId))] : [];
    const used = new Set(rules.filter((r) => r.state === "enabled").map((r) => r.document.grantId));
    const grants = (await this.grants.list(orbitId, new Date().toISOString())).filter((g) => g.state === "active" && used.has(g.id));
    return { standings: [plain, ...reviews], allowances: grants.map(allowedBy) };
  }

  private async ruleNow(orbitId: string, r: TriggerRuleView, sources: ReadonlyMap<string, EventSourceView>): Promise<RuleNow> {
    const enabled = r.state === "enabled";
    return { id: r.id, name: r.name, enabled, lastStartedAt: r.lastStartedAt, blocks: enabled ? await this.rules.blocksOf(orbitId, r.document) : [], source: sources.get(r.document.sourceId) ?? null };
  }
}

const allowedADay = ({ settings, used }: DayStanding): ActivityAllowanceView[] =>
  settings === null || !settings.readsToday ? [] : [{ grant: null, limits: [{ of: "ceo_day", used, allowed: settings.runsADay }], place: { page: "ceo_settings", id: null } }];

const allowedBy = ({ id, name, usage, scope: { limits } }: AutomationGrantView): ActivityAllowanceView => ({
  grant: name,
  limits: [
    { of: "per_hour", used: usage.lastHour, allowed: limits.missionsPerHour },
    { of: "per_day", used: usage.lastDay, allowed: limits.missionsPerDay },
    { of: "open", used: usage.open, allowed: limits.openMissions },
  ],
  place: { page: "grant", id },
});
