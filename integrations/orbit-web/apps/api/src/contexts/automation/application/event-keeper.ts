// AN EVENT, KEPT (0.8.2): whatever source it came from -- an outside system's webhook, Orbit Web's own facts -- one row per
// (source, the event's own id), and ONE evaluation of it queued with it when it was received (an ignored event is kept so
// a replay is known, and evaluated never). Called inside the transaction that takes the event: the row and its evaluation
// commit together, or neither does.
import { Inject, Injectable } from "@nestjs/common";
import type { IgnoredReason } from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { projectPayload } from "../domain/projection.js";
import { IncomingEventRepository, type NewEvent } from "../infrastructure/events.repository.js";
import type { TakingSource } from "../infrastructure/sources.repository.js";

export const EVALUATE_JOB = "trigger.evaluate";

// Something Orbit Web found itself, where a person let it look: a mail that arrived, what somebody wrote in Teams.
export interface Found {
  externalEventId: string;
  eventType: string;
  occurredAt: string;
  // All it says, as a rule may read it.
  fields: Record<string, unknown>;
  bodyKey: string | null;
  causalDepth: number;
  // Why it starts nothing whatever source takes it (null: it may).
  ignored: IgnoredReason | null;
}

// It as an event of one source, under that source as it stands: its fields are its whole body, and a paused source keeps it
// ignored.
export function foundEvent(orbitId: string, src: TakingSource, f: Found): NewEvent {
  const body = JSON.stringify(f.fields);
  const ignoredReason = src.state === "paused" ? "source_paused" : f.ignored;
  return {
    id: randomUUID(),
    accountId: orbitId,
    sourceId: src.id,
    sourceRevision: src.revision,
    externalEventId: f.externalEventId,
    eventType: f.eventType,
    occurredAt: f.occurredAt,
    receivedAt: new Date().toISOString(),
    payloadDigest: createHash("sha256").update(body).digest("hex"),
    payloadBytes: Buffer.byteLength(body),
    bodyKey: f.bodyKey,
    projection: projectPayload(f.fields),
    correlationId: null,
    causalDepth: f.causalDepth,
    state: ignoredReason === null ? "received" : "ignored",
    ignoredReason,
  };
}

@Injectable()
export class EventKeeper {
  constructor(
    @Inject(IncomingEventRepository) private readonly events: IncomingEventRepository,
    @Inject(JobQueue) private readonly jobs: JobQueue,
  ) {}

  // False: the source already has an event under this id -- nothing is kept and nothing is queued.
  async keep(e: NewEvent): Promise<boolean> {
    const created = await this.events.insert(e);
    if (created && e.state === "received") await this.jobs.enqueue(e.accountId, EVALUATE_JOB, e.id, { eventId: e.id });
    return created;
  }
}
