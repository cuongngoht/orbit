// WHAT OF THE OWNER'S DAY THE CEO IS GIVEN (Executive, application; 0.9.0, ADR 0067 F6). Nothing, until the owner allows it:
// their settings are on, the AI the CEO runs on NOW is the very one they chose -- its runtime and its connection -- and the
// account's policy lets that AI be given it (executive.today.read, whose resource names the AI, so that a rule can keep one
// of them from ever having it). Each run is decided anew, and that it was given is on the account's record.
//
// What is given then is Orbit Today's own list, read a moment before the AI is asked: only what the owner may see at that
// moment, only of the providers they chose, and what waits inside Orbit. What was given is kept by its keys; whether all of
// it may still be used is asked again before anything written from it is kept (stands).
import { Inject, Injectable } from "@nestjs/common";
import { RUNTIME_LABELS, type CeoDayReceiver, type TodayOrigin, type TodayProvider } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { DomainError } from "../../shared/domain.js";
import { behindOf, TodayBoardService, type TodayList, type WatchedSource } from "../../today/application/board.service.js";
import { agendaOf } from "../../today/domain/plan.js";
import { byRank, isTheirs, type Placed } from "../../today/domain/ranking.js";
import { TodayConnectionRepository } from "../../today/infrastructure/connections.repository.js";
import { TodayItemRepository } from "../../today/infrastructure/items.repository.js";
import { dayEnds } from "../domain/day.js";
import { DAY_CONTEXT_LIMITS, type DAY_NOT_GIVEN, type DayTold } from "../domain/day-context.js";
import { DayRepository, type DayPlanGiven, type KeptDaySettings } from "../infrastructure/day.repository.js";

export const EXECUTIVE_ACTOR = "system:executive";

// What preparing a plan by itself is decided on (executive.plan.prepare).
export const DAY_PLANS = "today:ceo-plans";

// Whether this AI may be given the day now, under what the owner allows -- or what stands in the way, as the owner reads it.
export type DayAllowed = { ok: true; settings: KeptDaySettings } | { ok: false; code: keyof typeof DAY_NOT_GIVEN; message: string };

export interface DayGiven {
  // What is said of it, but for the labels of the missions its run is given.
  told: DayTold;
  // The things at a provider among it, by their ids; and all of it by reference, as a plan made from it is kept with.
  items: string[];
  given: DayPlanGiven;
  // The local date.
  day: string;
}

export const WHERE = "Settings → Your CEO";
export const NOT_ALLOWED = `You have not allowed your CEO to be given what waits for you on Orbit Today. You can, in ${WHERE}.`;

