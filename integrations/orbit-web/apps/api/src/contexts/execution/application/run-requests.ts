// What the Work context asks of Execution, in ITS transaction (synchronous port): write the durable intent of a new
// attempt of an assignment (with the claim, a revision, an answer, a resume), and ask a live run to stop. The worker does
// the rest after commit: admission, the sandbox, the CLI. Nothing here starts a process, and no transaction is held
// open while anything runs.
import { Inject, Injectable } from "@nestjs/common";
import { schedulingClassOf, type ExecutionProfile, type RunPurpose } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import type { RaisedEvent } from "../../shared/domain.js";
import { RunRepository, type RunRecord } from "../infrastructure/runs.repository.js";
import { ResourcesService } from "./resources.service.js";

@Injectable()
export class RunRequests {
  constructor(
    @Inject(RunRepository) private readonly runs: RunRepository,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
  ) {}

  // THE ADMISSION FENCE (0.8.2): a transaction that makes a review ready -- a part handing in, a lead deciding -- takes
  // it FIRST, before any other lock, so an admission pass (which holds the capacity row for its whole transaction) sees
  // that change wholly before it or wholly after it, and never admits new work into the capacity a review it could not
  // yet see needs.
  fence(): Promise<void> {
    return this.resources.admissionFence();
  }

  // A new attempt of the assignment under `fence`. Returns the event that says so (the caller writes it to the outbox).
  // The attempt asked for before it and not started is cancelled; one started and not ended (one that handed in and is
  // ending, say, or a paused one still stopping) is asked to stop -- and admission starts the new one only once it has
  // ended, as it starts none beside another live run of its employee.
  // `purpose`: why it exists, typed (contracts/scheduling.ts) -- admission orders it by the class that follows from it.
  // `wake`: the same, in words (kept on it, shown with it). `own`: its employee began the work by itself and nobody waits for
  // it (0.9.1). (Whether its mission is critical is the mission's to say, whoever asks for the attempt.)
  async request(o: { orbitId: string; assignmentId: string; missionId: string; employeeId: string; fence: number; priority: number; execution: ExecutionProfile; purpose: RunPurpose; wake?: string; own?: boolean }): Promise<RaisedEvent> {
    await this.stop(o.orbitId, o.assignmentId, "replaced");
    const attemptNo = (await this.runs.attempts(o.orbitId, o.assignmentId)) + 1;
    const id = randomUUID();
    const schedulingClass = schedulingClassOf({ purpose: o.purpose, attemptNo, own: o.own, critical: await this.runs.isCritical(o.orbitId, o.missionId) });
    await this.runs.insert({ id, orbitId: o.orbitId, assignmentId: o.assignmentId, employeeId: o.employeeId, attemptNo, fence: o.fence, requested: { ...o.execution }, priority: o.priority, at: new Date().toISOString(), wake: o.wake ?? null, purpose: o.purpose, schedulingClass });
    return { type: "RunRequested", aggregateType: "run", aggregateId: id, aggregateVersion: 1, missionId: o.missionId, payload: { assignmentId: o.assignmentId, attemptNo, fence: o.fence, purpose: o.purpose, schedulingClass, ...(o.wake !== undefined ? { wake: o.wake.slice(0, 200) } : {}) } };
  }

  // Another place among everything of the account that waits to run, for the attempt of the assignment that has not started
  // (there may be none: what waits for its employee has asked for none yet).
  async prioritize(orbitId: string, assignmentId: string, priority: number): Promise<void> {
    const pending = await this.runs.pendingOf(orbitId, assignmentId, true);
    if (pending !== null) await this.runs.prioritize(orbitId, pending.id, priority);
  }

  // Why the last attempt of an assignment was asked to stop (null: none was, or it has none).
  async lastStop(orbitId: string, assignmentId: string): Promise<string | null> {
    return (await this.runs.latest(orbitId, assignmentId))?.stopRequested ?? null;
  }

  // Stops what runs for the assignment: an attempt not admitted yet is cancelled at once; a started one is asked to stop
  // (the worker stops it, verifies it stopped, then reports its end). Returns whether a started attempt is still live
  // (stopping).
  async stop(orbitId: string, assignmentId: string, reason: string): Promise<boolean> {
    const pending = await this.runs.pendingOf(orbitId, assignmentId, true);
    if (pending !== null) await this.runs.transition(orbitId, pending.id, [pending.state], "cancelled", { endedAt: new Date().toISOString(), detail: reason, waitingReason: null });
    const run = await this.runs.started(orbitId, assignmentId, true);
    if (run === null) return false;
    // The FIRST reason stays: an attempt that delegated and is then replaced ended because it delegated.
    if (run.stopRequested === null) await this.runs.set(orbitId, run.id, { stopRequested: reason.slice(0, 200) || "stop" });
    return true;
  }

  // The attempt of the assignment that started and has not ended, if any (one only asked for is not one).
  async started(orbitId: string, assignmentId: string): Promise<RunRecord | null> {
    return this.runs.started(orbitId, assignmentId);
  }
}
