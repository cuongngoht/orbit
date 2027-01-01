// WHAT A PERSON PLANS WITH WHAT WAITS FOR THEM (Orbit Today, F4): pinned and in their order, a time set aside, put off,
// waiting for somebody. It is their own: nothing is written at a provider, no due date moves, and a decision that is put
// off here is still asked for in Needs me and Governance.
//
// A change is made against the plan the person read (If-Match, "0" for a thing nothing was planned with yet), and with the
// account's events held: neither the thing nor its reminders change while it is written.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { checkChangeTodayPlan, checkTodayPins, TODAY_PLAN_LIMITS, type ChangeTodayPlan, type TodayPins, type TodayPlan, type TodayPlanChanged } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { itemIdOf } from "../domain/entry.js";
import { agendaOf, changedPlan, planned } from "../domain/plan.js";
import { placed } from "../domain/ranking.js";
import { TodayPlanRepository } from "../infrastructure/plans.repository.js";
import { TodayReminderRepository } from "../infrastructure/reminders.repository.js";
import { pinnedOn, TodayBoardService, type TodayList } from "./board.service.js";
import { TodayConversationsService } from "./conversations.service.js";
import { TodayReminderKeeper } from "./reminder-keeper.js";

const PINS = "today:pins";

export interface TodayTimeTaken {
  key: string;
  version: number;
  slot: NonNullable<ChangeTodayPlan["slot"]>;
}

@Injectable()
export class TodayPlanService {
  private readonly log = new Logger("TodayPlanService");
  private readonly listeners: ((orbitId: string, itemId: string) => Promise<void>)[] = [];

