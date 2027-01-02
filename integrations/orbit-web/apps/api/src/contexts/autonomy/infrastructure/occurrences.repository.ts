// WHAT RESPONSIBILITIES FOUND, KEPT (0.9.1, ADR 0069): one row a subject and round of each, however often it is found, and
// a row for every step it took with why -- written with the step, and never changed afterwards. A step is saved against
// the version it was read at; while somebody has one in hand, nobody else moves it on, until that runs out.
import { Inject, Injectable } from "@nestjs/common";
import { checkResponsibilityDocument, type AutonomyOccurrenceState, type FailureClass, type ResponsibilityDocument, type WorkDecision } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Param, type Row } from "../../../infra/db/db.js";
import { stale } from "../../shared/domain.js";
import type { Lately } from "../domain/evaluation.js";
import { OF_ITS_EMPLOYEE } from "../domain/limits.js";
import { BY_HAND, moved, STEPS, type Found, type Gathering, type Mover, type Occurrence, type OccurrenceFacts, type Shows } from "../domain/occurrence.js";
import { reasonOf, type Reason, type ReasonCode } from "../domain/reasons.js";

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
  reference: s(r.reference),
  repositories: r.repositories as string[],
  gathered: (r.gathered ?? null) as Gathering | null,
  readingId: text(r.reading_id),
  failures: Number(r.failures),
  priority: r.priority === null ? null : Number(r.priority),
  putOff: r.put_off_at === null ? null : { at: iso(r.put_off_at), until: maybeIso(r.put_off_until) },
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
// `again`: it was just so before, for the same reason, and that was written down then. Whoever took it puts it back as it was,
// with the version it had: for who read it before, nothing has changed.
export interface StepNote {
  by: { kind: "system" | "person" | "employee"; id: string | null };
  evidence?: Record<string, string | number | boolean | null>;
  again?: boolean;
}
const BY_ITSELF: StepNote = { by: { kind: "system", id: null } };

