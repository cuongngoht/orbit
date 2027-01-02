// PENDING REVIEWS ACROSS THE OFFICE (Work, read, 0.8.2): every hand-in that waits for a decision in the account now --
// a part's, which its lead decides, and a mission's result, which the person decides -- read in one snapshot with the
// facts that say where its review stands (domain/review-status.ts): the lead's employment and state, the lead's runs
// (state, purpose, what admission said of each, whether a stop was asked of it), whether the lead's employee runs
// something else, and the open Needs me items on the part, the lead or the lead's runs. Beside them, the new work admission holds back so that these reviews can
// start (`reserved_for_reviews`). The same facts admission reads, never a second judgement of its own: a review's reason
// to wait is the run's, word for word. Bounded, oldest first; the account's own rows only.
import { Inject, Injectable } from "@nestjs/common";
import { HELD_NEW_WORK_LIMIT, PENDING_REVIEWS_LIMIT, type AssignmentState, type Employment, type HeldNewWork, type InboxKind, type PendingReview, type PendingReviews, type RunPurpose, type RunState } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { keepsBusy } from "../../execution/infrastructure/conversation-runs.repository.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { leadRunOf, reviewStatusOf, type LeadRun } from "../domain/review-status.js";
import { assignmentTitle } from "./mission.queries.js";

const s = (v: unknown): string => String(v);
const sn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => new Date(String(v)).toISOString();
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

// A hand-in's lead runs, as the query aggregates them (none for the person's review).
function runsOf(r: Row): LeadRun[] {
  const list = (typeof r.lead_runs === "string" ? JSON.parse(r.lead_runs) : (r.lead_runs ?? [])) as Record<string, unknown>[];
  return list.map((x) => ({ id: s(x.id), state: s(x.state) as RunState, purpose: s(x.purpose) as RunPurpose, waitingCode: sn(x.waitingCode), waitingReason: sn(x.waitingReason), waitingSince: isoOrNull(x.waitingSince), stopping: x.stopping === true }));
}

@Injectable()
export class PendingReviewsQueries {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  pending(orbitId: string): Promise<PendingReviews> {
    return this.db.snapshot(() => this.read(orbitId));
  }

  // How many parts were handed in and wait for their lead's decision, by the lead's department (null: a lead in none, the
  // CEO).
  async owedByDepartment(orbitId: string): Promise<Map<string | null, number>> {
    const rows = await this.db.query(
      `SELECT le.department_id, count(*)::int AS n FROM workforce.assignments p
         JOIN workforce.assignments l ON l.account_id = p.account_id AND l.id = p.parent_id
         JOIN workforce.employees le ON le.account_id = l.account_id AND le.id = l.employee_id
        WHERE p.account_id = $1 AND p.state = 'AWAITING_ACCEPTANCE'
        GROUP BY le.department_id`,
      [orbitId],
    );
    return new Map(rows.map((r) => [sn(r.department_id), Number(r.n)]));
  }

  private async read(orbitId: string): Promise<PendingReviews> {
    const version = await this.outbox.version(orbitId);
    const rows = await this.handIns(orbitId);
    const asked = await this.decisions(orbitId, rows);
    const reviews = rows.map((r) => this.reviewOf(r, asked));
    const total = await this.count("SELECT count(*)::int AS n FROM workforce.assignments WHERE account_id = $1 AND state = 'AWAITING_ACCEPTANCE'", orbitId);
    const held = await this.heldNewWork(orbitId);
    const heldTotal = await this.count("SELECT count(*)::int AS n FROM workforce.runs WHERE account_id = $1 AND state = 'waiting_for_resources' AND waiting_code = 'reserved_for_reviews'", orbitId);
    return { reviews, total, heldNewWork: held, heldTotal, version, asOf: new Date().toISOString() };
  }

  private async count(sql: string, orbitId: string): Promise<number> {
    return Number((await this.db.query(sql, [orbitId]))[0]?.n ?? 0);
  }

  // Each hand-in waiting for a decision, its latest submitted revision, its lead, the lead's live runs -- ONE value per
  // hand-in, whatever the lead holds: a started run and one asked for while it ends are two (one_started_run,
  // one_pending_run), and a join would make two rows of one hand-in -- and whether the lead's employee runs something
  // else now.
  private handIns(orbitId: string): Promise<Row[]> {
    return this.db.query(
      `SELECT p.id, p.mission_id, m.title AS mission_title, p.brief->>'goal' AS goal, p.parent_id, p.employee_id, pe.name AS producer_name, p.updated_at,
              h.id AS handoff_id, h.revision AS handoff_revision, h.submitted_at,
              l.id AS lead_id, l.state AS lead_state, l.reason AS lead_reason, l.employee_id AS lead_employee_id,
              le.name AS lead_name, le.employment AS lead_employment, (le.expires_at IS NOT NULL AND le.expires_at <= now()) AS lead_expired,
              (SELECT COALESCE(json_agg(json_build_object('id', y.id, 'state', y.state, 'purpose', y.purpose, 'waitingCode', y.waiting_code, 'waitingReason', y.waiting_reason, 'waitingSince', y.waiting_since, 'stopping', y.stop_requested IS NOT NULL) ORDER BY y.created_at DESC), '[]'::json)
                 FROM workforce.runs y
                 WHERE y.account_id = l.account_id AND y.assignment_id = l.id AND y.state IN ('requested', 'waiting_for_resources', 'unschedulable', 'starting', 'running', 'unknown')) AS lead_runs,
              (l.id IS NOT NULL AND (
                 EXISTS (SELECT 1 FROM workforce.runs o WHERE o.account_id = l.account_id AND o.employee_id = l.employee_id AND o.assignment_id <> l.id AND o.state IN ('starting', 'running', 'unknown'))
                 OR EXISTS (SELECT 1 FROM workforce.conversation_runs c WHERE c.account_id = l.account_id AND c.employee_id = l.employee_id AND c.state IN ('starting', 'running') AND ${keepsBusy("c")}))) AS lead_busy
       FROM workforce.assignments p
       JOIN workforce.missions m ON m.account_id = p.account_id AND m.id = p.mission_id
       JOIN workforce.employees pe ON pe.account_id = p.account_id AND pe.id = p.employee_id
       LEFT JOIN LATERAL (SELECT x.id, x.revision, x.submitted_at FROM workforce.handoffs x
                          WHERE x.account_id = p.account_id AND x.assignment_id = p.id AND x.status = 'submitted' ORDER BY x.revision DESC LIMIT 1) h ON true
       LEFT JOIN workforce.assignments l ON l.account_id = p.account_id AND l.id = p.parent_id
       LEFT JOIN workforce.employees le ON le.account_id = l.account_id AND le.id = l.employee_id
       WHERE p.account_id = $1 AND p.state = 'AWAITING_ACCEPTANCE'
       ORDER BY COALESCE(h.submitted_at, p.updated_at), p.id
       LIMIT ${PENDING_REVIEWS_LIMIT}`,
      [orbitId],
    );
  }

