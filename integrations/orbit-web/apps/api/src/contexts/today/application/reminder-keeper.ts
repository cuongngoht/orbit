// WHO REMINDS A PERSON, AND ONLY OF WHAT HOLDS (Orbit Today, F4). It runs on the server, so a time a person chose comes
// whether a page is open or not. Each look at an account works out anew what it is to be reminded of (domain/reminders.ts)
// and makes the rows say that: what is not wanted any more is taken back. So it does not matter how often it looks, or how
// many servers do.
//
// WHAT IS TOLD WAS LOOKED AT AGAIN FIRST. What waits inside Orbit is read from its owner as it is told. What is at a
// provider is told only when the provider said within the last minutes that it still stands: a little before its time comes
// its source is read, through the same door as any reading. An item that was closed, or is no longer the person's, ends
// its reminder there. One whose source cannot be read is not told and not dropped: it is held, and the person is told that
// the source could not be read (notices.service.ts).
//
// Looking and telling are one transaction that holds the account's events, which every reading holds to write: nothing
// about a thing changes between the two. Nothing here asks a model, and nothing leaves Orbit Web.
//
// An account is looked at every minute, and at once when a reading found something new for it: what somebody wrote is told
// as it comes.
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type { TodayPreferences } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { Placed } from "../domain/ranking.js";
import { STILL_TOLD, wantedReminders, type WantedReminder } from "../domain/reminders.js";
import { TodayBoardReader } from "../infrastructure/board.reader.js";
import { TodayHappeningsReader } from "../infrastructure/happenings.reader.js";
import { TodayPreferencesRepository } from "../infrastructure/preferences.repository.js";
import { TodayReminderRepository, type ScheduledReminder } from "../infrastructure/reminders.repository.js";
import { TodayBoardService, type TodayList } from "./board.service.js";
import { inParallel } from "./provider-refusals.js";
import { TODAY_ACTOR } from "./source-reading.js";
import { TodaySyncRunner } from "./sync-runner.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// How long before its time what a reminder is about is asked for, unless what is known then will still be good when the
// time comes, and at the look that follows it: the answer is there when it is told. And for how long an answer is good.
const AHEAD = 2 * MINUTE;
const LOOKS = MINUTE;
export const FRESH = 5 * MINUTE;
// How long after one was asked for it is asked for again, while nothing says how it stands.
const ASK_AGAIN = 15 * MINUTE;
// Accounts looked at at once.
const AT_ONCE = 4;

const iso = (at: number): string => new Date(at).toISOString();
const sameAs = (r: Pick<WantedReminder, "subject" | "round" | "kind" | "mark">): string => [r.subject, r.round, r.kind, r.mark].join("|");

// Whether what is known of a thing is of these last minutes: of Orbit's own, always.
export const isFresh = (e: Placed, now: number): boolean => e.itemId === null || (e.view.checkedAt !== null && !e.view.unsure && now - Date.parse(e.view.checkedAt) <= FRESH);

