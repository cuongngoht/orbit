// DURABLE FACTORY ORCHESTRATOR (Factory context, application; ADR 0065 §§10, 13):
// Manages the 11-stage engineering lifecycle inside the existing mission & assignment records:
// - Persists durable checkpoints (order/requirement digests, fence, stage, candidate tree, pins, budgets, runtime, repairs).
//   The last one says which candidate the work stands at, so each goes on from the one before it as it is when it is
//   written.
// - Records nothing more of work that is over: what its owner accepted is history.
// - Invalidates prior PASS verification receipts whenever a new candidate tree is recorded.
// - Enforces immutable delivery-target stage exclusions and bounded repair ceilings.
// - Records structured discovery/engineering evidence with freshness windows and explicit conflict/drift pointers.
// - Handles safe waiting-state transitions (checkpoint -> close tool door -> release compute) and typed internal wakeups
//   without forging a person principal.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkFactoryRecordEvidence,
  type FactoryCheckpointView,
  type FactoryEvidenceRecordView,
  type FactoryStage,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { DEFAULT_MAX_REPAIRS, mayRecordAs, validateStageTransition } from "../domain/workflow.js";
import { detectSchemaDrift, type DeclaredColumnSpec, type ObservedColumnSpec, type SchemaDriftFinding } from "../domain/evidence-drift.js";
import { DeliveryChecksRepository } from "../infrastructure/delivery-checks.repository.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";

export interface RecordCheckpointInput {
  readonly stage: FactoryStage;
  readonly completedStep: string;
  readonly nextPrecondition?: string | null;
  readonly fence?: number;
  readonly candidateRef?: string | null;
  readonly baseCommit?: string | null;
  readonly candidateCommit?: string | null;
  readonly candidateTree?: string | null;
  readonly inputPins?: Record<string, string>;
  readonly engineDigest?: string | null;
  readonly adapterDigests?: Record<string, string>;
  readonly receiptRefs?: string[];
  readonly consumedBudgets?: Record<string, number>;
  readonly currentRuntime?: string | null;
  readonly waitingReason?: string | null;
  readonly pendingDecisionKey?: string | null;
  readonly externalOpRef?: string | null;
  readonly orderState?: string;
  readonly maxRepairs?: number;
}

const ENDED: Readonly<Record<string, string>> = { ACCEPTED: "was accepted", CANCELLED: "was cancelled", FAILED: "failed" };
function assertGoesOn({ state }: { readonly state: string }): void {
  const how = ENDED[state];
  if (how !== undefined) throw conflictWith("order_over", `This work ${how}: nothing more is recorded of it.`);
}

@Injectable()
export class FactoryOrchestratorService {
  private readonly doorClosers: ((runId: string, reason: string) => void)[] = [];

