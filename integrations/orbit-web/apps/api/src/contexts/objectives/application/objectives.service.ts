// OBJECTIVES APPLICATION SERVICE (0.8.2, P8): manages company and department objectives, key results, manual
// measurements, evaluations, and governed work proposals whose acceptance spawns real missions with
// origin.kind = "objective".
import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  checkCreateKeyResult,
  checkCreateObjective,
  checkCreateProposal,
  checkDecideProposal,
  checkMeasureKeyResult,
  checkUpdateKeyResult,
  checkUpdateObjective,
  isObjectiveScope,
  isObjectiveState,
  isWorkforceId,
  OBJECTIVE_LIMITS,
  type MissionAccepted,
  type ObjectiveDetail,
  type ObjectiveEvaluationView,
  type ObjectiveListResponse,
  type ObjectiveScope,
  type ObjectiveState,
} from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { Db } from "../../../infra/db/db.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, stale } from "../../shared/domain.js";
import { enterCompany } from "../../shared/infrastructure/company-gate.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { MissionsService } from "../../work/application/missions.service.js";
import { objectiveChanged } from "../domain/changed.js";
import { keyResultProgress, nextEvaluationAt, objectiveProgress, objectiveStatus } from "../domain/progress.js";
import { ObjectivesRepository } from "../infrastructure/objectives.repository.js";
import { ObjectiveEvaluator } from "./objective-evaluator.js";