@Injectable()
export class TodayReminderKeeper implements OnModuleInit {
  private readonly logger = new Logger("TodayReminders");
  // How often each account's office had changed when it was last looked at: one that has not changed, and has nothing up,
  // needs no look.
  private readonly looked = new Map<string, number>();

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayBoardReader) private readonly kept: TodayBoardReader,
    @Inject(TodayHappeningsReader) private readonly happenings: TodayHappeningsReader,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(TodayReminderRepository) private readonly reminders: TodayReminderRepository,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.runner.onChanged((orbitId) => this.look(orbitId));
  }

  // Looks at every account that something changed for, or that has a reminder up. One that fails is looked at again the
  // next time; the others are not kept waiting.
  async round(): Promise<void> {
    const now = this.clock.now().getTime();
    const accounts = await this.reminders.accounts({ soon: iso(now + AHEAD), overAnHour: iso(now - HOUR), asked: iso(now - ASK_AGAIN) });
    const owed = accounts.filter((a) => a.up || this.looked.get(a.orbitId) !== a.version);
    await inParallel(owed, AT_ONCE, async (a) => {
      try {
        await this.look(a.orbitId);
        this.looked.set(a.orbitId, a.version);
      } catch (err) {
        this.logger.error(`an account's reminders could not be looked at: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  // Makes an account's reminders what they are to be now, tells those whose time has come and that still hold, and asks for
  // what the others are about.
  async look(orbitId: string): Promise<void> {
    const ask = await this.db.tx(async () => {
      await this.reminders.hold(orbitId);
      const now = this.clock.now().getTime();
      const list = await this.board.list(orbitId, now);
      const kept = await this.preferences.get(orbitId);
      const rules = { preferences: list.preferences, ownSince: kept?.remindFrom ?? null, chosen: kept !== null };
      const wanted = wantedReminders(list.entries, await this.happenings.unseen(orbitId, iso(now - STILL_TOLD.chosen)), rules, now);
      await this.takeBack(orbitId, await this.reminders.scheduled(orbitId), wanted, list, now);
      await this.reminders.want(orbitId, wanted, iso(now));
      return this.up(orbitId, list, now);
    });
    await this.askFor(orbitId, ask);
  }

  // The times a person chose with a thing are kept with the plan they are in, in the caller's transaction: they come
  // whatever becomes of this server the next minute.
  async planned(orbitId: string, entry: Placed, preferences: TodayPreferences, now: number): Promise<void> {
    const wanted = wantedReminders([entry], new Map(), { preferences, ownSince: null, chosen: true }, now);
    const names = new Set(wanted.map(sameAs));
    const gone = (await this.reminders.scheduled(orbitId)).filter((r) => r.subject === entry.view.key && (r.kind === "snooze" || r.kind === "slot") && !names.has(sameAs(r)));
    await this.reminders.cancel(orbitId, gone.map((r) => r.id), "planned otherwise", iso(now));
    await this.reminders.want(orbitId, wanted, iso(now));
  }

  // ---- what is not wanted any more ------------------------------------------------------------------------------------------

  private async takeBack(orbitId: string, scheduled: readonly ScheduledReminder[], wanted: readonly WantedReminder[], list: TodayList, now: number): Promise<void> {
    const names = new Set(wanted.map(sameAs));
    const on = new Map(list.entries.map((e) => [e.view.key, e]));
    const by = new Map<string, string[]>();
    for (const r of scheduled) {
      const why = names.has(sameAs(r)) ? null : whyNot(r, on.get(r.subject), list.cut, now);
      if (why !== null) by.set(why, [...(by.get(why) ?? []), r.id]);
    }
    for (const [why, ids] of by) await this.reminders.cancel(orbitId, ids, why, iso(now));
  }

  // ---- what is up -------------------------------------------------------------------------------------------------------------

  // Tells what may be told. Returns the items to be asked for.
  private async up(orbitId: string, list: TodayList, now: number): Promise<string[]> {
    const on = new Map(list.entries.map((e) => [e.view.key, e]));
    const up = (await this.reminders.scheduled(orbitId)).filter((r) => Date.parse(r.dueAt) <= now + AHEAD);
    const holds = (r: ScheduledReminder, at: number): boolean => ((e) => e !== undefined && isFresh(e, at))(on.get(r.subject));
    const [due, soon] = [up.filter((r) => Date.parse(r.dueAt) <= now), up.filter((r) => Date.parse(r.dueAt) > now)];
    const told = await this.reminders.tell(orbitId, due.filter((r) => holds(r, now)).map((r) => r.id), iso(now));
    const ask = [...due.filter((r) => !holds(r, now)), ...soon.filter((r) => !holds(r, Date.parse(r.dueAt) + LOOKS))].filter((r) => r.itemId !== null && (r.askedAt === null || now - Date.parse(r.askedAt) >= ASK_AGAIN));
    await this.reminders.asked(orbitId, ask.map((r) => r.id), iso(now));
    // One that is held is something to see too.
    if (told > 0 || ask.length > 0) await this.outbox.touched(orbitId, ["today"]);
    return ask.flatMap((r) => r.itemId ?? []);
  }

  // Has the sources that find these read, each connection in one reading; of a conversation, that one alone. After the
  // look's own transaction: a reading holds its source before the account's events.
  private async askFor(orbitId: string, itemIds: readonly string[]): Promise<void> {
    const places = await this.kept.places(orbitId, itemIds);
    const asked = { orbitId, reason: "reminder", by: TODAY_ACTOR, correlationId: `today:reminder:${randomUUID()}` } as const;
    const by = new Map<string, Set<string>>();
    for (const p of places.filter((x) => !x.talk)) by.set(p.connectionId, (by.get(p.connectionId) ?? new Set()).add(p.sourceId));
    for (const [connectionId, sourceIds] of by) await this.runner.verify({ ...asked, connectionId, sourceIds: [...sourceIds] });
    for (const p of places.filter((x) => x.talk)) await this.runner.wake({ ...asked, connectionId: p.connectionId, sourceId: p.sourceId, objectKeys: [p.objectKey] });
  }
}

// Why one that is not wanted is taken back. Null: nothing says that what it is about is over -- it cannot be shown now, so
// it is held, for as long as it would be told late.
function whyNot(r: ScheduledReminder, entry: Placed | undefined, cut: boolean, now: number): string | null {
  if (entry !== undefined) return entry.view.done === null ? "not wanted any more" : "it ended";
  if (r.itemId === null) return cut ? null : "it was settled";
  if (!r.open) return "it ended";
  return now - Date.parse(r.dueAt) > STILL_TOLD.chosen ? "nobody could say for a month whether it still held" : null;
}
