// AN EVENT SOURCE OF AUTOMATION, AS SOMETHING A RESPONSIBILITY WATCHES (0.9.1, ADR 0069). Automation takes the events, checks
// who sent them and keeps each once; here they are only read, from where the last look left off, by whoever knows what that
// kind of source says. A source that is paused or gone takes nothing, and that is said as what it is: nobody would hear of
// anything there.
import { Inject, Injectable } from "@nestjs/common";
import type { EventSourceKind, EventSourceState, ResponsibilitySource } from "@orbit-web/contracts";
import { EventSourceRepository } from "../../automation/infrastructure/sources.repository.js";
import type { Now } from "../domain/evaluation.js";
import type { ToDo } from "../domain/gathering.js";
import type { Found, Occurrence } from "../domain/occurrence.js";
import type { Between, Read, Watch, WorkSource } from "./work-sources.js";

export type OfAutomation = Extract<ResponsibilitySource, { kind: "event_source" }>;
export interface SourceNamed {
  id: string;
  name: string;
  kind: EventSourceKind;
  state: EventSourceState;
}

// What one look takes at most, and what is read at once for a piece of work that is about everything since the last.
export const EVENTS = 100;
export const SINCE_THE_LAST = 1_000;

// Who reads one kind of them. What there is to find is asked of a source that takes what it is sent; how what was found
// stands now is asked whatever its source does by now.
export interface EventReader {
  readonly kinds: readonly EventSourceKind[];
  happened(w: Watch, source: SourceNamed, s: OfAutomation, b: Between): Promise<Read<Found>>;
  standing(w: Watch, source: SourceNamed, s: OfAutomation, b: Between): Promise<Read<Found>>;
  gathered(w: Watch, source: SourceNamed, s: OfAutomation, b: Between): Promise<Read<ToDo>>;
  now(w: Watch, source: SourceNamed, s: OfAutomation, o: Occurrence): Promise<Now>;
}
export const EVENT_READERS = Symbol("EVENT_READERS");

// (An event is a piece of news: nothing becomes so by it that was not so before.)
export const nothingBecomesSo = (b: Between): Promise<Read<Found>> => Promise.resolve({ found: [], until: b.until, cut: false });

const GONE = "An event source it watches is not there any more.";
// Why nothing is heard of a source (null: it takes what it is sent).
export function deaf(source: SourceNamed | undefined): string | null {
  if (source === undefined || source.state === "retired") return GONE;
  return source.state === "paused" ? `The event source ${source.name} is paused: what is sent to it is not taken.` : null;
}

@Injectable()
export class EventSourceSource implements WorkSource<OfAutomation> {
  readonly kind = "event_source";
  // (An event is news once. What is still open is told of again when something is said of it.)
  readonly stays = false;

  constructor(
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(EVENT_READERS) private readonly readers: readonly EventReader[],
  ) {}

  happened(w: Watch, s: OfAutomation, b: Between): Promise<Read<Found>> {
    return this.ask(w, s, (reader, source) => reader.happened(w, source, s, b));
  }
  standing(w: Watch, s: OfAutomation, b: Between): Promise<Read<Found>> {
    return this.ask(w, s, (reader, source) => reader.standing(w, source, s, b));
  }
  gathered(w: Watch, s: OfAutomation, b: Between): Promise<Read<ToDo>> {
    return this.ask(w, s, (reader, source) => reader.gathered(w, source, s, b));
  }

  async now(w: Watch, s: OfAutomation, o: Occurrence): Promise<Now> {
    const source = await this.source(w, s);
    const reader = source === undefined ? undefined : this.reader(source);
    return source === undefined || reader === undefined ? { failing: GONE } : reader.now(w, source, s, o);
  }

  async heardAt(w: Watch, s: OfAutomation): Promise<string | null> {
    return (await this.sources.get(w.orbitId, s.sourceId, new Date(w.now).toISOString()))?.lastEventAt ?? null;
  }

  private async ask<T>(w: Watch, s: OfAutomation, question: (reader: EventReader, source: SourceNamed) => Promise<Read<T>>): Promise<Read<T>> {
    const source = await this.source(w, s);
    const words = deaf(source);
    if (source === undefined || words !== null) return { failing: words ?? GONE };
    const reader = this.reader(source);
    return reader === undefined ? { failing: `Orbit Web does not read ${source.name} for responsibilities.` } : question(reader, source);
  }

  private async source(w: Watch, s: OfAutomation): Promise<SourceNamed | undefined> {
    return (await this.sources.named(w.orbitId, [s.sourceId]))[0];
  }
  private reader(source: SourceNamed): EventReader | undefined {
    return this.readers.find((r) => r.kinds.includes(source.kind));
  }
}
