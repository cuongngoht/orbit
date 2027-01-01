// ONE LOOK AT ONE RESPONSIBILITY (0.9.1, ADR 0069): which of its times came, or what its sources say happened or has become
// so -- each written down once, as something found -- and when it is looked at next. Whether anything is to be done about it
// is asked of each thing found, later and on its own (judging.ts).
//
// A look is taken for a while, and what it finds is written by whoever still has it: the time of the next look, how far each
// source was read and what was found are one transaction. So two servers look once, and one that stops in the middle leaves
// nothing half done: the look is taken over when its time is up, and begins where the last one ended. Sources are read with
// no transaction open.
import { Inject, Injectable } from "@nestjs/common";
import type { ResponsibilityTrigger } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { entered } from "../../shared/infrastructure/company-gate.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { isItsBusiness } from "../domain/evaluation.js";
import { inTurn, looksFrom, nextLook, owed } from "../domain/looks.js";
import { isByHand, type Found, type Occurrence } from "../domain/occurrence.js";
import { covers } from "../domain/responsibility.js";
import { missedOf, TIME, timeFound, timesMissed } from "../domain/time-findings.js";
import { TODAY } from "../domain/today-findings.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { ResponsibilitiesRepository, type Look } from "../infrastructure/responsibilities.repository.js";
import { SourceReadsRepository } from "../infrastructure/source-reads.repository.js";
import { TodayFindings } from "../infrastructure/today-findings.repository.js";
import { OpenFindings, type Since } from "./open-findings.js";
import { ResponsibilityViews } from "./responsibility-views.js";
import { Standings, type Stand } from "./standings.js";
import { Watching, type Watched } from "./watching.js";

// How long a look may take.
const LOOK_MS = 2 * 60_000;
// What came while it looked may have come too late for it.
const SOON_MS = 3_000;
// When what one look had no room for is read, and when one with too much open already looks again.
const MORE_MS = 30_000;
const LATER_MS = 10 * 60_000;
// How much found, and not settled, one responsibility may have before it looks for no more.
const MAX_OPEN = 100;
// How far back something newer may have taken the place of what is read over again.
const OVER_AGAIN_MS = 86_400_000;

const iso = (ms: number): string => new Date(ms).toISOString();
const maybe = (ms: number | null): string | null => (ms === null ? null : iso(ms));
const soonest = (at: readonly number[]): number | null => (at.length === 0 ? null : Math.min(...at));
const BY_ITSELF = { kind: "system", id: "system:autonomy" } as const;

type Timed = Extract<ResponsibilityTrigger, { kind: "time" }>;
// A look that may find something: what is looked at, for whom, and from when on.
interface Taken {
  orbitId: string;
  look: Look;
  s: Stand;
  from: number;
  now: number;
}

@Injectable()
export class Looking {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(SourceReadsRepository) private readonly reads: SourceReadsRepository,
    @Inject(TodayFindings) private readonly today: TodayFindings,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(Watching) private readonly watching: Watching,
    @Inject(OpenFindings) private readonly findings: OpenFindings,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async look(orbitId: string, id: string): Promise<void> {
    const now = this.clock.now().getTime();
    const look = await this.responsibilities.look(orbitId, id, randomUUID(), iso(now), iso(now + LOOK_MS));
    if (look === null) return;
    const r = look.responsibility;
    const s = await this.standings.of(orbitId, r.employeeId, now);
    const granted = covers(await this.responsibilities.authorization(orbitId, r.id), r.digest, now);
    const from = s === null ? null : looksFrom(r, { granted, started: await this.views.started(orbitId, r.id) }, s.state, now);
    const { trigger } = r.document;
    if (s === null || from === null || trigger.kind === "manual") return this.over(orbitId, look, null, now);
    if (from > now) return this.over(orbitId, look, from, now);
    const taken: Taken = { orbitId, look, s, from, now };
    return trigger.kind === "time" ? this.times(taken, trigger) : this.sources(taken);
  }

  // Nobody may look now: not before `until`, whatever comes -- or not at all, before a person changes what is in the way.
  private async over(orbitId: string, look: Look, until: number | null, now: number): Promise<void> {
    await this.db.tx(async () => {
      if (await entered(this.db, orbitId)) await this.responsibilities.looked(orbitId, look, { next: maybe(until), notBefore: maybe(until), stirred: iso(until ?? now), since: null }, iso(now));
    });
  }

  // ---- what comes by the hour ------------------------------------------------------------------------------------------

