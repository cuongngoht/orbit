// THE FACTS AN EMPLOYEE'S OPERATIONAL STATUS IS DERIVED FROM (Workforce, read side; 0.8.2), read set-based -- a handful
// of queries for the whole account, whatever its size, never one per employee -- inside the caller's snapshot
// (`Db.snapshot`), so every card of one read agrees with every count of it. Nothing here decides anything: the domain
// (operational-status.ts) does, over these facts.
//
//   the employee   its row, profile revision, sandbox, appointment, and the assignment it holds (its reservation) with
//                  the mission, the part's lead (the holder of its parent) and that assignment's newest attempt
//   conversations  its CEO Chat answer not ended yet (a live one first) -- or, while that runs, what its AI is asked about
//                  something found (0.9.1): nobody waits for one that has not begun
//   queues         its QUEUED work: claimable now, or gated (not eligible yet: a part waiting for the parts before it;
//                  or set aside: automated work while a security incident holds the employee) -- what it began by itself
//                  is not in it (0.9.1): it waits for nothing its employee holds
//   team           for a held assignment with parts: the holders of the parts still to hand in
//   decisions      the newest open owner decision on each held assignment (notices are never one)
import { NOTICE_KINDS, type AssignmentState, type RunState } from "@orbit-web/contracts";
import type { Db, Row } from "../../../infra/db/db.js";
import { keepsBusy } from "../../execution/infrastructure/conversation-runs.repository.js";
import type { AttemptFacts, ConversationFacts, HeldFacts } from "../domain/operational-status.js";

const sn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const ENDED = "('COMPLETED', 'CANCELLED', 'FAILED_FINAL')";

// One row per employee on the roster (archived and deleted ones are not on it), or the one asked for (`only`).
export async function employeeRows(db: Db, orbitId: string, only: string | null): Promise<Row[]> {
  return db.query(
    `SELECT e.*, p.profile, s.state AS sandbox_state, s.reason AS sandbox_reason,
            a.id AS held_id, a.mission_id AS held_mission, a.state AS held_state, a.waiting_on AS held_waiting, a.reason AS held_reason,
            a.parent_id AS held_parent, a.claimed_at AS held_since, a.updated_at AS held_updated, m.title AS held_title,
            pa.employee_id AS lead_id, le.name AS lead_name,
            r.id AS run_id, r.state AS run_state, r.waiting_code AS run_code, r.waiting_reason AS run_reason, r.waiting_since AS run_waiting_since,
            r.created_at AS run_requested, COALESCE(r.started_at, cr.reserved_at) AS run_started,
            ap.role AS appointed_role
     FROM workforce.employees e
     JOIN workforce.employee_profiles p ON p.account_id = e.account_id AND p.employee_id = e.id AND p.revision = e.profile_revision
     LEFT JOIN workforce.sandboxes s ON s.account_id = e.account_id AND s.employee_id = e.id
     LEFT JOIN workforce.reservations rv ON rv.account_id = e.account_id AND rv.employee_id = e.id
     LEFT JOIN workforce.assignments a ON a.account_id = rv.account_id AND a.id = rv.assignment_id
     LEFT JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
     LEFT JOIN workforce.assignments pa ON pa.account_id = a.account_id AND pa.id = a.parent_id
     LEFT JOIN workforce.employees le ON le.account_id = pa.account_id AND le.id = pa.employee_id
     LEFT JOIN LATERAL (
       SELECT x.* FROM workforce.runs x WHERE x.account_id = a.account_id AND x.assignment_id = a.id ORDER BY x.attempt_no DESC LIMIT 1
     ) r ON true
     LEFT JOIN workforce.compute_reservations cr ON cr.account_id = r.account_id AND cr.run_id = r.id
     LEFT JOIN workforce.appointments ap ON ap.account_id = e.account_id AND ap.employee_id = e.id AND ap.state IN ('active', 'suspended')
     WHERE e.account_id = $1 AND ${only !== null ? "e.id = $2" : "e.employment NOT IN ('archived', 'deleted')"}`,
    only !== null ? [orbitId, only] : [orbitId],
  );
}