  constructor(
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayPlanRepository) private readonly plans: TodayPlanRepository,
    @Inject(TodayReminderRepository) private readonly reminders: TodayReminderRepository,
    @Inject(TodayReminderKeeper) private readonly keeper: TodayReminderKeeper,
    @Inject(TodayConversationsService) private readonly conversations: TodayConversationsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Who is told of a thing whose plan its person changed, once that is written. (What they miss of it, they find at the next
  // look of their own: nothing of the person's waits for them.)
  onChanged(listener: (orbitId: string, itemId: string) => Promise<void>): void {
    this.listeners.push(listener);
  }

  async change(actor: Actor, key: string, body: unknown, expected: number): Promise<TodayPlanChanged> {
    const change = accepted(checkChangeTodayPlan(body));
    const changed = await this.command(actor, "today.plan.change", key, async (orbitId, list, now) => {
      const written = await this.write(orbitId, list, key, change, now, expected);
      await this.governance.recorded(actor, "today.plan.change", "today_plan", key, written.plan.version, saidOf(written.plan));
      return written;
    });
    if (isNothing(changed.plan)) await this.letGo(actor, key);
    const itemId = itemIdOf(key);
    if (itemId !== null) await this.tell(actor.command.orbitId, itemId);
    return changed;
  }

  private async tell(orbitId: string, itemId: string): Promise<void> {
    for (const listener of this.listeners) {
      await listener(orbitId, itemId).catch((err: unknown) => this.log.error(`somebody who was told of a plan that changed failed: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  // A conversation stays on the list for as long as its person planned something with it. Nothing is any more: whether
  // something in it still waits for them is looked at.
  private async letGo(actor: Actor, key: string): Promise<void> {
    const { orbitId, actor: by, correlationId } = actor.command;
    const itemId = itemIdOf(key);
    if (itemId !== null) await this.conversations.lookAgain(orbitId, [itemId], { reason: "visit", by, correlationId });
  }

  // The pinned, in the order the person wants them. All of them are named: another page that pinned or unpinned one since
  // is not overruled.
  async order(actor: Actor, body: unknown): Promise<TodayPins> {
    const { keys } = accepted(checkTodayPins(body));
    return this.command(actor, "today.plan.order", PINS, async (orbitId, list, now) => {
      const pinned = pinnedOn(list);
      if (pinned.length !== keys.length || !pinned.every((k) => keys.includes(k))) throw conflictWith("pins_changed", "Something was pinned or unpinned since you read the list: reload and try again.", { pinned });
      await this.plans.ordered(orbitId, keys, new Date(now).toISOString());
      await this.governance.recorded(actor, "today.plan.order", "today_plan", PINS, 1, `${keys.length} pinned`);
      return { keys };
    });
  }

  // Several times set aside at once, as the person takes them from a plan somebody proposed: all of them, or none. Each is
  // set against the version of their own plan of it they read. `taken` says which, once everything is held.
  async setAside(actor: Actor, name: string, subject: string, taken: (list: TodayList, now: number) => Promise<readonly TodayTimeTaken[]>): Promise<void> {
    await this.command(actor, name, subject, async (orbitId, list, now) => {
      for (const { key, version, slot } of await taken(list, now)) await this.write(orbitId, list, key, { slot }, now, version);
    });
  }

  private command<T>(actor: Actor, name: string, subject: string, work: (orbitId: string, list: TodayList, now: number) => Promise<T>): Promise<T> {
    assertPerson(actor, "plans what waits for them");
    const { orbitId } = actor.command;
    return this.governance.command(actor, name, subject, async () => {
      await this.governance.holdChain(actor);
      // What it answers is a look at the list too.
      await this.governance.authorizeRead(actor, "today.read", "today:items");
      await this.governance.authorize(actor, "today.plan.change", subject, { subject });
      await this.reminders.hold(orbitId);
      const now = this.clock.now().getTime();
      const done = await work(orbitId, await this.board.list(orbitId, now), now);
      await this.outbox.touched(orbitId, ["today"]);
      return done;
    });
  }

  private async write(orbitId: string, list: TodayList, key: string, change: ChangeTodayPlan, now: number, expected: number): Promise<TodayPlanChanged> {
    const entry = list.entries.find((e) => e.view.key === key && e.view.done === null);
    // What the person cannot see now, and what is over, is not planned.
    if (entry === undefined) throw missing("The item");
    if (entry.view.plan.version !== expected) throw stale("What you plan with this was changed somewhere else since you read it: reload and try again.");
    if (change.pinned === true && !entry.view.plan.pinned && pinnedOn(list).length >= TODAY_PLAN_LIMITS.pins) throw unprocessable("too_many_pins", `${TODAY_PLAN_LIMITS.pins} things are pinned already: unpin one first.`);
    const before = entry.planned ?? { round: 0, position: null, slot: null, snoozedUntil: null, waitingOn: null, version: expected };
    const plan = changedPlan({ ...before, round: entry.round }, entry.round, change, list.preferences, now, await this.plans.lastPinned(orbitId));
    if (!(await this.plans.save(orbitId, key, entry.itemId, plan, new Date(now).toISOString()))) throw stale("What you plan with this was changed somewhere else since you read it: reload and try again.");
    // They have it in hand: what was told of it is read.
    await this.reminders.readOf(orbitId, key, new Date(now).toISOString());
    const entries = placed(planned(list.entries, new Map([[key, plan]]), now), list.moment);
    const after = entries.find((e) => e.view.key === key) as (typeof entries)[number];
    await this.keeper.planned(orbitId, after, list.preferences, now);
    const agenda = agendaOf(entries);
    const runsInto = agenda.find((a) => a.key === key)?.overlaps ?? [];
    return { key, plan: after.view.plan, overlaps: agenda.filter((a) => runsInto.includes(a.key)) };
  }
}

const isNothing = (p: TodayPlan): boolean => !p.pinned && p.slot === null && p.snoozedUntil === null && p.waitingOn === null;

// What of a plan the account's record says: which of it there is, never what the thing is called or whom it waits for.
function saidOf(p: TodayPlan): string {
  const parts = [p.pinned ? "pinned" : null, p.slot === null ? null : `set aside from ${p.slot.start}`, p.snoozedUntil === null ? null : `put off until ${p.snoozedUntil}`, p.waitingOn === null ? null : "waiting for somebody"];
  return parts.filter((x) => x !== null).join(", ") || "nothing planned";
}
