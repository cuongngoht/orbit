// WHAT A COMPANY LEAVES ITS EMPLOYEES' OWN WORK, KEPT (0.9.1, ADR 0069): at most one row a company; with none, what is usual
// holds. What is kept is read through the check a person's request passes, never believed as it stands -- and where it cannot be
// read, the least there can be holds until somebody says it again: nobody is ever let more than a person said.
import { Inject, Injectable } from "@nestjs/common";
import { checkCompanyAutonomy, COMPANY_AUTONOMY_BOUNDS as BOUNDS, usualCompanyAutonomy, type CompanyAutonomySettings } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { stale } from "../../shared/domain.js";

export interface CompanySettings {
  settings: CompanyAutonomySettings;
  // Why what is kept cannot be read (none: it can).
  problems: string[];
  // 0: nobody said anything.
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

const THE_LEAST: CompanyAutonomySettings = {
  kept: { people: BOUNDS.keptMost, reviews: 0, factory: 0 }, factoryLeavesKept: false, perConnection: BOUNDS.perConnection.min,
  limits: { concurrentRuns: BOUNDS.concurrentRuns.min, dailyRuns: BOUNDS.dailyRuns.min, dailyMinutes: BOUNDS.dailyMinutes.min }, departments: [],
};

const nobodySaid = (): CompanySettings => ({ settings: usualCompanyAutonomy(), problems: [], version: 0, updatedAt: null, updatedBy: null });

function settingsOf(r: Row): CompanySettings {
  const read = checkCompanyAutonomy(r.settings);
  const kept = { version: Number(r.version), updatedAt: new Date(String(r.updated_at)).toISOString(), updatedBy: String(r.updated_by) };
  return read.ok ? { settings: read.value, problems: [], ...kept } : { settings: THE_LEAST, problems: [...read.errors], ...kept };
}

@Injectable()
export class CompanySettingsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // `hold`: nobody else changes it until the transaction ends.
  async get(orbitId: string, hold = false): Promise<CompanySettings> {
    const r = await this.db.one(`SELECT * FROM autonomy.company_settings WHERE account_id = $1${hold ? " FOR UPDATE" : ""}`, [orbitId]);
    return r === null ? nobodySaid() : settingsOf(r);
  }

  // Each of these companies', whether anybody said anything there or not.
  async of(accounts: readonly string[]): Promise<Map<string, CompanyAutonomySettings>> {
    const rows = await this.db.query("SELECT * FROM autonomy.company_settings WHERE account_id = ANY($1::uuid[])", [accounts]);
    const said = new Map(rows.map((r) => [String(r.account_id), settingsOf(r).settings]));
    return new Map(accounts.map((id) => [id, said.get(id) ?? usualCompanyAutonomy()]));
  }

  // All of it, by whoever read it at `version` (0: there was none).
  async save(orbitId: string, settings: CompanyAutonomySettings, version: number, by: string, at: string): Promise<CompanySettings> {
    const r = version === 0
      ? await this.db.one("INSERT INTO autonomy.company_settings (account_id, settings, updated_at, updated_by) VALUES ($1, $2, $3, $4) ON CONFLICT (account_id) DO NOTHING RETURNING *", [orbitId, jsonParam(settings), at, by])
      : await this.db.one("UPDATE autonomy.company_settings SET settings = $2, updated_at = $3, updated_by = $4, version = version + 1 WHERE account_id = $1 AND version = $5 RETURNING *", [orbitId, jsonParam(settings), at, by, version]);
    if (r === null) throw stale("What the company leaves its employees' own work was changed meanwhile: look at it as it is now.");
    return settingsOf(r);
  }
}
