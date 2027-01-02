// WHAT A RESULT PREPARED OF A REQUIREMENT, AND WHAT CAME OF THAT (0.9.1, ADR 0069). Nothing is kept beside what there is: the
// file is in the accepted hand-in, and a requirement that was drafted from it names the mission it came of (source_mission_ids
// of its revisions), whoever drafted it.
import { Inject, Injectable } from "@nestjs/common";
import type { RequirementState } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";

// The result of a mission, as far as a requirement is drafted from it.
export interface PreparedIn {
  // What it works with may not leave it.
  readonly confined: boolean;
  // Its owner accepted it: the hand-in's digest, its file of a requirement (null: there is none), and what the company's
  // records keep of it (null: nobody accepted it).
  readonly accepted: { readonly digest: string; readonly file: { readonly sha256: string; readonly size: number } | null; readonly records: readonly string[] } | null;
  // The company's repositories it was given.
  readonly repositories: readonly string[];
}

// A requirement that was drafted from a mission's result, and the work order it became (null: none yet).
export interface DraftedFrom {
  readonly missionId: string;
  readonly requirementId: string;
  readonly state: RequirementState;
  readonly order: { readonly id: string; readonly missionId: string } | null;
}

const uuids = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

const draftedOf = (r: Row): DraftedFrom => ({
  missionId: String(r.source),
  requirementId: String(r.id),
  state: String(r.state) as RequirementState,
  order: r.order_id === null ? null : { id: String(r.order_id), missionId: String(r.order_mission) },
});

@Injectable()
export class PreparedRequirementsReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // (`name`: of the file.)
  async result(orbitId: string, missionId: string, name: string): Promise<PreparedIn | null> {
    const r = await this.db.one(
      `SELECT m.confined, h.digest, f.sha256, f.size,
              ARRAY(SELECT d.id FROM records.documents d WHERE d.account_id = h.account_id AND d.handoff_id = h.id ORDER BY d.accepted_at, d.id)::text[] AS records,
              ARRAY(SELECT x.repository_id FROM workforce.mission_repositories x WHERE x.account_id = m.account_id AND x.mission_id = m.id ORDER BY x.position)::text[] AS repositories
         FROM workforce.missions m
         JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL
         LEFT JOIN workforce.handoffs h ON h.account_id = a.account_id AND h.assignment_id = a.id AND h.status = 'accepted'
         LEFT JOIN workforce.artifacts f ON f.account_id = h.account_id AND f.handoff_id = h.id AND f.name = $3
        WHERE m.account_id = $1 AND m.id = $2
        ORDER BY h.revision DESC NULLS LAST LIMIT 1`,
      [orbitId, missionId, name],
    );
    if (r === null) return null;
    const file = r.sha256 === null ? null : { sha256: String(r.sha256), size: Number(r.size) };
    return { confined: r.confined === true, accepted: r.digest === null ? null : { digest: String(r.digest), file, records: uuids(r.records) }, repositories: uuids(r.repositories) };
  }

  // What was drafted from the results of these, each requirement once for each of them, the first first.
  async draftedFrom(orbitId: string, missionIds: readonly string[]): Promise<DraftedFrom[]> {
    if (missionIds.length === 0) return [];
    const rows = await this.db.query(
      `SELECT DISTINCT ON (s.mission, r.created_at, r.id) s.mission AS source, r.id, r.state, o.id AS order_id, o.mission_id AS order_mission
         FROM factory.requirement_revisions v
         JOIN factory.requirements r ON r.account_id = v.account_id AND r.id = v.requirement_id
        CROSS JOIN LATERAL jsonb_array_elements_text(v.source_mission_ids) AS s (mission)
         LEFT JOIN factory.orders o ON o.account_id = r.account_id AND o.requirement_id = r.id
        WHERE v.account_id = $1 AND v.source_mission_ids ?| $2::text[] AND s.mission = ANY($2::text[])
        ORDER BY s.mission, r.created_at, r.id, o.created_at DESC NULLS LAST`,
      [orbitId, [...missionIds]],
    );
    return rows.map(draftedOf);
  }
}
