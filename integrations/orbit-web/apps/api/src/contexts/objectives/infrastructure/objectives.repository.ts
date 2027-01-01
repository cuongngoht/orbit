// OBJECTIVES REPOSITORY (0.8.2, P8): account-scoped PostgreSQL persistence for objectives, key results, append-only
// evaluations, work proposals, and linked missions (`workforce.missions` where origin_kind = 'objective').
import { Inject, Injectable } from "@nestjs/common";
import type {
  Deliverable,
  EvaluationMeasurement,
  KeyResultDirection,
  KeyResultMetricKind,
  KeyResultView,
  LinkedObjectiveMission,
  MissionTarget,
  ObjectiveCadence,
  ObjectiveCounts,
  ObjectiveDetail,
  ObjectiveEvaluationView,
  ObjectiveScope,
  ObjectiveState,
  ObjectiveStatus,
  ObjectiveSummary,
  PerformanceWindow,
  ObjectiveProposalState,
  WorkProposalView,
} from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const maybeNum = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toSummary(r: Row): ObjectiveSummary {
  return {
    id: String(r.id),
    title: String(r.title),
    description: String(r.description),
    scope: String(r.scope) as ObjectiveScope,
    departmentId: r.department_id === null ? null : String(r.department_id),
    departmentName: r.department_name === null || r.department_name === undefined ? null : String(r.department_name),
    ownerEmployeeId: r.owner_employee_id === null ? null : String(r.owner_employee_id),
    ownerEmployeeName: r.owner_employee_name === null || r.owner_employee_name === undefined ? null : String(r.owner_employee_name),
    state: String(r.state) as ObjectiveState,
    cadence: String(r.cadence) as ObjectiveCadence,
    targetAt: maybeIso(r.target_at),
    nextEvalAt: maybeIso(r.next_eval_at),
    lastEvalAt: maybeIso(r.last_eval_at),
    lastStatus: r.last_status === null ? null : (String(r.last_status) as ObjectiveStatus),
    progressPct: maybeNum(r.progress_pct),
    keyResultCount: Number(r.key_result_count ?? 0),
    pendingProposalCount: Number(r.pending_proposal_count ?? 0),
    linkedMissionCount: Number(r.linked_mission_count ?? 0),
    createdBy: String(r.created_by),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    version: Number(r.version),
  };
}

