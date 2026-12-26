// OF WHICH MISSION SOMETHING IS, AND WHOSE WORK (read from Work's own records, for the names Orbit Today shows): the
// assignment a decision is about, or the one an employee's attempt that asked for an approval belongs to.
import { Inject, Injectable } from "@nestjs/common";
import { Db, type Row } from "../../../infra/db/db.js";
import type { EmployeeNamed } from "../domain/orbit-work.js";

export interface WorkPlace {
  mission: { id: string; title: string };
  assignmentId: string;
  employee: EmployeeNamed;
  deadline: string | null;
}

const placeOf = (r: Row): WorkPlace => ({
  mission: { id: String(r.mission_id), title: String(r.mission_title) },
  assignmentId: String(r.id),
  employee: { id: String(r.employee_id), name: String(r.employee_name) },
  deadline: r.deadline === null ? null : String(r.deadline),
});

const PLACE = `a.id, a.mission_id, m.title AS mission_title, a.employee_id, e.name AS employee_name, a.deadline
         FROM workforce.assignments a
         JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
         JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id`;

@Injectable()
export class WorkPlacesReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  async ofAssignments(orbitId: string, ids: readonly string[]): Promise<Map<string, WorkPlace>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.query(`SELECT ${PLACE} WHERE a.account_id = $1 AND a.id = ANY($2::uuid[])`, [orbitId, [...new Set(ids)]]);
    return new Map(rows.map((r) => [String(r.id), placeOf(r)]));
  }

  // By the id of an employee's attempt.
  async ofRuns(orbitId: string, ids: readonly string[]): Promise<Map<string, WorkPlace>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.query(`SELECT r.id AS run_id, ${PLACE} JOIN workforce.runs r ON r.account_id = a.account_id AND r.assignment_id = a.id WHERE a.account_id = $1 AND r.id = ANY($2::uuid[])`, [orbitId, [...new Set(ids)]]);
    return new Map(rows.map((r) => [String(r.run_id), placeOf(r)]));
  }

  async missionTitles(orbitId: string, ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.query("SELECT id, title FROM workforce.missions WHERE account_id = $1 AND id = ANY($2::uuid[])", [orbitId, [...new Set(ids)]]);
    return new Map(rows.map((r) => [String(r.id), String(r.title)]));
  }
}
