// WHAT RESPONSIBILITIES FOUND, KEPT (0.9.1, ADR 0069): one row a subject and round of each, however often it is found, and
// a row for every step it took with why -- written with the step, and never changed afterwards. A step is saved against
// the version it was read at; while somebody has one in hand, nobody else moves it on, until that runs out.
import { Inject, Injectable } from "@nestjs/common";
import type { AutonomyOccurrenceState, FailureClass, WorkDecision } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { stale } from "../../shared/domain.js";
import { moved, STEPS, type Found, type Mover, type Occurrence, type OccurrenceFacts, type Shows } from "../domain/occurrence.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));

const occurrenceOf = (r: Row): Occurrence => ({
  id: s(r.id),
  responsibilityId: s(r.responsibility_id),
  employeeId: s(r.employee_id),
  revision: Number(r.revision),
  subject: s(r.subject),
  round: s(r.round),
  what: s(r.what),
  workType: text(r.work_type),
  title: s(r.title),
  url: text(r.url),
  facts: r.facts as OccurrenceFacts,
  source: s(r.source),
  entry: text(r.entry),
  correlationId: s(r.correlation_id),
  causalDepth: Number(r.causal_depth),
  state: s(r.state) as AutonomyOccurrenceState,
  decision: text(r.decision) as WorkDecision | null,
  reason: r.reason_code === null ? null : { code: s(r.reason_code), words: s(r.reason) },
  failure: text(r.failure) as FailureClass | null,
  dueAt: maybeIso(r.due_at),
  takenBy: text(r.taken_by),
  tries: Number(r.tries),
  authorizationId: text(r.authorization_id),
  approvalId: text(r.approval_id),
  missionId: text(r.mission_id),
  beganAt: maybeIso(r.began_at),
  foundAt: iso(r.found_at),
  settledAt: maybeIso(r.settled_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

// Who said so, and what it rests on (by name: a policy decision, a number over its limit -- never what a source said).
export interface StepNote {
  by: { kind: "system" | "person" | "employee"; id: string | null };
  evidence?: Record<string, string | number | boolean | null>;
}
const BY_ITSELF: StepNote = { by: { kind: "system", id: null } };

export interface DecisionRow {
  seq: number;
  occurrenceId: string;
  from: AutonomyOccurrenceState | null;
  to: AutonomyOccurrenceState;
  decision: WorkDecision | null;
  reason: { code: string; words: string } | null;
  evidence: Record<string, unknown>;
  by: { kind: "system" | "person" | "employee"; id: string | null };
  revision: number;
  at: string;
}

@Injectable()
export class OccurrencesRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async get(orbitId: string, id: string, hold = false): Promise<Occurrence | null> {
    const r = await this.db.one(`SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND id = $2${hold ? " FOR UPDATE" : ""}`, [orbitId, id]);
    return r === null ? null : occurrenceOf(r);
  }

  // What one responsibility made of one round of one subject (what was put aside is no answer to that any more).
  async ofSubject(orbitId: string, responsibilityId: string, subject: string, round: string): Promise<Occurrence | null> {
    const r = await this.db.one("SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND subject = $3 AND round = $4 AND state <> 'SUPERSEDED'", [orbitId, responsibilityId, subject, round]);
    return r === null ? null : occurrenceOf(r);
  }

  // What waits for an approval, by the approval (null: nothing does any more).
  async ofApproval(orbitId: string, approvalId: string, hold = false): Promise<Occurrence | null> {
    const r = await this.db.one(`SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND approval_id = $2 AND state = 'WAITING_APPROVAL'${hold ? " FOR UPDATE" : ""}`, [orbitId, approvalId]);
    return r === null ? null : occurrenceOf(r);
  }

  // Everything of a responsibility that is not settled, held to the end of the transaction: whoever changes what it was
  // found by says what becomes of it.
  async open(orbitId: string, responsibilityId: string): Promise<Occurrence[]> {
    return (await this.db.query("SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND settled_at IS NULL ORDER BY found_at, id FOR UPDATE", [orbitId, responsibilityId])).map(occurrenceOf);
  }

  // Something found. Null: it was found before -- this round of this subject, by this responsibility -- and nothing is
  // changed, however it is found again. (What was put aside because what it was looked at by changed is found anew.)
  async found(orbitId: string, of: { responsibilityId: string; employeeId: string; revision: number }, f: Found, at: string, note: StepNote = BY_ITSELF): Promise<Occurrence | null> {
    return this.db.tx(async () => {
      const r = await this.db.one(
        `INSERT INTO autonomy.occurrences (id, account_id, responsibility_id, employee_id, revision, subject, round, what, work_type, title, url, facts, source, entry, correlation_id, causal_depth, state, due_at, found_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'DISCOVERED', $17, $17, $17)
         ON CONFLICT (account_id, responsibility_id, subject, round) WHERE state <> 'SUPERSEDED' DO NOTHING RETURNING *`,
        [randomUUID(), orbitId, of.responsibilityId, of.employeeId, of.revision, f.subject, f.round, f.what, f.workType, f.title, f.url, jsonParam(f.facts), f.source, f.entry, f.correlationId, f.causalDepth, at],
      );
      if (r === null) return null;
      const o = occurrenceOf(r);
      await this.decided(orbitId, o, null, note, at);
      return o;
    });
  }

  // One step of it, with the decision that says why. Refused where the table of steps has none (domain/occurrence.ts), and
  // where it moved since it was read.
  async step(orbitId: string, o: Occurrence, to: AutonomyOccurrenceState, by: Mover, shows: Shows, at: string, note: StepNote = BY_ITSELF): Promise<Occurrence> {
    const n = moved(o, to, by, shows, at);
    return this.db.tx(async () => {
      const r = await this.db.one(
        `UPDATE autonomy.occurrences SET state = $4, decision = $5, reason_code = $6, reason = $7, failure = $8, due_at = $9, taken_by = $10, tries = $11, authorization_id = $12, approval_id = $13, mission_id = $14, began_at = $15,
                settled_at = $16, updated_at = $17, revision = $18, version = version + 1
          WHERE account_id = $1 AND id = $2 AND version = $3 RETURNING *`,
        [orbitId, o.id, o.version, n.state, n.decision, n.reason?.code ?? null, n.reason?.words ?? null, n.failure, n.dueAt, n.takenBy, n.tries, n.authorizationId, n.approvalId, n.missionId, n.beganAt, n.settledAt, at, n.revision],
      );
      if (r === null) throw stale("What was found has moved on meanwhile.", { id: o.id });
      const after = occurrenceOf(r);
      if (STEPS[to].recorded) await this.decided(orbitId, after, o.state, note, at);
      return after;
    });
  }

  private async decided(orbitId: string, o: Occurrence, from: AutonomyOccurrenceState | null, note: StepNote, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO autonomy.decisions (account_id, occurrence_id, responsibility_id, employee_id, revision, from_state, to_state, decision, reason_code, reason, evidence, by_kind, by_id, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [orbitId, o.id, o.responsibilityId, o.employeeId, o.revision, from, o.state, o.decision, o.reason?.code ?? null, o.reason?.words ?? null, jsonParam(note.evidence ?? {}), note.by.kind, note.by.id, at],
    );
  }

  async decisions(orbitId: string, occurrenceId: string): Promise<DecisionRow[]> {
    const rows = await this.db.query("SELECT * FROM autonomy.decisions WHERE account_id = $1 AND occurrence_id = $2 ORDER BY seq LIMIT 500", [orbitId, occurrenceId]);
    return rows.map((r) => ({
      seq: Number(r.seq),
      occurrenceId: s(r.occurrence_id),
      from: text(r.from_state) as AutonomyOccurrenceState | null,
      to: s(r.to_state) as AutonomyOccurrenceState,
      decision: text(r.decision) as WorkDecision | null,
      reason: r.reason_code === null ? null : { code: s(r.reason_code), words: s(r.reason) },
      evidence: r.evidence as Record<string, unknown>,
      by: { kind: s(r.by_kind) as DecisionRow["by"]["kind"], id: text(r.by_id) },
      revision: Number(r.revision),
      at: iso(r.at),
    }));
  }

  // ---- in hand -----------------------------------------------------------------------------------------------------

  // What is due, in turn: one of each account, and in it one of each employee, before the second of anyone.
  async due(now: string, states: readonly AutonomyOccurrenceState[], limit: number): Promise<{ orbitId: string; id: string }[]> {
    const rows = await this.db.query(
      `SELECT account_id, id FROM (
         SELECT d.*, row_number() OVER (PARTITION BY account_id ORDER BY of_employee, due_at, id) AS of_account FROM (
           SELECT o.account_id, o.id, o.due_at, row_number() OVER (PARTITION BY o.account_id, o.employee_id ORDER BY o.due_at, o.id) AS of_employee
             FROM autonomy.occurrences o
            WHERE o.due_at <= $1 AND o.state = ANY($2) AND ${notDeleting("o.account_id")}) d) q
       ORDER BY of_account, of_employee, due_at, id LIMIT $3`,
      [now, states, limit],
    );
    return rows.map((r) => ({ orbitId: s(r.account_id), id: s(r.id) }));
  }

  // Takes one that is due into `hand`, until `until` (null: somebody else has it, or it is due no more). One whose holder
  // did not come back by its time is due again, and is taken like any other.
  async take(orbitId: string, id: string, to: "EVALUATING" | "DISPATCHING", hand: string, now: string, until: string): Promise<Occurrence | null> {
    return this.db.tx(async () => {
      const r = await this.db.one("SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND id = $2 AND due_at <= $3 AND state = ANY($4) FOR UPDATE SKIP LOCKED", [orbitId, id, now, STEPS[to].from]);
      return r === null ? null : this.step(orbitId, occurrenceOf(r), to, "sweep", { hand, dueAt: until }, now);
    });
  }
}
