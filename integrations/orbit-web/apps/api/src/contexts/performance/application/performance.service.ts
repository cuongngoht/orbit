// PERFORMANCE SERVICE (0.8.2, P7): computes company, department and employee performance measures from live records,
// governed by `performance.read`. Policy is decided first (writing its decision record), then all counts and breakdowns
// are read in one read-only snapshot so totals and rows always agree.
import { Inject, Injectable } from "@nestjs/common";
import {
  isWorkforceId,
  performanceWindowOf,
  type DepartmentPerformance,
  type DepartmentPerformanceSummary,
  type EmployeePerformance,
  type EmployeePerformanceRow,
  type OfficePerformance,
  type PerformanceMetrics,
  type PerformanceWindow,
} from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { invalid, missing } from "../../shared/domain.js";
import { computeMetrics, windowStartOf, type RawPerformanceSlice } from "../domain/measures.js";
import { PerformanceReader } from "../infrastructure/performance.reader.js";

const ACTIVE_EMPLOYMENT = new Set(["active", "probation"]);

function sliceFor(all: RawPerformanceSlice, ids: Set<string>): RawPerformanceSlice {
  return {
    assignments: all.assignments.filter((a) => ids.has(a.employeeId)),
    runs: all.runs.filter((r) => ids.has(r.employeeId)),
    clarifications: all.clarifications.filter((c) => ids.has(c.employeeId)),
    experiences: all.experiences.filter((x) => ids.has(x.employeeId)),
  };
}

function windowParam(raw: unknown): PerformanceWindow {
  const w = performanceWindowOf(raw, "30d");
  if (w === null) throw invalid("invalid_request", "window must be one of 7d, 30d, 90d, all");
  return w;
}

