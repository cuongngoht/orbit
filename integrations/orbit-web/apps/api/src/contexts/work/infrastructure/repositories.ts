// THE WORK CONTEXT'S REPOSITORIES: one per aggregate, each asked with the OrbitId first, each writing in the caller's
// transaction (Db.tx is the unit of work). A save names the version the aggregate was read at: a row that moved in the
// meantime is refused (stale_version), never overwritten. The reservation is the assignment repository's to keep in
// step with the state it saves -- inserted when an assignment starts holding its employee, deleted when it lets go --
// and the database itself refuses one employee holding two assignments (primary key) and a holding state without its
// reservation (a constraint trigger at commit).
import { Inject, Injectable } from "@nestjs/common";
import type { AssignmentState, HandoffAnswers, HandoffStatus } from "@orbit-web/contracts";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION, type Row } from "../../../infra/db/db.js";
import { conflictWith, stale } from "../../shared/domain.js";
import { Assignment, type AssignmentData } from "../domain/assignment.js";
import { Mission, type MissionData } from "../domain/mission.js";
import { storedOrigin, type OriginRecord } from "../domain/origin.js";

const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// Where a stored mission came from, read from its row (workforce.missions).
export const missionOriginOf = (r: Row): OriginRecord =>
  storedOrigin({
    kind: strOrNull(r.origin_kind),
    ref: strOrNull(r.origin_ref),
    externalRef: strOrNull(r.external_ref),
    causalDepth: Number(r.causal_depth ?? 0),
    templateId: strOrNull(r.template_id),
    templateRevision: r.template_revision === null || r.template_revision === undefined ? null : Number(r.template_revision),
    scheduleId: strOrNull(r.schedule_id),
    occurrenceId: strOrNull(r.occurrence_id),
  });

const missionOf = (r: Row): Mission =>
  Mission.restore({
    id: str(r.id),
    orbitId: str(r.account_id),
    title: str(r.title),
    goal: str(r.goal),
    state: str(r.state) as MissionData["state"],
    createdBy: str(r.created_by),
    acceptanceMode: str(r.acceptance_mode) as MissionData["acceptanceMode"],
    acceptanceCriteria: r.acceptance_criteria as string[],
    deliverables: r.deliverables as MissionData["deliverables"],
    researchWorkspaceId: strOrNull(r.research_workspace_id),
    sourceRevisionIds: r.source_revision_ids as string[],
    deadline: strOrNull(r.deadline),
    priority: Number(r.priority),
    planRevision: Number(r.plan_revision),
    origin: missionOriginOf(r),
    delegation: (r.delegation as MissionData["delegation"] | undefined) ?? null,
    confined: (r.confined as MissionData["confined"] | undefined) ?? null,
    runCeiling: (r.run_ceiling as MissionData["runCeiling"] | undefined) ?? null,
    critical: r.critical === true,
    shows: (r.shows as MissionData["shows"] | undefined) ?? null,
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
    version: Number(r.version),
  });