@Injectable()
export class DayReading {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(DayRepository) private readonly repo: DayRepository,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TodayItemRepository) private readonly items: TodayItemRepository,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- whether it may be given anything -----------------------------------------------------------------------------------

  // As it stands, for a page that asks or a check on the way: nothing is recorded.
  async allows(orbitId: string, receiver: CeoDayReceiver): Promise<DayAllowed> {
    const chosen = await this.chosen(orbitId, receiver);
    if (!chosen.ok) return chosen;
    const { verdict, reasonCodes } = await this.policy.preview(this.actor(orbitId, "looked").governance, { ...askOf(receiver), scope: "ACCOUNT" });
    return verdict === "allow" ? chosen : refusedBy(receiver, reasonCodes);
  }

  // For a run that is about to be given it: decided, and on the account's record.
  async grant(orbitId: string, receiver: CeoDayReceiver, correlationId: string): Promise<DayAllowed> {
    const chosen = await this.chosen(orbitId, receiver);
    if (!chosen.ok) return chosen;
    try {
      await this.given(this.actor(orbitId, correlationId), receiver);
      return chosen;
    } catch (err) {
      if (err instanceof DomainError && err.code === "policy_denied") return refusedBy(receiver, (err.details as { reasonCodes?: string[] } | undefined)?.reasonCodes ?? []);
      throw err;
    }
  }

  // The decision itself, for whoever asks: a run, or the owner who allows an AI.
  async given(actor: Actor, receiver: CeoDayReceiver): Promise<void> {
    const { action, resource, params } = askOf(receiver);
    await this.governance.authorize(actor, action, resource, params);
  }

  // Whether the policy lets the CEO prepare plans at all (null: it does, else why not). Nothing is recorded.
  async planning(orbitId: string): Promise<string | null> {
    const { verdict, reasonCodes } = await this.policy.preview(this.actor(orbitId, "looked").governance, { action: "executive.plan.prepare", resource: DAY_PLANS, scope: "ACCOUNT" });
    return verdict === "allow" ? null : `Your company's policy does not let your CEO prepare plans of your day (${reasonCodes.join(", ")}).`;
  }

  // What the owner chose, held against the AI there is.
  private async chosen(orbitId: string, receiver: CeoDayReceiver): Promise<DayAllowed> {
    const settings = await this.repo.settings(orbitId);
    if (settings === null || !settings.readsToday || settings.receiver === null) return { ok: false, code: "off", message: NOT_ALLOWED };
    if (settings.receiver.runtime === receiver.runtime && settings.receiver.connectionId === receiver.connectionId) return { ok: true, settings };
    return { ok: false, code: "runtime_not_allowed", message: `Your CEO runs on another AI connection now (${RUNTIME_LABELS[receiver.runtime]}) than the one you allowed to be given what waits for you. Allow this one in ${WHERE}, or put your CEO back on the other.` };
  }

  private readonly actor = (orbitId: string, correlationId: string): Actor => systemActor(orbitId, EXECUTIVE_ACTOR, correlationId);

  // ---- what it is given -----------------------------------------------------------------------------------------------------

  // The first of what waits for the owner now.
  async read(orbitId: string, settings: KeptDaySettings): Promise<DayGiven> {
    return this.db.snapshot(async () => {
      const now = this.clock.now().getTime();
      const list = await this.board.list(orbitId, now);
      const waiting = waitingFor(list, settings.providers);
      const things = waiting.slice(0, DAY_CONTEXT_LIMITS.things);
      const worth = worthOf(list, settings.providers, await this.board.hidden(orbitId, list, settings.providers));
      const withheld = (await this.connected(orbitId)).filter((p) => !settings.providers.includes(p));
      const { day, timezone } = list.moment;
      return {
        told: { now, timezone, ends: dayEnds(list.preferences, day), things, waited: waiting.length, withheld, unread: worth.behind.map(behindOf), complete: worth.complete, watches: worth.watches, busy: agendaOf(list.entries) },
        items: things.flatMap((e) => e.itemId ?? []),
        given: { keys: things.map((e) => e.view.key), waited: waiting.length, withheld, sources: worth.sources, complete: worth.complete },
        day,
      };
    });
  }

  // How many things there are to give now.
  async count(orbitId: string, settings: KeptDaySettings): Promise<number> {
    return waitingFor(await this.board.list(orbitId, this.clock.now().getTime()), settings.providers).length;
  }

  // Those of these things that may be given now: the owner may see them, and lets the CEO be given work from there.
  async givable(orbitId: string, settings: KeptDaySettings, itemIds: readonly string[]): Promise<Set<string>> {
    if (itemIds.length === 0) return new Set();
    const showing = await this.board.showing(orbitId, itemIds, this.clock.now().getTime());
    return new Set([...showing].filter(([, i]) => settings.providers.includes(i.provider)).map(([id]) => id));
  }

  // Whether what this AI was given may still be used, every thing of it. Inside a transaction that keeps what was written
  // from it, and that held the account's things first: none of them goes before what is kept is there to go with it.
  async stands(orbitId: string, receiver: CeoDayReceiver, itemIds: readonly string[]): Promise<boolean> {
    const allowed = await this.allows(orbitId, receiver);
    if (!allowed.ok) return false;
    const may = await this.givable(orbitId, allowed.settings, itemIds);
    return itemIds.every((id) => may.has(id));
  }

  // Those of these things whose text is kept, but may not be shown now.
  withheld(orbitId: string, itemIds: readonly string[]): Promise<Set<string>> {
    return this.board.withheld(orbitId, itemIds, this.clock.now().getTime());
  }

  hold(orbitId: string): Promise<void> {
    return this.items.hold(orbitId);
  }

  // The providers the owner is connected to now.
  async connected(orbitId: string): Promise<TodayProvider[]> {
    return [...new Set((await this.connections.live(orbitId)).map((c) => c.view.provider))];
  }
}

const askOf = (r: CeoDayReceiver) => ({ action: "executive.today.read", resource: `runtime:${r.runtime}`, params: { runtime: r.runtime, connection: r.connectionId } });

const refusedBy = (r: CeoDayReceiver, reasonCodes: readonly string[]): DayAllowed => ({ ok: false, code: "policy", message: `Your company's policy does not let ${RUNTIME_LABELS[r.runtime]} be given what waits for you (${reasonCodes.join(", ")}).` });

// What waits for the owner of what may be given, their own to do first, each as Orbit Today ranks it. What was only
// delivered to them to read waits for nobody.
export function waitingFor({ entries }: TodayList, providers: readonly TodayProvider[]): Placed[] {
  const chosen = new Set<TodayOrigin>([...providers, "orbit"]);
  const waiting = entries.filter((e) => e.group !== "done" && !e.view.notice && chosen.has(e.view.origin)).sort(byRank);
  return [...waiting.filter(isTheirs), ...waiting.filter((e) => !isTheirs(e))];
}

// How much of the providers' part was read as it should be: the sources of those that are given, no others. With none
// watched there, nothing is known of it.
function worthOf({ sources, cut }: TodayList, providers: readonly TodayProvider[], hidden: number): { sources: DayPlanGiven["sources"]; behind: WatchedSource[]; complete: boolean; watches: boolean } {
  const chosen = sources.filter((s) => providers.includes(s.view.provider));
  const paused = chosen.filter((s) => s.standing === "paused").length;
  const behind = chosen.filter((s) => s.standing !== "paused" && s.standing !== "updated");
  return {
    sources: { watched: chosen.length - paused, updated: chosen.length - paused - behind.length, paused, hidden, behind: behind.map(({ view, standing }) => ({ sourceId: view.id, standing, trouble: view.trouble, lastSuccessAt: view.lastSuccessAt })) },
    behind,
    complete: chosen.length > 0 && behind.length === 0 && paused === 0 && hidden === 0 && !cut,
    watches: chosen.length > 0,
  };
}
