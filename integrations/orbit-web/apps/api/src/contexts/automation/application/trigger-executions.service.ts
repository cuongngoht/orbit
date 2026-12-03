// TRIGGER EXECUTIONS (0.8.2, Automation › Execution history): what each rule matching each event came to -- a mission, an
// approval asked of the owner, or why nothing was started -- newest first, the owner's to read. One still to be carried
// out shows the background work that carries it out; one Orbit Web gave up on (its dispatch failed every try) is tried
// again only by a person's act, recorded on the account's chain.
import { Inject, Injectable } from "@nestjs/common";
import { isWorkforceId, TRIGGER_EXECUTION_STATES, type TriggerExecutionPage, type TriggerExecutionView } from "@orbit-web/contracts";
import type { Row } from "../../../infra/db/db.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing } from "../../shared/domain.js";
import { JobQueue, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { TriggerExecutionRepository, viewOf } from "../infrastructure/executions.repository.js";
import { idFilter, nextCursorOf, pageOf, stateFilter } from "./paging.js";
import { DISPATCH_JOB } from "./trigger-dispatch.service.js";

const EXECUTION = "Execution";

const jobView = (j: JobRecord | undefined): TriggerExecutionView["job"] => (j === undefined ? null : { id: j.id, state: j.state, attempts: j.attempts, lastError: j.lastError });

@Injectable()
export class TriggerExecutionsService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(TriggerExecutionRepository) private readonly executions: TriggerExecutionRepository,
  ) {}

  // Newest first, a page at a time -- of one rule, of one event, or in one state.
  async page(orbitId: string, q: { ruleId?: unknown; eventId?: unknown; state?: unknown; cursor?: unknown; limit?: unknown }): Promise<TriggerExecutionPage> {
    const ruleId = idFilter(q.ruleId);
    const eventId = idFilter(q.eventId);
    const state = stateFilter(q.state, TRIGGER_EXECUTION_STATES);
    const { limit, cursor } = pageOf(q);
    if (ruleId === false || eventId === false) return { items: [], nextCursor: null };
    const rows = await this.executions.page(orbitId, { ruleId, eventId, state, cursor, limit: limit + 1 });
    const items = await this.withJobs(orbitId, rows.slice(0, limit));
    const last = items.at(-1);
    return { items, nextCursor: nextCursorOf(rows.length > limit, last === undefined ? undefined : { at: last.createdAt, id: last.id }) };
  }

  async get(orbitId: string, id: string): Promise<TriggerExecutionView> {
    const r = isWorkforceId(id) ? await this.executions.view(orbitId, id) : null;
    if (r === null) throw missing(EXECUTION);
    const [view] = await this.withJobs(orbitId, [r]);
    return view as TriggerExecutionView;
  }

  // An execution Orbit Web gave up on carrying out, tried again -- a person's act.
  async retry(actor: Actor, id: string): Promise<TriggerExecutionView> {
    assertPerson(actor, "has an automation's work tried again");
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "trigger_execution.retry", id, async () => {
      const x = isWorkforceId(id) ? await this.executions.locked(orbitId, id) : null;
      if (x === null) throw missing(EXECUTION);
      await this.governance.authorize(actor, "automation.configure", id, { subject: `trigger_execution:${id}` });
      if (x.state !== "pending") throw conflictWith("execution_decided", "This execution is decided already: only one Orbit Web gave up on carrying out is tried again.");
      const job = (await this.jobs.byKeys(orbitId, DISPATCH_JOB, [id])).get(id);
      if (job?.state !== "dead") throw conflictWith("execution_not_given_up", "Orbit Web is still carrying this execution out: it is tried again only once Orbit Web gave up on it.");
      await this.jobs.requeue(actor.governance, orbitId, job.id);
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "trigger_execution.retry", "trigger_execution", id, x.version, `dispatch tried again after ${job.attempts} attempt(s)`);
    });
    return this.get(orbitId, id);
  }

  // Each execution as it is shown: a pending one with the background work that carries it out.
  private async withJobs(orbitId: string, rows: Row[]): Promise<TriggerExecutionView[]> {
    const pending = rows.filter((r) => String(r.state) === "pending").map((r) => String(r.id));
    const jobs = await this.jobs.byKeys(orbitId, DISPATCH_JOB, pending);
    return rows.map((r) => viewOf(r, String(r.state) === "pending" ? jobView(jobs.get(String(r.id))) : null));
  }
}
