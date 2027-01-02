// WHAT ORBIT WEB ITSELF HAS TO SHOW A RESPONSIBILITY (0.9.1, ADR 0069), read only: the lines of the office's journal since a
// moment, and the work, the questions, the objectives, the requirements and the approvals as they are now. Whose they are is
// asked in every query (`Within`): what is not its employee's to know is not read, rather than read and left out.
import { Inject, Injectable } from "@nestjs/common";
import type { OrbitReach, ThresholdMeasure } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { HEARD_TYPES, type ApprovalFact, type Happening, type ObjectiveFact, type Only, type QuestionFact, type RequirementFact, type WorkFact } from "../domain/orbit-findings.js";
import { ORIGIN, originOf } from "./origins.js";
import type { EmployeeOfProfile } from "./profiles.repository.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));

// Whose facts they are: an employee's own; of whoever it manages; its department's; of the managers (a CEO's team); or the
// whole company's.
export interface Within {
  kind: "own" | "team" | "department" | "managers" | "company";
  self: string;
  departmentId: string | null;
}
export function within(e: Pick<EmployeeOfProfile, "id" | "role" | "departmentId">, reach: OrbitReach): Within {
  return { kind: reach === "team" && e.role === "ceo" ? "managers" : reach, self: e.id, departmentId: e.departmentId };
}
// Of an employee `e` of a query whose $1 is the account: $2 who, $3 the employee itself, $4 its department.
const WHO = `CASE $2::text WHEN 'own' THEN e.id = $3::uuid WHEN 'team' THEN e.department_id = $4::uuid AND e.id <> $3::uuid WHEN 'department' THEN e.department_id = $4::uuid
    WHEN 'managers' THEN EXISTS (SELECT 1 FROM workforce.appointments ap JOIN workforce.departments ad ON ad.account_id = ap.account_id AND ad.id = ap.department_id AND ad.system_kind IS NULL
                                  WHERE ap.account_id = e.account_id AND ap.employee_id = e.id AND ap.role = 'manager' AND ap.state = 'active')
    ELSE true END`;
const who = (w: Within): [string, string, string | null] => [w.kind, w.self, w.departmentId];

// (A colleague's check of a result is part of that result's story, and nobody has to look after it.)
const WORK_OF_ITS_OWN = "m.origin_kind IS DISTINCT FROM 'check'";
const WORK = `SELECT a.id, a.parent_id, a.state, a.waiting_on, a.reason, m.id AS mission_id, m.title, m.state AS mission_state, m.priority, m.deadline, ${ORIGIN.of},
         e.name AS employee, d.name AS department, h.revision, h.submitted_at, p.at AS moved_at
    FROM workforce.assignments a
    JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
    ${ORIGIN.from}
    JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
    LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
    LEFT JOIN LATERAL (SELECT x.revision, x.submitted_at FROM workforce.handoffs x WHERE x.account_id = a.account_id AND x.assignment_id = a.id ORDER BY x.revision DESC LIMIT 1) h ON true
    LEFT JOIN LATERAL (SELECT max(x.updated_at) AS at FROM workforce.assignments x WHERE x.account_id = a.account_id AND x.mission_id = a.mission_id) p ON true
   WHERE a.account_id = $1 AND ${WORK_OF_ITS_OWN} AND ${WHO}`;
const workOf = (r: Row): WorkFact => ({
  assignmentId: s(r.id), root: r.parent_id === null, state: s(r.state), waitingOn: text(r.waiting_on), reason: text(r.reason), missionId: s(r.mission_id), title: s(r.title), missionState: s(r.mission_state), priority: Number(r.priority),
  deadline: maybeIso(r.deadline), employee: s(r.employee), department: text(r.department), ...originOf(r),
  handedIn: r.revision === null ? null : { revision: Number(r.revision), at: iso(r.submitted_at) }, movedAt: iso(r.moved_at),
});

const QUESTIONS = `SELECT c.id, c.question, c.asked_at, c.state, m.id AS mission_id, m.title, ${ORIGIN.of}, e.name AS employee, d.name AS department
    FROM workforce.clarifications c
    JOIN workforce.assignments a ON a.account_id = c.account_id AND a.id = c.asker_assignment_id
    JOIN workforce.missions m ON m.account_id = c.account_id AND m.id = c.mission_id
    ${ORIGIN.from}
    JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
    LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
   WHERE c.account_id = $1 AND ${WHO}`;
const questionOf = (r: Row): QuestionFact => ({
  id: s(r.id), question: s(r.question), askedAt: iso(r.asked_at), open: r.state === "open", missionId: s(r.mission_id), mission: s(r.title), employee: s(r.employee), department: text(r.department), ...originOf(r),
});