  private async times({ orbitId, look, s, from, now }: Taken, t: Timed): Promise<void> {
    const r = look.responsibility;
    const zone = s.settings.timezone;
    const { make, missed } = owed(t, s.settings, Date.parse(r.since ?? r.updatedAt), now);
    const next = nextLook(t, { id: r.id, now, from, works: s.settings, since: now, retryAt: null, moreAt: null });
    const since: Since = { orbitId, by: BY_ITSELF, at: iso(now) };
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      if (!(await this.responsibilities.looked(orbitId, look, { next: maybe(next), notBefore: null, stirred: iso(now), since: iso(now) }, iso(now)))) return;
      if (make.length === 0 && missed === null) return;
      const waiting = (await this.occurrences.open(orbitId, r.id)).filter((o) => o.what === TIME && missedOf(o) === null);
      const turn = inTurn(t, waiting.length, make);
      for (const o of waiting.slice(0, turn.drop)) await this.findings.giveWay(since, o, "later_time");
      const found = [...(missed === null ? [] : [timesMissed(r.id, t, zone, missed)]), ...turn.make.map((due) => timeFound(r.id, t, zone, due))];
      for (const f of found) await this.found(orbitId, look, f, since.at);
      await this.outbox.touched(orbitId, ["autonomy"]);
    });
  }

  // ---- what happens, and what becomes so ---------------------------------------------------------------------------------

  private async sources(taken: Taken): Promise<void> {
    const { orbitId, look, s, now } = taken;
    const r = look.responsibility;
    // (What it does not get to is not read, and so not lost: it is there when there is room for it.)
    if ((await this.occurrences.openCount(orbitId, r.id)) >= MAX_OPEN) return this.over(orbitId, look, now + LATER_MS, now);
    const kept = (await this.reads.of(orbitId, [r.id])).get(r.id) ?? [];
    const seen = await this.watching.look({ orbitId, r, e: s.e, works: s.settings, readsToday: s.settings.readsToday, now }, kept);
    await this.db.tx(() => this.keep(taken, seen));
  }

  private async keep({ orbitId, look, s, from, now }: Taken, seen: Watched): Promise<void> {
    const r = look.responsibility;
    const at = iso(now);
    if (!(await entered(this.db, orbitId))) return;
    const retryAt = soonest(seen.sources.flatMap(({ said }) => ("failing" in said ? [Date.parse(said.retryAt)] : [])));
    const more = seen.sources.some(({ said }) => "cut" in said && said.cut);
    const next = nextLook(r.document.trigger, { id: r.id, now, from, works: s.settings, since: now, retryAt, moreAt: more ? now + MORE_MS : null });
    if (!(await this.responsibilities.looked(orbitId, look, { next: maybe(next), notBefore: null, stirred: iso(now + SOON_MS), since: null }, at))) return;
    await this.watching.keep(orbitId, r.id, seen.sources, at);
    // (What has become so is looked at again and again: what is none of its business now may be later, and is not written
    // down before it is.)
    const found = await this.stillKept(orbitId, r.document.trigger.kind === "condition" ? seen.found.filter((f) => isItsBusiness(r.document, f)) : seen.found);
    if ((await this.news(orbitId, look, found, now)) > 0) await this.outbox.touched(orbitId, ["autonomy"]);
  }

  // (What Orbit Today let go of since it was read is not written down here.)
  private async stillKept(orbitId: string, found: readonly Found[]): Promise<Found[]> {
    const kept = await this.today.kept(orbitId, found.flatMap((f) => (f.source === TODAY && f.entry !== null ? [f.entry] : [])));
    return found.filter((f) => f.source !== TODAY || (f.entry !== null && kept.has(f.entry)));
  }

  // What was not found before, written down; what was found about the same thing before, and is open, gives way to it. (That
  // nothing was to be done about it holds only for as long as it stands as it did.)
  private async news(orbitId: string, look: Look, found: readonly Found[], now: number): Promise<number> {
    if (found.length === 0) return 0;
    const { id, document } = look.responsibility;
    const since: Since = { orbitId, by: BY_ITSELF, at: iso(now) };
    const old = await this.outdone(orbitId, id, found, now);
    await this.occurrences.foundAgain(orbitId, id, found.filter((f) => isItsBusiness(document, f)), since.at, BY_ITSELF);
    const open = await this.occurrences.open(orbitId, id);
    let n = 0;
    for (const f of found) {
      if (old.has(`${f.subject}\n${f.round}`) || (await this.found(orbitId, look, f, since.at)) === null) continue;
      n += 1;
      for (const o of open.filter((x) => x.subject === f.subject && x.round !== f.round && !isByHand(x))) await this.findings.giveWay(since, o, "newer");
    }
    return n;
  }

  // What gave way to something newer already. (Only Orbit Web's own journal is read line by line, and some of its lines
  // twice: whatever else is found is found as it stands now, also where it is again what it was before.)
  private async outdone(orbitId: string, id: string, found: readonly Found[], now: number): Promise<Set<string>> {
    const lines = found.filter((f) => f.source === "orbit").map((f) => f.subject);
    return new Set(lines.length === 0 ? [] : (await this.occurrences.gaveWay(orbitId, id, [...new Set(lines)], iso(now - OVER_AGAIN_MS))).map((x) => `${x.subject}\n${x.round}`));
  }

  private found(orbitId: string, { responsibility: r }: Look, f: Found, at: string): Promise<Occurrence | null> {
    return this.occurrences.found(orbitId, { responsibilityId: r.id, employeeId: r.employeeId, revision: r.revision }, f, at);
  }
}
