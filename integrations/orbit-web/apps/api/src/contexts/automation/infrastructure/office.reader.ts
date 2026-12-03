// WHAT AUTOMATION READS OF THE OFFICE (Workforce's and Work's records, read only): which of the ids a grant or a rule
// names are the account's, and which department a mission template's target is in -- what a grant is held to.
import { Inject, Injectable } from "@nestjs/common";
import type { MissionTarget } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";

@Injectable()
export class AutomationOfficeReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The ids of `ids` that are departments of this account not archived.
  async departments(orbitId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.query("SELECT id FROM workforce.departments WHERE account_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NULL", [orbitId, ids]);
    return new Set(rows.map((r) => String(r.id)));
  }

  // The ids of `ids` that are mission templates of this account (retired ones too: a grant may name one before it is
  // active again; a retired template makes no mission whatever a grant says).
  async templates(orbitId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.query("SELECT id FROM workforce.mission_templates WHERE account_id = $1 AND id = ANY($2::uuid[])", [orbitId, ids]);
    return new Set(rows.map((r) => String(r.id)));
  }

  // The department a mission made for `target` is given in: a department's own, an employee's department (null: the
  // employee is in none, or is no longer employed), and none for the CEO -- automation starts work in departments only.
  async departmentOf(orbitId: string, target: MissionTarget): Promise<string | null> {
    if (target.kind === "department") return target.departmentId;
    if (target.kind !== "employee") return null;
    const r = await this.db.one("SELECT department_id FROM workforce.employees WHERE account_id = $1 AND id = $2 AND employment NOT IN ('archived', 'deleted')", [orbitId, target.employeeId]);
    return r === null || r.department_id === null ? null : String(r.department_id);
  }
}