// An objective is its owner's, and its department's; the company's own are the whole company's.
const OBJECTIVES = `SELECT o.id, o.title, o.state, o.last_status, o.target_at, e.name AS employee, d.name AS department
    FROM objectives.objectives o
    LEFT JOIN workforce.employees e ON e.account_id = o.account_id AND e.id = o.owner_employee_id
    LEFT JOIN workforce.departments d ON d.account_id = o.account_id AND d.id = o.department_id
   WHERE o.account_id = $1 AND CASE $2::text WHEN 'company' THEN true WHEN 'department' THEN o.department_id = $4::uuid OR e.department_id = $4::uuid ELSE e.id IS NOT NULL AND (${WHO}) END`;
const objectiveOf = (r: Row): ObjectiveFact => ({ id: s(r.id), title: s(r.title), state: s(r.state), status: text(r.last_status), targetAt: maybeIso(r.target_at), employee: text(r.employee), department: text(r.department) });

// What an approval was asked for by: an employee's attempt, or an employee's own work (else it is the company's).
const APPROVALS = `SELECT x.id, x.action, x.summary, x.state, x.requested_at, e.name AS employee
    FROM governance.approvals x
    LEFT JOIN governance.run_bindings b ON b.account_id = x.account_id AND b.run_id = x.run_id AND b.resource_kind = 'employee'
    LEFT JOIN workforce.employees e ON e.account_id = x.account_id AND e.id::text = COALESCE(b.resource_id, x.params ->> 'employee')
   WHERE x.account_id = $1 AND x.workspace_id IS NULL AND CASE $2::text WHEN 'company' THEN true ELSE e.id IS NOT NULL AND (${WHO}) END`;
const approvalOf = (r: Row): ApprovalFact => ({ id: s(r.id), action: s(r.action), summary: s(r.summary), state: s(r.state), requestedAt: iso(r.requested_at), employee: text(r.employee) });

const TYPES = HEARD_TYPES.map((t) => `'${t}'`).join(", ");

