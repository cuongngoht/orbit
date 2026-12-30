// READING A BRIEFING (Orbit Today, F4), today's or an old one. It kept references, so what it names is looked up as it is
// read: by its title only when the person may see it now. Why things stood as they did then stays as it was.
import { Inject, Injectable } from "@nestjs/common";
import { isLocalDay, TODAY_BRIEFING_LIMITS, type TodayBriefingLine, type TodayBriefingPage, type TodayBriefingSummary, type TodayBriefingView, type TodayChange, type TodayItemView } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { invalid, missing } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { BriefingLine } from "../domain/briefing.js";
import { inDays } from "../domain/due.js";
import { summaryOf, TodayBriefingRepository, type KeptBriefing } from "../infrastructure/briefings.repository.js";
import { TodayHappeningsReader } from "../infrastructure/happenings.reader.js";
import { behindOf, TodayBoardService, type TodayList } from "./board.service.js";

const RESOURCE = "today:briefings";
const BRIEFING = "The briefing";

@Injectable()
export class TodayBriefingsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayHappeningsReader) private readonly happenings: TodayHappeningsReader,
    @Inject(TodayBriefingRepository) private readonly briefings: TodayBriefingRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // The last first. The cursor is the day the page before ended with.
  async list(actor: Actor, cursor: string | undefined): Promise<TodayBriefingPage> {
    const orbitId = await this.reading(actor);
    const from = cursor === undefined || cursor === "" ? null : cursor;
    if (from !== null && !isLocalDay(from)) throw invalid("invalid_request", "cursor must be one a page of this list gave");
    const rows = await this.briefings.before(orbitId, from, TODAY_BRIEFING_LIMITS.page + 1);
    const page = rows.slice(0, TODAY_BRIEFING_LIMITS.page);
    return { briefings: page.map(summaryOf), nextCursor: rows.length > page.length ? (page.at(-1)?.period ?? null) : null, asOf: this.clock.now().toISOString() };
  }

  async one(actor: Actor, period: string): Promise<TodayBriefingView> {
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const b = await this.named(orbitId, period);
      const now = this.clock.now().getTime();
      const list = await this.board.list(orbitId, now);
      const d = b.document;
      const lines = [...d.top, ...d.parts.flatMap((p) => p.lines)];
      const views = await this.board.views(orbitId, list, [...new Set(lines.map((l) => l.key))]);
      const events = await this.happenings.events(orbitId, lines.flatMap((l) => l.events));
      const shown = (l: BriefingLine): TodayBriefingLine => lineOf(l, views.get(l.key) ?? null, events, list.moment.timezone);
      return {
        ...summaryOf(b),
        day: list.moment.day,
        top: d.top.map(shown),
        parts: d.parts.map((p) => ({ ...p, lines: p.lines.map(shown) })),
        sources: { ...d.sources, behind: d.sources.behind.map((s) => ({ ...s, ...namedSource(list, s.sourceId) })) },
        asOf: new Date(now).toISOString(),
      };
    });
  }

  // The person has read it.
  async read(actor: Actor, period: string): Promise<TodayBriefingSummary> {
    const orbitId = await this.reading(actor);
    return this.db.tx(async () => {
      await this.named(orbitId, period);
      if (await this.briefings.read(orbitId, period, this.clock.now().toISOString())) await this.outbox.touched(orbitId, ["today"]);
      return summaryOf(await this.named(orbitId, period));
    });
  }

  private async named(orbitId: string, period: string): Promise<KeptBriefing> {
    const b = isLocalDay(period) ? await this.briefings.get(orbitId, period) : null;
    if (b === null) throw missing(BRIEFING);
    return b;
  }

  private async reading(actor: Actor): Promise<string> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", RESOURCE);
    return actor.command.orbitId;
  }
}

// What happened to a thing says what it is called, so it is shown as the thing itself is: or not at all.
function lineOf(l: BriefingLine, item: TodayItemView | null, events: ReadonlyMap<number, TodayChange>, timezone: string): TodayBriefingLine {
  const changes = item === null || item.origin === "orbit" ? [] : l.events.flatMap((seq) => events.get(seq) ?? []).map((e) => inDays(e, item.origin as Exclude<typeof item.origin, "orbit">, timezone));
  return { key: l.key, tier: l.tier, pinned: l.pinned, due: l.due, item, title: l.title, changes, ended: l.ended, stillSince: l.stillSince };
}

// A source by its name, as it is watched now.
export function namedSource(list: TodayList, sourceId: string): Pick<TodayBriefingView["sources"]["behind"][number], "provider" | "title"> {
  const s = list.sources.find((x) => x.view.id === sourceId);
  return s === undefined ? { provider: null, title: null } : { provider: s.view.provider, title: behindOf(s).title };
}
