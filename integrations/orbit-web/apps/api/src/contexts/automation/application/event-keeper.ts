// AN EVENT, KEPT (0.8.2): whatever source it came from -- an outside system's webhook, Orbit Web's own facts -- one row per
// (source, the event's own id), and ONE evaluation of it queued with it when it was received (an ignored event is kept so
// a replay is known, and evaluated never). Called inside the transaction that takes the event: the row and its evaluation
// commit together, or neither does.
import { Inject, Injectable } from "@nestjs/common";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { IncomingEventRepository, type NewEvent } from "../infrastructure/events.repository.js";

export const EVALUATE_JOB = "trigger.evaluate";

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
