// WHO MAKES THE BRIEFING OF A DAY (Orbit Today, F4): the server, once for each working day the person has one, at the hour
// they chose -- a durable job, so one that is due is made though the server stopped, and one that was made is not made
// again: the briefing and what is due next are written together, and the briefing's own row says that the day has had it,
// however long ago its job was cleared away.
//
// After a while away only the newest that is owed is made. It asks no provider and no model: it says what is known, and
// how much of it there is.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { TodayCoverage } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { OfficeGovernance, systemActor } from "../../shared/application/commands.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { briefingOf, SETTLED_KEPT_MS, type BriefingDocument } from "../domain/briefing.js";
import type { Period } from "../domain/day.js";
import { owedBriefing } from "../domain/preferences.js";
import { TodayBriefingRepository, type KeptBriefing, type NewBriefing } from "../infrastructure/briefings.repository.js";
import { TodayHappeningsReader } from "../infrastructure/happenings.reader.js";
import { TodayPreferencesRepository, type KeptPreferences } from "../infrastructure/preferences.repository.js";
import { TodayBoardService, type TodayList } from "./board.service.js";
import { TODAY_ACTOR } from "./source-reading.js";

export const TODAY_BRIEFING_JOB = "today.briefing";

const HOUR = 3_600_000;
// Accounts given their job in one round: the rest a minute later.
const A_ROUND = 200;
// How often it begins anew because the person changed how their day runs meanwhile.
const TRIES = 5;

const iso = (at: number): string => new Date(at).toISOString();

@Injectable()
export class TodayBriefingMaker implements OnModuleInit {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayHappeningsReader) private readonly happenings: TodayHappeningsReader,
    @Inject(TodayBriefingRepository) private readonly briefings: TodayBriefingRepository,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: TODAY_BRIEFING_JOB, of: "account", deadlineMs: 60_000, handle: (job) => this.make(job.accountId) });
  }

  // Gives every account whose briefing is due its job. The key is the briefing's, and the hour's: a job that died does not
  // stand in the way of the next hour's.
  async round(): Promise<void> {
    const now = this.clock.now().getTime();
    for (const { orbitId, dueAt } of await this.preferences.briefingsDue(iso(now), A_ROUND)) await this.jobs.enqueue(orbitId, TODAY_BRIEFING_JOB, `${dueAt}:${Math.floor(now / HOUR)}`, {});
  }

  // Makes the briefing an account is owed, if it is owed one, and says when the next is due.
  async make(orbitId: string): Promise<void> {
    for (let i = 0; i < TRIES; i += 1) {
      const now = this.clock.now().getTime();
      const p = await this.preferences.get(orbitId);
      if (p === null || p.nextBriefingAt === null || Date.parse(p.nextBriefingAt) > now) return;
      const { owed, next } = owedBriefing(p.preferences, Date.parse(p.scheduleFrom), now, await this.preferences.lastPeriod(orbitId));
      const b = owed === null ? null : await this.written(orbitId, owed, p.preferences.timezone, now);
      if (await this.keep(orbitId, p, b, next)) return;
    }
    throw new Error("how the account's day runs changed again and again while its briefing was made");
  }

  // Keeps it with what is due next. False: the person changed how their day runs since it was begun.
  private keep(orbitId: string, p: KeptPreferences, b: NewBriefing | null, next: Period | null): Promise<boolean> {
    const actor = systemActor(orbitId, TODAY_ACTOR, `today:briefing:${b?.period ?? "none"}`);
    return this.db.tx(async () => {
      await this.governance.holdChain(actor);
      const now = await this.preferences.get(orbitId, true);
      if (now === null || now.version !== p.version || now.nextBriefingAt !== p.nextBriefingAt) return false;
      await this.preferences.briefed(orbitId, { nextBriefingAt: next === null ? null : iso(next.at), scheduleFrom: b?.dueAt ?? p.scheduleFrom });
      const id = b === null ? null : await this.briefings.insert(orbitId, b);
      if (b === null || id === null) return true;
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.briefing.make", "today_briefing", id, 1, `${b.period}: ${b.document.needsYou} for the person, ${b.document.complete ? "everything read" : "not everything read"}`);
      return true;
    });
  }

  // What it says, from one look at everything.
  private written(orbitId: string, owed: Period, timezone: string, now: number): Promise<NewBriefing> {
    return this.db.snapshot(async () => {
      const before = await this.briefings.newest(orbitId);
      const list = await this.board.list(orbitId, now, before === null ? {} : { doneSince: Date.parse(before.madeAt) - SETTLED_KEPT_MS });
      const upTo = await this.happenings.upTo(orbitId);
      const document = briefingOf({ ...(await this.since(orbitId, list, before)), staleDays: list.preferences.staleDays, ...said(await this.board.coverage(orbitId, list)), watched: list.sources.map((s) => ({ id: s.view.id, shown: s.proven })), upTo, now });
      return { period: owed.period, timezone, dueAt: iso(owed.at), madeAt: iso(now), first: before === null, document, upTo };
    });
  }

  // Everything it can speak of, and what happened to it since a briefing could last show it.
  private async since(orbitId: string, list: TodayList, before: KeptBriefing | null) {
    const seen = Object.fromEntries(list.sources.flatMap(({ view: { id }, proven }) => (proven && before !== null && id in before.document.seen ? [[id, before.document.seen[id] as number]] : [])));
    const news = await this.happenings.news(orbitId, seen);
    const on = new Set(list.entries.map((e) => e.itemId));
    const entries = [...list.entries, ...(await this.board.older(orbitId, list, [...news.keys()].filter((id) => !on.has(id))))];
    const lastMoved = await this.happenings.lastMoved(orbitId, entries.flatMap((e) => (e.itemId === null || e.view.done !== null ? [] : [e.itemId])));
    return { entries, news, lastMoved, before: before === null ? null : { madeAt: before.madeAt, seen: before.document.seen, own: before.document.own } };
  }
}

const said = (c: TodayCoverage): Pick<BriefingDocument, "sources" | "complete"> => ({
  sources: { watched: c.sources, updated: c.updated, paused: c.paused, hidden: c.hidden, behind: c.behind.map(({ sourceId, standing, trouble, lastSuccessAt }) => ({ sourceId, standing, trouble, lastSuccessAt })) },
  complete: c.complete,
});