// Something found that waits for its owner's approval, or has it and waits for its turn: whose it is, and what its
// responsibility said then.
export interface AskedFor {
  subject: string;
  round: string;
  responsibilityId: string;
  employeeId: string;
  document: ResponsibilityDocument;
  foundAt: string;
}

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

  // What one responsibility found before of these, by the thing and its round. (What was put aside would be found anew.)
  async foundBefore(orbitId: string, responsibilityId: string, things: readonly Pick<Found, "subject" | "round">[]): Promise<Occurrence[]> {
    if (things.length === 0) return [];
    const rows = await this.db.query(
      "SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND state <> 'SUPERSEDED' AND (subject, round) IN (SELECT * FROM unnest($3::text[], $4::text[]))",
      [orbitId, responsibilityId, things.map((t) => t.subject), things.map((t) => t.round)],
    );
    return rows.map(occurrenceOf);
  }

  // What waits for an approval, by the approval (null: nothing does any more).
  async ofApproval(orbitId: string, approvalId: string, hold = false): Promise<Occurrence | null> {
    const r = await this.db.one(`SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND approval_id = $2 AND state = 'WAITING_APPROVAL'${hold ? " FOR UPDATE" : ""}`, [orbitId, approvalId]);
    return r === null ? null : occurrenceOf(r);
  }

  // What a mission was begun about, by itself (null: somebody gave it).
  async begunAs(orbitId: string, missionId: string): Promise<Occurrence | null> {
    const r = await this.db.one("SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND mission_id = $2 AND began_at IS NOT NULL", [orbitId, missionId]);
    return r === null ? null : occurrenceOf(r);
  }

  // Everything of a responsibility that is not settled, held to the end of the transaction: whoever changes what it was
  // found by says what becomes of it.
  async open(orbitId: string, responsibilityId: string): Promise<Occurrence[]> {
    return (await this.db.query("SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND settled_at IS NULL ORDER BY found_at, id FOR UPDATE", [orbitId, responsibilityId])).map(occurrenceOf);
  }

  // How much of a responsibility's is not settled.
  async openCount(orbitId: string, responsibilityId: string): Promise<number> {
    return Number((await this.db.one("SELECT count(*) AS n FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND settled_at IS NULL", [orbitId, responsibilityId]))?.n ?? 0);
  }

  // What was put aside since a moment because its responsibility changed, and was not found again meanwhile.
  async putAside(orbitId: string, responsibilityId: string, since: string, limit: number): Promise<Occurrence[]> {
    const rows = await this.db.query(
      `SELECT o.* FROM autonomy.occurrences o
        WHERE o.account_id = $1 AND o.responsibility_id = $2 AND o.state = 'SUPERSEDED' AND o.reason_code = 'changed' AND o.settled_at >= $3 AND o.what NOT IN ('manual', 'time')
          AND NOT EXISTS (SELECT 1 FROM autonomy.occurrences n WHERE n.account_id = o.account_id AND n.responsibility_id = o.responsibility_id AND n.subject = o.subject AND n.round = o.round AND n.state <> 'SUPERSEDED')
        ORDER BY o.found_at DESC, o.id LIMIT $4`,
      [orbitId, responsibilityId, since, limit],
    );
    return rows.map(occurrenceOf);
  }

  // Which of these, found before, gave way to something newer about the same thing since then: read over again, they are no
  // news any more.
  async gaveWay(orbitId: string, responsibilityId: string, subjects: readonly string[], since: string): Promise<{ subject: string; round: string }[]> {
    const rows = await this.db.query(
      "SELECT subject, round FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND found_at >= $4 AND state = 'SUPERSEDED' AND reason_code = 'newer' AND subject = ANY($3)",
      [orbitId, responsibilityId, subjects, since],
    );
    return rows.map((r) => ({ subject: s(r.subject), round: s(r.round) }));
  }

  // What the last of its times were given to do, the newest first: of those work was begun for, and of those that were over
  // without any (there was nothing, somebody was at all of it, its employee only observes, its owner said no).
  async gatherings(orbitId: string, responsibilityId: string, limit: number): Promise<Gathering[]> {
    const rows = await this.db.query(
      `SELECT gathered FROM autonomy.occurrences
        WHERE account_id = $1 AND responsibility_id = $2 AND what IN ('time', 'manual') AND gathered IS NOT NULL AND (state = 'LINKED' OR (state = 'NO_ACTION' AND reason_code IN ('nothing_found', 'all_at_work', 'observed', 'declined')))
        ORDER BY found_at DESC, settled_at DESC, id LIMIT $3`,
      [orbitId, responsibilityId, limit],
    );
    return rows.map((r) => r.gathered as Gathering);
  }

  // How many of a responsibility's wait for the owner's approval.
  async asked(orbitId: string, responsibilityId: string): Promise<number> {
    return Number((await this.db.one("SELECT count(*) AS n FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND settled_at IS NULL AND state = 'WAITING_APPROVAL'", [orbitId, responsibilityId]))?.n ?? 0);
  }

  // What of everybody's, beside this one, was asked for about these things and has not begun yet. (What a responsibility that
  // nobody can read asked for never begins.)
  async askedAbout(orbitId: string, subjects: readonly string[], beside: string | null): Promise<AskedFor[]> {
    if (subjects.length === 0) return [];
    const rows = await this.db.query(
      `SELECT o.subject, o.round, o.responsibility_id, o.employee_id, o.found_at, v.document FROM autonomy.occurrences o
         JOIN autonomy.responsibility_revisions v ON v.account_id = o.account_id AND v.responsibility_id = o.responsibility_id AND v.revision = o.revision
        WHERE o.account_id = $1 AND o.subject = ANY($2) AND o.approval_id IS NOT NULL AND o.settled_at IS NULL AND o.state IN ('WAITING_APPROVAL', 'READY', 'DISPATCHING') AND o.id IS DISTINCT FROM $3`,
      [orbitId, subjects, beside],
    );
    return rows.flatMap((r) => {
      const read = checkResponsibilityDocument(r.document);
      return read.ok ? [{ subject: s(r.subject), round: s(r.round), responsibilityId: s(r.responsibility_id), employeeId: s(r.employee_id), document: read.value, foundAt: iso(r.found_at) }] : [];
    });
  }

  // When since then work was begun on this very thing for this responsibility, and when for anything that came of the same as
  // this did.
  async lately(orbitId: string, o: Pick<Occurrence, "responsibilityId" | "subject" | "correlationId">, since: string): Promise<Lately> {
    const began = async (sql: string, ...of: string[]): Promise<string[]> =>
      (await this.db.query(`SELECT began_at FROM autonomy.occurrences WHERE account_id = $1 AND began_at > $2 AND ${sql} ORDER BY began_at`, [orbitId, since, ...of])).map((r) => iso(r.began_at));
    return { onIt: await began("responsibility_id = $3 AND subject = $4", o.responsibilityId, o.subject), ofTheSame: await began("correlation_id = $3", o.correlationId) };
  }

  // Something found. Null: it was found before -- this round of this subject, by this responsibility -- and nothing is
  // changed, however it is found again. (What was put aside because what it was looked at by changed is found anew.)
  async found(orbitId: string, of: { responsibilityId: string; employeeId: string; revision: number }, f: Found, at: string, note: StepNote = BY_ITSELF): Promise<Occurrence | null> {
    return this.db.tx(async () => {
      const r = await this.db.one(
        `INSERT INTO autonomy.occurrences (id, account_id, responsibility_id, employee_id, revision, subject, round, what, work_type, title, url, facts, source, entry, correlation_id, causal_depth, reference, repositories, state, due_at, found_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'DISCOVERED', $19, $19, $19)
         ON CONFLICT (account_id, responsibility_id, subject, round) WHERE state <> 'SUPERSEDED' DO NOTHING RETURNING *`,
        [randomUUID(), orbitId, of.responsibilityId, of.employeeId, of.revision, f.subject, f.round, f.what, f.workType, f.title, f.url, jsonParam(f.facts), f.source, f.entry, f.correlationId, f.causalDepth, f.reference, f.repositories, at],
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
                settled_at = $16, updated_at = $17, revision = $18, gathered = $19, failures = $20, title = $21, url = $22, facts = $23, reading_id = $24, put_off_at = $25, put_off_until = $26, version = version + $27
          WHERE account_id = $1 AND id = $2 AND version = $3 RETURNING *`,
        [orbitId, o.id, o.version, n.state, n.decision, n.reason?.code ?? null, n.reason?.words ?? null, n.failure, n.dueAt, n.takenBy, n.tries, n.authorizationId, n.approvalId, n.missionId, n.beganAt, n.settledAt, at, n.revision, n.gathered === null ? null : jsonParam(n.gathered), n.failures, n.title, n.url, jsonParam(n.facts), n.readingId, n.putOff?.at ?? null, n.putOff?.until ?? null, note.again === true ? -1 : 1],
      );
      if (r === null) throw stale("What was found has moved on meanwhile.", { id: o.id });
      const after = occurrenceOf(r);
      if (STEPS[to].recorded && note.again !== true) await this.decided(orbitId, after, o.state, note, at);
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

  // Whether a person had it go on where it could not go on by itself.
  async hadGoOn(orbitId: string, occurrenceId: string): Promise<boolean> {
    return (await this.db.one("SELECT 1 AS n FROM autonomy.decisions WHERE account_id = $1 AND occurrence_id = $2 AND by_kind = 'person' AND from_state = 'BLOCKED' AND reason_code = 'taken_up' LIMIT 1", [orbitId, occurrenceId])) !== null;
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

  // Whose turn it may be: the employees that have something ready to begin, one of each account before the second of any.
  async employeesReady(now: string, limit: number): Promise<{ orbitId: string; employeeId: string }[]> {
    const rows = await this.db.query(
      `SELECT account_id, employee_id FROM (
         SELECT d.*, row_number() OVER (PARTITION BY account_id ORDER BY since, employee_id) AS of_account FROM (
           SELECT o.account_id, o.employee_id, min(o.due_at) AS since FROM autonomy.occurrences o
            WHERE o.due_at <= $1 AND o.state = 'READY' AND ${notDeleting("o.account_id")} GROUP BY o.account_id, o.employee_id) d) q
       ORDER BY of_account, since, employee_id LIMIT $2`,
      [now, limit],
    );
    return rows.map((r) => ({ orbitId: s(r.account_id), employeeId: s(r.employee_id) }));
  }

  // What of an employee's may come first of what is open in these states (domain/precedence.ts orders it): of each of the two
  // things that bring something forward -- what it is and how it was weighed, and how long it waited -- the first `limit`.
  // `now`: only what is due by then, or waits for something all of its employee's wait for alike. (What a person had run is in no
  // line: it began when they said so.)
  async foremost(orbitId: string, employeeId: string, states: readonly AutonomyOccurrenceState[], now: string | null, limit: number): Promise<Occurrence[]> {
    const rows = await this.db.query(
      `WITH open AS MATERIALIZED (
         SELECT o.id, o.found_at, COALESCE(o.priority, r.priority) AS priority, CASE WHEN r.critical THEN 0 WHEN r.kind = 'maintenance' THEN 3 WHEN o.what = 'time' THEN 1 ELSE 2 END AS step
           FROM autonomy.occurrences o JOIN autonomy.responsibilities r ON r.account_id = o.account_id AND r.id = o.responsibility_id
          WHERE o.account_id = $1 AND o.employee_id = $2 AND o.settled_at IS NULL AND o.state = ANY($3) AND o.what <> '${BY_HAND}' AND ($4::timestamptz IS NULL OR o.due_at <= $4 OR o.reason_code = ANY($5)))
       SELECT o.* FROM autonomy.occurrences o
        WHERE o.account_id = $1 AND o.id IN ((SELECT id FROM open ORDER BY step, priority DESC, found_at, id LIMIT $6) UNION (SELECT id FROM open ORDER BY found_at, id LIMIT $6))`,
      [orbitId, employeeId, states, now, [...OF_ITS_EMPLOYEE], limit],
    );
    return rows.map(occurrenceOf);
  }

  // How much of what an employee found is not settled.
  async openOf(orbitId: string, employeeId: string): Promise<number> {
    return Number((await this.db.one("SELECT count(*) AS n FROM autonomy.occurrences WHERE account_id = $1 AND employee_id = $2 AND settled_at IS NULL AND what <> $3", [orbitId, employeeId, BY_HAND]))?.n ?? 0);
  }

  // Its place among the others, as a person said it -- written down beside it, with nothing else of it changed (`updated_at` is
  // when it was last looked at, which this is not).
  async prioritize(orbitId: string, o: Occurrence, priority: number | null, at: string, note: StepNote): Promise<Occurrence> {
    return this.db.tx(async () => {
      const r = await this.db.one("UPDATE autonomy.occurrences SET priority = $4, version = version + 1 WHERE account_id = $1 AND id = $2 AND version = $3 RETURNING *", [orbitId, o.id, o.version, priority]);
      if (r === null) throw stale("What was found has moved on meanwhile.", { id: o.id });
      const after = occurrenceOf(r);
      await this.decided(orbitId, { ...after, reason: reasonOf("prioritized", priority === null ? "You gave it its responsibility's own priority again." : `You gave it priority ${priority}.`) }, o.state, note, at);
      return after;
    });
  }

  // Whether somebody is at this employee's turn already, and is not too late to come back from it.
  async inTurn(orbitId: string, employeeId: string, now: string): Promise<boolean> {
    return (await this.db.one("SELECT 1 AS n FROM autonomy.occurrences WHERE account_id = $1 AND employee_id = $2 AND settled_at IS NULL AND state = 'DISPATCHING' AND due_at > $3 LIMIT 1", [orbitId, employeeId, now])) !== null;
  }

  // What an employee has ready waits, or what one responsibility of theirs has, and why: nothing was decided about it, so
  // nothing is written down beside it. `unread`: only what its AI has not answered about.
  async wait(orbitId: string, of: { employeeId: string; responsibilityId?: string; unread?: boolean }, now: string, until: string, why: Reason): Promise<number> {
    return this.db.run(
      `UPDATE autonomy.occurrences o SET due_at = $5, reason_code = $6, reason = $7
        WHERE o.account_id = $1 AND o.employee_id = $2 AND ($3::uuid IS NULL OR o.responsibility_id = $3) AND o.settled_at IS NULL AND o.state = 'READY' AND o.due_at <= $4
          AND (NOT $8::boolean OR NOT EXISTS (SELECT 1 FROM autonomy.readings x WHERE x.account_id = o.account_id AND x.id = o.reading_id AND x.state = 'read'))`,
      [orbitId, of.employeeId, of.responsibilityId ?? null, now, until, why.code, why.words, of.unread === true],
    );
  }

  // What is ready but for what its employee's AI says of it (`hold`: to the end of the transaction).
  async waitingFor(orbitId: string, readingId: string, hold = false): Promise<Occurrence[]> {
    return (await this.db.query(`SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND reading_id = $2 AND settled_at IS NULL AND state = 'READY' ORDER BY id${hold ? " FOR UPDATE" : ""}`, [orbitId, readingId])).map(occurrenceOf);
  }

  // What else of a responsibility's is open, the newest first.
  async beside(orbitId: string, { id, responsibilityId }: Pick<Occurrence, "id" | "responsibilityId">, limit: number): Promise<Occurrence[]> {
    return (await this.db.query("SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND settled_at IS NULL AND id <> $3 AND what NOT IN ('time', 'manual') ORDER BY found_at DESC, id LIMIT $4", [orbitId, responsibilityId, id, limit])).map(occurrenceOf);
  }

  // Something changed that what waits may have waited for: it is looked at again now. `of`: whose -- an employee's, a
  // department's, a responsibility's, or the whole account's -- and, of that, what could not go on for a failure of which kind or
  // for which reason, waits for which mission, or was found as which entry of its source; `afresh`: what failed before is no
  // reason to wait longer. (Rows are held in one order, whoever wakes what.)
  //
  // Whoever decides that something of an employee waits holds its profile from before it asks until that is written, and
  // whoever wakes it holds the same: so what changed is either seen by who decides, or finds it waiting. It is never
  // missed between the two.
  async wake(orbitId: string, of: { employeeId?: string; departmentId?: string; responsibilityId?: string; failures?: readonly FailureClass[]; reason?: ReasonCode; missionId?: string; found?: { source: string; entry: string } }, states: readonly AutonomyOccurrenceState[], at: string, afresh = false): Promise<number> {
    return this.db.tx(async () => {
      const held = await this.db.query(
        `SELECT employee_id FROM autonomy.profiles
          WHERE account_id = $1 AND ($2::uuid IS NULL OR employee_id = $2) AND ($3::uuid IS NULL OR employee_id = (SELECT employee_id FROM autonomy.responsibilities WHERE account_id = $1 AND id = $3))
            AND ($4::uuid IS NULL OR employee_id IN (SELECT id FROM workforce.employees WHERE account_id = $1 AND department_id = $4)) ORDER BY employee_id FOR UPDATE`,
        [orbitId, of.employeeId ?? null, of.responsibilityId ?? null, of.departmentId ?? null],
      );
      if (held.length === 0) return 0;
      return this.db.run(
        `UPDATE autonomy.occurrences SET due_at = $5, failures = CASE WHEN $6::boolean THEN 0 ELSE failures END
          WHERE account_id = $1 AND id IN (
            SELECT id FROM autonomy.occurrences
             WHERE account_id = $1 AND settled_at IS NULL AND state = ANY($3) AND (due_at IS NULL OR due_at > $5)
               AND employee_id = ANY($2::uuid[]) AND ($4::uuid IS NULL OR responsibility_id = $4) AND ($7::text[] IS NULL OR failure = ANY($7)) AND ($8::text IS NULL OR reason_code = $8)
               AND ($9::uuid IS NULL OR mission_id = $9) AND ($10::text IS NULL OR (source = $10 AND entry = $11)) ORDER BY id FOR NO KEY UPDATE)`,
        [orbitId, held.map((r) => s(r.employee_id)), states, of.responsibilityId ?? null, at, afresh, of.failures ?? null, of.reason ?? null, of.missionId ?? null, of.found?.source ?? null, of.found?.entry ?? null],
      );
    });
  }

  // Who has something open that was found as this.
  async whoseIs(orbitId: string, found: { source: string; entry: string }): Promise<string[]> {
    return (await this.db.query("SELECT DISTINCT employee_id FROM autonomy.occurrences WHERE account_id = $1 AND settled_at IS NULL AND source = $2 AND entry = $3 ORDER BY employee_id", [orbitId, found.source, found.entry])).map((r) => s(r.employee_id));
  }

  // Something happened in the office (an event of its journal): where it is about work an employee began by itself, what it
  // has ready may have room now, and so may what waits for what all of a department or of the company began together; what
  // waited until anybody's work on it was over may be looked at; and so may what waited for other work of its employee's --
  // whose assignment or attempt it is about, who leads that, or who had it before.
  async wakeAfter(orbitId: string, eventId: string, at: string): Promise<void> {
    const rows = await this.db.query(
      `SELECT DISTINCT o.employee_id, o.began_at IS NOT NULL AS own, e.mission_id FROM workforce.events e
         JOIN autonomy.occurrences o ON o.account_id = e.account_id AND o.mission_id = e.mission_id AND (o.began_at IS NOT NULL OR o.state = 'DEFERRED')
        WHERE e.account_id = $1 AND e.id = $2 ORDER BY o.employee_id`,
      [orbitId, eventId],
    );
    for (const r of rows) {
      const employeeId = s(r.employee_id);
      await (r.own === true ? this.wake(orbitId, { employeeId }, ["READY"], at) : this.wake(orbitId, { employeeId, missionId: s(r.mission_id) }, ["DEFERRED"], at));
    }
    if (rows.some((r) => r.own === true)) await this.wakeTogether(orbitId, at);
    const whose = await this.db.query(
      `SELECT DISTINCT w.employee_id FROM workforce.events e CROSS JOIN LATERAL (
         SELECT a.employee_id FROM workforce.assignments a WHERE a.account_id = e.account_id AND a.id = e.aggregate_id
         UNION ALL SELECT l.employee_id FROM workforce.assignments a JOIN workforce.assignments l ON l.account_id = a.account_id AND l.id = a.parent_id WHERE a.account_id = e.account_id AND a.id = e.aggregate_id
         UNION ALL SELECT r.employee_id FROM workforce.runs r WHERE r.account_id = e.account_id AND r.id = e.aggregate_id
         UNION ALL SELECT (e.payload->>'fromEmployeeId')::uuid WHERE e.type = 'AssignmentHandedOver') w
        WHERE e.account_id = $1 AND e.id = $2 AND EXISTS (SELECT 1 FROM autonomy.occurrences o WHERE o.account_id = e.account_id AND o.employee_id = w.employee_id AND o.settled_at IS NULL)
        ORDER BY w.employee_id`,
      [orbitId, eventId],
    );
    for (const r of whose) await this.wake(orbitId, { employeeId: s(r.employee_id), reason: "other_work_first" }, ["READY"], at);
  }

  // What waits for what others began: each of them at a time, in one order.
  private async wakeTogether(orbitId: string, at: string): Promise<void> {
    const waiting = await this.db.query(
      "SELECT DISTINCT employee_id, reason_code FROM autonomy.occurrences WHERE account_id = $1 AND settled_at IS NULL AND state = 'READY' AND reason_code IN ('limit_department', 'limit_company') AND due_at > $2 ORDER BY employee_id, reason_code",
      [orbitId, at],
    );
    for (const r of waiting) await this.wake(orbitId, { employeeId: s(r.employee_id), reason: s(r.reason_code) as ReasonCode }, ["READY"], at);
  }

  // What an employee only observed of what may still be so: it may begin work from now on, so that is found again (what
  // happened stays what it was).
  async observedNoMore(orbitId: string, employeeId: string, at: string, by: StepNote["by"]): Promise<void> {
    const why = reasonOf("changed", "Its employee may begin work now: what is still so is found again.");
    await this.nothingNoMore(orbitId, { sql: "employee_id = $7 AND reason_code = 'observed' AND what = 'condition'", params: [employeeId] }, why, at, by);
  }

  // What was none of its responsibility's business, or was not so any more, and is found again as something that is: what was
  // said of it then is no answer to how it stands now.
  async foundAgain(orbitId: string, responsibilityId: string, found: readonly Pick<Found, "subject" | "round">[], at: string, by: StepNote["by"]): Promise<void> {
    if (found.length === 0) return;
    const which = "responsibility_id = $7 AND reason_code IN ('not_matching', 'no_longer_so') AND (subject, round) IN (SELECT * FROM unnest($8::text[], $9::text[]))";
    await this.nothingNoMore(orbitId, { sql: which, params: [responsibilityId, found.map((f) => f.subject), found.map((f) => f.round)] }, reasonOf("found_again"), at, by);
  }

  // Nothing was done about these, and that is not the last word on them after all.
  private async nothingNoMore(orbitId: string, which: { sql: string; params: readonly Param[] }, why: Reason, at: string, by: StepNote["by"]): Promise<void> {
    await this.db.query(
      `WITH past AS (
         UPDATE autonomy.occurrences SET state = 'SUPERSEDED', decision = NULL, reason_code = $3, reason = $4, updated_at = $2, version = version + 1
          WHERE account_id = $1 AND state = 'NO_ACTION' AND ${which.sql} RETURNING *)
       INSERT INTO autonomy.decisions (account_id, occurrence_id, responsibility_id, employee_id, revision, from_state, to_state, decision, reason_code, reason, evidence, by_kind, by_id, at)
       SELECT account_id, id, responsibility_id, employee_id, revision, 'NO_ACTION', state, NULL, reason_code, reason, '{}', $5, $6, $2 FROM past`,
      [orbitId, at, why.code, why.words, by.kind, by.id, ...which.params],
    );
  }

  // Takes one that is due into `hand`, until `until` (null: somebody else has it, or it is due no more). One whose holder
  // did not come back by its time is due again, and is taken like any other; and so is one that waits for what all of its
  // employee's wait for alike, which whoever takes it asked again just now.
  async take(orbitId: string, id: string, to: "EVALUATING" | "DISPATCHING", hand: string, now: string, until: string): Promise<Occurrence | null> {
    return this.db.tx(async () => {
      const r = await this.db.one("SELECT * FROM autonomy.occurrences WHERE account_id = $1 AND id = $2 AND (due_at <= $3 OR (state = 'READY' AND reason_code = ANY($5))) AND state = ANY($4) FOR UPDATE SKIP LOCKED", [orbitId, id, now, STEPS[to].from, [...OF_ITS_EMPLOYEE]]);
      return r === null ? null : this.step(orbitId, occurrenceOf(r), to, "sweep", { hand, dueAt: until }, now);
    });
  }
}
