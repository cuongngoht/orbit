// EMPLOYEES' AUTONOMY PROFILES, KEPT (0.9.1, ADR 0069): at most one row an employee -- none is OFF -- and a row for every
// act that made it what it is, written with it. What is kept is never believed as it stands: it is read through the check
// a person's request passes (domain/profile.ts), so a row that says something unknown is a profile that is off.
import { Inject, Injectable } from "@nestjs/common";
import { isTimeZone, type AutonomyAct, type AutonomyHistoryEntry, type AutonomyLimitName, type AutonomyPause, type AutonomySettings, type Employment } from "@orbit-web/contracts";
import { Db, jsonParam, type Param, type Row } from "../../../infra/db/db.js";
import { stale } from "../../shared/domain.js";
import { readProfile, type AutonomyProfile, type Holder } from "../domain/profile.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));
const hours = (from: unknown, until: unknown): unknown => (from === null && until === null ? null : { from, until });

const LIMIT_COLUMNS: Record<AutonomyLimitName, string> = { concurrentRuns: "concurrent_runs", hourlyRuns: "hourly_runs", dailyRuns: "daily_runs", dailyMinutes: "daily_minutes", retryAttempts: "retry_attempts", revisionCycles: "revision_cycles" };
const COLUMNS = "*, days_off::text[] AS off";

const profileOf = (r: Row): AutonomyProfile =>
  readProfile({
    employeeId: s(r.employee_id),
    enabled: r.enabled,
    settings: {
      mode: r.mode,
      backgroundAllowed: r.background_allowed,
      reviewFirst: r.review_first,
      readsToday: r.reads_today,
      timezone: r.timezone,
      workingDays: r.working_days,
      workingHours: hours(r.working_from, r.working_until),
      quietHours: hours(r.quiet_from, r.quiet_until),
      daysOff: r.off,
      limits: Object.fromEntries(Object.entries(LIMIT_COLUMNS).map(([n, c]) => [n, r[c]])),
      effectiveFrom: maybeIso(r.effective_from),
      expiresAt: maybeIso(r.expires_at),
    },
    pausedAt: maybeIso(r.paused_at),
    pauseUntil: maybeIso(r.pause_until),
    pauseReason: text(r.pause_reason),
    version: Number(r.version),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    updatedBy: s(r.updated_by),
  });

// Who an employee is, as far as their autonomy asks.
export interface EmployeeOfProfile extends Holder {
  id: string;
  name: string;
  role: "ceo" | "manager" | null;
  departmentId: string | null;
  managerId: string | null;
}

export interface ProfileWrite {
  employeeId: string;
  enabled: boolean;
  settings: AutonomySettings;
  pause: AutonomyPause | null;
  // The version it was read at: 0, there was none.
  version: number;
}

