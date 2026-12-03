// What the Work context asks of Execution, in ITS transaction (synchronous port): write the durable intent of a new
// attempt of an assignment (with the claim, a revision, an answer, a resume), and ask a live run to stop. The worker does
// the rest after commit: admission, the sandbox, the CLI. Nothing here starts a process, and no transaction is held
// open while anything runs.
import { Inject, Injectable } from "@nestjs/common";
import type { ExecutionProfile } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import type { RaisedEvent } from "../../shared/domain.js";
import { RunRepository, type RunRecord } from "../infrastructure/runs.repository.js";

@Injectable()
export class RunRequests {
  constructor(@Inject(RunRepository) private readonly runs: RunRepository) {}

  // A new attempt of the assignment under `fence`. Returns the event that says so (the caller writes it to the outbox).
  // The attempt asked for before it and not started is cancelled; one started and not ended (one that handed in and is
  // ending, say, or a paused one still stopping) is asked to stop -- and admission starts the new one only once it has
  // ended, as it starts none beside another live run of its employee.
  // `wake`: why this attempt is started (kept on it, shown with it).
  async request(o: { orbitId: string; assignmentId: string; missionId: string; employeeId: string; fence: number; priority: number; execution: ExecutionProfile; wake?: string }): Promise<RaisedEvent> {
    await this.stop(o.orbitId, o.assignmentId, "replaced");
    const attemptNo = (await this.runs.attempts(o.orbitId, o.assignmentId)) + 1;
    const id = randomUUID();
    await this.runs.insert({ id, orbitId: o.orbitId, assignmentId: o.assignmentId, employeeId: o.employeeId, attemptNo, fence: o.fence, requested: { ...o.execution }, priority: o.priority, at: new Date().toISOString(), wake: o.wake ?? null });
    return { type: "RunRequested", aggregateType: "run", aggregateId: id, aggregateVersion: 1, missionId: o.missionId, payload: { assignmentId: o.assignmentId, attemptNo, fence: o.fence, ...(o.wake !== undefined ? { wake: o.wake.slice(0, 200) } : {}) } };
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
