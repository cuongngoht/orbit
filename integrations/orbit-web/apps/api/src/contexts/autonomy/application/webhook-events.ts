// A GENERIC WEBHOOK, AS SOMETHING A RESPONSIBILITY WATCHES (0.9.1, ADR 0069): each of its events is one thing found, with what
// it said in its sender's own fields. Nobody else here knows what those mean: what happened, happened.
import { Inject, Injectable } from "@nestjs/common";
import { IncomingEventRepository } from "../../automation/infrastructure/events.repository.js";
import type { Now } from "../domain/evaluation.js";
import { askedFields, ofWebhook } from "../domain/event-findings.js";
import type { ToDo } from "../domain/gathering.js";
import type { Found } from "../domain/occurrence.js";
import { EVENTS, nothingBecomesSo, SINCE_THE_LAST, type EventReader, type OfAutomation, type SourceNamed } from "./event-sources.js";
import { readTo, type Between, type Read, type Watch } from "./work-sources.js";

@Injectable()
export class WebhookEvents implements EventReader {
  readonly kinds = ["generic_webhook"] as const;

  constructor(@Inject(IncomingEventRepository) private readonly events: IncomingEventRepository) {}

  async happened(w: Watch, source: SourceNamed, _s: OfAutomation, b: Between): Promise<Read<Found>> {
    const { found, to } = await this.taken(w, source, b, EVENTS);
    return { ...to, found: found.map((f) => (w.replay === true ? { ...f.found, toldAt: f.at } : f.found)) };
  }
  standing(_w: Watch, _source: SourceNamed, _s: OfAutomation, b: Between): Promise<Read<Found>> {
    return nothingBecomesSo(b);
  }
  async gathered(w: Watch, source: SourceNamed, _s: OfAutomation, b: Between): Promise<Read<ToDo>> {
    const { found, to } = await this.taken(w, source, b, SINCE_THE_LAST);
    return { ...to, found: found.map(({ found: { correlationId: _c, ...item }, at }) => ({ item, newsAt: at })) };
  }
  now(): Promise<Now> {
    return Promise.resolve({ so: true });
  }

  private async taken(w: Watch, source: SourceNamed, b: Between, page: number): Promise<{ found: { found: Found; at: string }[]; to: ReturnType<typeof readTo> }> {
    const asked = askedFields(w.r.document.conditions);
    const taken = await this.events.heard(w.orbitId, source.id, b.from, b.until, page);
    return { found: taken.map((e) => ({ found: ofWebhook(e, source, asked), at: e.receivedAt })), to: readTo(taken.map((e) => e.receivedAt), page, b) };
  }
}