@Injectable()
export class PerformanceService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(PerformanceReader) private readonly reader: PerformanceReader,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
  ) {}

  async office(actor: Actor, rawWindow?: unknown): Promise<OfficePerformance> {
    const window = windowParam(rawWindow);
    const orbitId = actor.command.orbitId;
    await this.governance.authorize(actor, "performance.read", "office:performance", { employee: "office" });
    return this.db.snapshot(() => this.officeSnapshot(orbitId, window));
  }

  async department(actor: Actor, departmentId: string, rawWindow?: unknown): Promise<DepartmentPerformance> {
    const window = windowParam(rawWindow);
    const orbitId = actor.command.orbitId;
    if (!isWorkforceId(departmentId)) throw missing("Department");
    const found = await this.reader.department(orbitId, departmentId);
    if (found === null) throw missing("Department");
    await this.governance.authorize(actor, "performance.read", `department:${departmentId}`, { employee: `department:${departmentId}` });
    return this.db.snapshot(() => this.departmentSnapshot(orbitId, departmentId, window));
  }

  async employee(actor: Actor, employeeId: string, rawWindow?: unknown): Promise<EmployeePerformance> {
    const window = windowParam(rawWindow);
    const orbitId = actor.command.orbitId;
    if (!isWorkforceId(employeeId)) throw missing("Employee");
    const found = await this.reader.employee(orbitId, employeeId);
    if (found === null) throw missing("Employee");
    await this.governance.authorize(actor, "performance.read", `employee:${employeeId}`, { employee: employeeId });
    return this.db.snapshot(() => this.employeeSnapshot(orbitId, employeeId, window));
  }

  // Internal read for Objectives evaluation (already authorized under `objective.evaluate`).
  async measureScope(orbitId: string, scope: { departmentId?: string | null; employeeId?: string | null }, window: PerformanceWindow): Promise<PerformanceMetrics> {
    return this.db.snapshot(async () => {
      const now = new Date();
      const start = windowStartOf(window, now);
      if (scope.employeeId) {
        const raw = await this.reader.slice(orbitId, [scope.employeeId], start);
        return computeMetrics(raw, window);
      }
      if (scope.departmentId) {
        const emps = await this.reader.employees(orbitId, scope.departmentId);
        const raw = await this.reader.slice(orbitId, emps.map((e) => e.id), start);
        return computeMetrics(raw, window);
      }
      const raw = await this.reader.slice(orbitId, null, start);
      return computeMetrics(raw, window);
    });
  }

  private async officeSnapshot(orbitId: string, window: PerformanceWindow): Promise<OfficePerformance> {
    const now = new Date();
    const start = windowStartOf(window, now);
    const depts = await this.reader.departments(orbitId);
    const emps = await this.reader.employees(orbitId);
    const all = await this.reader.slice(orbitId, null, start);
    const company = computeMetrics(all, window);
    const departments: DepartmentPerformanceSummary[] = depts.map((d) => {
      const members = emps.filter((e) => e.departmentId === d.id);
      const activeMemberCount = members.filter((e) => ACTIVE_EMPLOYMENT.has(e.employment)).length;
      const m = computeMetrics(sliceFor(all, new Set(members.map((e) => e.id))), window);
      return {
        departmentId: d.id,
        departmentName: d.name,
        memberCount: members.length,
        activeMemberCount,
        completed: m.assignments.completed,
        resolvedCount: m.resolvedCount,
        completionRate: m.completionRate,
        firstPassAcceptanceRate: m.firstPassAcceptanceRate,
        onTimeRate: m.onTimeRate,
        medianTurnaroundMs: m.medianTurnaroundMs,
        experiencesActive: m.experiences.active,
      };
    });
    const unassignedCount = emps.filter((e) => e.departmentId === null).length;
    return {
      window,
      windowStart: start?.toISOString() ?? null,
      asOf: now.toISOString(),
      employeeCount: emps.length,
      unassignedCount,
      company,
      departments,
    };
  }

  private async departmentSnapshot(orbitId: string, departmentId: string, window: PerformanceWindow): Promise<DepartmentPerformance> {
    const now = new Date();
    const start = windowStartOf(window, now);
    const dept = await this.reader.department(orbitId, departmentId);
    if (dept === null) throw missing("Department");
    const members = await this.reader.employees(orbitId, departmentId);
    const all = await this.reader.slice(orbitId, members.map((e) => e.id), start);
    const metrics = computeMetrics(all, window);
    const employees: EmployeePerformanceRow[] = members.map((e) => {
      const m = computeMetrics(sliceFor(all, new Set([e.id])), window);
      return {
        employeeId: e.id,
        employeeName: e.name,
        employment: e.employment,
        completed: m.assignments.completed,
        resolvedCount: m.resolvedCount,
        completionRate: m.completionRate,
        firstPassAcceptanceRate: m.firstPassAcceptanceRate,
        onTimeRate: m.onTimeRate,
        medianTurnaroundMs: m.medianTurnaroundMs,
        experiencesActive: m.experiences.active,
      };
    });
    return {
      departmentId: dept.id,
      departmentName: dept.name,
      memberCount: members.length,
      activeMemberCount: members.filter((e) => ACTIVE_EMPLOYMENT.has(e.employment)).length,
      window,
      windowStart: start?.toISOString() ?? null,
      asOf: now.toISOString(),
      metrics,
      employees,
    };
  }

  private async employeeSnapshot(orbitId: string, employeeId: string, window: PerformanceWindow): Promise<EmployeePerformance> {
    const now = new Date();
    const start = windowStartOf(window, now);
    const emp = await this.reader.employee(orbitId, employeeId);
    if (emp === null) throw missing("Employee");
    const raw = await this.reader.slice(orbitId, [employeeId], start);
    return {
      employeeId: emp.id,
      employeeName: emp.name,
      departmentId: emp.departmentId,
      departmentName: emp.departmentName,
      employment: emp.employment,
      window,
      windowStart: start?.toISOString() ?? null,
      asOf: now.toISOString(),
      metrics: computeMetrics(raw, window),
    };
  }
}
