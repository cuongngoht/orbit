// AN EVENT SOURCE OF AUTOMATION, AS SOMETHING A RESPONSIBILITY WATCHES (0.9.1, ADR 0069). Automation takes the events, checks
// who sent them and keeps each once; here they are only read, from where the last look left off. A source that is paused or
// gone takes nothing, and that is said as what it is: nobody would hear of anything there.
import { Inject, Injectable } from "@nestjs/common";
import type { EventSourceKind, ResponsibilitySource } from "@orbit-web/contracts";
import { IncomingEventRepository, type EventHeard } from "../../automation/infrastructure/events.repository.js";
import { EventSourceRepository } from "../../automation/infrastructure/sources.repository.js";
import { askedFields, ofWebhook } from "../domain/event-findings.js";
import type { ToDo } from "../domain/gathering.js";
import type { Found } from "../domain/occurrence.js";
import { readTo, type Between, type Read, type Watch, type WorkSource } from "./work-sources.js";

type OfAutomation = Extract<ResponsibilitySource, { kind: "event_source" }>;
interface Named {
  id: string;
  name: string;
  kind: EventSourceKind;
}

// What one look takes at most, and what is read at once for a piece of work that is about everything since the last.
const EVENTS = 100;
const SINCE_THE_LAST = 1_000;
const NOTHING_BECOMES_SO = (b: Between): Read<Found> => ({ found: [], until: b.until, cut: false });

@Injectable()
export class EventSourceSource implements WorkSource<OfAutomation> {
  readonly kind = "event_source";

  constructor(
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(IncomingEventRepository) private readonly events: IncomingEventRepository,
  ) {}

  async happened(w: Watch, s: OfAutomation, b: Between): Promise<Read<Found>> {
    const read = await this.taken(w, s, b, EVENTS);
    return "failing" in read ? read : { ...read.to, found: read.found.map((f) => f.found) };
  }

  // (An event is a piece of news: nothing becomes so by it that was not so before.)
  standing(_w: Watch, _s: OfAutomation, b: Between): Promise<Read<Found>> {
    return Promise.resolve(NOTHING_BECOMES_SO(b));
  }

  async gathered(w: Watch, s: OfAutomation, b: Between): Promise<Read<ToDo>> {
    const read = await this.taken(w, s, b, SINCE_THE_LAST);
    return "failing" in read ? read : { ...read.to, found: read.found.map(({ found: { entry: _e, correlationId: _c, ...item }, at }) => ({ item, newsAt: at })) };
  }

  still(): Promise<boolean> {
    return Promise.resolve(true);
  }

  private async taken(w: Watch, s: OfAutomation, b: Between, page: number): Promise<{ found: { found: Found; at: string }[]; to: ReturnType<typeof readTo> } | { failing: string }> {
    const [source] = await this.sources.named(w.orbitId, [s.sourceId]);
    if (source === undefined || source.state === "retired") return { failing: "An event source it watches is not there any more." };
    if (source.state === "paused") return { failing: `The event source ${source.name} is paused: what is sent to it is not taken.` };
    if (source.kind !== "generic_webhook") return { failing: `Orbit Web does not read ${source.name} for responsibilities yet.` };
    const taken = await this.events.heard(w.orbitId, s.sourceId, b.from, b.until, page);
    return { found: this.found(w, source, taken), to: readTo(taken.map((e) => e.receivedAt), page, b) };
  }

  private found(w: Watch, source: Named, taken: readonly EventHeard[]): { found: Found; at: string }[] {
    const asked = askedFields(w.r.document.conditions);
    return taken.map((e) => ({ found: ofWebhook(e, source, asked), at: e.receivedAt }));
  }
}