export const assignmentDataOf = (r: Row): AssignmentData => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  missionId: str(r.mission_id),
  parentId: strOrNull(r.parent_id),
  unitKey: strOrNull(r.unit_key),
  employeeId: str(r.employee_id),
  state: str(r.state) as AssignmentState,
  reason: strOrNull(r.reason),
  waitingOn: strOrNull(r.waiting_on),
  brief: r.brief as AssignmentData["brief"],
  execution: (r.execution as AssignmentData["execution"]) ?? null,
  handoffRevision: Number(r.handoff_revision),
  reworkCount: Number(r.rework_count),
  planCount: Number(r.plan_count ?? 0),
  questionCount: Number(r.question_count ?? 0),
  pausedFrom: (strOrNull(r.paused_from) as AssignmentState | null) ?? null,
  pausedReason: strOrNull(r.paused_reason),
  pausedWaitingOn: strOrNull(r.paused_waiting_on),
  blockedFrom: (strOrNull(r.blocked_from) as AssignmentState | null) ?? null,
  recoveredFrom: (strOrNull(r.recovered_from) as AssignmentState | null) ?? null,
  letGo: r.let_go === true,
  apart: r.apart === true,
  target:
    r.target_kind === null || r.target_kind === undefined
      ? null
      : { kind: str(r.target_kind) as "employee" | "department" | "ceo", departmentId: strOrNull(r.target_department_id), appointmentId: strOrNull(r.target_appointment_id), appointmentRevision: r.target_appointment_revision === null ? null : Number(r.target_appointment_revision) },
  pinned: (r.pinned as AssignmentData["pinned"]) ?? null,
  priority: Number(r.priority),
  eligibleAt: str(r.eligible_at),
  deadline: strOrNull(r.deadline),
  fence: Number(r.fence),
  claimedAt: strOrNull(r.claimed_at),
  finishedAt: strOrNull(r.finished_at),
  createdBy: str(r.created_by),
  createdAt: str(r.created_at),
  updatedAt: str(r.updated_at),
  version: Number(r.version),
});

