// EVERYTHING ONE RESPONSIBILITY WATCHES, READ TOGETHER (0.9.1, ADR 0069): each of its sources asked in turn, each keeping its
// own place, and one that cannot be read keeping nobody from the others.
import { Inject, Injectable } from "@nestjs/common";
import type { ResponsibilityDocument, ResponsibilitySource } from "@orbit-web/contracts";
import { isItsBusiness, type Gathered, type Now } from "../domain/evaluation.js";
import { sortOut, type AtIt, type Said, type SortedOut } from "../domain/gathering.js";
import { nameOf, writtenAt, type WrittenAt } from "../domain/listens.js";
import { backoff } from "../domain/looks.js";
import type { Found, Gathering, Item, Occurrence } from "../domain/occurrence.js";
import { doesEach } from "../domain/purpose.js";
import { SourceReadsRepository, type SourceRead } from "../infrastructure/source-reads.repository.js";
import { OwnDoing } from "./own-doing.js";
import { whoseOf, WORK_SOURCES, type Answer, type Between, type Read, type Watch, type WorkSource } from "./work-sources.js";

// Something may be written down a moment after something later was: what is read again is found once all the same.
const AGAIN_MS = 5 * 60_000;
// What a person has it look for while nobody watches: what came in the day before.
const A_DAY_MS = 86_400_000;
const UNWATCHED = { cut: false, readAt: null, failing: null, missing: null, trueSince: null } as const;
const UNREAD = "Nothing in Orbit Web reads this source for responsibilities yet.";

// What one source said, from when on it was asked, and where that leaves it.
export interface SourceSaid {
  source: string;
  from: string;
  said: (Omit<Answer<unknown>, "found"> & { trueSince: string | null; missing: string | null }) | { failing: string; retryAt: string };
}
export interface Watched {
  found: Found[];
  sources: SourceSaid[];
}
// What there is to do about, and what became of each thing its sources say there is (none, where one of them could not say).
export interface GatheredUp {
  gathered: Exclude<Gathered, null>;
  things: SortedOut["things"];
  sources: SourceSaid[];
}

const iso = (ms: number): string => new Date(ms).toISOString();
const nowOf = (w: Watch): WrittenAt => ({ clock: iso(w.now), computer: new Date().toISOString() });

@Injectable()
export class Watching {
  constructor(
    @Inject(WORK_SOURCES) private readonly sources: readonly WorkSource[],
    @Inject(SourceReadsRepository) private readonly reads: SourceReadsRepository,
    @Inject(OwnDoing) private readonly own: OwnDoing,
  ) {}

  // What there is to find: what happened since the last look, or what has become so. Nothing is written.
  async look(w: Watch, kept: readonly SourceRead[]): Promise<Watched> {
    const { trigger, sources } = w.r.document;
    const out: Watched = { found: [], sources: [] };
    const now = nowOf(w);
    if (trigger.kind !== "event" && trigger.kind !== "condition") return out;
    for (const s of sources) {
      const name = nameOf(s);
      const place = kept.find((k) => k.source === name);
      if (place === undefined) continue;
      const b: Between = { from: place.cut ? place.readUntil : iso(Math.max(Date.parse(place.readFrom), Date.parse(place.readUntil) - AGAIN_MS)), until: writtenAt(name, now), since: place.readFrom };
      const read = await this.ask(s, (source) => (trigger.kind === "event" ? source.happened(w, s, b) : source.standing(w, s, b, place.trueSince)));
      out.sources.push({ source: name, from: b.from, said: this.said(w, name, place, read) });
      if (!("failing" in read)) out.found.push(...(await this.known(w, s, read.found)));
    }
    return out;
  }

  // What its sources' places would be, had it watched them for so long (`back`, in milliseconds).
  watchedFor(w: Watch, back: number): SourceRead[] {
    const from = { clock: iso(w.now - back), computer: iso(Date.now() - back) };
    return w.r.document.sources.map(nameOf).map((source) => ({ ...UNWATCHED, source, readFrom: writtenAt(source, from), readUntil: writtenAt(source, from) }));
  }

  // What it would have found by now (`w.replay`), had it watched from these places on: what its sources told since, a page after
  // the other, and at most so many of each.
  async lookBack(w: Watch, places: readonly SourceRead[], pages: number): Promise<Watched> {
    const found: Found[] = [];
    const said = new Map<string, SourceSaid>();
    let next = [...places];
    for (let n = 0; n < pages && next.length > 0; n += 1) {
      const seen = await this.look(w, next);
      found.push(...seen.found);
      for (const s of seen.sources) said.set(s.source, { ...s, from: said.get(s.source)?.from ?? s.from });
      next = next.flatMap((p) => {
        const of = said.get(p.source)?.said;
        return of !== undefined && "cut" in of && of.cut ? [{ ...p, readUntil: of.until, cut: true }] : [];
      });
    }
    return { found, sources: [...said.values()] };
  }

