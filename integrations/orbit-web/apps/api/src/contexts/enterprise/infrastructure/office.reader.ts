// WHAT THE ENTERPRISE API READS OF THE OFFICE (Workforce's and Work's records, read only): whether a department is there
// to take work, and whom each template's current revision sends its missions to. Each is read after its row is locked
// FOR SHARE, so a department archived, or a template given another target, at the same time is either before the grant
// that names it or after it, never half.
import { Inject, Injectable } from "@nestjs/common";
import type { MissionTarget } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";

export type DepartmentStanding = "open" | "archived";

@Injectable()
export class EnterpriseOfficeReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  async department(orbitId: string, id: string): Promise<DepartmentStanding | null> {
    const r = await this.db.one("SELECT archived_at FROM workforce.departments WHERE account_id = $1 AND id = $2 FOR SHARE", [orbitId, id]);
    return r === null ? null : r.archived_at === null ? "open" : "archived";
  }

  // The target of each template's current revision (a template not of this account is absent).
  async templateTargets(orbitId: string, ids: readonly string[]): Promise<Map<string, MissionTarget>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT t.id, r.document->'target' AS target FROM workforce.mission_templates t
         JOIN workforce.mission_template_revisions r ON r.account_id = t.account_id AND r.template_id = t.id AND r.revision = t.revision
        WHERE t.account_id = $1 AND t.id = ANY($2::uuid[])
        ORDER BY t.id
        FOR SHARE OF t`,
      [orbitId, ids],
    );
    return new Map(rows.map((r) => [String(r.id), r.target as MissionTarget]));
  }
}
