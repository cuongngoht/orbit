// OBJECTIVE EVALUATOR (0.8.2, P8): evaluates an objective's key results (reading live PerformanceService measures for
// automatic metric kinds and preserving manual values), records an immutable row in objectives.evaluations, updates
// objective progress/status/next_eval_at, and schedules periodic due evaluations through JobQueue.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { EvaluationMeasurement, ObjectiveEvaluationView } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { PerformanceService } from "../../performance/application/performance.service.js";
import { OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { missing } from "../../shared/domain.js";
import { JobQueue, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import {
  evaluationSummary,
  extractMetricValue,
  keyResultProgress,
  nextEvaluationAt,
  objectiveProgress,
  objectiveStatus,
} from "../domain/progress.js";
import { objectiveChanged } from "../domain/changed.js";
import { ObjectivesRepository } from "../infrastructure/objectives.repository.js";

export const OBJECTIVE_EVALUATE_JOB = "objective.evaluate";
const SCAN_MS = 60_000;
const DUE_BATCH = 50;

@Injectable()
export class ObjectiveEvaluator implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ObjectiveEvaluator.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ObjectivesRepository) private readonly repo: ObjectivesRepository,
    @Inject(PerformanceService) private readonly performance: PerformanceService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(JobQueue) private readonly jobs: JobQueue,
  ) {}

  onApplicationBootstrap(): void {
    this.jobs.register({
      kind: OBJECTIVE_EVALUATE_JOB,
      deadlineMs: 30_000,
      maxAttempts: 3,
      handle: async (job: JobRecord) => {
        const objectiveId = typeof job.payload.objectiveId === "string" ? job.payload.objectiveId : "";
        if (objectiveId === "") return;
        const actor = systemActor(job.accountId, "system:objectives", `eval:${job.id}`);
        await this.evaluateOne(actor, objectiveId, "scheduled");
      },
    });
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => {
      void this.enqueueDue().catch((err) => this.log.warn(`objective due scan failed: ${err instanceof Error ? err.message : String(err)}`));
    }, SCAN_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // Enqueues durable evaluation jobs for all active periodic objectives whose next_eval_at <= now.
  async enqueueDue(now: Date = new Date()): Promise<number> {
    const due = await this.repo.dueForEvaluation(DUE_BATCH, now);
    for (const item of due) {
      await this.jobs.enqueue(item.accountId, OBJECTIVE_EVALUATE_JOB, `eval:${item.id}:${item.nextEvalAt}`, { objectiveId: item.id });
    }
    return due.length;
  }

  async evaluateOne(actor: Actor, objectiveId: string, trigger: "scheduled" | "manual", now: Date = new Date()): Promise<ObjectiveEvaluationView> {
    const orbitId = actor.command.orbitId;
    const obj = await this.repo.summary(orbitId, objectiveId);
    if (obj === null) throw missing("Objective");
    const decision = await this.governance.authorize(actor, "objective.evaluate", objectiveId, { objective: objectiveId });
    const krs = await this.repo.keyResults(orbitId, objectiveId);

    const measurements: EvaluationMeasurement[] = [];
    const updates: { id: string; value: number | null; progressPct: number | null; measured: boolean }[] = [];
    for (const kr of krs) {
      let value = kr.currentValue;
      let measured = false;
      if (kr.metricKind !== "manual") {
        const metrics = await this.performance.measureScope(
          orbitId,
          { departmentId: kr.departmentId ?? obj.departmentId, employeeId: kr.employeeId },
          kr.metricWindow,
        );
        value = extractMetricValue(kr.metricKind, metrics);
        measured = true;
      }
      const progressPct = keyResultProgress(kr.direction, kr.startValue, kr.targetValue, value);
      measurements.push({
        keyResultId: kr.id,
        title: kr.title,
        metricKind: kr.metricKind,
        previousValue: kr.currentValue,
        value,
        progressPct,
      });
      updates.push({ id: kr.id, value, progressPct, measured });
    }

    const weighted = krs.map((kr, idx) => ({ progressPct: updates[idx]?.progressPct ?? null, weight: kr.weight }));
    const measuredCount = weighted.filter((w) => w.progressPct !== null).length;
    const overallProgress = objectiveProgress(weighted);
    const status = objectiveStatus({
      progressPct: overallProgress,
      measuredCount,
      totalCount: krs.length,
      createdAt: obj.createdAt,
      targetAt: obj.targetAt,
      now,
    });
    const summary = evaluationSummary(status, overallProgress, measuredCount, krs.length);
    const at = now.toISOString();
    const evalId = randomUUID();
    const nextEval = nextEvaluationAt(obj.cadence, obj.state, now);

    await this.db.tx(async () => {
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      for (const u of updates) {
        if (u.measured) await this.repo.updateKeyResultMeasurement(orbitId, u.id, u.value, u.progressPct, at);
      }
      await this.repo.insertEvaluation({
        id: evalId,
        orbitId,
        objectiveId,
        trigger,
        status,
        progressPct: overallProgress,
        summary,
        measurements,
        decisionId: decision.decisionId,
        actor: actor.command.actor,
        evaluatedAt: at,
      });
      await this.repo.setObjectiveRollup(orbitId, objectiveId, {
        progressPct: overallProgress,
        lastStatus: status,
        lastEvalAt: at,
        nextEvalAt: nextEval,
        updatedAt: at,
      });
      if (status !== obj.lastStatus) await this.outbox.append(actor.command, [objectiveChanged(objectiveId, obj.version + 1, { state: obj.state, status }, { state: obj.state, status: obj.lastStatus })]);
      await this.outbox.touched(orbitId, ["objectives"], objectiveId);
      await this.governance.recorded(actor, "objective.evaluate", "objective", objectiveId, obj.version + 1, `${trigger}: ${summary}`);
    });

    return {
      id: evalId,
      objectiveId,
      trigger,
      status,
      progressPct: overallProgress,
      summary,
      measurements,
      decisionId: decision.decisionId,
      actor: actor.command.actor,
      evaluatedAt: at,
    };
  }
}