// The held assignment of a row, as the domain reads it (null: nothing held). The team and the decision are joined in.
export function heldOf(r: Row, team: Map<string, { employeeId: string; name: string }[]>, decisions: Map<string, string>): HeldFacts | null {
  if (r.held_id === null || r.held_id === undefined) return null;
  const id = String(r.held_id);
  return {
    assignmentId: id,
    missionId: String(r.held_mission),
    state: String(r.held_state) as AssignmentState,
    waitingOn: sn(r.held_waiting),
    reason: sn(r.held_reason),
    part: r.held_parent !== null,
    lead: r.lead_id === null || r.lead_id === undefined ? null : { employeeId: String(r.lead_id), name: String(r.lead_name) },
    openParts: team.get(id) ?? [],
    decisionId: decisions.get(id) ?? null,
    updatedAt: String(r.held_updated ?? r.updated_at),
  };
}

// The newest attempt of the held assignment (null: none yet).
export function attemptOf(r: Row): AttemptFacts | null {
  if (r.run_id === null || r.run_id === undefined) return null;
  return {
    id: String(r.run_id),
    state: String(r.run_state) as RunState,
    waitingCode: sn(r.run_code),
    waitingReason: sn(r.run_reason),
    waitingSince: sn(r.run_waiting_since),
    requestedAt: String(r.run_requested),
    startedAt: sn(r.run_started),
  };
}

// Each employee's run without tools not ended yet, of those they are at: a live one first, else the oldest answer waiting.
export async function conversations(db: Db, orbitId: string, only: string | null): Promise<Map<string, ConversationFacts>> {
  const rows = await db.query(
    `SELECT DISTINCT ON (employee_id) employee_id, id, state, waiting_reason, purpose = 'triage' AS reading,
            CASE WHEN state IN ('starting', 'running') THEN COALESCE(started_at, reserved_at, waiting_since) ELSE waiting_since END AS since
     FROM workforce.conversation_runs c
     WHERE account_id = $1 AND state IN ('requested', 'waiting', 'starting', 'running') AND ($2::uuid IS NULL OR employee_id = $2::uuid) AND ${keepsBusy("c")}
       AND (purpose <> 'triage' OR state IN ('starting', 'running'))
     ORDER BY employee_id, (state IN ('starting', 'running')) DESC, waiting_since, id`,
    [orbitId, only],
  );
  return new Map(rows.map((r) => [String(r.employee_id), { id: String(r.id), state: String(r.state) as ConversationFacts["state"], since: String(r.since), waitingReason: sn(r.waiting_reason), reading: r.reading === true }]));
}

// Each employee's queued work, as the claim path sees it: claimable now (`eligible_at` passed), or gated.
export async function queues(db: Db, orbitId: string, only: string | null): Promise<Map<string, { claimable: number; gated: number }>> {
  const rows = await db.query(
    `SELECT employee_id, count(*) FILTER (WHERE eligible_at <= now() AND waiting_on IS DISTINCT FROM 'security_review') AS claimable,
            count(*) FILTER (WHERE eligible_at > now() OR waiting_on = 'security_review') AS gated
     FROM workforce.assignments WHERE account_id = $1 AND state = 'QUEUED' AND NOT apart AND ($2::uuid IS NULL OR employee_id = $2::uuid) GROUP BY employee_id`,
    [orbitId, only],
  );
  return new Map(rows.map((r) => [String(r.employee_id), { claimable: Number(r.claimable), gated: Number(r.gated) }]));
}