  // When anything was heard last of each of its sources.
  async heardAt(w: Watch): Promise<Map<string, string | null>> {
    const heard = new Map<string, string | null>();
    for (const s of w.r.document.sources) heard.set(nameOf(s), (await this.of(s)?.heardAt(w, s)) ?? null);
    return heard;
  }

  // What there is to do about, for a piece of work that is about whatever there is: everything since the last of them
  // (`before`, the newest first), or since it is watched, but for what somebody is at already (`atIt` says who). One source
  // that cannot be read, and there is no answer: what is missing would look like nothing to do.
  async gather(w: Watch, kept: readonly SourceRead[], before: readonly Gathering[], atIt: (things: readonly Item[]) => Promise<AtIt>): Promise<GatheredUp> {
    const d = w.r.document;
    const now = nowOf(w);
    const read: Said[] = [];
    const sources: SourceSaid[] = [];
    for (const s of d.sources) {
      const name = nameOf(s);
      const until = writtenAt(name, now);
      const place = kept.find((k) => k.source === name) ?? { ...UNWATCHED, source: name, readFrom: iso(Date.parse(until) - A_DAY_MS), readUntil: until };
      const last = before[0]?.next[name];
      const from = last === undefined ? place.readFrom : iso(Math.min(Date.parse(until), Math.max(Date.parse(place.readFrom), Date.parse(last) - AGAIN_MS)));
      const answer = await this.ask(s, (source) => source.gathered(w, s, { from, until, since: place.readFrom }));
      sources.push({ source: name, from, said: this.said(w, name, place, answer) });
      if ("failing" in answer) continue;
      const items = await this.known(w, s, answer.found.map((f) => f.item));
      read.push({ source: name, found: answer.found.map((f, i) => ({ item: items[i] as Item, newsAt: f.newsAt })), until: answer.until, stays: this.of(s)?.stays === true });
    }
    const failing = sources.flatMap(({ said }) => ("failing" in said ? [said] : []));
    const [first] = failing;
    if (first !== undefined) return { gathered: { failing: first.failing, retryAt: Math.min(...failing.map((f) => Date.parse(f.retryAt))) }, things: [], sources };
    // (What waited for somebody else is asked about again where it is still its responsibility's to do.)
    const waited = (before[0]?.waits ?? []).filter((t) => this.watches(d, t.item));
    const things = doesEach(d.kind) ? [...read.flatMap((s) => s.found), ...waited].map((t) => t.item).filter((i) => isItsBusiness(d, i)) : [];
    const { gathering, things: all } = sortOut(d, read, { had: before.flatMap((g) => g.items), waited }, await atIt(things), now.clock);
    return { gathered: gathering, things: all, sources };
  }

  // Whether what was found was found somewhere it still watches: in a source of it, and in one of the repositories it names.
  watches(d: Pick<ResponsibilityDocument, "sources">, o: Pick<Occurrence, "source" | "repositories">): boolean {
    const s = d.sources.find((x) => nameOf(x) === o.source);
    return s !== undefined && (s.kind === "orbit" || o.repositories.length === 0 || o.repositories.some((id) => s.repositories.includes(id)));
  }

  // How what was found stands now, by where it was found.
  async now(w: Watch, o: Occurrence): Promise<Now> {
    const s = w.r.document.sources.find((x) => nameOf(x) === o.source);
    const source = s === undefined ? undefined : this.of(s);
    return s === undefined || source === undefined ? { failing: UNREAD } : source.now(w, s, o);
  }

  // Where a look leaves its sources, in the transaction that keeps what it found.
  async keep(orbitId: string, responsibilityId: string, of: readonly SourceSaid[], at: string): Promise<void> {
    for (const { source, said } of of) {
      if ("failing" in said) await this.reads.failed(orbitId, responsibilityId, source, said.failing, said.retryAt, at);
      else await this.reads.read(orbitId, responsibilityId, source, said, at);
    }
  }

  // What was found at a provider, each as what it came of makes it. (Of its own work Orbit Web knows that by itself.)
  private async known<T extends Item>(w: Watch, s: ResponsibilitySource, found: readonly T[]): Promise<readonly T[]> {
    return s.kind === "orbit" ? found : this.own.marked(w.orbitId, whoseOf(w), found, w.now);
  }

  private of(s: ResponsibilitySource): WorkSource | undefined {
    return this.sources.find((x) => x.kind === s.kind);
  }

  private async ask<T>(s: ResponsibilitySource, question: (source: WorkSource) => Promise<Read<T>>): Promise<Read<T>> {
    const source = this.of(s);
    return source === undefined ? { failing: UNREAD } : question(source);
  }

  private said(w: Watch, name: string, place: SourceRead, read: Read<unknown>): SourceSaid["said"] {
    if (!("failing" in read)) return { until: read.until, cut: read.cut, trueSince: read.trueSince ?? null, missing: read.missing ?? null };
    return { failing: read.failing, retryAt: iso(w.now + backoff((place.failing?.times ?? 0) + 1, `${w.r.id}:${name}`)) };
  }
}