  constructor(
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(DeliveryChecksRepository) private readonly checks: DeliveryChecksRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onDoorClose(listener: (runId: string, reason: string) => void): void {
    this.doorClosers.push(listener);
  }

  async recordCheckpoint(actor: Actor, orderId: string, input: RecordCheckpointInput): Promise<FactoryCheckpointView> {
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");

    const mayBe = (stands: { readonly stage: FactoryStage; readonly state: string }, repairs: number): void => {
      assertGoesOn(stands);
      const transition = validateStageTransition({ target: order.deliveryTarget, from: stands.stage, to: input.stage, repairCount: repairs, maxRepairs: input.maxRepairs ?? DEFAULT_MAX_REPAIRS });
      if (!transition.ok) throw conflictWith(transition.code, transition.message);
    };
    mayBe(order, (await this.factory.latestCheckpoint(orbitId, order.id))?.repairCount ?? 0);
    if (input.fence !== undefined && input.fence < 1) throw invalid("invalid_fence", "Checkpoint fence must be >= 1.");

    let created!: FactoryCheckpointView;
    await this.governance.command(actor, "factory.checkpoint.record", order.id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", order.id, { account: orbitId, order: order.id });
      else await this.governance.holdChain(actor);
      const at = new Date().toISOString();

      // (What it goes on from, now that nobody else can change it: another may have been recorded while this one waited.)
      const stands = (await this.factory.orderById(orbitId, order.id)) ?? order;
      const latest = await this.factory.latestCheckpoint(orbitId, order.id);
      const repairs = latest?.repairCount ?? 0;
      mayBe(stands, repairs);
      const nextRepairCount = input.stage === "BOUNDED_REPAIR" && stands.stage !== "BOUNDED_REPAIR" ? repairs + 1 : repairs;
      const fence = input.fence ?? latest?.fence ?? 1;
      const before = latest?.candidateTree ?? null;
      const candidateTree = input.candidateTree !== undefined ? input.candidateTree : before;

      // Whenever a candidate tree advances to a new hash, immediately invalidate older PASS verification receipts!
      if (candidateTree !== null && before !== null && candidateTree !== before) {
        await this.factory.invalidatePassReceiptsForOtherTrees(orbitId, order.id, candidateTree, `Candidate tree changed from ${before.slice(0, 12)} to ${candidateTree.slice(0, 12)}.`);
      }
      // One that has its pull request already has that one read from now on (the one of the candidate before it is not).
      if (candidateTree !== null && candidateTree !== before) await this.checks.dueOfCandidate(orbitId, order.id, candidateTree, this.clock.now().toISOString());

      created = await this.factory.insertCheckpoint({
        id: randomUUID(),
        orbitId,
        orderId: order.id,
        assignmentId: order.rootAssignmentId,
        fence,
        orderDigest: order.transferDigest,
        requirementDigest: order.requirementDigest,
        stage: input.stage,
        completedStep: input.completedStep,
        nextPrecondition: input.nextPrecondition ?? null,
        candidateRef: input.candidateRef !== undefined ? input.candidateRef : (latest?.candidateRef ?? null),
        baseCommit: input.baseCommit !== undefined ? input.baseCommit : (latest?.baseCommit ?? null),
        candidateCommit: input.candidateCommit !== undefined ? input.candidateCommit : (latest?.candidateCommit ?? null),
        candidateTree,
        inputPins: input.inputPins ?? latest?.inputPins ?? {},
        engineDigest: input.engineDigest !== undefined ? input.engineDigest : (latest?.engineDigest ?? null),
        adapterDigests: input.adapterDigests ?? latest?.adapterDigests ?? {},
        receiptRefs: input.receiptRefs ?? latest?.receiptRefs ?? [],
        consumedBudgets: input.consumedBudgets ?? latest?.consumedBudgets ?? {},
        currentRuntime: input.currentRuntime !== undefined ? input.currentRuntime : (latest?.currentRuntime ?? null),
        waitingReason: input.waitingReason !== undefined ? input.waitingReason : null,
        pendingDecisionKey: input.pendingDecisionKey !== undefined ? input.pendingDecisionKey : null,
        externalOpRef: input.externalOpRef !== undefined ? input.externalOpRef : (latest?.externalOpRef ?? null),
        repairCount: nextRepairCount,
        at,
      });

      const nextState =
        input.orderState ??
        (input.waitingReason ? "BLOCKED" : input.stage === "DELIVERY" ? "DELIVERED" : "EXECUTING");
      await this.factory.updateOrderProgress(orbitId, order.id, input.stage, nextState, at);

      await this.outbox.append(actor.command, [
        {
          type: "FactoryCheckpointRecorded",
          aggregateType: "factory_order",
          aggregateId: order.id,
          aggregateVersion: fence,
          missionId: order.missionId,
          payload: {
            orderId: order.id,
            checkpointId: created.id,
            stage: created.stage,
            completedStep: created.completedStep,
            candidateTree: created.candidateTree,
            waitingReason: created.waitingReason,
            repairCount: created.repairCount,
          },
        },
      ]);
    });

    return created;
  }

  // Park an active run safely before waiting (Section 13): persist checkpoint + waiting reason, close tool door.
  async parkForWaiting(
    actor: Actor,
    orderId: string,
    input: {
      runId?: string;
      stage: FactoryStage;
      completedStep: string;
      waitingReason: string;
      nextPrecondition: string;
      pendingDecisionKey?: string | null;
      externalOpRef?: string | null;
      candidateTree?: string | null;
      currentRuntime?: string | null;
    },
  ): Promise<FactoryCheckpointView> {
    const cp = await this.recordCheckpoint(actor, orderId, {
      stage: input.stage,
      completedStep: input.completedStep,
      waitingReason: input.waitingReason,
      nextPrecondition: input.nextPrecondition,
      pendingDecisionKey: input.pendingDecisionKey ?? null,
      externalOpRef: input.externalOpRef ?? null,
      candidateTree: input.candidateTree,
      currentRuntime: input.currentRuntime,
      orderState: "BLOCKED",
    });
    if (input.runId) {
      for (const close of this.doorClosers) close(input.runId, `Order parked for waiting: ${input.waitingReason}`);
    }
    return cp;
  }

