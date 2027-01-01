// WHO ELSE AN EVENT IS FOR (0.9.1, ADR 0069), beside the rules: whoever watches its source is told that something came, in the
// transaction that asks the rules about it -- by the names of the source and the event alone. What it was is read by whoever
// may, when they get to it. (Automation knows of no one who listens: they register themselves as the application starts.)
import { Injectable } from "@nestjs/common";

export interface EventCame {
  orbitId: string;
  sourceId: string;
  eventId: string;
}
export type EventListener = (e: EventCame) => Promise<void>;

@Injectable()
export class EventListeners {
  private readonly listeners: EventListener[] = [];

  on(listener: EventListener): void {
    this.listeners.push(listener);
  }

  async came(e: EventCame): Promise<void> {
    for (const listener of this.listeners) await listener(e);
  }
}
