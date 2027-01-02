// WHAT AN EMPLOYEE HAS IN HAND, READ (0.9.1, ADR 0069): each assignment of theirs that is not over, in a mission that is not,
// with everything that says whether they can go on with it now -- their attempt at it, their team's parts and questions, and
// whether their desk waits for the owner. One query, whoever gave the work and however much of it there is; what it means for
// what goes first is the domain's to say (precedence.ts). Nothing here is kept twice: the office's own rows are all there is.
import { Inject, Injectable } from "@nestjs/common";
import type { AssignmentState, RunPurpose } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { assignmentTitle } from "../../work/application/mission.queries.js";
import type { InHand } from "../domain/precedence.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

// More than anybody goes through: what waits in a queue that is longer than this waits for the same as the rest of it.
const AT_MOST = 200;
const OPEN = "a.account_id = $1 AND a.employee_id = $2 AND a.state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED_FINAL')";
const RUNS: Record<string, NonNullable<InHand["run"]>["state"]> = { unschedulable: "cannot_start", starting: "live", running: "live", unknown: "unknown" };

const inHandOf = (r: Row): InHand => ({
  assignmentId: s(r.id),
  missionId: s(r.mission_id),
  title: assignmentTitle(r.parent_id === null ? null : s(r.parent_id), s(r.mission), s(r.goal ?? "")),
  isPart: r.parent_id !== null,
  state: s(r.state) as AssignmentState,
  waitingOn: r.waiting_on === null ? null : s(r.waiting_on),
  own: r.apart === true,
  checks: r.checks === true,
  letGo: r.let_go === true,
  sentBack: Number(r.sent_back),
  priority: Number(r.priority),
  notYet: r.not_yet === true,
  since: iso(r.since),
  parts: { open: Number(r.parts_open), toDecide: Number(r.parts_to_decide), since: maybeIso(r.parts_since) },
  questions: { open: Number(r.questions), since: maybeIso(r.questions_since) },
  run: r.purpose === null ? null : { purpose: s(r.purpose) as RunPurpose, state: RUNS[s(r.run_state)] ?? "waits" },
  deskWaits: r.desk_waits === true,
});

@Injectable()
export class InHandReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  async of(orbitId: string, employeeId: string): Promise<InHand[]> {
    const rows = await this.db.query(
      `SELECT a.id, a.mission_id, a.parent_id, m.title AS mission, a.brief->>'goal' AS goal, a.state, a.waiting_on, a.apart, m.origin_kind = 'check' AS checks, a.let_go, a.priority, jsonb_array_length(a.brief->'revisions') AS sent_back, a.eligible_at > now() AS not_yet,
              CASE WHEN a.state = 'QUEUED' THEN a.created_at ELSE a.updated_at END AS since, p.parts_open, p.parts_to_decide, p.parts_since, q.questions, q.questions_since, y.purpose, y.state AS run_state,
              EXISTS (SELECT 1 FROM workforce.desk_publications k WHERE k.account_id = a.account_id AND k.employee_id = a.employee_id AND k.state = 'kept') AS desk_waits
         FROM workforce.assignments a
         JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id AND m.state = 'open'
         CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE x.state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED_FINAL')) AS parts_open, count(*) FILTER (WHERE x.state = 'AWAITING_ACCEPTANCE') AS parts_to_decide, min(x.updated_at) FILTER (WHERE x.state = 'AWAITING_ACCEPTANCE') AS parts_since
                               FROM workforce.assignments x WHERE x.account_id = a.account_id AND x.mission_id = a.mission_id AND x.parent_id = a.id) p
         CROSS JOIN LATERAL (SELECT count(*) AS questions, min(c.asked_at) AS questions_since FROM workforce.clarifications c WHERE c.account_id = a.account_id AND c.addressee_assignment_id = a.id AND c.state = 'open') q
         LEFT JOIN LATERAL (SELECT r.purpose, r.state FROM workforce.runs r WHERE r.account_id = a.account_id AND r.assignment_id = a.id AND r.state IN ('requested', 'waiting_for_resources', 'unschedulable', 'starting', 'running', 'unknown')
                             ORDER BY r.attempt_no DESC LIMIT 1) y ON true
        WHERE ${OPEN}
        ORDER BY (a.state = 'QUEUED'), a.priority DESC, a.created_at, a.id LIMIT ${AT_MOST}`,
      [orbitId, employeeId],
    );
    return rows.map(inHandOf);
  }

  // How many there are.
  async count(orbitId: string, employeeId: string): Promise<number> {
    return Number((await this.db.one(`SELECT count(*) AS n FROM workforce.assignments a JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id AND m.state = 'open' WHERE ${OPEN}`, [orbitId, employeeId]))?.n ?? 0);
  }
}