@Injectable()
export class MissionRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async get(orbitId: string, id: string, lock = false): Promise<Mission | null> {
    const row = await this.db.one(`SELECT * FROM workforce.missions WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id]);
    return row === null ? null : missionOf(row);
  }

  async insert(m: Mission): Promise<void> {
    const d = m.data;
    const o = d.origin;
    await this.db.query(
      `INSERT INTO workforce.missions (id, account_id, title, goal, state, created_by, acceptance_mode, acceptance_criteria, deliverables, research_workspace_id, source_revision_ids, deadline, priority, plan_revision, schedule_id, occurrence_id,
                                       origin_kind, origin_ref, external_ref, template_id, template_revision, causal_depth, delegation, confined, created_at, updated_at, version, run_ceiling, critical, shows)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11::jsonb, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23::jsonb, $24::jsonb, $25, $25, 1, $26::jsonb, $27, $28::text[])`,
      [d.id, d.orbitId, d.title, d.goal, d.state, d.createdBy, d.acceptanceMode, jsonParam(d.acceptanceCriteria), jsonParam(d.deliverables), d.researchWorkspaceId, jsonParam(d.sourceRevisionIds), d.deadline, d.priority, d.planRevision, o.scheduleId, o.occurrenceId, o.kind, o.ref, o.externalRef, o.template?.id ?? null, o.template?.revision ?? null, o.causalDepth, d.delegation === null ? null : jsonParam(d.delegation), d.confined === null ? null : jsonParam(d.confined), d.createdAt, d.runCeiling === null ? null : jsonParam(d.runCeiling), d.critical, d.shows === null ? null : [...d.shows]],
    );
  }

  async save(m: Mission): Promise<number> {
    const d = m.data;
    const row = await this.db.one("UPDATE workforce.missions SET state = $3, updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2 AND version = $5 RETURNING version", [d.orbitId, d.id, d.state, d.updatedAt, d.version]);
    if (row === null) throw stale("This mission changed since it was read: read it again.");
    return Number(row.version);
  }
}

@Injectable()
export class AssignmentRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async get(orbitId: string, id: string, lock = false): Promise<Assignment | null> {
    const row = await this.db.one(`SELECT * FROM workforce.assignments WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id]);
    return row === null ? null : Assignment.restore(assignmentDataOf(row));
  }

  // What an employee has now, oldest first: the assignment that holds them, and what they began by themselves.
  async claimedBy(orbitId: string, employeeId: string): Promise<string[]> {
    return (await this.db.query("SELECT id FROM workforce.assignments WHERE account_id = $1 AND employee_id = $2 AND workforce.holds_employee(state) AND NOT let_go ORDER BY created_at, id", [orbitId, employeeId])).map((r) => str(r.id));
  }

  // The assignment an employee holds now (its reservation), if any.
  async heldBy(orbitId: string, employeeId: string): Promise<Assignment | null> {
    const row = await this.db.one("SELECT a.* FROM workforce.reservations r JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id WHERE r.account_id = $1 AND r.employee_id = $2", [orbitId, employeeId]);
    return row === null ? null : Assignment.restore(assignmentDataOf(row));
  }

  // The next queued assignment of an employee: priority aged by waiting (so a low priority never waits forever), then
  // the time it became eligible, then its id. Locked, skipping rows another claim holds. `apart`: of the work they began by
  // themselves, or of the rest. `passOver`: the mission origins whose work is not taken now (automated work while its
  // employee is held for a security review).
  async nextQueued(orbitId: string, employeeId: string, apart: boolean, agingMinutes: number, passOver: readonly string[] = []): Promise<Assignment | null> {
    const row = await this.db.one(
      `SELECT a.* FROM workforce.assignments a WHERE a.account_id = $1 AND a.employee_id = $2 AND a.apart = $5 AND a.state = 'QUEUED' AND a.eligible_at <= now()
         AND NOT EXISTS (SELECT 1 FROM workforce.missions m WHERE m.account_id = a.account_id AND m.id = a.mission_id AND m.origin_kind = ANY($4::text[]))
       ORDER BY a.priority + floor(extract(epoch FROM (now() - a.eligible_at)) / ($3 * 60.0)) DESC, a.eligible_at, a.id
       LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [orbitId, employeeId, Math.max(1, agingMinutes), [...passOver], apart],
    );
    return row === null ? null : Assignment.restore(assignmentDataOf(row));
  }

  // An employee's queued work whose mission came from one of `kinds` and whose being set aside is not yet what `reason`
  // says -- a reason: not set aside, or set aside under other words (an incident reviewed since, another holding it now);
  // null: set aside -- locked, skipping rows a claim holds; at most 500 a call (what is not marked yet is passed over all
  // the same).
  async queuedFrom(orbitId: string, employeeId: string, kinds: readonly string[], reason: string | null): Promise<Assignment[]> {
    const rows = await this.db.query(
      `SELECT a.* FROM workforce.assignments a JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
       WHERE a.account_id = $1 AND a.employee_id = $2 AND a.state = 'QUEUED' AND m.origin_kind = ANY($3::text[])
         AND CASE WHEN $4::text IS NULL THEN a.waiting_on IS NOT DISTINCT FROM 'security_review'
                  ELSE a.waiting_on IS DISTINCT FROM 'security_review' OR a.reason IS DISTINCT FROM $4::text END
       ORDER BY a.eligible_at, a.id LIMIT 500 FOR UPDATE OF a SKIP LOCKED`,
      [orbitId, employeeId, [...kinds], reason],
    );
    return rows.map((r) => Assignment.restore(assignmentDataOf(r)));
  }

  async insert(a: Assignment): Promise<void> {
    const d = a.data;
    await this.db.query(
      `INSERT INTO workforce.assignments (id, account_id, mission_id, parent_id, unit_key, employee_id, state, reason, waiting_on, brief, execution, handoff_revision, rework_count, pinned, priority, eligible_at, deadline, fence, claimed_at, finished_at, created_by, created_at, updated_at, version,
         target_kind, target_department_id, target_appointment_id, target_appointment_revision, apart)
       VALUES ($1, $2, $3, $4, $5, $6, 'QUEUED', NULL, NULL, $7::jsonb, $8::jsonb, 0, 0, NULL, $9, $10, $11, 0, NULL, NULL, $12, $13, $13, 1, $14, $15, $16, $17, $18)`,
      [d.id, d.orbitId, d.missionId, d.parentId, d.unitKey, d.employeeId, jsonParam(d.brief), d.execution === null ? null : jsonParam(d.execution), d.priority, d.eligibleAt, d.deadline, d.createdBy, d.createdAt, d.target?.kind ?? null, d.target?.departmentId ?? null, d.target?.appointmentId ?? null, d.target?.appointmentRevision ?? null, d.apart],
    );
  }

  // Saves the aggregate as it is now (a new one is inserted first, as QUEUED, then saved), keeping the reservation in
  // step: taking the employee when it starts holding (refused `employee_busy` when another assignment holds them), and
  // letting go when it stops. Returns the new version.
  async save(a: Assignment): Promise<number> {
    const d = a.data;
    if (a.loadedState === null) await this.insert(a);
    const expected = a.loadedState === null ? 1 : d.version;
    if (!a.loadedHolding && a.holding) await this.reserve(d.orbitId, d.employeeId, d.id, d.updatedAt);
    if (a.loadedHolding && !a.holding) await this.db.query("DELETE FROM workforce.reservations WHERE account_id = $1 AND assignment_id = $2", [d.orbitId, d.id]);
    const row = await this.db.one(
      `UPDATE workforce.assignments SET state = $3, reason = $4, waiting_on = $5, brief = $6::jsonb, handoff_revision = $7, rework_count = $8, pinned = $9::jsonb, fence = $10,
         claimed_at = $11, finished_at = $12, updated_at = $13, version = version + 1, plan_count = $15, question_count = $16, paused_from = $17, blocked_from = $18,
         paused_reason = $19, paused_waiting_on = $20, recovered_from = $21, let_go = $22, priority = $23
       WHERE account_id = $1 AND id = $2 AND version = $14 RETURNING version`,
      [d.orbitId, d.id, d.state, d.reason, d.waitingOn, jsonParam(d.brief), d.handoffRevision, d.reworkCount, d.pinned === null ? null : jsonParam(d.pinned), d.fence, d.claimedAt, d.finishedAt, d.updatedAt, expected, d.planCount, d.questionCount, d.pausedFrom, d.blockedFrom, d.pausedReason, d.pausedWaitingOn, d.recoveredFrom, d.letGo, d.priority],
    );
    if (row === null) throw stale("This assignment changed since it was read: read it again.", { assignmentId: d.id });
    return Number(row.version);
  }

  // A handover written: the holder moves with its reservation (the old one's released, if it had one; the new one's taken
  // -- a busy new holder refuses it with employee_busy), against the version read; the database holds the rest at commit.
  async handOver(a: Assignment, fromEmployeeId: string): Promise<number> {
    const d = a.data;
    if (a.loadedHolding) await this.db.query("DELETE FROM workforce.reservations WHERE account_id = $1 AND assignment_id = $2 AND employee_id = $3", [d.orbitId, d.id, fromEmployeeId]);
    const row = await this.db.one(
      "UPDATE workforce.assignments SET employee_id = $3, pinned = $4::jsonb, fence = $5, updated_at = $6, apart = $8, version = version + 1 WHERE account_id = $1 AND id = $2 AND version = $7 RETURNING version",
      [d.orbitId, d.id, d.employeeId, d.pinned === null ? null : jsonParam(d.pinned), d.fence, d.updatedAt, d.version, d.apart],
    );
    if (row === null) throw stale("This assignment changed since it was read: read it again.", { assignmentId: d.id });
    if (a.holding) await this.reserve(d.orbitId, d.employeeId, d.id, d.updatedAt);
    return Number(row.version);
  }

  private async reserve(orbitId: string, employeeId: string, assignmentId: string, at: string): Promise<void> {
    try {
      await this.db.tx(async () => {
        await this.db.query("INSERT INTO workforce.reservations (account_id, employee_id, assignment_id, reserved_at) VALUES ($1, $2, $3, $4)", [orbitId, employeeId, assignmentId, at]);
      });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflictWith("employee_busy", "This employee already holds an assignment.", { employeeId });
      throw err;
    }
  }
}

export interface HandoffRecord {
  id: string;
  orbitId: string;
  assignmentId: string;
  runId: string | null;
  revision: number;
  digest: string;
  summary: string;
  status: HandoffStatus;
  claims: unknown[];
  missing: string[];
  // (0.9.1) What its employee says of each criterion, and what they do not know (null: nobody asked).
  answers: HandoffAnswers | null;
  submissionKey: string;
  submittedBy: string;
  submittedAt: string;
  review: { by: string; at: string; note: string } | null;
}

const handoffOf = (r: Row): HandoffRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  assignmentId: str(r.assignment_id),
  runId: strOrNull(r.run_id),
  revision: Number(r.revision),
  digest: str(r.digest),
  summary: str(r.summary),
  status: str(r.status) as HandoffStatus,
  claims: r.claims as unknown[],
  missing: r.missing as string[],
  answers: (r.answers as HandoffAnswers | undefined) ?? null,
  submissionKey: str(r.submission_key),
  submittedBy: str(r.submitted_by),
  submittedAt: str(r.submitted_at),
  review: (r.review as HandoffRecord["review"]) ?? null,
});

@Injectable()
export class HandoffRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async latest(orbitId: string, assignmentId: string): Promise<HandoffRecord | null> {
    const row = await this.db.one("SELECT * FROM workforce.handoffs WHERE account_id = $1 AND assignment_id = $2 ORDER BY revision DESC LIMIT 1", [orbitId, assignmentId]);
    return row === null ? null : handoffOf(row);
  }

  // The latest hand-in whose status is one of these (a lead supervises its parts' submitted or accepted ones).
  async latestIn(orbitId: string, assignmentId: string, statuses: readonly HandoffRecord["status"][]): Promise<HandoffRecord | null> {
    const row = await this.db.one("SELECT * FROM workforce.handoffs WHERE account_id = $1 AND assignment_id = $2 AND status = ANY($3) ORDER BY revision DESC LIMIT 1", [orbitId, assignmentId, [...statuses]]);
    return row === null ? null : handoffOf(row);
  }

  // The last one a run handed in.
  async ofRun(orbitId: string, assignmentId: string, runId: string): Promise<HandoffRecord | null> {
    const row = await this.db.one("SELECT * FROM workforce.handoffs WHERE account_id = $1 AND assignment_id = $2 AND run_id = $3 ORDER BY revision DESC LIMIT 1", [orbitId, assignmentId, runId]);
    return row === null ? null : handoffOf(row);
  }

  async bySubmission(orbitId: string, key: string): Promise<HandoffRecord | null> {
    const row = await this.db.one("SELECT * FROM workforce.handoffs WHERE account_id = $1 AND submission_key = $2", [orbitId, key]);
    return row === null ? null : handoffOf(row);
  }

  async ofAssignments(orbitId: string, assignmentIds: readonly string[]): Promise<HandoffRecord[]> {
    if (assignmentIds.length === 0) return [];
    return (await this.db.query("SELECT * FROM workforce.handoffs WHERE account_id = $1 AND assignment_id = ANY($2) ORDER BY assignment_id, revision", [orbitId, [...assignmentIds]])).map(handoffOf);
  }

  async insert(h: HandoffRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO workforce.handoffs (id, account_id, assignment_id, run_id, revision, digest, summary, status, claims, missing, submission_key, submitted_by, submitted_at, review, answers)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13, NULL, $14::jsonb)`,
      [h.id, h.orbitId, h.assignmentId, h.runId, h.revision, h.digest, h.summary, h.status, jsonParam(h.claims), jsonParam(h.missing), h.submissionKey, h.submittedBy, h.submittedAt, h.answers === null ? null : jsonParam(h.answers)],
    );
  }

  // The reviewed revision's status moves only from `submitted` (compare-and-set): one acceptance, one revision request.
  async review(orbitId: string, assignmentId: string, revision: number, status: "accepted" | "revision_requested", review: { by: string; at: string; note: string }): Promise<void> {
    const n = await this.db.run("UPDATE workforce.handoffs SET status = $4, review = $5::jsonb WHERE account_id = $1 AND assignment_id = $2 AND revision = $3 AND status = 'submitted'", [orbitId, assignmentId, revision, status, jsonParam(review)]);
    if (n === 0) throw conflictWith("stale_handoff", "This handoff was already reviewed.");
  }
}