@Injectable()
export class AutonomyProfilesRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // An employee of this account, whoever they are (null: nobody).
  async employee(orbitId: string, employeeId: string): Promise<EmployeeOfProfile | null> {
    return (await this.employees(orbitId, [employeeId]))[0] ?? null;
  }

  async employees(orbitId: string, ids: readonly string[] | null = null): Promise<EmployeeOfProfile[]> {
    const rows = await this.db.query(
      `SELECT e.id, e.name, e.kind, e.employment, e.department_id, e.manager_id, d.system_kind, a.role
         FROM workforce.employees e
         LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
         LEFT JOIN workforce.appointments a ON a.account_id = e.account_id AND a.employee_id = e.id AND a.state IN ('active', 'suspended')
        WHERE e.account_id = $1 AND ($2::uuid[] IS NULL OR e.id = ANY($2::uuid[]))
        ORDER BY e.name, e.id`,
      [orbitId, ids],
    );
    return rows.map((r) => ({
      id: s(r.id),
      name: s(r.name),
      kind: r.kind === "assistant" ? "assistant" : "permanent",
      factory: r.system_kind !== null,
      employment: s(r.employment) as Employment,
      role: r.role === "ceo" || r.role === "manager" ? r.role : null,
      departmentId: text(r.department_id),
      managerId: text(r.manager_id),
    }));
  }

  // Who is above an employee now, and at work: the manager of its department, else the CEO (null: nobody is).
  async above(orbitId: string, e: { id: string; departmentId: string | null }): Promise<{ id: string; name: string } | null> {
    const r = await this.db.one(
      `SELECT e.id, e.name FROM workforce.appointments a JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
        WHERE a.account_id = $1 AND a.state = 'active' AND a.employee_id <> $2 AND e.employment IN ('probation', 'active') AND (a.role = 'ceo' OR (a.role = 'manager' AND a.department_id = $3))
        ORDER BY a.role = 'ceo' LIMIT 1`,
      [orbitId, e.id, e.departmentId],
    );
    return r === null ? null : { id: s(r.id), name: s(r.name) };
  }

  // Every department of this company that has employees or may have them again, by name.
  async departments(orbitId: string): Promise<{ id: string; name: string; factory: boolean }[]> {
    const rows = await this.db.query("SELECT id, name, system_kind IS NOT NULL AS factory FROM workforce.departments WHERE account_id = $1 AND archived_at IS NULL ORDER BY position, name, id", [orbitId]);
    return rows.map((r) => ({ id: s(r.id), name: s(r.name), factory: r.factory === true }));
  }

  // Of these, the departments that are there, whichever they are.
  async departmentsNamed(orbitId: string, ids: readonly string[]): Promise<{ id: string; name: string; factory: boolean }[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.query("SELECT id, name, system_kind IS NOT NULL AS factory FROM workforce.departments WHERE account_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NULL ORDER BY name, id", [orbitId, ids]);
    return rows.map((r) => ({ id: s(r.id), name: s(r.name), factory: r.factory === true }));
  }

  // The time zone a profile begins with: the account's own.
  async accountZone(orbitId: string): Promise<string> {
    const zone = (await this.db.one("SELECT timezone FROM app.accounts WHERE id = $1", [orbitId]))?.timezone;
    return isTimeZone(zone) ? zone : "UTC";
  }

  // `hold`: nobody else changes it, or decides about work of this employee, until the transaction ends.
  async get(orbitId: string, employeeId: string, hold = false): Promise<AutonomyProfile | null> {
    const r = await this.db.one(`SELECT ${COLUMNS} FROM autonomy.profiles WHERE account_id = $1 AND employee_id = $2${hold ? " FOR UPDATE" : ""}`, [orbitId, employeeId]);
    return r === null ? null : profileOf(r);
  }

  // Every profile the company's employees have, or these employees' (nobody else has one: they are off).
  async all(orbitId: string, ids: readonly string[] | null = null): Promise<Map<string, AutonomyProfile>> {
    const rows = await this.db.query(`SELECT ${COLUMNS} FROM autonomy.profiles WHERE account_id = $1 AND ($2::uuid[] IS NULL OR employee_id = ANY($2::uuid[]))`, [orbitId, ids]);
    return new Map(rows.map((r) => [s(r.employee_id), profileOf(r)]));
  }

  // The profile as an act leaves it, and the act: both or neither. Whoever read another version is told so, whoever came
  // second among two who read none too.
  async save(orbitId: string, p: ProfileWrite, act: { act: AutonomyAct; reason: string; by: string; at: string }): Promise<AutonomyProfile> {
    return this.db.tx(async () => {
      const { settings: t } = p;
      const set: Record<string, Param> = {
        enabled: p.enabled, mode: t.mode, background_allowed: t.backgroundAllowed, review_first: t.reviewFirst, reads_today: t.readsToday, timezone: t.timezone,
        working_days: t.workingDays, working_from: t.workingHours?.from ?? null, working_until: t.workingHours?.until ?? null, quiet_from: t.quietHours?.from ?? null, quiet_until: t.quietHours?.until ?? null,
        days_off: t.daysOff, effective_from: t.effectiveFrom, expires_at: t.expiresAt, paused_at: p.pause?.since ?? null, pause_until: p.pause?.until ?? null, pause_reason: p.pause?.reason ?? null,
        ...Object.fromEntries(Object.entries(LIMIT_COLUMNS).map(([n, c]) => [c, t.limits[n as AutonomyLimitName]])),
        updated_at: act.at, updated_by: act.by,
      };
      const names = Object.keys(set);
      const values = Object.values(set);
      const r = p.version === 0
        ? await this.db.one(
          `INSERT INTO autonomy.profiles (account_id, employee_id, created_at, version, ${names.join(", ")}) VALUES ($1, $2, $3, 1, ${names.map((_, i) => `$${i + 4}`).join(", ")}) ON CONFLICT (account_id, employee_id) DO NOTHING RETURNING ${COLUMNS}`,
          [orbitId, p.employeeId, act.at, ...values],
        )
        : await this.db.one(
          `UPDATE autonomy.profiles SET version = version + 1, ${names.map((n, i) => `${n} = $${i + 4}`).join(", ")} WHERE account_id = $1 AND employee_id = $2 AND version = $3 RETURNING ${COLUMNS}`,
          [orbitId, p.employeeId, p.version, ...values],
        );
      if (r === null) throw stale("This employee's autonomy was changed meanwhile: look at it as it is now.");
      const saved = profileOf(r);
      await this.db.query(
        "INSERT INTO autonomy.profile_revisions (account_id, employee_id, version, act, enabled, settings, reason, changed_by, changed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [orbitId, p.employeeId, saved.version, act.act, p.enabled, jsonParam(t), act.reason, act.by, act.at],
      );
      return saved;
    });
  }

  // What was done to it, newest first.
  async history(orbitId: string, employeeId: string, limit: number): Promise<AutonomyHistoryEntry[]> {
    const rows = await this.db.query("SELECT * FROM autonomy.profile_revisions WHERE account_id = $1 AND employee_id = $2 ORDER BY version DESC LIMIT $3", [orbitId, employeeId, limit]);
    return rows.map((r) => ({ version: Number(r.version), act: s(r.act) as AutonomyAct, enabled: r.enabled === true, settings: r.settings as AutonomySettings, reason: s(r.reason), by: s(r.changed_by), at: iso(r.changed_at) }));
  }

  // The company's emergency stop (no row: there is none).
  async stop(orbitId: string): Promise<{ since: string; by: string; reason: string; version: number } | { since: null; by: null; reason: string; version: number }> {
    const r = await this.db.one("SELECT stopped_at, stopped_by, reason, version FROM autonomy.stops WHERE account_id = $1", [orbitId]);
    if (r === null) return { since: null, by: null, reason: "", version: 0 };
    const said = { reason: s(r.reason), version: Number(r.version) };
    return r.stopped_at === null ? { since: null, by: null, ...said } : { since: iso(r.stopped_at), by: s(r.stopped_by), ...said };
  }
}
