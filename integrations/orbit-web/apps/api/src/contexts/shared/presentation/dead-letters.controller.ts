// WHAT ORBIT WEB GAVE UP ON (0.8.2), the owner's to look at and to try again: an event a consumer of the office failed
// to handle at its last attempt, a background job that failed every try. Each is kept with its reason; trying it again
// is a person's act, recorded on the account's chain -- never an automation's, never an external system's.
//
//   GET  /api/office/dead-letters           the account's dead deliveries and dead jobs, newest first
//   POST /api/office/dead-letters/requeue   { kind: "delivery", consumerId, eventId } | { kind: "job", jobId }
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post } from "@nestjs/common";
import { checkRequeueDeadLetter, type DeadLetters } from "@orbit-web/contracts";
import { accepted, notFound } from "../../../common/errors.js";
import { assertPerson, ownerActor } from "../application/commands.js";
import { EventDispatcher } from "../infrastructure/consumers.js";
import { JobQueue } from "../infrastructure/jobs.js";

@Controller()
export class DeadLettersController {
  constructor(
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(JobQueue) private readonly jobs: JobQueue,
  ) {}

  @Get("office/dead-letters")
  async list(): Promise<DeadLetters> {
    const accountId = ownerActor().command.orbitId;
    const [deliveries, jobs] = [await this.dispatcher.dead(accountId), await this.jobs.dead(accountId)];
    return { deliveries, jobs: jobs.map((j) => ({ id: j.id, kind: j.kind, attempts: j.attempts, error: j.lastError, createdAt: j.createdAt, failedAt: j.updatedAt })) };
  }

  @Post("office/dead-letters/requeue")
  @HttpCode(HttpStatus.OK)
  async requeue(@Body() body: unknown): Promise<{ requeued: true }> {
    const actor = ownerActor();
    assertPerson(actor, "has work Orbit Web gave up on tried again");
    const req = accepted(checkRequeueDeadLetter(body));
    const accountId = actor.command.orbitId;
    const done = req.kind === "delivery" ? await this.dispatcher.requeue(actor.governance, accountId, req.consumerId, req.eventId) : (await this.jobs.requeue(actor.governance, accountId, req.jobId)) !== null;
    if (!done) throw notFound(req.kind === "delivery" ? "That dead delivery" : "That dead job");
    return { requeued: true };
  }
}