  // The open Needs me items a person decides before these reviews go on: on a hand-in itself (the person's review), on
  // its lead (a block, a question) or on one of the lead's runs (one that can never start). Notices are read, never
  // decided.
  private async decisions(orbitId: string, rows: readonly Row[]): Promise<Row[]> {
    const assignments = [...new Set(rows.flatMap((r) => [s(r.id), ...(r.lead_id === null ? [] : [s(r.lead_id)])]))];
    const runs = [...new Set(rows.flatMap((r) => runsOf(r).map((x) => x.id)))];
    if (assignments.length === 0) return [];
    return this.db.query(
      `SELECT id, kind, title, assignment_id, run_id FROM workforce.decisions
       WHERE account_id = $1 AND state = 'open' AND kind <> 'report' AND (assignment_id = ANY($2::uuid[]) OR run_id = ANY($3::uuid[]))
       ORDER BY created_at, id`,
      [orbitId, assignments, runs],
    );
  }

  private reviewOf(r: Row, asked: readonly Row[]): PendingReview {
    const byOwner = r.parent_id === null;
    const lead = r.lead_id === null ? null : { name: s(r.lead_name), employment: s(r.lead_employment) as Employment, expired: r.lead_expired === true, state: s(r.lead_state) as AssignmentState, reason: sn(r.lead_reason) };
    const runs = runsOf(r);
    const run = leadRunOf(runs);
    const mine = (d: Row) => sn(d.assignment_id) === s(r.id) || (!byOwner && (sn(d.assignment_id) === sn(r.lead_id) || runs.some((x) => x.id === sn(d.run_id))));
    const submittedAt = isoOrNull(r.submitted_at);
    return {
      assignmentId: s(r.id),
      missionId: s(r.mission_id),
      missionTitle: s(r.mission_title),
      title: assignmentTitle(sn(r.parent_id), s(r.mission_title), s(r.goal ?? "")),
      producer: { employeeId: s(r.employee_id), name: s(r.producer_name) },
      handoff: r.handoff_id === null ? null : { id: s(r.handoff_id), revision: Number(r.handoff_revision), submittedAt: submittedAt as string },
      reviewer: byOwner ? { kind: "owner" } : { kind: "employee", employeeId: s(r.lead_employee_id), name: s(r.lead_name), assignmentId: s(r.lead_id) },
      waitingSince: submittedAt ?? iso(r.updated_at),
      status: reviewStatusOf({ reviewer: byOwner ? "owner" : "lead", lead, run, leadBusyElsewhere: r.lead_busy === true }),
      run: byOwner ? null : run,
      needsPerson: asked.filter(mine).map((d) => ({ itemId: s(d.id), kind: s(d.kind) as InboxKind, title: s(d.title) })),
    };
  }

  // New work admission holds back for the reviews (`reserved_for_reviews` on its run), oldest first, in its own words.
  private async heldNewWork(orbitId: string): Promise<HeldNewWork[]> {
    const rows = await this.db.query(
      `SELECT r.id, r.assignment_id, a.mission_id, m.title AS mission_title, a.parent_id, a.brief->>'goal' AS goal, r.employee_id, e.name AS employee_name, r.waiting_reason, COALESCE(r.waiting_since, r.created_at) AS since
       FROM workforce.runs r
       JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id
       JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
       JOIN workforce.employees e ON e.account_id = r.account_id AND e.id = r.employee_id
       WHERE r.account_id = $1 AND r.state = 'waiting_for_resources' AND r.waiting_code = 'reserved_for_reviews'
       ORDER BY since, r.id
       LIMIT ${HELD_NEW_WORK_LIMIT}`,
      [orbitId],
    );
    return rows.map((r) => ({ runId: s(r.id), assignmentId: s(r.assignment_id), missionId: s(r.mission_id), missionTitle: s(r.mission_title), title: assignmentTitle(sn(r.parent_id), s(r.mission_title), s(r.goal ?? "")), employeeId: s(r.employee_id), employeeName: s(r.employee_name), reason: s(r.waiting_reason ?? ""), since: iso(r.since) }));
  }
}
