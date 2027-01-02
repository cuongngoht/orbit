// WHAT THE RECORDS SAY OF WHOEVER A PART COULD GO TO (Work, read only; 0.9.1), of all of them at once: a handful of queries,
// however many they are. What is made of it is the domain's (team-facts.ts).
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import { isACheck } from "../../execution/infrastructure/own-work.reader.js";

export interface AcceptedThere {
  employeeId: string;
  repositoryId: string;
  accepted: number;
  last: string | null;
  inHand: number;
}

const DAY_MS = 86_400_000;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);

@Injectable()
export class TeamFactsReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // What each of them can do, as their profile says.
  async skills(orbitId: string, employeeIds: readonly string[]): Promise<Map<string, string[]>> {
    if (employeeIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT e.id, p.profile -> 'skills' AS skills FROM workforce.employees e
         JOIN workforce.employee_profiles p ON p.account_id = e.account_id AND p.employee_id = e.id AND p.revision = e.profile_revision
        WHERE e.account_id = $1 AND e.id = ANY($2::uuid[])`,
      [orbitId, [...employeeIds]],
    );
    return new Map(rows.map((r) => [String(r.id), strings(r.skills)]));
  }

  // What each department is there for, as its owner wrote it.
  async departments(orbitId: string, departmentIds: readonly string[]): Promise<Map<string, string>> {
    if (departmentIds.length === 0) return new Map();
    const rows = await this.db.query("SELECT id, responsibilities FROM workforce.departments WHERE account_id = $1 AND id = ANY($2::uuid[])", [orbitId, [...departmentIds]]);
    return new Map(rows.map((r) => [String(r.id), String(r.responsibilities ?? "")]));
  }

  // Of the work they did in a copy of one of these repositories: how much was accepted, when last, and how much goes on.
  async inRepositories(orbitId: string, employeeIds: readonly string[], repositoryIds: readonly string[]): Promise<AcceptedThere[]> {
    if (employeeIds.length === 0 || repositoryIds.length === 0) return [];
    const rows = await this.db.query(
      `SELECT l.employee_id, l.repository_id,
              count(DISTINCT a.id) FILTER (WHERE a.state = 'COMPLETED') AS accepted, max(a.finished_at) FILTER (WHERE a.state = 'COMPLETED') AS last,
              count(DISTINCT a.id) FILTER (WHERE a.state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED_FINAL')) AS in_hand
         FROM workforce.employee_repositories l
         JOIN workforce.assignment_repositories c ON c.account_id = l.account_id AND c.managed_id = l.id
         JOIN workforce.assignments a ON a.account_id = c.account_id AND a.id = c.assignment_id AND a.employee_id = l.employee_id
        WHERE l.account_id = $1 AND l.employee_id = ANY($2::uuid[]) AND l.repository_id = ANY($3::uuid[])
        GROUP BY l.employee_id, l.repository_id`,
      [orbitId, [...employeeIds], [...repositoryIds]],
    );
    return rows.map((r) => ({ employeeId: String(r.employee_id), repositoryId: String(r.repository_id), accepted: Number(r.accepted), last: r.last === null ? null : String(r.last), inHand: Number(r.in_hand) }));
  }

  // How what each of them was given ended since then: what was accepted, and what failed for good. What a person called off
  // says nothing of whoever had it.
  async results(orbitId: string, employeeIds: readonly string[], days: number, now: Date): Promise<Map<string, { resolved: number; accepted: number; atOnce: number }>> {
    if (employeeIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT employee_id, count(*) AS resolved, count(*) FILTER (WHERE state = 'COMPLETED') AS accepted,
              count(*) FILTER (WHERE state = 'COMPLETED' AND rework_count = 0 AND handoff_revision <= 1) AS at_once
         FROM workforce.assignments a
        WHERE account_id = $1 AND NOT ${isACheck("a")} AND employee_id = ANY($2::uuid[]) AND updated_at >= $3 AND finished_at >= $3 AND state IN ('COMPLETED', 'FAILED_FINAL')
        GROUP BY employee_id`,
      [orbitId, [...employeeIds], new Date(now.getTime() - days * DAY_MS).toISOString()],
    );
    return new Map(rows.map((r) => [String(r.employee_id), { resolved: Number(r.resolved), accepted: Number(r.accepted), atOnce: Number(r.at_once) }]));
  }
}
