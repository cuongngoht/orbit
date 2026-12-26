// WHAT ORBIT HAS TO TELL A PERSON (Orbit Today, F4): the reminders that were told and not read, those that could not be
// checked, and the newest briefing until it is read. All of it is looked up as it stands: a reminder of something that was
// handled since says nothing any more, and one of something the person may not see now says no more than where it is from.
import { Inject, Injectable } from "@nestjs/common";
import { checkReadTodayReminders, TODAY_NOTICES_SHOWN, type TodayChange, type TodayNotices, type TodayOrigin, type TodayReminderKind, type TodayReminderView, type TodaySourceStanding } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { Db } from "../../../infra/db/db.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { inDays } from "../domain/due.js";
import type { Placed } from "../domain/ranking.js";
import { TodayBoardReader } from "../infrastructure/board.reader.js";
import { TodayBriefingRepository } from "../infrastructure/briefings.repository.js";
import { TodayHappeningsReader } from "../infrastructure/happenings.reader.js";
import { TodayReminderRepository, type KeptReminder, type ScheduledReminder } from "../infrastructure/reminders.repository.js";
import { behindOf, TodayBoardService, type TodayList, type WatchedSource } from "./board.service.js";
import { isFresh } from "./reminder-keeper.js";

const RESOURCE = "today:reminders";
// More than a person leaves unread; what is older than these is on the list all the same.
const UNREAD = 500;
// While it is being asked for, one whose time has just come is not said to be unknown.
const ASKING_MS = 5 * 60_000;
const READABLE: readonly TodaySourceStanding[] = ["updated", "reading", "late"];
// What is told for something that happened: its mark is the number of that event.
const OF_AN_EVENT: readonly TodayReminderKind[] = ["changed", "message"];

@Injectable()
export class TodayNoticesService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayBoardReader) private readonly kept: TodayBoardReader,
    @Inject(TodayHappeningsReader) private readonly happenings: TodayHappeningsReader,
    @Inject(TodayReminderRepository) private readonly reminders: TodayReminderRepository,
    @Inject(TodayBriefingRepository) private readonly briefings: TodayBriefingRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async notices(actor: Actor): Promise<TodayNotices> {
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const now = this.clock.now().getTime();
      const list = await this.board.list(orbitId, now);
      const on = new Map(list.entries.map((e) => [e.view.key, e]));
      const told = (await this.reminders.unread(orbitId, UNREAD)).filter((r) => stands(on.get(r.subject), r));
      const shown = told.slice(0, TODAY_NOTICES_SHOWN);
      const held = (await this.reminders.scheduled(orbitId)).filter((r) => r.open && Date.parse(r.dueAt) <= now && !((e) => e !== undefined && isFresh(e, now))(on.get(r.subject)));
      const changes = await this.happenings.events(orbitId, [...shown, ...held].flatMap((r) => (OF_AN_EVENT.includes(r.kind) ? [Number(r.mark)] : [])));
      const newest = await this.briefings.newest(orbitId);
      return {
        day: list.moment.day,
        timezone: list.moment.timezone,
        reminders: shown.map((r) => viewOf(r, on.get(r.subject), list, changes, null)),
        unread: new Set(told.map((r) => r.subject)).size,
        unchecked: await this.unchecked(orbitId, held, on, list, changes, now),
        briefing: newest === null || newest.readAt !== null ? null : { id: newest.id, period: newest.period },
        asOf: new Date(now).toISOString(),
      };
    });
  }

  // Their time has come, and their source has not answered since: with which source that is.
  private async unchecked(orbitId: string, held: readonly ScheduledReminder[], on: ReadonlyMap<string, Placed>, list: TodayList, changes: ReadonlyMap<number, TodayChange>, now: number): Promise<TodayReminderView[]> {
    const foundBy = await this.kept.foundBy(orbitId, held.flatMap((r) => r.itemId ?? []));
    const views = held.map((r) => {
      const sources = list.sources.filter((s) => foundBy.get(r.itemId ?? "")?.includes(s.view.id));
      // One that can be read is being read, or will be: only when none can, that is why.
      const why = sources.every((s) => !READABLE.includes(s.standing)) ? sources[0] : undefined;
      return viewOf(r, on.get(r.subject), list, changes, { why, any: sources[0] });
    });
    return views.filter((v) => v.behind !== null || now - Date.parse(v.dueAt) > ASKING_MS).slice(0, TODAY_NOTICES_SHOWN);
  }

  async read(actor: Actor, body: unknown): Promise<TodayNotices> {
    const { ids } = accepted(checkReadTodayReminders(body));
    const orbitId = await this.reading(actor);
    await this.db.tx(async () => {
      if ((await this.reminders.read(orbitId, ids, this.clock.now().toISOString())) > 0) await this.outbox.touched(orbitId, ["today"]);
    });
    return this.notices(actor);
  }

  private async reading(actor: Actor): Promise<string> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", RESOURCE);
    return actor.command.orbitId;
  }
}

// What it was told of is still the person's, this time it is.
const stands = (e: Placed | undefined, r: KeptReminder): boolean => e !== undefined && e.view.done === null && e.round === r.round;

// `held`: of one that is not told, the source that keeps it so (why), and one that it is from.
function viewOf(r: KeptReminder, e: Placed | undefined, list: TodayList, changes: ReadonlyMap<number, TodayChange>, held: { why?: WatchedSource; any?: WatchedSource } | null): TodayReminderView {
  const from = held?.why ?? held?.any;
  const origin: TodayOrigin = e?.view.origin ?? from?.view.provider ?? "orbit";
  const change = OF_AN_EVENT.includes(r.kind) && e !== undefined ? changes.get(Number(r.mark)) : undefined;
  return {
    id: r.id,
    kind: r.kind,
    key: r.subject,
    origin,
    label: e?.view.label ?? null,
    title: e?.view.title ?? null,
    place: e?.view.place ?? (from === undefined ? null : behindOf(from).title),
    at: r.kind === "snooze" || r.kind === "slot" || r.kind === "review_wait" ? r.mark : null,
    due: r.kind === "due_soon" || r.kind === "overdue" ? (e?.view.due ?? null) : null,
    change: change === undefined || origin === "orbit" ? null : inDays(change, origin, list.moment.timezone),
    dueAt: r.dueAt,
    toldAt: r.toldAt,
    behind: held?.why === undefined ? null : behindOf(held.why),
  };
}
