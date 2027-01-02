// WHAT WAS HANDED IN OF THESE PIECES OF WORK (0.9.1), read only, with what keeps it from being read by anybody else's work.
// Whether an employee may know of the work at all was settled before this is asked (orbit-facts.reader.ts).
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import type { HandedIn } from "../domain/results.js";

const s = (v: unknown): string => String(v);

@Injectable()
export class ResultsReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The hand-in of that revision, or the newest there was when mission `missionId` was made: what comes later is not what it
  // began about. In the order asked; one of which nothing was handed in is not there.
  async of(orbitId: string, missionId: string, asked: readonly { n: number; assignmentId: string; revision: number | null; before: boolean }[]): Promise<HandedIn[]> {
    if (asked.length === 0) return [];
    const before = new Set(asked.flatMap((a) => (a.before ? [a.n] : [])));
    const rows = await this.db.query(
      `SELECT x.n, h.id, h.assignment_id, h.revision, h.digest, h.summary, h.status, m.title, e.name AS employee, m.confined IS NOT NULL AS confined, d.system_kind IS NOT NULL AS factory,
              EXISTS (SELECT 1 FROM records.documents r WHERE r.account_id = h.account_id AND r.handoff_id = h.id AND r.classification = 'restricted') AS restricted,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('name', f.name, 'sha256', f.sha256, 'size', f.size) ORDER BY f.name) FROM workforce.artifacts f WHERE f.account_id = h.account_id AND f.handoff_id = h.id), '[]'::jsonb) AS files
         FROM unnest($2::uuid[], $3::int[], $5::int[]) AS x (assignment_id, revision, n)
         JOIN workforce.assignments a ON a.account_id = $1 AND a.id = x.assignment_id
         JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
         JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
         LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
         JOIN LATERAL (SELECT y.* FROM workforce.handoffs y WHERE y.account_id = a.account_id AND y.assignment_id = a.id
                          AND CASE WHEN x.revision IS NULL THEN y.submitted_at <= (SELECT created_at FROM workforce.missions WHERE account_id = $1 AND id = $4) ELSE y.revision = x.revision END
                        ORDER BY y.revision DESC LIMIT 1) h ON true
        ORDER BY x.n`,
      [orbitId, asked.map((a) => a.assignmentId), asked.map((a) => a.revision), missionId, asked.map((a) => a.n)],
    );
    return rows.map((r) => ({
      n: Number(r.n), before: before.has(Number(r.n)), handoffId: s(r.id), assignmentId: s(r.assignment_id), revision: Number(r.revision), digest: s(r.digest), summary: s(r.summary), title: s(r.title), employee: s(r.employee), accepted: r.status === "accepted",
      kept: r.confined === true ? "confined" : r.restricted === true ? "restricted" : r.factory === true ? "factory" : null,
      files: (r.files as { name: unknown; sha256: unknown; size: unknown }[]).map((f) => ({ name: s(f.name), sha256: s(f.sha256), size: Number(f.size) })),
    }));
  }
}
