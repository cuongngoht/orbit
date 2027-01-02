// WHAT CAME OF LOOKING AT RESULTS, KEPT (0.9.1, ADR 0069): one row a hand-in of work that has to show something, from the moment
// it is found waiting until it is its owner's, or went back; what was found, who checks it, and why it went where it went.
//
// Rows are held after everything else of an employee's autonomy, and before its work (the order is docs/0.9.1-architecture.md's).
// A row in hand is looked at with nothing held; what it came to is written only where nobody touched it since (`version`).
import { Inject, Injectable } from "@nestjs/common";
import type { CheckVerdict, ResultCheckState, VerificationOutcome } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { Finding, Shown, Then, ThenCode } from "../domain/verification.js";

const s = (v: unknown): string => String(v);
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

export interface Verification {
  id: string;
  occurrenceId: string;
  responsibilityId: string;
  // The revision of its responsibility the work was begun under.
  revision: number;
  employeeId: string;
  missionId: string;
  assignmentId: string;
  handoffId: string;
  handoffRevision: number;
  state: ResultCheckState;
  outcome: VerificationOutcome | null;
  evidence: readonly Finding[];
  shown: Shown;
  // All that is wrong with it, in one name (null: nothing is, or nobody knows yet).
  failing: string | null;
  reviewerId: string | null;
  checkMissionId: string | null;
  verdict: CheckVerdict | null;
  then: Then | null;
  corrections: readonly string[];
  dueAt: string | null;
  tries: number;
  waitsSince: string | null;
  askedAt: string;
  settledAt: string | null;
  version: number;
}

const verificationOf = (r: Row): Verification => ({
  id: s(r.id),
  occurrenceId: s(r.occurrence_id),
  responsibilityId: s(r.responsibility_id),
  revision: Number(r.revision),
  employeeId: s(r.employee_id),
  missionId: s(r.mission_id),
  assignmentId: s(r.assignment_id),
  handoffId: s(r.handoff_id),
  handoffRevision: Number(r.handoff_revision),
  state: s(r.state) as ResultCheckState,
  outcome: text(r.outcome) as VerificationOutcome | null,
  evidence: r.evidence as Finding[],
  shown: r.shown as Shown,
  failing: text(r.failing),
  reviewerId: text(r.reviewer_id),
  checkMissionId: text(r.check_mission_id),
  verdict: (r.verdict ?? null) as CheckVerdict | null,
  then: r.then_to === null ? null : { to: s(r.then_to) as Then["to"], code: s(r.reason_code) as ThenCode, words: s(r.reason) },
  corrections: r.corrections as string[],
  dueAt: maybeIso(r.due_at),
  tries: Number(r.tries),
  waitsSince: maybeIso(r.waits_since),
  askedAt: iso(r.asked_at),
  settledAt: maybeIso(r.settled_at),
  version: Number(r.version),
});

// What a look leaves behind.
export type Left = Partial<Pick<Verification, "state" | "outcome" | "evidence" | "shown" | "failing" | "reviewerId" | "checkMissionId" | "verdict" | "then" | "corrections" | "dueAt" | "tries" | "waitsSince">>;