// For every HELD assignment with parts: the holders of the parts still to hand in (not ended, not awaiting its lead's
// review), each employee once, by name.
export async function teams(db: Db, orbitId: string, only: string | null): Promise<Map<string, { employeeId: string; name: string }[]>> {
  const rows = await db.query(
    `SELECT DISTINCT c.parent_id, c.employee_id, ce.name
     FROM workforce.assignments c
     JOIN workforce.reservations rv ON rv.account_id = c.account_id AND rv.assignment_id = c.parent_id
     JOIN workforce.employees ce ON ce.account_id = c.account_id AND ce.id = c.employee_id
     WHERE c.account_id = $1 AND c.parent_id IS NOT NULL AND c.state NOT IN ${ENDED} AND c.state <> 'AWAITING_ACCEPTANCE'
       AND ($2::uuid IS NULL OR rv.employee_id = $2::uuid)
     ORDER BY c.parent_id, ce.name, c.employee_id`,
    [orbitId, only],
  );
  const out = new Map<string, { employeeId: string; name: string }[]>();
  for (const r of rows) {
    const k = String(r.parent_id);
    out.set(k, [...(out.get(k) ?? []), { employeeId: String(r.employee_id), name: String(r.name) }]);
  }
  return out;
}

// The newest open owner decision on each held assignment.
export async function heldDecisions(db: Db, orbitId: string, only: string | null): Promise<Map<string, string>> {
  const rows = await db.query(
    `SELECT DISTINCT ON (d.assignment_id) d.assignment_id, d.id
     FROM workforce.decisions d
     JOIN workforce.reservations rv ON rv.account_id = d.account_id AND rv.assignment_id = d.assignment_id
     WHERE d.account_id = $1 AND d.state = 'open' AND NOT (d.kind = ANY($3::text[])) AND ($2::uuid IS NULL OR rv.employee_id = $2::uuid)
     ORDER BY d.assignment_id, d.created_at DESC, d.id DESC`,
    [orbitId, only, [...NOTICE_KINDS]],
  );
  return new Map(rows.map((r) => [String(r.assignment_id), String(r.id)]));
}

// The open Needs-me item about accepted work each employee's desk could not take (0.8.2), the oldest first: what its next
// attempt waits for, from the owner.
export async function deskDecisions(db: Db, orbitId: string, only: string | null): Promise<Map<string, string>> {
  const rows = await db.query(
    `SELECT DISTINCT ON (p.employee_id) p.employee_id, d.id
     FROM workforce.decisions d
     JOIN workforce.desk_publications p ON p.account_id = d.account_id AND p.assignment_id = d.assignment_id AND p.state = 'kept'
     WHERE d.account_id = $1 AND d.state = 'open' AND d.kind = 'desk_publication' AND ($2::uuid IS NULL OR p.employee_id = $2::uuid)
     ORDER BY p.employee_id, d.created_at, d.id`,
    [orbitId, only],
  );
  return new Map(rows.map((r) => [String(r.employee_id), String(r.id)]));
}

// Root missions still open, by the department of the employee holding (or queued with) their root. A mission is open
// whoever holds it -- an employee archived with work still queued included -- so this counts what the Work page lists
// as open, which the Overview's count opens; the cards' counts are of employees on the roster.
export async function openMissions(db: Db, orbitId: string): Promise<Map<string | null, number>> {
  const rows = await db.query(
    `SELECT e.department_id, count(*) AS n
     FROM workforce.assignments a JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
     WHERE a.account_id = $1 AND a.parent_id IS NULL AND a.state NOT IN ${ENDED}
     GROUP BY e.department_id`,
    [orbitId],
  );
  return new Map(rows.map((r) => [r.department_id === null ? null : String(r.department_id), Number(r.n)]));
}

// Open Needs-me items by kind (notices among them; the caller counts them apart).
export async function openDecisionKinds(db: Db, orbitId: string): Promise<Row[]> {
  return db.query("SELECT kind, count(*) AS n FROM workforce.decisions WHERE account_id = $1 AND state = 'open' GROUP BY kind", [orbitId]);
}
