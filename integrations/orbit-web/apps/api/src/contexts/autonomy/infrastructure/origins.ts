// WHAT A MISSION CAME OF, as a part of a query that has it as `m`: who made it, how far it is from anything a person did, who
// had a part in it, and where an employee began it by itself, whose that was, what for, and what everything that came of the
// same thing goes by.
import type { Row } from "../../../infra/db/db.js";
import type { Origin } from "../domain/evaluation.js";

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export const ORIGIN = {
  of: "m.origin_kind, m.origin_ref, m.causal_depth, origin_o.employee_id AS origin_employee, origin_o.correlation_id AS origin_chain, origin_r.kind AS origin_work, ARRAY(SELECT DISTINCT origin_w.employee_id FROM workforce.assignments origin_w WHERE origin_w.account_id = m.account_id AND origin_w.mission_id = m.id) AS origin_workers",
  // (What a mission that an employee began by itself is called outside is the occurrence it was begun for.)
  from: `LEFT JOIN autonomy.occurrences origin_o ON origin_o.account_id = m.account_id AND origin_o.id = CASE WHEN m.origin_kind = 'responsibility' THEN m.external_ref::uuid END
    LEFT JOIN autonomy.responsibilities origin_r ON origin_r.account_id = origin_o.account_id AND origin_r.id = origin_o.responsibility_id`,
};
export const originOf = (r: Row): { origin: Origin; causalDepth: number; correlationId: string | null } => ({
  origin: { kind: text(r.origin_kind), ref: text(r.origin_ref), employeeId: text(r.origin_employee), work: text(r.origin_work), workers: (r.origin_workers as unknown[]).map(String) },
  causalDepth: Number(r.causal_depth ?? 0),
  correlationId: text(r.origin_chain),
});