@Injectable()
export class ObjectivesService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ObjectivesRepository) private readonly repo: ObjectivesRepository,
    @Inject(ObjectiveEvaluator) private readonly evaluator: ObjectiveEvaluator,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  async list(orbitId: string, query: Record<string, unknown>): Promise<ObjectiveListResponse> {
    let state: ObjectiveState | undefined;
    if (query.state !== undefined && query.state !== "") {
      if (!isObjectiveState(query.state)) throw invalid("invalid_request", "state is not a recognized objective state");
      state = query.state;
    }
    let scope: ObjectiveScope | undefined;
    if (query.scope !== undefined && query.scope !== "") {
      if (!isObjectiveScope(query.scope)) throw invalid("invalid_request", "scope must be company or department");
      scope = query.scope;
    }
    let departmentId: string | undefined;
    if (query.departmentId !== undefined && query.departmentId !== "") {
      if (!isWorkforceId(query.departmentId)) throw invalid("invalid_request", "departmentId must be a valid id");
      departmentId = query.departmentId;
    }
    const { items, counts } = await this.db.snapshot(() => this.repo.list(orbitId, { state, scope, departmentId }));
    return { items, counts, asOf: new Date().toISOString() };
  }

  async detail(orbitId: string, id: string): Promise<ObjectiveDetail> {
    if (!isWorkforceId(id)) throw missing("Objective");
    const found = await this.db.snapshot(() => this.repo.detail(orbitId, id));
    if (found === null) throw missing("Objective");
    return found;
  }

  async create(actor: Actor, body: unknown): Promise<ObjectiveDetail> {
    assertPerson(actor, "creates objectives");
    const req = accepted(checkCreateObjective(body));
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    await this.governance.authorize(actor, "objective.manage", id, { objective: id });
    if (req.departmentId !== null && !(await this.repo.departmentExists(orbitId, req.departmentId))) throw missing("Department");
    if (req.ownerEmployeeId !== null && !(await this.repo.employeeExists(orbitId, req.ownerEmployeeId))) throw missing("Employee");
    const now = new Date();
    const at = now.toISOString();
    const nextEval = nextEvaluationAt(req.cadence, req.state, now);
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      await this.repo.insertObjective({
        id,
        orbitId,
        title: req.title,
        description: req.description,
        scope: req.scope,
        departmentId: req.departmentId,
        ownerEmployeeId: req.ownerEmployeeId,
        state: req.state,
        cadence: req.cadence,
        targetAt: req.targetAt,
        nextEvalAt: nextEval,
        createdBy: actor.command.actor,
        at,
      });
      await this.outbox.touched(orbitId, ["objectives"], id);
      await this.governance.recorded(actor, "objective.create", "objective", id, 1, req.title);
    });
    return this.detail(orbitId, id);
  }

  async update(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<ObjectiveDetail> {
    assertPerson(actor, "updates objectives");
    if (!isWorkforceId(id)) throw missing("Objective");
    const patch = accepted(checkUpdateObjective(body));
    const orbitId = actor.command.orbitId;
    const existing = await this.repo.summary(orbitId, id);
    if (existing === null) throw missing("Objective");
    await this.governance.authorize(actor, "objective.manage", id, { objective: id });
    if (patch.ownerEmployeeId !== undefined && patch.ownerEmployeeId !== null && !(await this.repo.employeeExists(orbitId, patch.ownerEmployeeId))) {
      throw missing("Employee");
    }
    const now = new Date();
    const nextState = patch.state ?? existing.state;
    const nextCadence = patch.cadence ?? existing.cadence;
    const cadenceOrStateChanged = nextState !== existing.state || nextCadence !== existing.cadence;
    const nextEval = cadenceOrStateChanged ? nextEvaluationAt(nextCadence, nextState, now) : existing.nextEvalAt;
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      const ok = await this.repo.updateObjective(orbitId, id, expectedVersion, {
        title: patch.title ?? existing.title,
        description: patch.description ?? existing.description,
        ownerEmployeeId: patch.ownerEmployeeId !== undefined ? patch.ownerEmployeeId : existing.ownerEmployeeId,
        state: nextState,
        cadence: nextCadence,
        targetAt: patch.targetAt !== undefined ? patch.targetAt : existing.targetAt,
        nextEvalAt: nextEval,
        updatedAt: now.toISOString(),
      });
      if (!ok) throw stale("The objective changed before your edit was saved; reload and try again.");
      const { state, lastStatus: status } = existing;
      if (nextState !== state || (["title", "description", "ownerEmployeeId", "targetAt"] as const).some((k) => patch[k] !== undefined && patch[k] !== existing[k])) {
        await this.outbox.append(actor.command, [objectiveChanged(id, expectedVersion + 1, { state: nextState, status }, { state, status })]);
      }
      await this.outbox.touched(orbitId, ["objectives"], id);
      await this.governance.recorded(actor, "objective.update", "objective", id, expectedVersion + 1, patch.title ?? existing.title);
    });
    return this.detail(orbitId, id);
  }

  async addKeyResult(actor: Actor, objectiveId: string, body: unknown): Promise<ObjectiveDetail> {
    assertPerson(actor, "adds key results");
    if (!isWorkforceId(objectiveId)) throw missing("Objective");
    const req = accepted(checkCreateKeyResult(body));
    const orbitId = actor.command.orbitId;
    const obj = await this.repo.summary(orbitId, objectiveId);
    if (obj === null) throw missing("Objective");
    await this.governance.authorize(actor, "objective.manage", objectiveId, { objective: objectiveId });
    if (obj.keyResultCount >= OBJECTIVE_LIMITS.keyResultsPerObjective) {
      throw conflictWith("key_result_limit", `An objective may hold at most ${OBJECTIVE_LIMITS.keyResultsPerObjective} key results.`);
    }
    if (req.departmentId !== null && !(await this.repo.departmentExists(orbitId, req.departmentId))) throw missing("Department");
    if (req.employeeId !== null && !(await this.repo.employeeExists(orbitId, req.employeeId))) throw missing("Employee");
    const now = new Date();
    const at = now.toISOString();
    const krId = randomUUID();
    const progressPct = keyResultProgress(req.direction, req.startValue, req.targetValue, req.currentValue);
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      await this.repo.insertKeyResult({
        id: krId,
        orbitId,
        objectiveId,
        title: req.title,
        metricKind: req.metricKind,
        metricWindow: req.metricWindow,
        departmentId: req.departmentId,
        employeeId: req.employeeId,
        unit: req.unit,
        direction: req.direction,
        startValue: req.startValue,
        targetValue: req.targetValue,
        currentValue: req.currentValue,
        progressPct,
        weight: req.weight,
        lastMeasuredAt: req.currentValue !== null ? at : null,
        at,
      });
      await this.recomputeRollup(actor, objectiveId, now);
      await this.outbox.touched(orbitId, ["objectives"], objectiveId);
      await this.governance.recorded(actor, "objective.key_result.add", "objective", objectiveId, obj.version + 1, req.title);
    });
    return this.detail(orbitId, objectiveId);
  }

  async updateKeyResult(actor: Actor, objectiveId: string, krId: string, body: unknown, expectedVersion: number): Promise<ObjectiveDetail> {
    assertPerson(actor, "updates key results");
    if (!isWorkforceId(objectiveId) || !isWorkforceId(krId)) throw missing("Key result");
    const patch = accepted(checkUpdateKeyResult(body));
    const orbitId = actor.command.orbitId;
    const kr = await this.repo.keyResult(orbitId, objectiveId, krId);
    if (kr === null) throw missing("Key result");
    await this.governance.authorize(actor, "objective.manage", objectiveId, { objective: objectiveId });
    const direction = patch.direction ?? kr.direction;
    const startValue = patch.startValue ?? kr.startValue;
    const targetValue = patch.targetValue ?? kr.targetValue;
    if (startValue === targetValue) throw invalid("invalid_request", "targetValue must differ from startValue");
    if (direction === "increase" && targetValue < startValue) throw invalid("invalid_request", "targetValue must be greater than startValue when direction is increase");
    if (direction === "decrease" && targetValue > startValue) throw invalid("invalid_request", "targetValue must be less than startValue when direction is decrease");
    const progressPct = keyResultProgress(direction, startValue, targetValue, kr.currentValue);
    const now = new Date();
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      const ok = await this.repo.updateKeyResult(orbitId, objectiveId, krId, expectedVersion, {
        title: patch.title ?? kr.title,
        metricWindow: patch.metricWindow ?? kr.metricWindow,
        unit: patch.unit ?? kr.unit,
        direction,
        startValue,
        targetValue,
        progressPct,
        weight: patch.weight ?? kr.weight,
        updatedAt: now.toISOString(),
      });
      if (!ok) throw stale("The key result changed before your edit was saved; reload and try again.");
      await this.recomputeRollup(actor, objectiveId, now);
      await this.outbox.touched(orbitId, ["objectives"], objectiveId);
      await this.governance.recorded(actor, "objective.key_result.update", "objective", objectiveId, kr.version + 1, patch.title ?? kr.title);
    });
    return this.detail(orbitId, objectiveId);
  }

  async deleteKeyResult(actor: Actor, objectiveId: string, krId: string): Promise<ObjectiveDetail> {
    assertPerson(actor, "removes key results");
    if (!isWorkforceId(objectiveId) || !isWorkforceId(krId)) throw missing("Key result");
    const orbitId = actor.command.orbitId;
    const kr = await this.repo.keyResult(orbitId, objectiveId, krId);
    if (kr === null) throw missing("Key result");
    await this.governance.authorize(actor, "objective.manage", objectiveId, { objective: objectiveId });
    const now = new Date();
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      await this.repo.deleteKeyResult(orbitId, objectiveId, krId);
      await this.recomputeRollup(actor, objectiveId, now);
      await this.outbox.touched(orbitId, ["objectives"], objectiveId);
      await this.governance.recorded(actor, "objective.key_result.delete", "objective", objectiveId, kr.version + 1, kr.title);
    });
    return this.detail(orbitId, objectiveId);
  }

  async measureKeyResult(actor: Actor, objectiveId: string, krId: string, body: unknown): Promise<ObjectiveDetail> {
    assertPerson(actor, "records key result measurements");
    if (!isWorkforceId(objectiveId) || !isWorkforceId(krId)) throw missing("Key result");
    const req = accepted(checkMeasureKeyResult(body));
    const orbitId = actor.command.orbitId;
    const kr = await this.repo.keyResult(orbitId, objectiveId, krId);
    if (kr === null) throw missing("Key result");
    if (kr.metricKind !== "manual") {
      throw conflictWith("metric_not_manual", "This key result is measured automatically from live performance; run Evaluate instead.");
    }
    await this.governance.authorize(actor, "objective.manage", objectiveId, { objective: objectiveId });
    const now = new Date();
    const at = now.toISOString();
    const progressPct = keyResultProgress(kr.direction, kr.startValue, kr.targetValue, req.value);
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      await this.repo.updateKeyResultMeasurement(orbitId, krId, req.value, progressPct, at);
      await this.recomputeRollup(actor, objectiveId, now);
      await this.outbox.touched(orbitId, ["objectives"], objectiveId);
      await this.governance.recorded(actor, "objective.key_result.measure", "objective", objectiveId, kr.version + 1, `${kr.title}: ${req.value}`);
    });
    return this.detail(orbitId, objectiveId);
  }

  async evaluateNow(actor: Actor, objectiveId: string): Promise<{ evaluation: ObjectiveEvaluationView; detail: ObjectiveDetail }> {
    assertPerson(actor, "runs a manual objective evaluation");
    if (!isWorkforceId(objectiveId)) throw missing("Objective");
    const evaluation = await this.evaluator.evaluateOne(actor, objectiveId, "manual");
    const detail = await this.detail(actor.command.orbitId, objectiveId);
    return { evaluation, detail };
  }

  async propose(actor: Actor, objectiveId: string, body: unknown): Promise<ObjectiveDetail> {
    if (!isWorkforceId(objectiveId)) throw missing("Objective");
    const req = accepted(checkCreateProposal(body));
    const orbitId = actor.command.orbitId;
    const obj = await this.repo.summary(orbitId, objectiveId);
    if (obj === null) throw missing("Objective");
    if (obj.state !== "active" && obj.state !== "draft") {
      throw conflictWith("objective_closed", `Work cannot be proposed for an objective in state ${obj.state}.`);
    }
    const decision = await this.governance.authorize(actor, "objective.propose", objectiveId, { objective: objectiveId });
    const id = randomUUID();
    const at = new Date().toISOString();
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      await this.repo.insertProposal({
        id,
        orbitId,
        objectiveId,
        title: req.title,
        goal: req.goal,
        deliverables: req.deliverables,
        acceptanceCriteria: req.acceptanceCriteria,
        target: req.target,
        rationale: req.rationale,
        priority: req.priority,
        deadline: req.deadline,
        proposedBy: actor.command.actor,
        decisionId: decision.decisionId,
        at,
      });
      await this.outbox.touched(orbitId, ["objectives"], objectiveId);
      await this.governance.recorded(actor, "objective.propose", "objective", objectiveId, obj.version, req.title);
    });
    return this.detail(orbitId, objectiveId);
  }

  async decideProposal(actor: Actor, objectiveId: string, proposalId: string, body: unknown, expectedVersion: number): Promise<ObjectiveDetail> {
    assertPerson(actor, "decides objective work proposals");
    if (!isWorkforceId(objectiveId) || !isWorkforceId(proposalId)) throw missing("Proposal");
    const req = accepted(checkDecideProposal(body));
    const orbitId = actor.command.orbitId;
    const proposal = await this.repo.proposal(orbitId, objectiveId, proposalId);
    if (proposal === null) throw missing("Proposal");
    if (proposal.state !== "pending") throw conflictWith("proposal_decided", `This proposal is already ${proposal.state}.`);
    if (proposal.version !== expectedVersion) throw stale("The proposal changed before your decision was saved; reload and try again.");
    const decision = await this.governance.authorize(actor, "objective.manage", objectiveId, { objective: objectiveId });

    let missionId: string | null = null;
    if (req.decision === "accept") {
      const created = await this.missions.create(
        actor,
        {
          title: proposal.title,
          goal: proposal.goal,
          target: proposal.target,
          deliverables: proposal.deliverables,
          acceptanceCriteria: proposal.acceptanceCriteria,
          priority: proposal.priority,
          ...(proposal.deadline !== null ? { deadline: proposal.deadline } : {}),
          whenBusy: "enqueue",
        },
        `obj-prop-${proposalId}`,
        { kind: "objective", objectiveId, proposalId },
      );
      missionId = (created.body as MissionAccepted).missionId;
    }

    const nextState = req.decision === "accept" ? "accepted" : req.decision === "reject" ? "rejected" : "withdrawn";
    const at = new Date().toISOString();
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      const ok = await this.repo.settleProposal(orbitId, objectiveId, proposalId, expectedVersion, {
        state: nextState,
        decidedBy: actor.command.actor,
        decidedAt: at,
        decisionReason: req.reason,
        decisionId: decision.decisionId,
        missionId,
      });
      if (!ok) throw stale("The proposal changed before your decision was saved; reload and try again.");
      await this.outbox.touched(orbitId, ["objectives"], objectiveId);
      await this.governance.recorded(actor, `objective.proposal.${req.decision}`, "objective", objectiveId, expectedVersion + 1, missionId ? `mission ${missionId}` : (req.reason ?? nextState));
    });
    return this.detail(orbitId, objectiveId);
  }

  private async recomputeRollup(actor: Actor, objectiveId: string, now: Date): Promise<void> {
    const { orbitId } = actor.command;
    const obj = await this.repo.summary(orbitId, objectiveId);
    if (obj === null) return;
    const krs = await this.repo.keyResults(orbitId, objectiveId);
    const weighted = krs.map((kr) => ({ progressPct: kr.progressPct, weight: kr.weight }));
    const measuredCount = weighted.filter((w) => w.progressPct !== null).length;
    const progressPct = objectiveProgress(weighted);
    const lastStatus = objectiveStatus({
      progressPct,
      measuredCount,
      totalCount: krs.length,
      createdAt: obj.createdAt,
      targetAt: obj.targetAt,
      now,
    });
    await this.repo.setObjectiveRollup(orbitId, objectiveId, { progressPct, lastStatus, updatedAt: now.toISOString() });
    if (lastStatus !== obj.lastStatus) await this.outbox.append(actor.command, [objectiveChanged(objectiveId, obj.version + 1, { state: obj.state, status: lastStatus }, { state: obj.state, status: obj.lastStatus })]);
  }
}
