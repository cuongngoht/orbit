// WHAT WORK READS OF THE COMPANY'S AUTHORITY (Workforce's records, read only): who holds which appointment in force,
// which delegation grants hold, who works where, and who fills a slot now -- the facts `delegationScope` and
// `resolveMissionTarget` decide on. A slot is read after its row is locked FOR SHARE, so an appointment changing at the
// same time is either before or after it, never half.
import { Inject, Injectable } from "@nestjs/common";
import type { MissionTarget } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { missing } from "../../shared/domain.js";
import type { AuthorityFacts } from "../domain/authority.js";
import type { FactoryDestinationFacts } from "../domain/factory-guard.js";
import type { SlotFacts } from "../domain/target.js";

const WORKING = "e.employment IN ('probation', 'active') AND (e.expires_at IS NULL OR e.expires_at > now())";
// Working ON ONE MISSION: a temporary assistant counts only on the mission it was engaged for -- elsewhere it changes
// nobody's role or delegation scope (a mission-less read, $2 null, counts none).
const WORKING_ON = `${WORKING} AND (e.mission_scope IS NULL OR e.mission_scope = $2)`;

@Injectable()
export class OrgReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The employees of the leads above an assignment: its lead's, its lead's lead's ...
  async chainOf(orbitId: string, assignmentId: string): Promise<string[]> {
    const rows = await this.db.query(
      `WITH RECURSIVE up(id, parent_id, employee_id, n) AS (
         SELECT id, parent_id, employee_id, 0 FROM workforce.assignments WHERE account_id = $1 AND id = $2
         UNION ALL SELECT p.id, p.parent_id, p.employee_id, up.n + 1 FROM workforce.assignments p JOIN up ON p.id = up.parent_id WHERE p.account_id = $1 AND up.n < 10)
       SELECT employee_id FROM up WHERE n > 0 ORDER BY n`,
      [orbitId, assignmentId],
    );
    return rows.map((r) => String(r.employee_id));
  }

  // The facts of one assignment's standing, on its mission (`missionId`: an assistant of another mission is not there).
  // Built-in system departments (SOFTWARE_FACTORY) never appear in ordinary delegation scopes, and the Software Factory
  // Engineer itself always operates as manager_alone with zero delegation targets (ADR 0065 §4-§5).
  async authority(orbitId: string, employeeId: string, chain: readonly string[], missionId: string | null): Promise<AuthorityFacts> {
    const own = await this.db.one(
      `SELECT a.role, a.department_id, d.system_kind
         FROM workforce.appointments a
         LEFT JOIN workforce.departments d ON d.account_id = a.account_id AND d.id = a.department_id
        WHERE a.account_id = $1 AND a.employee_id = $2 AND a.state = 'active'`,
      [orbitId, employeeId],
    );
    const selfDept = await this.db.one(
      `SELECT d.system_kind FROM workforce.employees e
         LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
        WHERE e.account_id = $1 AND e.id = $2`,
      [orbitId, employeeId],
    );
    const isFactoryMember = own?.system_kind === "SOFTWARE_FACTORY" || selfDept?.system_kind === "SOFTWARE_FACTORY";
    if (isFactoryMember) {
      return {
        self: employeeId,
        chain,
        appointment: own === null ? null : { role: own.role === "ceo" ? "ceo" : "manager", departmentId: own.department_id === null ? null : String(own.department_id) },
        managers: [],
        working: [],
        departments: [],
        grants: [],
      };
    }
    const managers = await this.db.query(
      `SELECT a.id, a.employee_id, a.department_id, a.slot_revision, e.name, p.profile->>'title' AS title, d.name AS department_name
       FROM workforce.appointments a
       JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
       JOIN workforce.employee_profiles p ON p.account_id = e.account_id AND p.employee_id = e.id AND p.revision = e.profile_revision
       JOIN workforce.departments d ON d.account_id = a.account_id AND d.id = a.department_id
       WHERE a.account_id = $1 AND a.role = 'manager' AND a.state = 'active' AND d.archived_at IS NULL AND d.system_kind IS NULL AND ${WORKING_ON}
       ORDER BY d.name, d.id`,
      [orbitId, missionId],
    );
    const working = await this.db.query(
      `SELECT e.id, e.name, p.profile->>'title' AS title, e.department_id, d.name AS department_name
       FROM workforce.employees e
       JOIN workforce.employee_profiles p ON p.account_id = e.account_id AND p.employee_id = e.id AND p.revision = e.profile_revision
       LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
       WHERE e.account_id = $1 AND (d.system_kind IS NULL) AND ${WORKING_ON} ORDER BY e.name, e.id`,
      [orbitId, missionId],
    );
    const departments = await this.db.query("SELECT id, name FROM workforce.departments WHERE account_id = $1 AND archived_at IS NULL AND system_kind IS NULL ORDER BY name, id", [orbitId]);
    const grants = await this.db.query("SELECT target_kind, target_employee_id, target_department_id FROM workforce.delegation_grants WHERE account_id = $1 AND employee_id = $2 AND state = 'active' ORDER BY granted_at, id", [orbitId, employeeId]);
    return {
      self: employeeId,
      chain,
      appointment: own === null ? null : { role: own.role === "ceo" ? "ceo" : "manager", departmentId: own.department_id === null ? null : String(own.department_id) },
      managers: managers.map((m) => ({ employeeId: String(m.employee_id), name: String(m.name), title: String(m.title ?? ""), departmentId: String(m.department_id), departmentName: String(m.department_name), appointmentId: String(m.id), slotRevision: Number(m.slot_revision) })),
      working: working.map((w) => ({ employeeId: String(w.id), name: String(w.name), title: String(w.title ?? ""), departmentId: w.department_id === null ? null : String(w.department_id), departmentName: w.department_name === null ? null : String(w.department_name) })),
      departments: departments.map((d) => ({ id: String(d.id), name: String(d.name) })),
      grants: grants.map((g) => (g.target_kind === "employee" ? { kind: "employee" as const, employeeId: String(g.target_employee_id) } : { kind: "department" as const, departmentId: String(g.target_department_id) })),
    };
  }

  // Live Factory identity facts for a department and/or employee inside the current transaction.
  async factoryDestination(orbitId: string, departmentId: string | null, employeeId: string | null): Promise<FactoryDestinationFacts> {
    const deptRow = departmentId === null ? null : await this.db.one("SELECT system_kind FROM workforce.departments WHERE account_id = $1 AND id = $2", [orbitId, departmentId]);
    const empRow =
      employeeId === null
        ? null
        : await this.db.one(
            `SELECT d.system_kind FROM workforce.employees e
               LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
              WHERE e.account_id = $1 AND e.id = $2`,
            [orbitId, employeeId],
          );
    return {
      departmentSystemKind: deptRow?.system_kind === null || deptRow?.system_kind === undefined ? null : String(deptRow.system_kind),
      employeeDepartmentSystemKind: empRow?.system_kind === null || empRow?.system_kind === undefined ? null : String(empRow.system_kind),
    };
  }

  // Whether a target names a department or an employee of this account that is still there (the CEO's slot always is).
  async known(orbitId: string, target: MissionTarget): Promise<boolean> {
    if (target.kind === "ceo") return true;
    if (target.kind === "department") return (await this.db.one("SELECT 1 AS x FROM workforce.departments WHERE account_id = $1 AND id = $2 AND archived_at IS NULL", [orbitId, target.departmentId])) !== null;
    return (await this.db.one("SELECT 1 AS x FROM workforce.employees WHERE account_id = $1 AND id = $2 AND employment NOT IN ('archived', 'deleted')", [orbitId, target.employeeId])) !== null;
  }

  // Who fills the slot a mission's target names, read with the slot's row held (FOR SHARE when `lock`).
  async slot(orbitId: string, target: MissionTarget, lock: boolean): Promise<SlotFacts> {
    if (target.kind === "employee") return { incumbent: null, departmentName: null, departmentsManaged: 0 };
    const share = lock ? " FOR SHARE" : "";
    let departmentName: string | null = null;
    if (target.kind === "department") {
      const d = await this.db.one(`SELECT name, archived_at FROM workforce.departments WHERE account_id = $1 AND id = $2${share}`, [orbitId, target.departmentId]);
      if (d === null || d.archived_at !== null) throw missing("The department");
      departmentName = String(d.name);
    } else {
      await this.db.one(`SELECT id FROM workforce.offices WHERE account_id = $1${share}`, [orbitId]);
    }
    const row = await this.db.one(
      `SELECT a.id, a.employee_id, a.state, a.slot_revision, e.name, (${WORKING}) AS working FROM workforce.appointments a
       JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
       WHERE a.account_id = $1 AND a.state IN ('active', 'suspended') AND ${target.kind === "ceo" ? "a.role = 'ceo'" : "a.role = 'manager' AND a.department_id = $2"}`,
      target.kind === "ceo" ? [orbitId] : [orbitId, target.departmentId],
    );
    return {
      departmentName,
      incumbent: row === null ? null : { appointmentId: String(row.id), employeeId: String(row.employee_id), employeeName: String(row.name), state: row.state === "suspended" ? "suspended" : "active", slotRevision: Number(row.slot_revision), working: row.working === true },
      departmentsManaged: target.kind === "ceo" ? await this.departmentsManaged(orbitId) : 0,
    };
  }

  // The live BUSINESS departments with a manager in office (an active appointment of a working employee): those the CEO
  // can give work to. Built-in system departments (SOFTWARE_FACTORY) are excluded (ADR 0065 §5).
  async departmentsManaged(orbitId: string): Promise<number> {
    const r = await this.db.one(
      `SELECT count(DISTINCT a.department_id) AS n FROM workforce.appointments a
       JOIN workforce.departments d ON d.account_id = a.account_id AND d.id = a.department_id AND d.archived_at IS NULL AND d.system_kind IS NULL
       JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
       WHERE a.account_id = $1 AND a.role = 'manager' AND a.state = 'active' AND ${WORKING}`,
      [orbitId],
    );
    return Number(r?.n ?? 0);
  }

  async departmentName(orbitId: string, departmentId: string): Promise<string | null> {
    const r = await this.db.one("SELECT name FROM workforce.departments WHERE account_id = $1 AND id = $2", [orbitId, departmentId]);
    return r === null ? null : String(r.name);
  }
}
