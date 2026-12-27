// READING ONE SOURCE (Orbit Today, F2): what of a repository or a project is the person's now, and what became of what was.
//
// A PASS goes through every page of one kind of thing (a stream: a repository's issues, its pull requests, a project's work
// items). Each page is asked for outside any transaction, and written with the place of the next one in ONE: what is kept
// and where to go on from never disagree, whatever stops the reading. A pass that stopped goes on where it stood while
// that is recent, and starts again otherwise.
//
// ONLY A WHOLE PASS SAYS WHAT IS MISSING, and missing is not gone: each object that was found before and is on no page is
// asked for by its id, and what that answer says is concluded (domain/observation.ts) -- closed, given to somebody else,
// reviewed, moved, not to be seen any more, or not to be read just now.
//
// SOMETIMES ONLY SOME THINGS OF IT ARE TO BE READ: the provider said that something was written in a conversation, one is
// about to be told of, its person came to look (wakes.repository.ts). Each is asked for by its id, whether it was known or
// not, and nothing is said of the rest. A reading of everything brings them too.
//
// Whatever a reading writes, it writes while it still holds the source (its lease's holder, checked with the source's row
// held): a person who pauses, removes or disconnects it, and a reading that took it over, end this one there.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { STREAMS_OF, type TodayStream, type TodayTrouble } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { OfficeGovernance, systemActor } from "../../shared/application/commands.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { firstSight, gone, heard, isStale, read, saysNothingNew, unread, type Asked, type Conclusion, type KnownItem, type Observation, type Settled, type Since } from "../domain/observation.js";
import { afterFailure } from "../domain/pace.js";
import { reasonOf, sourceTitle, streamOfObject } from "../domain/scopes.js";
import { TodayItemRepository, type FoundIn } from "../infrastructure/items.repository.js";
import { TodayKeepings } from "../infrastructure/keepings.repository.js";
import { TodayRunRepository, type SyncRun } from "../infrastructure/runs.repository.js";
import { TodaySourceRepository, type SourceStream, type TodaySource } from "../infrastructure/sources.repository.js";
import { TodayWakeRepository, type Wake } from "../infrastructure/wakes.repository.js";
import type { SignInInUse } from "./connection-access.js";
import type { KnownObject, ProviderIdentity, ScopeReader, StreamPage } from "./provider.port.js";
import { isAccessLost, ofTheSignIn, troubleOf } from "./provider-refusals.js";

const MINUTE = 60_000;
// How long a reading holds its source for, from its last word: as long as the job it is part of may run.
export const LEASE_MS = 6 * MINUTE;
// A pass that stopped goes on where it stood for this long: later, the pages before that place are too old to count.
const RESUME_MS = 15 * MINUTE;
// The provider's word that a list has not changed is taken for a day: then everything is read again.
const UNCHANGED_FOR_MS = 24 * 60 * MINUTE;
// How many of those a pass did not list are asked for by their id in one reading (the others in the next).
const SETTLED_AT_ONCE = 100;
// How long a thing that was read by itself rests before it is again: what is asked of it meanwhile is one reading then.
export const WAKE_REST_MS = 30_000;
// One of them that could not be read: everything of its source is read again this much later.
const MISSED_MS = 2 * MINUTE;

const iso = (at: number): string => new Date(at).toISOString();

// Orbit Web's own readings, as the actor of what they come to.
export const TODAY_ACTOR = "system:today";

// A source is not this reading's any more: nothing more is written of it.
class NoLongerHeld extends Error {}

// This reading of one source.
export interface Reading {
  run: SyncRun;
  source: TodaySource;
  // Everything of it, or only what is to be read by itself.
  whole: boolean;
  // The word this reading holds it by.
  holder: string;
  who: ProviderIdentity;
  use: SignInInUse;
  // How often it is read, in minutes.
  every: number;
  // When the run ends, by this process's clock: the source is left where it stands then.
  until: number;
}

