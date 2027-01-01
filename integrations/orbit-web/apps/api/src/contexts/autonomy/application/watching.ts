// EVERYTHING ONE RESPONSIBILITY WATCHES, READ TOGETHER (0.9.1, ADR 0069): each of its sources asked in turn, each keeping its
// own place, and one that cannot be read keeping nobody from the others.
import { Inject, Injectable } from "@nestjs/common";
import type { ResponsibilityDocument, ResponsibilitySource } from "@orbit-web/contracts";
import type { Gathered } from "../domain/evaluation.js";
import { gatheringOf, type ToDo } from "../domain/gathering.js";
import { nameOf } from "../domain/listens.js";
import { backoff } from "../domain/looks.js";
import type { Found, Gathering, Occurrence } from "../domain/occurrence.js";
import { SourceReadsRepository, type SourceRead } from "../infrastructure/source-reads.repository.js";
import { WORK_SOURCES, type Answer, type Between, type Read, type Watch, type WorkSource } from "./work-sources.js";

// Something may be written down a moment after something later was: what is read again is found once all the same.
const AGAIN_MS = 5 * 60_000;
const UNWATCHED = { cut: false, readAt: null, failing: null, trueSince: null } as const;

// What one source said, and where that leaves it.
export interface SourceSaid {
  source: string;
  said: (Omit<Answer<unknown>, "found"> & { trueSince: string | null }) | { failing: string; retryAt: string };
}
export interface Watched {
  found: Found[];
  sources: SourceSaid[];
}

const iso = (ms: number): string => new Date(ms).toISOString();

@Injectable()
export class Watching {
  constructor(
    @Inject(WORK_SOURCES) private readonly sources: readonly WorkSource[],
    @Inject(SourceReadsRepository) private readonly reads: SourceReadsRepository,
  ) {}

  // What there is to find: what happened since the last look, or what has become so. Nothing is written (`written`: when
  // things are written down now, by the computer's own time).
  async look(w: Watch, kept: readonly SourceRead[], written: number): Promise<Watched> {
    const { trigger, sources } = w.r.document;
    const out: Watched = { found: [], sources: [] };
    if (trigger.kind !== "event" && trigger.kind !== "condition") return out;
    for (const s of sources) {
      const name = nameOf(s);
      const place = kept.find((k) => k.source === name);
      if (place === undefined) continue;
      const b: Between = { from: place.cut ? place.readUntil : iso(Math.max(Date.parse(place.readFrom), Date.parse(place.readUntil) - AGAIN_MS)), until: iso(written) };
      const read = await this.ask(s, (source) => (trigger.kind === "event" ? source.happened(w, s, b) : source.standing(w, s, b, place.trueSince)));
      out.sources.push({ source: name, said: this.said(w, name, place, read) });
      if (!("failing" in read)) out.found.push(...read.found);
    }
    return out;
  }

  // What there is to do about, for a piece of work that comes by the hour: everything since the last of them (`before`, the
  // newest first), or since it is watched. One source that cannot be read, and there is no answer: what is missing would look
  // like nothing to do. (`kept`, `written`: as for a look.)
  async gather(w: Watch, kept: readonly SourceRead[], before: readonly Gathering[], written: number): Promise<{ gathered: Exclude<Gathered, null>; sources: SourceSaid[] }> {
    const until = iso(written);
    const last = before[0] === undefined ? 0 : Date.parse(before[0].until) - AGAIN_MS;
    const read: Answer<ToDo>[] = [];
    const sources: SourceSaid[] = [];
    for (const s of w.r.document.sources) {
      const name = nameOf(s);
      const place = kept.find((k) => k.source === name) ?? { ...UNWATCHED, source: name, readFrom: until, readUntil: until };
      const answer = await this.ask(s, (source) => source.gathered(w, s, { from: iso(Math.min(written, Math.max(Date.parse(place.readFrom), last))), until }));
      sources.push({ source: name, said: this.said(w, name, place, answer) });
      if (!("failing" in answer)) read.push(answer);
    }
    const failing = sources.flatMap(({ said }) => ("failing" in said ? [said] : []));
    const [first] = failing;
    if (first !== undefined) return { gathered: { failing: first.failing, retryAt: Math.min(...failing.map((f) => Date.parse(f.retryAt))) }, sources };
    return { gathered: gatheringOf(w.r.document, read, before.flatMap((g) => g.items), until), sources };
  }

  // Whether what was found was found somewhere it still watches.
  watches(d: Pick<ResponsibilityDocument, "sources">, o: Pick<Occurrence, "source">): boolean {
    return d.sources.some((s) => nameOf(s) === o.source);
  }

  // Whether what was found is still so.
  async still(w: Watch, o: Occurrence): Promise<boolean> {
    const s = w.r.document.sources.find((x) => nameOf(x) === o.source);
    const source = s === undefined ? undefined : this.of(s);
    return s !== undefined && source !== undefined && source.still(w, s, o);
  }

  // Where a look leaves its sources, in the transaction that keeps what it found.
  async keep(orbitId: string, responsibilityId: string, of: readonly SourceSaid[], at: string): Promise<void> {
    for (const { source, said } of of) {
      if ("failing" in said) await this.reads.failed(orbitId, responsibilityId, source, said.failing, said.retryAt, at);
      else await this.reads.read(orbitId, responsibilityId, source, said, at);
    }
  }

  private of(s: ResponsibilitySource): WorkSource | undefined {
    return this.sources.find((x) => x.kind === s.kind);
  }

  private async ask<T>(s: ResponsibilitySource, question: (source: WorkSource) => Promise<Read<T>>): Promise<Read<T>> {
    const source = this.of(s);
    return source === undefined ? { failing: "Nothing in Orbit Web reads this source for responsibilities yet." } : question(source);
  }

  private said(w: Watch, name: string, place: SourceRead, read: Read<unknown>): SourceSaid["said"] {
    if (!("failing" in read)) return { until: read.until, cut: read.cut, trueSince: read.trueSince ?? null };
    return { failing: read.failing, retryAt: iso(w.now + backoff((place.failing?.times ?? 0) + 1, `${w.r.id}:${name}`)) };
  }
}
