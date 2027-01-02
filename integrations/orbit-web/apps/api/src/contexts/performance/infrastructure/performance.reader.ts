// PERFORMANCE RECORD READER (0.8.2, P7): reads real rows of employees, departments, assignments, runs, clarifications
// and experiences inside the caller's read-only snapshot transaction so company totals and per-department / per-employee
// breakdowns always agree to the exact same point in time.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import { isACheck } from "../../execution/infrastructure/own-work.reader.js";
import type { RawAssignmentRow, RawClarificationRow, RawExperienceRow, RawPerformanceSlice, RawRunRow } from "../domain/measures.js";

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

export interface EmployeeMeta {
  id: string;
  name: string;
  departmentId: string | null;
  departmentName: string | null;
  employment: string;
  kind: string;
}

export interface DepartmentMeta {
  id: string;
  name: string;
}

@Injectable()
export class PerformanceReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  async employee(orbitId: string, employeeId: string): Promise<EmployeeMeta | null> {
    const r = await this.db.one(
      `SELECT e.id, e.name, e.department_id, d.name AS department_name, e.employment, e.kind
         FROM workforce.employees e
         LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
        WHERE e.account_id = $1 AND e.id = $2`,
      [orbitId, employeeId],
    );
    if (r === null) return null;
    return {
      id: String(r.id),
      name: String(r.name),
      departmentId: r.department_id === null ? null : String(r.department_id),
      departmentName: r.department_name === null ? null : String(r.department_name),
      employment: String(r.employment),
      kind: String(r.kind),
    };
  }

  async department(orbitId: string, departmentId: string): Promise<DepartmentMeta | null> {
    const r = await this.db.one(
      "SELECT id, name FROM workforce.departments WHERE account_id = $1 AND id = $2 AND archived_at IS NULL",
      [orbitId, departmentId],
    );
    return r === null ? null : { id: String(r.id), name: String(r.name) };
  }

  async departments(orbitId: string): Promise<DepartmentMeta[]> {
    const rows = await this.db.query(
      "SELECT id, name FROM workforce.departments WHERE account_id = $1 AND archived_at IS NULL ORDER BY position ASC, lower(name), id",
      [orbitId],
    );
    return rows.map((r) => ({ id: String(r.id), name: String(r.name) }));
  }

  async employees(orbitId: string, departmentId?: string): Promise<EmployeeMeta[]> {
    const rows =
      departmentId === undefined
        ? await this.db.query(
            `SELECT e.id, e.name, e.department_id, d.name AS department_name, e.employment, e.kind
               FROM workforce.employees e
               LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
              WHERE e.account_id = $1 AND e.kind = 'permanent' AND e.employment <> 'deleted'
              ORDER BY lower(e.name), e.id`,
            [orbitId],
          )
        : await this.db.query(
            `SELECT e.id, e.name, e.department_id, d.name AS department_name, e.employment, e.kind
               FROM workforce.employees e
               LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
              WHERE e.account_id = $1 AND e.department_id = $2 AND e.kind = 'permanent' AND e.employment <> 'deleted'
              ORDER BY lower(e.name), e.id`,
            [orbitId, departmentId],
          );
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      departmentId: r.department_id === null ? null : String(r.department_id),
      departmentName: r.department_name === null ? null : String(r.department_name),
      employment: String(r.employment),
      kind: String(r.kind),
    }));
  }

  // Loads all raw records for a set of employee ids (or the entire account when employeeIds is null) within windowStart.
  async slice(orbitId: string, employeeIds: readonly string[] | null, windowStart: Date | null): Promise<RawPerformanceSlice> {
    if (employeeIds !== null && employeeIds.length === 0) return { assignments: [], runs: [], clarifications: [], experiences: [] };
    const startIso = windowStart?.toISOString() ?? null;
    const empFilter = employeeIds === null ? "" : " AND employee_id = ANY($3::uuid[])";
    const empArgs = employeeIds === null ? [orbitId, startIso] : [orbitId, startIso, [...employeeIds]];

    const aRows = await this.db.query(
      `SELECT employee_id, state, handoff_revision, rework_count, deadline, created_at, finished_at
         FROM workforce.assignments a
        WHERE account_id = $1 AND NOT ${isACheck("a")}
          AND ($2::timestamptz IS NULL OR state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED_FINAL') OR COALESCE(finished_at, updated_at) >= $2::timestamptz)${empFilter}`,
      empArgs,
    );
    const rRows = await this.db.query(
      `SELECT employee_id, state,
              CASE WHEN started_at IS NOT NULL AND ended_at IS NOT NULL THEN EXTRACT(EPOCH FROM (ended_at - started_at)) * 1000 ELSE NULL END AS duration_ms
         FROM workforce.runs
        WHERE account_id = $1
          AND ($2::timestamptz IS NULL OR COALESCE(started_at, created_at) >= $2::timestamptz)${empFilter}`,
      empArgs,
    );
    const cRows = await this.db.query(
      `SELECT a.employee_id, c.state
         FROM workforce.clarifications c
         JOIN workforce.assignments a ON a.account_id = c.account_id AND a.id = c.asker_assignment_id
        WHERE c.account_id = $1
          AND ($2::timestamptz IS NULL OR c.asked_at >= $2::timestamptz)${employeeIds === null ? "" : " AND a.employee_id = ANY($3::uuid[])"}`,
      empArgs,
    );
    const xRows = await this.db.query(
      `SELECT employee_id, state, ($2::timestamptz IS NULL OR created_at >= $2::timestamptz) AS in_window
         FROM intelligence.experiences
        WHERE account_id = $1${empFilter}`,
      empArgs,
    );

    const assignments: RawAssignmentRow[] = aRows.map((r) => ({
      employeeId: String(r.employee_id),
      state: String(r.state),
      handoffRevision: Number(r.handoff_revision),
      reworkCount: Number(r.rework_count),
      deadline: maybeIso(r.deadline),
      createdAt: iso(r.created_at),
      finishedAt: maybeIso(r.finished_at),
    }));
    const runs: RawRunRow[] = rRows.map((r) => ({
      employeeId: String(r.employee_id),
      state: String(r.state),
      durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
    }));
    const clarifications: RawClarificationRow[] = cRows.map((r) => ({
      employeeId: String(r.employee_id),
      state: String(r.state),
    }));
    const experiences: RawExperienceRow[] = xRows.map((r) => ({
      employeeId: String(r.employee_id),
      state: String(r.state),
      inWindow: r.in_window === true,
    }));
    return { assignments, runs, clarifications, experiences };
  }
}