@Injectable()
export class SourceReading {
  private readonly logger = new Logger("TodaySync");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayWakeRepository) private readonly wakes: TodayWakeRepository,
    @Inject(TodayItemRepository) private readonly items: TodayItemRepository,
    @Inject(TodayRunRepository) private readonly runs: TodayRunRepository,
    @Inject(TodayKeepings) private readonly keepings: TodayKeepings,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private now = (): string => this.clock.now().toISOString();

  // Reads it, and writes what came of it. Only what is the whole sign-in's is thrown: nothing else would fare better.
  async read(r: Reading): Promise<void> {
    const { run, source } = r;
    const began = this.now();
    try {
      const reader = await r.use.provider.open(r.use.profile, { ...source.view, member: source.member }, r.who, { ...r.use.ask, brief: !r.whole });
      await this.writing(r, () => this.sources.renamed(run.orbitId, source.view.id, reader.scope, this.now()));
      const asked = await this.wakes.toRead(run.orbitId, source.view.id, r.whole ? null : began, SETTLED_AT_ONCE);
      let whole = true;
      for (const stream of r.whole ? STREAMS_OF[source.view.kind] : []) {
        const done = await this.pass(r, reader, stream);
        if (done === "out of time") return await this.left(r);
        whole = done === "whole" && whole;
      }
      const missed = await this.woken(r, reader, asked, began);
      await this.over(r, { whole, asked, missed, began });
    } catch (err) {
      await this.notRead(r, err);
    }
  }

  // It is over, and so is what was to be read by itself -- but for what was asked for while it read: the run takes that up
  // once more. The run's word on the source is written first: whoever asks for something of it meanwhile waits for that
  // row, so either it is seen here, or the run is asked again.
  private over(r: Reading, o: { whole: boolean; asked: readonly Wake[]; missed: boolean; began: string }): Promise<void> {
    const { orbitId } = r.run;
    const { id } = r.source.view;
    return this.db.tx(async () => {
      const now = this.clock.now().getTime();
      const held = r.whole ? await this.sources.wasRead(orbitId, id, r.holder, o.whole, o.began) : await this.sources.released(orbitId, id, r.holder);
      if (!held) throw new NoLongerHeld();
      if (o.missed) await this.sources.due(orbitId, [id], iso(now + MISSED_MS));
      await this.runs.sourceEnded(r.run, id, "completed", null, iso(now));
      await this.wakes.settled(orbitId, id, o.asked, iso(now), WAKE_REST_MS);
      if (r.whole) await this.wakes.rested(orbitId, id, iso(now - WAKE_REST_MS));
      if (await this.wakes.areDue(orbitId, id, iso(now))) await this.runs.again(r.run, id);
    });
  }

  // What was to be read by itself and this reading has not come to: each is asked for by its id, as what it is. True: one
  // of them could not be read.
  private async woken(r: Reading, reader: ScopeReader, asked: readonly Wake[], began: string): Promise<boolean> {
    const { orbitId } = r.run;
    const { connectionId, kind } = r.source.view;
    const already = await this.items.readSince(orbitId, connectionId, asked.map((w) => w.objectKey), began);
    const left = asked.map((w) => w.objectKey).filter((key) => !already.has(key));
    // Since when each is the person's: what they did of it in that time is what ended it.
    const known = await this.items.known(orbitId, connectionId, left);
    const objects = left.map((objectKey) => {
      const round = known.get(objectKey)?.round;
      return { objectKey, roundStartedAt: round?.open === true ? round.startedAt : null };
    });
    let missed = false;
    for (const stream of STREAMS_OF[kind]) missed = (await this.byId(r, reader, stream, objects.filter((o) => streamOfObject(o.objectKey) === stream))) || missed;
    return missed;
  }

  // True: one of them could not be read.
  private async byId(r: Reading, reader: ScopeReader, stream: TodayStream, objects: readonly KnownObject[]): Promise<boolean> {
    if (objects.length === 0) return false;
    const { pass } = await this.sources.stream(r.run.orbitId, r.source.view.id, stream);
    const askedAt = this.now();
    const answers = await reader.settle(stream, objects);
    return this.writing(r, async () => {
      const { changed, unsettled } = await this.settled(this.foundIn(r, stream), answers, { askedAt, pass, now: this.now() });
      await this.told(r, { pages: 0, seen: answers.length, changed });
      return unsettled > 0;
    });
  }

  // ---- one pass over one stream ---------------------------------------------------------------------------------------

  // "whole": everything that was there before and is on no page was asked for too.
  private async pass(r: Reading, reader: ScopeReader, stream: TodayStream): Promise<"whole" | "listed" | "out of time"> {
    const before = await this.sources.stream(r.run.orbitId, r.source.view.id, stream);
    const at = this.foundIn(r, stream);
    let place = await this.placeOf(r, at, before);
    for (;;) {
      if (Date.now() >= r.until) return "out of time";
      const askedAt = this.now();
      const page = await this.page(reader, stream, place, before);
      if (page === "from the start") {
        place = this.fresh(place, null);
        continue;
      }
      place = await this.keep(r, at, stream, place, before, page, await this.since(r, reader, stream, page), askedAt);
      if (place.cursor === null) break;
    }
    return (await this.settle(r, reader, stream, at, place.pass)) ? "whole" : "listed";
  }

  // Where this reading begins: where the last one stopped, or the first page of the next pass -- asked for as "unless it
  // is still the list you had" when that list says everything of what was found there.
  private async placeOf(r: Reading, at: FoundIn, s: SourceStream): Promise<SourceStream> {
    const now = this.clock.now().getTime();
    if (s.cursor !== null && s.readAt !== null && now - Date.parse(s.readAt) < RESUME_MS) return s;
    const { lastFullAt } = r.source.view;
    const recent = lastFullAt !== null && now - Date.parse(lastFullAt) < UNCHANGED_FOR_MS;
    return this.fresh(s, s.etag !== null && s.cursor === null && recent && (await this.items.listSaysAll(at)) ? s.etag : null);
  }

  private fresh(s: SourceStream, etag: string | null): SourceStream {
    return { ...s, pass: s.pass + 1, passStartedAt: this.now(), cursor: null, etag };
  }

  // One page. A place kept from a reading before that the provider no longer knows is no failure: the pass starts again.
  private async page(reader: ScopeReader, stream: TodayStream, place: SourceStream, before: SourceStream): Promise<StreamPage | null | "from the start"> {
    try {
      return await reader.page(stream, { cursor: place.cursor, etag: place.etag });
    } catch (err) {
      const resumed = place.cursor !== null && place.pass === before.pass && place.cursor === before.cursor;
      if (resumed && err instanceof ProviderError && err.problem === "refused") return "from the start";
      throw err;
    }
  }

  // When each that is new, or changed, became the person's: nothing is asked of one that is as it was.
  private async since(r: Reading, reader: ScopeReader, stream: TodayStream, page: StreamPage | null): Promise<Map<string, Since>> {
    if (page === null || page.found.length === 0) return new Map();
    const known = await this.items.known(r.run.orbitId, r.source.view.connectionId, page.found.map((o) => o.objectKey));
    const asOpen = (o: Observation): boolean => {
      const k = known.get(o.objectKey);
      return k !== undefined && k.round.open && k.facts.revision === o.facts.revision;
    };
    return reader.since(stream, page.found.filter((o) => !asOpen(o)));
  }

  // One page's objects, and the place after it.
  private keep(r: Reading, at: FoundIn, stream: TodayStream, place: SourceStream, before: SourceStream, page: StreamPage | null, since: Map<string, Since>, askedAt: string): Promise<SourceStream> {
    return this.writing(r, async () => {
      const now = this.now();
      const cursor = page?.next ?? null;
      const next: SourceStream = { ...place, cursor, etag: page === null ? place.etag : page.etag, lastSuccessAt: cursor === null ? now : place.lastSuccessAt, readAt: now };
      const n = page === null ? { seen: await this.items.seenAgain(at, place.pass, askedAt, now), changed: 0 } : await this.found(at, page.found, { askedAt, since, readBefore: before.lastSuccessAt !== null, pass: place.pass, now });
      await this.sources.advanced(r.run.orbitId, r.source.view.id, stream, next, before.cursor !== null && place.pass > before.pass && place.cursor === null, now);
      await this.told(r, { pages: 1, ...n });
      return next;
    });
  }

  private async found(at: FoundIn, list: readonly Observation[], a: { askedAt: string; since: Map<string, Since>; readBefore: boolean; pass: number; now: string }): Promise<{ seen: number; changed: number }> {
    const known = await this.items.known(at.orbitId, at.connectionId, list.map((o) => o.objectKey));
    const [seen, over, older]: [string[], string[], string[]] = [[], [], []];
    const same: { id: string; order: number }[] = [];
    let changed = 0;
    for (const given of list) {
      const k = known.get(given.objectKey);
      const { o, asked } = beside(given, k, { askedAt: a.askedAt, since: a.since.get(given.objectKey) ?? null, readBefore: a.readBefore, reason: at.reason, elsewhere: false });
      if (k === undefined) {
        // One in which nothing waits for them, and in which nothing did here before, is nothing to them.
        if (o.standing !== "mine") continue;
        seen.push(await this.items.insert(at, o, firstSight(o, asked), a.askedAt, a.now));
        changed += 1;
      } else if (isStale(k, o.facts, a.askedAt)) {
        older.push(k.id);
      } else {
        const c = read(k, o, asked);
        (c.status === "open" ? seen : over).push(k.id);
        changed += await this.concluded(at, k, c, same, a.askedAt, a.now);
      }
    }
    await this.items.verified(at.orbitId, same, a.askedAt, a.now);
    await this.items.matched(at, seen, a.pass, a.now);
    await this.items.unmatched(at, over);
    await this.items.listed(at, older, a.pass);
    return { seen: list.length, changed };
  }

  // Writes what was concluded of a known object -- or leaves it for the one write of all that said nothing new. Returns 1
  // when it changed.
  private async concluded(at: FoundIn, k: KnownItem, c: Conclusion, same: { id: string; order: number }[], askedAt: string, now: string): Promise<number> {
    if (saysNothingNew(k, c)) {
      if (c.facts !== null) same.push({ id: k.id, order: c.facts.order });
      return 0;
    }
    await this.items.update(at, k, c, askedAt, now);
    return 1;
  }

  // ---- what is on no page ---------------------------------------------------------------------------------------------

  // Asks for each by its id. True: nothing is left that a whole pass did not explain.
  private async settle(r: Reading, reader: ScopeReader, stream: TodayStream, at: FoundIn, pass: number): Promise<boolean> {
    const absent = await this.items.absent(at, pass, SETTLED_AT_ONCE + 1);
    if (absent.length === 0) return true;
    const askedAt = this.now();
    const answers = await reader.settle(stream, absent.slice(0, SETTLED_AT_ONCE));
    return this.writing(r, async () => {
      const { changed, unsettled } = await this.settled(at, answers, { askedAt, pass, now: this.now() });
      await this.told(r, { pages: 0, seen: 0, changed });
      const whole = unsettled === 0 && absent.length <= SETTLED_AT_ONCE;
      if (!whole) await this.sources.forgetList(at.orbitId, at.sourceId, stream);
      return whole;
    });
  }

  // What came of asking for objects by their ids. One nobody knew was asked for because something happened in it: when it
  // is the person's, this is where it is first seen.
  private async settled(at: FoundIn, answers: readonly Settled[], a: { askedAt: string; pass: number; now: string }): Promise<{ changed: number; unsettled: number }> {
    const known = await this.items.known(at.orbitId, at.connectionId, answers.map((s) => s.objectKey));
    const elsewhere = await this.items.elsewhere(at, [...known.values()].map((k) => k.id));
    const [still, ended]: [string[], string[]] = [[], []];
    const same: { id: string; order: number }[] = [];
    let changed = 0;
    let unsettled = 0;
    for (const s of answers) {
      const k = known.get(s.objectKey);
      if (k === undefined) {
        if (s.read === null) unsettled += s.gone === null ? 1 : 0;
        const first = s.read === null ? null : beside(s.read, k, { askedAt: a.askedAt, since: null, readBefore: true, reason: at.reason, elsewhere: false });
        if (first === null || first.o.standing !== "mine") continue;
        still.push(await this.items.insert(at, first.o, firstSight(first.o, first.asked), a.askedAt, a.now));
        changed += 1;
        continue;
      }
      const other = elsewhere.has(k.id);
      if (s.read === null && s.gone === null) {
        // Neither open nor closed is claimed, and it is asked for again the next time.
        changed += await this.concluded(at, k, unread(k), same, a.askedAt, a.now);
        unsettled += 1;
      } else if (s.read === null) {
        ended.push(k.id);
        changed += await this.concluded(at, k, gone(k, s.gone, other), same, a.askedAt, a.now);
      } else if (isStale(k, s.read.facts, a.askedAt)) {
        unsettled += 1;
      } else {
        const moved = await this.movedTo(at, s.movedTo);
        const { o, asked } = beside(moved === null ? s.read : { ...s.read, standing: "mine" }, k, { askedAt: a.askedAt, since: null, readBefore: true, reason: at.reason, elsewhere: other });
        const c = read(k, o, asked);
        if (moved !== null) await this.items.matched({ ...at, sourceId: moved.id }, [k.id], moved.pass, a.now);
        // A conversation they keep on their list is still theirs here, whatever waits in it.
        const here = o.standing === "mine" || (asked.waits !== null && c.status === "open");
        (here && moved === null ? still : ended).push(k.id);
        changed += await this.concluded(at, k, c, same, a.askedAt, a.now);
      }
    }
    await this.items.verified(at.orbitId, same, a.askedAt, a.now);
    await this.items.matched(at, still, a.pass, a.now);
    await this.items.unmatched(at, ended);
    return { changed, unsettled };
  }

  // The source of the same connection that watches the place an object moved to, and how far that one's readings are: the
  // object is that source's to follow from now on.
  private async movedTo(at: FoundIn, scopeKey: string | null): Promise<{ id: string; pass: number } | null> {
    const id = scopeKey === null ? null : await this.sources.watching(at.orbitId, at.connectionId, scopeKey);
    return id === null ? null : { id, pass: (await this.sources.stream(at.orbitId, id, "work_items")).pass };
  }

  // ---- how it ended -----------------------------------------------------------------------------------------------------

  private async notRead(r: Reading, err: unknown): Promise<void> {
    const { run, source } = r;
    if (err instanceof NoLongerHeld) return this.runs.sourceEnded(run, source.view.id, "skipped", null, this.now());
    if (ofTheSignIn(err)) {
      await this.left(r);
      throw err;
    }
    if (err instanceof ProviderError && isAccessLost(troubleOf(err))) return this.lost(r, troubleOf(err));
    if (!(err instanceof ProviderError)) this.logger.error(`a source could not be read: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    await this.failed(r, err instanceof ProviderError ? troubleOf(err) : { code: "internal", message: "Orbit Web could not keep what it read here. It is tried again." }, err instanceof ProviderError ? err.retryAfterMs : null);
  }

  // It goes on where it stands, as soon as the connection is read again. What was to be read by itself still is.
  private async left(r: Reading): Promise<void> {
    await this.db.tx(async () => {
      if (r.whole) await this.sources.letGo(r.run.orbitId, r.source.view.id, r.holder, this.now());
      else await this.sources.released(r.run.orbitId, r.source.view.id, r.holder);
      await this.runs.sourceLeft(r.run, r.source.view.id);
    });
  }

  // Tried again sooner than its interval, later each time; said the first time it fails, not each time it still does.
  private async failed(r: Reading, why: TodayTrouble, pauseMs: number | null): Promise<void> {
    const { run, source, holder } = r;
    await this.db.tx(async () => {
      const now = this.clock.now().getTime();
      const failures = await this.sources.wasNotRead(run.orbitId, source.view.id, holder, why, afterFailure(now, r.every, source.view.failures + 1, pauseMs), this.now());
      await this.runs.sourceEnded(run, source.view.id, failures > 0 ? "failed" : "skipped", failures > 0 ? why : null, this.now());
      if (failures === 1) await this.outbox.touched(run.orbitId, ["today"]);
    });
  }

  // The provider no longer lets this identity read it: it is not read until a person says so, and nothing it alone found
  // is shown.
  private async lost(r: Reading, why: TodayTrouble): Promise<void> {
    const { run, source, holder } = r;
    const { orbitId } = run;
    const actor = systemActor(orbitId, TODAY_ACTOR, run.correlationId);
    await this.db.tx(async () => {
      await this.governance.holdChain(actor);
      const held = await this.sources.held(orbitId, source.view.id, holder, this.now());
      await this.runs.sourceEnded(run, source.view.id, held ? "failed" : "skipped", held ? why : null, this.now());
      if (!held) return;
      await this.sources.stop(orbitId, source.view.id, "access_lost", why, this.now());
      await this.keepings.accessLost(orbitId, [source.view.id], this.now());
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.source.access_lost", "today_source", source.view.id, source.view.version + 1, sourceTitle(source.view));
    });
  }

  // ---- writing -----------------------------------------------------------------------------------------------------------

  // One transaction of this reading, while it holds the source: the source's row first, then the account's items.
  private writing<T>(r: Reading, work: () => Promise<T>): Promise<T> {
    return this.db.tx(async () => {
      const until = new Date(this.clock.now().getTime() + LEASE_MS).toISOString();
      if (!(await this.sources.held(r.run.orbitId, r.source.view.id, r.holder, until))) throw new NoLongerHeld();
      await this.items.hold(r.run.orbitId);
      return work();
    });
  }

  private async told(r: Reading, n: { pages: number; seen: number; changed: number }): Promise<void> {
    await this.runs.progressed(r.run, r.source.view.id, n);
    if (n.changed > 0) await this.outbox.touched(r.run.orbitId, ["today"]);
  }

  private foundIn(r: Reading, stream: TodayStream): FoundIn {
    const { id, connectionId, provider } = r.source.view;
    return { orbitId: r.run.orbitId, provider, connectionId, sourceId: id, reason: reasonOf(r.source.view.kind, stream) };
  }
}

// An answer beside what is known of its object: of a conversation, that says what waits in it.
function beside(given: Observation, known: KnownItem | undefined, a: Omit<Asked, "waits">): { o: Observation; asked: Asked } {
  const { observation, waits, since } = heard(given, known);
  return { o: observation, asked: { ...a, since: since ?? a.since, waits } };
}
