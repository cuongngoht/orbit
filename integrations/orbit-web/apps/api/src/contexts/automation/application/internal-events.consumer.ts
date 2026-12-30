// ORBIT WEB'S OWN FACTS AS EVENTS (0.8.2): a consumer of the account's journal (at least once, applied once) that hands a
// fact an internal source takes -- a mission completed: its root's hand-in accepted by the owner -- to each of the
// account's ACTIVE internal sources of that kind made by the time it happened, as one incoming event of each, kept and
// evaluated as any event is (event-keeper.ts). Nothing here decides anything or makes work: rules do, later, under the
// account's grants and policy.
//
// The event is the fact's own (its id is the journal's), so a fact delivered again is the same event of each source, and
// nothing is queued twice. Registered as any consumer is: it takes what happens from the moment it is first registered,
// and never replays the journal's history. An event one step deeper than its mission is ignored once a chain of automation
// is as deep as one may go (`too_deep`): kept so it is seen, evaluated never. Its fields name the work, never a word of it
// (domain/internal-event.ts).
//
// The other event of such a source, ReviewWaiting, is no fact of the journal: it comes due with time (contexts/pull-reviews),
// and is raised for the one rule it is asked of.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { IntegrationEvent } from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { internalEventOf } from "../domain/internal-event.js";
import { projectPayload } from "../domain/projection.js";
import { MAX_DEPTH } from "../infrastructure/signatures.js";
import { EventSourceRepository } from "../infrastructure/sources.repository.js";
import { EventKeeper } from "./event-keeper.js";

export const INTERNAL_CONSUMER = "automation.internal";

@Injectable()
export class InternalEvents implements OnModuleInit {
  constructor(
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(EventKeeper) private readonly keeper: EventKeeper,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  onModuleInit(): void {
    this.dispatcher.register({ id: INTERNAL_CONSUMER, types: ["MissionCompleted"], handle: (e) => this.take(e) });
  }

  // Runs in the transaction that records the fact as handled: every source's event commits with it, or none does.
  private async take(e: IntegrationEvent): Promise<void> {
    const event = internalEventOf({ id: e.id, type: e.type, occurredAt: e.occurredAt, correlationId: e.correlationId, aggregateType: e.aggregateType, aggregateId: e.aggregateId, payload: e.payload });
    if (event === null) return;
    const sources = await this.sources.internal(e.accountId, event.eventType, event.occurredAt);
    if (sources.length === 0) return;
    const body = JSON.stringify(event.fields);
    const digest = createHash("sha256").update(body).digest("hex");
    const projection = projectPayload(event.fields);
    const tooDeep = event.causalDepth > MAX_DEPTH;
    const at = new Date().toISOString();
    let kept = 0;
    for (const src of sources) {
      const created = await this.keeper.keep({
        id: randomUUID(),
        accountId: e.accountId,
        sourceId: src.id,
        sourceRevision: src.revision,
        externalEventId: event.externalEventId,
        eventType: event.eventType,
        occurredAt: event.occurredAt,
        receivedAt: at,
        payloadDigest: digest,
        payloadBytes: Buffer.byteLength(body),
        bodyKey: null,
        projection,
        correlationId: event.correlationId,
        causalDepth: event.causalDepth,
        state: tooDeep ? "ignored" : "received",
        ignoredReason: tooDeep ? "too_deep" : null,
      });
      if (created) kept += 1;
    }
    if (kept > 0) await this.outbox.touched(e.accountId, ["automation"]);
  }
}