function toKeyResult(r: Row): KeyResultView {
  return {
    id: String(r.id),
    objectiveId: String(r.objective_id),
    title: String(r.title),
    metricKind: String(r.metric_kind) as KeyResultMetricKind,
    metricWindow: String(r.metric_window) as PerformanceWindow,
    departmentId: r.department_id === null ? null : String(r.department_id),
    employeeId: r.employee_id === null ? null : String(r.employee_id),
    unit: String(r.unit),
    direction: String(r.direction) as KeyResultDirection,
    startValue: Number(r.start_value),
    targetValue: Number(r.target_value),
    currentValue: maybeNum(r.current_value),
    progressPct: maybeNum(r.progress_pct),
    weight: Number(r.weight),
    lastMeasuredAt: maybeIso(r.last_measured_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    version: Number(r.version),
  };
}

function toEvaluation(r: Row): ObjectiveEvaluationView {
  return {
    id: String(r.id),
    objectiveId: String(r.objective_id),
    trigger: String(r.trigger) as "scheduled" | "manual",
    status: String(r.status) as ObjectiveStatus,
    progressPct: maybeNum(r.progress_pct),
    summary: String(r.summary),
    measurements: (Array.isArray(r.measurements) ? r.measurements : []) as EvaluationMeasurement[],
    decisionId: r.decision_id === null ? null : String(r.decision_id),
    actor: String(r.actor),
    evaluatedAt: iso(r.evaluated_at),
  };
}

function toProposal(r: Row): WorkProposalView {
  return {
    id: String(r.id),
    objectiveId: String(r.objective_id),
    title: String(r.title),
    goal: String(r.goal),
    deliverables: (Array.isArray(r.deliverables) ? r.deliverables : []) as Deliverable[],
    acceptanceCriteria: Array.isArray(r.acceptance_criteria) ? (r.acceptance_criteria as string[]) : [],
    target: r.target as MissionTarget,
    rationale: String(r.rationale),
    priority: Number(r.priority),
    deadline: maybeIso(r.deadline),
    state: String(r.state) as ObjectiveProposalState,
    proposedBy: String(r.proposed_by),
    decisionId: r.decision_id === null ? null : String(r.decision_id),
    decidedBy: r.decided_by === null ? null : String(r.decided_by),
    decidedAt: maybeIso(r.decided_at),
    decisionReason: r.decision_reason === null ? null : String(r.decision_reason),
    missionId: r.mission_id === null ? null : String(r.mission_id),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    version: Number(r.version),
  };
}

const SUMMARY_SELECT = `
  SELECT o.*,
         d.name AS department_name,
         e.name AS owner_employee_name,
         (SELECT count(*) FROM objectives.key_results kr WHERE kr.account_id = o.account_id AND kr.objective_id = o.id) AS key_result_count,
         (SELECT count(*) FROM objectives.proposals p WHERE p.account_id = o.account_id AND p.objective_id = o.id AND p.state = 'pending') AS pending_proposal_count,
         (SELECT count(*) FROM workforce.missions m WHERE m.account_id = o.account_id AND m.origin_kind = 'objective' AND m.origin_ref = o.id::text) AS linked_mission_count
    FROM objectives.objectives o
    LEFT JOIN workforce.departments d ON d.account_id = o.account_id AND d.id = o.department_id
    LEFT JOIN workforce.employees e ON e.account_id = o.account_id AND e.id = o.owner_employee_id
`;

@Injectable()
export class ObjectivesRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async departmentExists(orbitId: string, departmentId: string): Promise<boolean> {
    const r = await this.db.one("SELECT 1 AS ok FROM workforce.departments WHERE account_id = $1 AND id = $2 AND archived_at IS NULL", [orbitId, departmentId]);
    return r !== null;
  }

  async employeeExists(orbitId: string, employeeId: string): Promise<boolean> {
    const r = await this.db.one("SELECT 1 AS ok FROM workforce.employees WHERE account_id = $1 AND id = $2 AND employment <> 'deleted'", [orbitId, employeeId]);
    return r !== null;
  }

  async list(orbitId: string, filter: { state?: ObjectiveState; scope?: ObjectiveScope; departmentId?: string }): Promise<{ items: ObjectiveSummary[]; counts: ObjectiveCounts }> {
    const clauses: string[] = ["o.account_id = $1"];
    const args: string[] = [orbitId];
    if (filter.state) {
      args.push(filter.state);
      clauses.push(`o.state = $${args.length}`);
    }
    if (filter.scope) {
      args.push(filter.scope);
      clauses.push(`o.scope = $${args.length}`);
    }
    if (filter.departmentId) {
      args.push(filter.departmentId);
      clauses.push(`o.department_id = $${args.length}`);
    }
    const rows = await this.db.query(`${SUMMARY_SELECT} WHERE ${clauses.join(" AND ")} ORDER BY o.updated_at DESC, o.id`, args);
    const countRows = await this.db.query("SELECT state, count(*)::int AS n FROM objectives.objectives WHERE account_id = $1 GROUP BY state", [orbitId]);
    const counts: ObjectiveCounts = { total: 0, draft: 0, active: 0, achieved: 0, missed: 0, cancelled: 0 };
    for (const r of countRows) {
      const n = Number(r.n);
      const st = String(r.state) as ObjectiveState;
      counts[st] = n;
      counts.total += n;
    }
    return { items: rows.map(toSummary), counts };
  }

  async summary(orbitId: string, id: string): Promise<ObjectiveSummary | null> {
    const r = await this.db.one(`${SUMMARY_SELECT} WHERE o.account_id = $1 AND o.id = $2`, [orbitId, id]);
    return r === null ? null : toSummary(r);
  }

  async keyResults(orbitId: string, objectiveId: string): Promise<KeyResultView[]> {
    const rows = await this.db.query("SELECT * FROM objectives.key_results WHERE account_id = $1 AND objective_id = $2 ORDER BY created_at ASC, id", [orbitId, objectiveId]);
    return rows.map(toKeyResult);
  }

  async keyResult(orbitId: string, objectiveId: string, krId: string): Promise<KeyResultView | null> {
    const r = await this.db.one("SELECT * FROM objectives.key_results WHERE account_id = $1 AND objective_id = $2 AND id = $3", [orbitId, objectiveId, krId]);
    return r === null ? null : toKeyResult(r);
  }

  async evaluations(orbitId: string, objectiveId: string, limit = 25): Promise<ObjectiveEvaluationView[]> {
    const rows = await this.db.query("SELECT * FROM objectives.evaluations WHERE account_id = $1 AND objective_id = $2 ORDER BY evaluated_at DESC, id DESC LIMIT $3", [orbitId, objectiveId, limit]);
    return rows.map(toEvaluation);
  }

  async proposals(orbitId: string, objectiveId: string): Promise<WorkProposalView[]> {
    const rows = await this.db.query("SELECT * FROM objectives.proposals WHERE account_id = $1 AND objective_id = $2 ORDER BY created_at DESC, id DESC", [orbitId, objectiveId]);
    return rows.map(toProposal);
  }

  async proposal(orbitId: string, objectiveId: string, proposalId: string): Promise<WorkProposalView | null> {
    const r = await this.db.one("SELECT * FROM objectives.proposals WHERE account_id = $1 AND objective_id = $2 AND id = $3", [orbitId, objectiveId, proposalId]);
    return r === null ? null : toProposal(r);
  }

  async linkedMissions(orbitId: string, objectiveId: string): Promise<LinkedObjectiveMission[]> {
    const rows = await this.db.query(
      `SELECT id, title, state, external_ref, created_at, updated_at
         FROM workforce.missions
        WHERE account_id = $1 AND origin_kind = 'objective' AND origin_ref = $2
        ORDER BY created_at DESC, id DESC
        LIMIT 50`,
      [orbitId, objectiveId],
    );
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      state: String(r.state),
      proposalId: r.external_ref === null ? null : String(r.external_ref),
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    }));
  }

  async detail(orbitId: string, id: string): Promise<ObjectiveDetail | null> {
    const objective = await this.summary(orbitId, id);
    if (objective === null) return null;
    const keyResults = await this.keyResults(orbitId, id);
    const evaluations = await this.evaluations(orbitId, id);
    const proposals = await this.proposals(orbitId, id);
    const missions = await this.linkedMissions(orbitId, id);
    return { objective, keyResults, evaluations, proposals, missions, asOf: new Date().toISOString() };
  }

  async insertObjective(row: {
    id: string;
    orbitId: string;
    title: string;
    description: string;
    scope: ObjectiveScope;
    departmentId: string | null;
    ownerEmployeeId: string | null;
    state: ObjectiveState;
    cadence: ObjectiveCadence;
    targetAt: string | null;
    nextEvalAt: string | null;
    createdBy: string;
    at: string;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO objectives.objectives
         (id, account_id, title, description, scope, department_id, owner_employee_id, state, cadence, target_at, next_eval_at, created_by, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, 1)`,
      [row.id, row.orbitId, row.title, row.description, row.scope, row.departmentId, row.ownerEmployeeId, row.state, row.cadence, row.targetAt, row.nextEvalAt, row.createdBy, row.at],
    );
  }

  async updateObjective(
    orbitId: string,
    id: string,
    expectedVersion: number,
    patch: {
      title: string;
      description: string;
      ownerEmployeeId: string | null;
      state: ObjectiveState;
      cadence: ObjectiveCadence;
      targetAt: string | null;
      nextEvalAt: string | null;
      updatedAt: string;
    },
  ): Promise<boolean> {
    const r = await this.db.one(
      `UPDATE objectives.objectives
          SET title = $4, description = $5, owner_employee_id = $6, state = $7, cadence = $8, target_at = $9, next_eval_at = $10, updated_at = $11, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $3
        RETURNING version`,
      [orbitId, id, expectedVersion, patch.title, patch.description, patch.ownerEmployeeId, patch.state, patch.cadence, patch.targetAt, patch.nextEvalAt, patch.updatedAt],
    );
    return r !== null;
  }

  async setObjectiveRollup(
    orbitId: string,
    id: string,
    rollup: { progressPct: number | null; lastStatus: ObjectiveStatus | null; lastEvalAt?: string | null; nextEvalAt?: string | null; updatedAt: string },
  ): Promise<void> {
    if (rollup.lastEvalAt !== undefined) {
      await this.db.query(
        `UPDATE objectives.objectives
            SET progress_pct = $3, last_status = $4, last_eval_at = $5, next_eval_at = $6, updated_at = $7, version = version + 1
          WHERE account_id = $1 AND id = $2`,
        [orbitId, id, rollup.progressPct, rollup.lastStatus, rollup.lastEvalAt, rollup.nextEvalAt ?? null, rollup.updatedAt],
      );
      return;
    }
    await this.db.query(
      `UPDATE objectives.objectives
          SET progress_pct = $3, last_status = $4, updated_at = $5, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, rollup.progressPct, rollup.lastStatus, rollup.updatedAt],
    );
  }

  async insertKeyResult(row: {
    id: string;
    orbitId: string;
    objectiveId: string;
    title: string;
    metricKind: KeyResultMetricKind;
    metricWindow: PerformanceWindow;
    departmentId: string | null;
    employeeId: string | null;
    unit: string;
    direction: KeyResultDirection;
    startValue: number;
    targetValue: number;
    currentValue: number | null;
    progressPct: number | null;
    weight: number;
    lastMeasuredAt: string | null;
    at: string;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO objectives.key_results
         (id, account_id, objective_id, title, metric_kind, metric_window, department_id, employee_id, unit, direction, start_value, target_value, current_value, progress_pct, weight, last_measured_at, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $17, 1)`,
      [
        row.id,
        row.orbitId,
        row.objectiveId,
        row.title,
        row.metricKind,
        row.metricWindow,
        row.departmentId,
        row.employeeId,
        row.unit,
        row.direction,
        row.startValue,
        row.targetValue,
        row.currentValue,
        row.progressPct,
        row.weight,
        row.lastMeasuredAt,
        row.at,
      ],
    );
  }

  async updateKeyResult(
    orbitId: string,
    objectiveId: string,
    krId: string,
    expectedVersion: number,
    patch: {
      title: string;
      metricWindow: PerformanceWindow;
      unit: string;
      direction: KeyResultDirection;
      startValue: number;
      targetValue: number;
      progressPct: number | null;
      weight: number;
      updatedAt: string;
    },
  ): Promise<boolean> {
    const r = await this.db.one(
      `UPDATE objectives.key_results
          SET title = $5, metric_window = $6, unit = $7, direction = $8, start_value = $9, target_value = $10, progress_pct = $11, weight = $12, updated_at = $13, version = version + 1
        WHERE account_id = $1 AND objective_id = $2 AND id = $3 AND version = $4
        RETURNING version`,
      [orbitId, objectiveId, krId, expectedVersion, patch.title, patch.metricWindow, patch.unit, patch.direction, patch.startValue, patch.targetValue, patch.progressPct, patch.weight, patch.updatedAt],
    );
    return r !== null;
  }

  async updateKeyResultMeasurement(
    orbitId: string,
    krId: string,
    value: number | null,
    progressPct: number | null,
    at: string,
  ): Promise<void> {
    await this.db.query(
      `UPDATE objectives.key_results
          SET current_value = $3, progress_pct = $4, last_measured_at = $5, updated_at = $5, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, krId, value, progressPct, at],
    );
  }

  async deleteKeyResult(orbitId: string, objectiveId: string, krId: string): Promise<boolean> {
    const r = await this.db.one("DELETE FROM objectives.key_results WHERE account_id = $1 AND objective_id = $2 AND id = $3 RETURNING id", [orbitId, objectiveId, krId]);
    return r !== null;
  }

  async insertEvaluation(row: {
    id: string;
    orbitId: string;
    objectiveId: string;
    trigger: "scheduled" | "manual";
    status: ObjectiveStatus;
    progressPct: number | null;
    summary: string;
    measurements: EvaluationMeasurement[];
    decisionId: string | null;
    actor: string;
    evaluatedAt: string;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO objectives.evaluations
         (id, account_id, objective_id, trigger, status, progress_pct, summary, measurements, decision_id, actor, evaluated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
      [row.id, row.orbitId, row.objectiveId, row.trigger, row.status, row.progressPct, row.summary, jsonParam(row.measurements), row.decisionId, row.actor, row.evaluatedAt],
    );
  }

  async insertProposal(row: {
    id: string;
    orbitId: string;
    objectiveId: string;
    title: string;
    goal: string;
    deliverables: Deliverable[];
    acceptanceCriteria: string[];
    target: MissionTarget;
    rationale: string;
    priority: number;
    deadline: string | null;
    proposedBy: string;
    decisionId: string | null;
    at: string;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO objectives.proposals
         (id, account_id, objective_id, title, goal, deliverables, acceptance_criteria, target, rationale, priority, deadline, state, proposed_by, decision_id, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8::jsonb, $9, $10, $11, 'pending', $12, $13, $14, $14, 1)`,
      [
        row.id,
        row.orbitId,
        row.objectiveId,
        row.title,
        row.goal,
        jsonParam(row.deliverables),
        row.acceptanceCriteria,
        jsonParam(row.target),
        row.rationale,
        row.priority,
        row.deadline,
        row.proposedBy,
        row.decisionId,
        row.at,
      ],
    );
  }

  async settleProposal(
    orbitId: string,
    objectiveId: string,
    proposalId: string,
    expectedVersion: number,
    patch: {
      state: "accepted" | "rejected" | "withdrawn";
      decidedBy: string;
      decidedAt: string;
      decisionReason: string | null;
      decisionId: string | null;
      missionId: string | null;
    },
  ): Promise<boolean> {
    const r = await this.db.one(
      `UPDATE objectives.proposals
          SET state = $5, decided_by = $6, decided_at = $7, decision_reason = $8, decision_id = COALESCE($9, decision_id), mission_id = $10, updated_at = $7, version = version + 1
        WHERE account_id = $1 AND objective_id = $2 AND id = $3 AND version = $4 AND state = 'pending'
        RETURNING version`,
      [orbitId, objectiveId, proposalId, expectedVersion, patch.state, patch.decidedBy, patch.decidedAt, patch.decisionReason, patch.decisionId, patch.missionId],
    );
    return r !== null;
  }

  async dueForEvaluation(limit: number, now: Date): Promise<{ accountId: string; id: string; nextEvalAt: string }[]> {
    const rows = await this.db.query(
      `SELECT account_id, id, next_eval_at
         FROM objectives.objectives
        WHERE state = 'active' AND cadence <> 'manual' AND next_eval_at IS NOT NULL AND next_eval_at <= $1 AND ${notDeleting("objectives.account_id")}
        ORDER BY next_eval_at ASC, id ASC
        LIMIT $2`,
      [now.toISOString(), limit],
    );
    return rows.map((r) => ({ accountId: String(r.account_id), id: String(r.id), nextEvalAt: iso(r.next_eval_at) }));
  }
}