@Injectable()
export class VerificationsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // ---- what is to be looked at -----------------------------------------------------------------------------------------------

  // What was handed in and has something to show, and nobody looked at: the longest waiting of each account before the second.
  async unseen(limit: number): Promise<{ orbitId: string; id: string }[]> {
    const rows = await this.db.query(
      `SELECT account_id, id FROM (
         SELECT h.account_id, h.id, h.submitted_at, row_number() OVER (PARTITION BY h.account_id ORDER BY h.submitted_at, h.id) AS of_account
           FROM workforce.missions m
           JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL AND a.apart AND a.state = 'AWAITING_ACCEPTANCE'
           JOIN workforce.handoffs h ON h.account_id = a.account_id AND h.assignment_id = a.id AND h.revision = a.handoff_revision AND h.status = 'submitted'
          WHERE m.shows IS NOT NULL AND m.state = 'open' AND ${notDeleting("m.account_id")}
            AND NOT EXISTS (SELECT 1 FROM autonomy.verifications v WHERE v.account_id = h.account_id AND v.handoff_id = h.id)) q
       ORDER BY of_account, submitted_at, id LIMIT $1`,
      [limit],
    );
    return rows.map((r) => ({ orbitId: s(r.account_id), id: s(r.id) }));
  }

  // It is looked at from now on (by whoever comes first: another is told nothing).
  async begin(orbitId: string, handoffId: string, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO autonomy.verifications (id, account_id, occurrence_id, responsibility_id, revision, employee_id, mission_id, assignment_id, handoff_id, handoff_revision, state, due_at, asked_at, updated_at)
       SELECT $3, h.account_id, o.id, o.responsibility_id, o.revision, a.employee_id, a.mission_id, a.id, h.id, h.revision, 'looking', $4, $4, $4
         FROM workforce.handoffs h
         JOIN workforce.assignments a ON a.account_id = h.account_id AND a.id = h.assignment_id
         JOIN autonomy.occurrences o ON o.account_id = a.account_id AND o.mission_id = a.mission_id AND o.began_at IS NOT NULL
        WHERE h.account_id = $1 AND h.id = $2
       ON CONFLICT DO NOTHING`,
      [orbitId, handoffId, randomUUID(), at],
    );
  }

  async due(now: string, limit: number): Promise<{ orbitId: string; id: string }[]> {
    const rows = await this.db.query(
      `SELECT account_id, id FROM (
         SELECT v.account_id, v.id, v.due_at, row_number() OVER (PARTITION BY v.account_id ORDER BY v.due_at, v.id) AS of_account FROM autonomy.verifications v WHERE v.due_at <= $1 AND ${notDeleting("v.account_id")}) q
       ORDER BY of_account, due_at, id LIMIT $2`,
      [now, limit],
    );
    return rows.map((r) => ({ orbitId: s(r.account_id), id: s(r.id) }));
  }

  // Takes one that is due, until `until` (null: somebody else has it, or it is due no more). One whose holder did not come back by
  // then is due again.
  async take(orbitId: string, id: string, now: string, until: string): Promise<Verification | null> {
    const r = await this.db.one(
      `UPDATE autonomy.verifications SET taken_by = $5, due_at = $4, version = version + 1, updated_at = $3
        WHERE account_id = $1 AND id = (SELECT id FROM autonomy.verifications WHERE account_id = $1 AND id = $2 AND due_at <= $3 FOR UPDATE SKIP LOCKED) RETURNING *`,
      [orbitId, id, now, until, randomUUID()],
    );
    return r === null ? null : verificationOf(r);
  }

  // Something happened in the office (an event of its journal): where it is about work whose result is looked at, or about a
  // colleague's check of one, that is looked at now -- whoever is at it starts again.
  async wakeAfter(orbitId: string, eventId: string, at: string): Promise<void> {
    await this.db.query(
      `UPDATE autonomy.verifications v SET due_at = $3, version = v.version + 1, updated_at = $3 FROM workforce.events e
        WHERE e.account_id = $1 AND e.id = $2 AND v.account_id = e.account_id AND v.due_at > $3 AND (v.mission_id = e.mission_id OR v.check_mission_id = e.mission_id)`,
      [orbitId, eventId, at],
    );
  }

  // ---- what it came to ---------------------------------------------------------------------------------------------------------

  // Whether it is as it was when it was taken, and held so until the transaction ends.
  async held(orbitId: string, v: Pick<Verification, "id" | "version">): Promise<boolean> {
    return (await this.db.one("SELECT 1 AS x FROM autonomy.verifications WHERE account_id = $1 AND id = $2 AND version = $3 FOR UPDATE", [orbitId, v.id, v.version])) !== null;
  }

  // Where a look leaves it (false: somebody touched it since it was taken, and nothing is written).
  async leave(orbitId: string, v: Verification, left: Left, at: string): Promise<boolean> {
    const n = { ...v, ...left };
    const over = n.state === "settled" || n.state === "let_go";
    const written = await this.db.run(
      `UPDATE autonomy.verifications SET state = $4, outcome = $5, evidence = $6, shown = $7, failing = $8, reviewer_id = $9, check_mission_id = $10, verdict = $11, then_to = $12, reason_code = $13, reason = $14, corrections = $15,
              due_at = $16, tries = $17, waits_since = $18, settled_at = $19, taken_by = NULL, updated_at = $20, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $3`,
      [
        orbitId, v.id, v.version, n.state, n.outcome, jsonParam(n.evidence), jsonParam(n.shown), n.failing, n.reviewerId, n.checkMissionId, n.verdict === null ? null : jsonParam(n.verdict), n.then?.to ?? null, n.then?.code ?? null, n.then?.words ?? null,
        [...n.corrections], over ? null : n.dueAt, n.tries, n.waitsSince, over ? at : null, at,
      ],
    );
    return written > 0;
  }

  // ---- read ----------------------------------------------------------------------------------------------------------------------

  // Every look at a mission's results, the newest hand-in first.
  async ofMission(orbitId: string, missionId: string): Promise<Verification[]> {
    return (await this.db.query("SELECT * FROM autonomy.verifications WHERE account_id = $1 AND mission_id = $2 ORDER BY handoff_revision DESC LIMIT 50", [orbitId, missionId])).map(verificationOf);
  }

  // The one a colleague's mission checks (null: it checks none any more).
  async checkedBy(orbitId: string, missionId: string): Promise<Verification | null> {
    const r = await this.db.one("SELECT * FROM autonomy.verifications WHERE account_id = $1 AND check_mission_id = $2 AND due_at IS NOT NULL", [orbitId, missionId]);
    return r === null ? null : verificationOf(r);
  }
}