  // Typed internal wakeup (Section 13): checks exact matching waitingReason, rejects cancelled/suspended orders,
  // increments the fence and records the continuation checkpoint without forging a person principal.
  async wakeFromWaiting(
    actor: Actor,
    orderId: string,
    input: {
      expectedWaitingReason: string;
      nextStage: FactoryStage;
      completedStep: string;
      currentRuntime?: string | null;
    },
  ): Promise<FactoryCheckpointView> {
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    if (order.missionState === "cancelled" || order.missionState === "completed" || order.assignmentState === "CANCELLED") {
      throw conflictWith("order_not_resumable", `Cannot wake order ${order.id}: mission is ${order.missionState}.`);
    }
    const pos = await this.factory.position(orbitId);
    if (pos !== null && pos.suspendedAt !== null) {
      throw conflictWith("factory_suspended", "Cannot wake a waiting order while Software Factory is suspended.");
    }
    const latest = await this.factory.latestCheckpoint(orbitId, order.id);
    if (latest === null || latest.waitingReason !== input.expectedWaitingReason) {
      throw conflictWith(
        "waiting_reason_mismatch",
        `Order ${order.id} is not waiting on "${input.expectedWaitingReason}" (current: ${latest?.waitingReason ?? "none"}).`,
      );
    }
    return this.recordCheckpoint(actor, order.id, {
      stage: input.nextStage,
      completedStep: input.completedStep,
      fence: latest.fence + 1,
      waitingReason: null,
      pendingDecisionKey: null,
      nextPrecondition: null,
      currentRuntime: input.currentRuntime ?? latest.currentRuntime,
      orderState: "EXECUTING",
    });
  }

  async recordEvidence(actor: Actor, orderId: string, body: unknown): Promise<FactoryEvidenceRecordView> {
    const req = accepted(checkFactoryRecordEvidence(body));
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    if (!mayRecordAs(req.sourceKind, actor.command.actor)) throw refused("source_kind_reserved", `"${req.sourceKind}" names what Orbit Web itself saw: whoever records something else says where that was seen.`);

    let created!: FactoryEvidenceRecordView;
    await this.governance.command(actor, "factory.evidence.record", order.id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", order.id, { account: orbitId, order: order.id });
      else await this.governance.holdChain(actor);
      assertGoesOn((await this.factory.orderById(orbitId, order.id)) ?? order);
      const at = new Date().toISOString();
      created = await this.factory.insertEvidence({
        id: randomUUID(),
        orbitId,
        orderId: order.id,
        criterionKey: req.criterionKey,
        classification: req.classification,
        sourceKind: req.sourceKind,
        environment: req.environment,
        revision: req.revision,
        observedAt: req.observedAt,
        freshnessSeconds: req.freshnessSeconds,
        redactedRef: req.redactedRef,
        summary: req.summary,
        conflictWithId: req.conflictWithId,
        recordedBy: actor.command.actor,
        at,
      });
    });
    return created;
  }

  // Record application-declared schema hypothesis vs live DB observation: preserves BOTH records explicitly,
  // linking any drift finding via `conflictWithId` so downstream verification blocks until reconciled (ADR 0065 §10).
  async recordSchemaDriftCheck(
    actor: Actor,
    orderId: string,
    input: {
      criterionKey: string | null;
      environment: string;
      appRevision: string;
      dbRevision: string;
      declared: readonly DeclaredColumnSpec[];
      observed: readonly ObservedColumnSpec[];
      freshnessSeconds?: number;
      observedAt?: string;
    },
  ): Promise<{
    hypothesisId: string;
    liveEvidenceId: string;
    drift: SchemaDriftFinding[];
  }> {
    const observedAt = input.observedAt ?? new Date().toISOString();
    const freshnessSeconds = input.freshnessSeconds ?? 3600;
    const drift = detectSchemaDrift(input.declared, input.observed);

    const hypothesis = await this.recordEvidence(actor, orderId, {
      criterionKey: input.criterionKey,
      classification: "INFERRED",
      sourceKind: "app.declared_schema",
      environment: input.environment,
      revision: input.appRevision,
      observedAt,
      freshnessSeconds,
      redactedRef: `repo://schema@${input.appRevision}`,
      summary: `App-declared schema expects ${input.declared.length} column(s).`,
      conflictWithId: null,
    });

    const live = await this.recordEvidence(actor, orderId, {
      criterionKey: input.criterionKey,
      classification: "OBSERVED",
      sourceKind: "postgres.live_schema",
      environment: input.environment,
      revision: input.dbRevision,
      observedAt,
      freshnessSeconds,
      redactedRef: `db://schema@${input.dbRevision}`,
      summary:
        drift.length === 0
          ? `Live database schema matches all ${input.declared.length} declared column(s).`
          : drift.map((d) => d.summary).join(" | "),
      conflictWithId: drift.length > 0 ? hypothesis.id : null,
    });

    return { hypothesisId: hypothesis.id, liveEvidenceId: live.id, drift };
  }
}