@Injectable()
export class OrbitFactsReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The journal's lines of these types, written down from one moment to another, in that order: the first `page` of them, and
  // whatever was written in the same moment as the last (one command may write many).
  async journal(orbitId: string, types: readonly string[], from: string, until: string, page: number): Promise<Happening[]> {
    // (The list the index is made over is said again: it is what lets the index be used.)
    const rows = await this.db.query(
      `SELECT * FROM (SELECT seq, type, aggregate_id, aggregate_version, correlation_id, mission_id, payload, occurred_at FROM workforce.events
        WHERE account_id = $1 AND type IN (${TYPES}) AND type = ANY($2) AND occurred_at >= $3 AND occurred_at <= $4 ORDER BY occurred_at FETCH FIRST $5 ROWS WITH TIES) x ORDER BY occurred_at, seq`,
      [orbitId, types, from, until, page],
    );
    return rows.map((r) => ({ seq: s(r.seq), type: s(r.type), aggregateId: s(r.aggregate_id), aggregateVersion: Number(r.aggregate_version), correlationId: s(r.correlation_id), missionId: text(r.mission_id), payload: r.payload as Happening["payload"], at: iso(r.occurred_at) }));
  }

  // These pieces of work, as they are now: by their assignments, or (`missions`) the roots of these missions.
  async work(orbitId: string, w: Within, of: { assignments?: readonly string[]; missions?: readonly string[] }): Promise<WorkFact[]> {
    const { assignments = [], missions = [] } = of;
    if (assignments.length + missions.length === 0) return [];
    return (await this.db.query(`${WORK} AND (a.id = ANY($5) OR (a.parent_id IS NULL AND a.mission_id = ANY($6)))`, [orbitId, ...who(w), assignments, missions])).map(workOf);
  }

  // The work that goes on: every mission's root, and whatever part of one is blocked. (`since`: and what ended after that.)
  async goingOn(orbitId: string, w: Within, since: string | null, limit: number): Promise<WorkFact[]> {
    const rows = await this.db.query(
      `${WORK} AND a.mission_id IN (SELECT id FROM workforce.missions WHERE account_id = $1 AND state = 'open' UNION ALL SELECT id FROM workforce.missions WHERE account_id = $1 AND state <> 'open' AND updated_at > $5)
         AND (a.parent_id IS NULL OR a.state = 'BLOCKED') ORDER BY m.priority DESC, m.created_at, a.id LIMIT $6`,
      [orbitId, ...who(w), since ?? "infinity", limit],
    );
    return rows.map(workOf);
  }

  // The roots of what goes on that a condition may be so of, what is due or has stood still longest first.
  async mayBeSo(orbitId: string, w: Within, only: Only, limit: number): Promise<WorkFact[]> {
    const rows = await this.db.query(
      `${WORK} AND m.state = 'open' AND a.parent_id IS NULL AND (a.state = 'AWAITING_ACCEPTANCE') = $5::boolean
         AND ($6::timestamptz IS NULL OR h.submitted_at <= $6) AND ($7::timestamptz IS NULL OR p.at <= $7) AND ($8::timestamptz IS NULL OR m.deadline > $8) AND ($9::timestamptz IS NULL OR m.deadline <= $9)
       ORDER BY COALESCE(m.deadline, p.at), a.id LIMIT $10`,
      [orbitId, ...who(w), only.waiting, only.handedInBy, only.movedBy, only.dueAfter, only.dueBy, limit],
    );
    return rows.map(workOf);
  }

  // Questions nobody answered yet -- or these, whatever became of them.
  async questions(orbitId: string, w: Within, ids: readonly string[] | null, limit: number): Promise<QuestionFact[]> {
    return (await this.db.query(`${QUESTIONS} AND ($5::uuid[] IS NULL AND c.state = 'open' OR c.id = ANY($5)) ORDER BY c.asked_at, c.id LIMIT $6`, [orbitId, ...who(w), ids, limit])).map(questionOf);
  }

  // Objectives somebody works towards -- or these.
  async objectives(orbitId: string, w: Within, ids: readonly string[] | null, limit: number): Promise<ObjectiveFact[]> {
    return (await this.db.query(`${OBJECTIVES} AND ($5::uuid[] IS NULL AND o.state = 'active' OR o.id = ANY($5)) ORDER BY o.target_at NULLS LAST, o.id LIMIT $6`, [orbitId, ...who(w), ids, limit])).map(objectiveOf);
  }

  // Requirements the owner accepted (the Software Factory's are the company's, and nobody else's).
  async requirements(orbitId: string, w: Within, of: { ids: readonly string[] } | { since: string }, limit: number): Promise<RequirementFact[]> {
    if (w.kind !== "company") return [];
    const rows = await this.db.query(
      `SELECT r.id, v.revision_no, v.objective, v.accepted_at FROM factory.requirements r JOIN factory.requirement_revisions v ON v.account_id = r.account_id AND v.id = r.current_revision_id
        WHERE r.account_id = $1 AND r.state = 'accepted' AND v.accepted_at IS NOT NULL AND (r.id = ANY($2) OR v.accepted_at > $3) ORDER BY v.accepted_at, r.id LIMIT $4`,
      [orbitId, "ids" in of ? of.ids : [], "since" in of ? of.since : "infinity", limit],
    );
    return rows.map((r) => ({ id: s(r.id), revision: Number(r.revision_no), objective: s(r.objective), acceptedAt: iso(r.accepted_at) }));
  }

  // What waits for the owner's approval -- or these.
  async approvals(orbitId: string, w: Within, ids: readonly string[] | null, limit: number): Promise<ApprovalFact[]> {
    return (await this.db.query(`${APPROVALS} AND ($5::text[] IS NULL AND x.state = 'pending' AND x.expires_at > now() OR x.id = ANY($5)) ORDER BY x.requested_at, x.id LIMIT $6`, [orbitId, ...who(w), ids, limit])).map(approvalOf);
  }

  // One of Orbit Web's own counts, now.
  async count(orbitId: string, w: Within, measure: ThresholdMeasure, now: string): Promise<number> {
    const roots = (and: string): string => `SELECT count(*) AS n FROM workforce.missions m JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL
      JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id WHERE m.account_id = $1 AND m.state = 'open' AND ${WORK_OF_ITS_OWN} AND ${WHO} AND $5::timestamptz IS NOT NULL ${and}`;
    const SQL: Record<ThresholdMeasure, string> = {
      open_missions: roots(""),
      results_waiting: roots("AND a.state = 'AWAITING_ACCEPTANCE'"),
      overdue_missions: roots("AND m.deadline <= $5 AND a.state <> 'AWAITING_ACCEPTANCE'"),
      blocked_work: `SELECT count(*) AS n FROM workforce.missions m JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
        WHERE m.account_id = $1 AND m.state = 'open' AND ${WORK_OF_ITS_OWN} AND ${WHO} AND $5::timestamptz IS NOT NULL AND a.state = 'BLOCKED' AND a.waiting_on IS DISTINCT FROM 'lead' AND a.waiting_on IS DISTINCT FROM 'information'`,
      questions_waiting: `SELECT count(*) AS n FROM workforce.clarifications c JOIN workforce.assignments a ON a.account_id = c.account_id AND a.id = c.asker_assignment_id JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
        WHERE c.account_id = $1 AND c.state = 'open' AND ${WHO} AND $5::timestamptz IS NOT NULL`,
      problems_open: `SELECT count(*) AS n FROM autonomy.occurrences o JOIN workforce.employees e ON e.account_id = o.account_id AND e.id = o.employee_id WHERE o.account_id = $1 AND o.state = 'BLOCKED' AND ${WHO} AND $5::timestamptz IS NOT NULL`,
    };
    return Number((await this.db.one(SQL[measure], [orbitId, ...who(w), now]))?.n ?? 0);
  }
}
