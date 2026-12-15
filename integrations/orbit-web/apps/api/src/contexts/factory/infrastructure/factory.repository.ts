// SOFTWARE FACTORY REPOSITORY (Factory context, infrastructure; ADR 0065):
// Account-scoped reads and writes for factory.positions and Factory operational facts.
import { Inject, Injectable } from "@nestjs/common";
import type { ResourceStrategy } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { stale } from "../../shared/domain.js";

const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export interface FactoryPositionRecord {
  id: string;
  orbitId: string;
  departmentId: string;
  positionKind: "SOFTWARE_FACTORY_ENGINEER";
  employeeId: string | null;
  resourceStrategy: ResourceStrategy;
  consentGrantedAt: string | null;
  consentBy: string | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

const positionOf = (r: Row): FactoryPositionRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  departmentId: str(r.department_id),
  positionKind: "SOFTWARE_FACTORY_ENGINEER",
  employeeId: strOrNull(r.employee_id),
  resourceStrategy: str(r.resource_strategy) as ResourceStrategy,
  consentGrantedAt: strOrNull(r.consent_granted_at),
  consentBy: strOrNull(r.consent_by),
  suspendedAt: strOrNull(r.suspended_at),
  suspendedReason: strOrNull(r.suspended_reason),
  createdBy: str(r.created_by),
  createdAt: str(r.created_at),
  updatedAt: str(r.updated_at),
  version: Number(r.version),
});

@Injectable()
export class FactoryRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async position(orbitId: string, lock = false): Promise<FactoryPositionRecord | null> {
    const row = await this.db.one(
      `SELECT * FROM factory.positions WHERE account_id = $1 AND position_kind = 'SOFTWARE_FACTORY_ENGINEER'${lock ? " FOR UPDATE" : ""}`,
      [orbitId],
    );
    return row === null ? null : positionOf(row);
  }

  async attachEngineer(
    orbitId: string,
    positionId: string,
    employeeId: string,
    resourceStrategy: ResourceStrategy,
    consentBy: string,
    at: string,
    expectedVersion: number,
  ): Promise<number> {
    const row = await this.db.one(
      `UPDATE factory.positions
          SET employee_id = $3,
              resource_strategy = $4,
              consent_granted_at = $5,
              consent_by = $6,
              suspended_at = NULL,
              suspended_reason = NULL,
              updated_at = $5,
              version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $7
        RETURNING version`,
      [orbitId, positionId, employeeId, resourceStrategy, at, consentBy, expectedVersion],
    );
    if (row === null) throw stale("The Software Factory position changed since it was read.");
    return Number(row.version);
  }

  async setResourceStrategy(orbitId: string, positionId: string, resourceStrategy: ResourceStrategy, at: string, expectedVersion: number): Promise<number> {
    const row = await this.db.one(
      `UPDATE factory.positions
          SET resource_strategy = $3, updated_at = $4, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $5
        RETURNING version`,
      [orbitId, positionId, resourceStrategy, at, expectedVersion],
    );
    if (row === null) throw stale("The Software Factory position changed since it was read.");
    return Number(row.version);
  }

  async setSuspended(orbitId: string, positionId: string, suspendedAt: string | null, reason: string | null, at: string, expectedVersion: number): Promise<number> {
    const row = await this.db.one(
      `UPDATE factory.positions
          SET suspended_at = $3, suspended_reason = $4, updated_at = $5, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $6
        RETURNING version`,
      [orbitId, positionId, suspendedAt, reason, at, expectedVersion],
    );
    if (row === null) throw stale("The Software Factory position changed since it was read.");
    return Number(row.version);
  }
}
