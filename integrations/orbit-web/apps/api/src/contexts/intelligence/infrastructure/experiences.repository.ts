// THE EXPERIENCE AN EMPLOYEE'S WORK LEFT, kept (intelligence.experiences, its history, and the grant uses it rests on):
// what was taken never changes, only its state moves -- each move one line of its history, numbered by the record's
// version, so two moves of one record are made one after the other by its row lock.
import { Inject, Injectable } from "@nestjs/common";
import { Db, jsonParam } from "../../../infra/db/db.js";
import type { NoteToSettle, WorkFacts, MissionEnd } from "../domain/settlement.js";

export interface TakenNote {
  id: string;
  employeeId: string;
  missionId: string;
  assignmentId: string;
  runId: string;
  revision: number;
  name: string;
  kind: string | null;
  title: string | null;
  summary: string | null;
  tags: string[];
  evidence: unknown[];
  dependencies: string[];
  content: string | null;
  size: number;
  digest: string | null;
  state: "validated" | "invalid";
  reason: string;
}

export interface HandIn {
  revision: number;
  missionId: string;
  assignmentId: string;
  employeeId: string;
}

// Who moves an experience: Orbit Web, saying what.
export const INTAKE_ACTOR = "system:intelligence";

@Injectable()
export class ExperienceRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The hand-in one run made (its latest), and the work it was for: null when the run handed nothing in.
  async handInOf(orbitId: string, runId: string): Promise<HandIn | null> {
    const r = await this.db.one(
      `SELECT h.revision, a.mission_id, r.assignment_id, r.employee_id
         FROM workforce.handoffs h
         JOIN workforce.runs r ON r.account_id = h.account_id AND r.id = h.run_id
         JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id
        WHERE h.account_id = $1 AND h.run_id = $2
        ORDER BY h.revision DESC LIMIT 1`,
      [orbitId, runId],
    );
    return r === null ? null : { revision: Number(r.revision), missionId: String(r.mission_id), assignmentId: String(r.assignment_id), employeeId: String(r.employee_id) };
  }

  // One mission's notes are taken and settled one writer at a time: a note taken as its mission ends is settled by
  // whichever of the two comes second.
  async lockMission(orbitId: string, missionId: string): Promise<void> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`experience:${orbitId}:${missionId}`]);
  }

  // A note as it was taken, with the two lines of its history (taken, then validated or refused); nothing when that
  // note was already taken with that hand-in.
  async take(orbitId: string, n: TakenNote, at: Date): Promise<boolean> {
    const made = await this.db.one(
      `INSERT INTO intelligence.experiences (id, account_id, employee_id, mission_id, assignment_id, run_id, handoff_revision, name, kind, title, summary, tags, evidence, dependencies, content, size, content_digest, state, reason, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $20, 2)
       ON CONFLICT (account_id, assignment_id, handoff_revision, name) DO NOTHING
       RETURNING id`,
      [n.id, orbitId, n.employeeId, n.missionId, n.assignmentId, n.runId, n.revision, n.name, n.kind, n.title, n.summary, n.tags, jsonParam(n.evidence), n.dependencies, n.content, n.size, n.digest, n.state, n.reason, at],
    );
    if (made === null) return false;
    await this.history(orbitId, n.id, 1, "candidate", `Taken with hand-in ${n.revision}.`, INTAKE_ACTOR, null, at);
    await this.history(orbitId, n.id, 2, n.state, n.reason, INTAKE_ACTOR, null, at);
    return true;
  }

  // An experience moved from one of `from` to `to`, with its line of history; false when it was not in one of `from`.
  async move(orbitId: string, id: string, from: readonly string[], to: string, reason: string, actor: string, decisionId: string | null, at: Date): Promise<boolean> {
    const r = await this.db.one(
      `UPDATE intelligence.experiences SET state = $4, reason = $5, updated_at = $6, version = version + 1
        WHERE account_id = $1 AND id = $2 AND state = ANY($3::text[])
        RETURNING version`,
      [orbitId, id, [...from], to, reason, at],
    );
    if (r === null) return false;
    await this.history(orbitId, id, Number(r.version), to, reason, actor, decisionId, at);
    return true;
  }

  private async history(orbitId: string, id: string, seq: number, state: string, reason: string, actor: string, decisionId: string | null, at: Date): Promise<void> {
    await this.db.query("INSERT INTO intelligence.experience_history (account_id, experience_id, seq, state, reason, actor, decision_id, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [orbitId, id, seq, state, reason, actor, decisionId, at]);
  }

  // ---- what a mission's end settles ------------------------------------------------------------------------------------

  async missionOf(orbitId: string, assignmentId: string): Promise<string | null> {
    const r = await this.db.one("SELECT mission_id FROM workforce.assignments WHERE account_id = $1 AND id = $2", [orbitId, assignmentId]);
    return r === null ? null : String(r.mission_id);
  }

  async missionEnd(orbitId: string, missionId: string): Promise<MissionEnd | null> {
    const r = await this.db.one("SELECT state FROM workforce.missions WHERE account_id = $1 AND id = $2", [orbitId, missionId]);
    return r === null ? null : (String(r.state) as MissionEnd);
  }

  // Each work of a mission: its state, and the revision of its hand-in that was accepted.
  async workOf(orbitId: string, missionId: string): Promise<Map<string, WorkFacts>> {
    const rows = await this.db.query(
      `SELECT a.id, a.state, h.revision AS accepted
         FROM workforce.assignments a
         LEFT JOIN workforce.handoffs h ON h.account_id = a.account_id AND h.assignment_id = a.id AND h.status = 'accepted'
        WHERE a.account_id = $1 AND a.mission_id = $2`,
      [orbitId, missionId],
    );
    return new Map(rows.map((r) => [String(r.id), { state: String(r.state), acceptedRevision: r.accepted === null ? null : Number(r.accepted) }]));
  }

  // A mission's notes still waiting for its end.
  async waitingIn(orbitId: string, missionId: string): Promise<NoteToSettle[]> {
    const rows = await this.db.query("SELECT id, assignment_id, handoff_revision, state FROM intelligence.experiences WHERE account_id = $1 AND mission_id = $2 AND state IN ('candidate', 'validated') ORDER BY created_at, id", [orbitId, missionId]);
    return rows.map((r) => ({ id: String(r.id), assignmentId: String(r.assignment_id), revision: Number(r.handoff_revision), state: String(r.state) }));
  }

  // ---- what a note's evidence names, found among what its employee was given for its work --------------------------

  // A file of /input one of the employee's attempts of this work was given (the latest that had it).
  async inputOf(orbitId: string, work: { assignmentId: string; employeeId: string }, name: string): Promise<{ runId: string; origin: string; ref: string | null } | null> {
    const r = await this.db.one(
      `SELECT ai.run_id, ai.origin, ai.ref
         FROM workforce.attempt_inputs ai
         JOIN workforce.runs r ON r.account_id = ai.account_id AND r.id = ai.run_id
        WHERE ai.account_id = $1 AND r.assignment_id = $2 AND r.employee_id = $3 AND ai.name = $4
        ORDER BY ai.staged_at DESC, ai.run_id LIMIT 1`,
      [orbitId, work.assignmentId, work.employeeId, name],
    );
    return r === null ? null : { runId: String(r.run_id), origin: String(r.origin), ref: r.ref === null ? null : String(r.ref) };
  }

  // A hand-in of this work one of the employee's attempts made.
  async handInBy(orbitId: string, work: { assignmentId: string; employeeId: string }, revision: number): Promise<{ handoffId: string; digest: string } | null> {
    const r = await this.db.one(
      `SELECT h.id, h.digest
         FROM workforce.handoffs h
         JOIN workforce.runs r ON r.account_id = h.account_id AND r.id = h.run_id
        WHERE h.account_id = $1 AND h.assignment_id = $2 AND h.revision = $3 AND r.employee_id = $4`,
      [orbitId, work.assignmentId, revision, work.employeeId],
    );
    return r === null ? null : { handoffId: String(r.id), digest: String(r.digest) };
  }

  // The revision this work's next hand-in will have (every hand-in of an assignment takes the next one).
  async nextRevision(orbitId: string, assignmentId: string): Promise<number> {
    const r = await this.db.one("SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM workforce.handoffs WHERE account_id = $1 AND assignment_id = $2", [orbitId, assignmentId]);
    return Number(r?.next ?? 1);
  }

  // Every grant the employee's attempts of this work used (at most `max` + 1, to tell more than `max`).
  async usedFor(orbitId: string, work: { assignmentId: string; employeeId: string }, max: number): Promise<string[]> {
    const rows = await this.db.query("SELECT DISTINCT scope FROM intelligence.grant_uses WHERE account_id = $1 AND assignment_id = $2 AND employee_id = $3 ORDER BY scope LIMIT $4", [orbitId, work.assignmentId, work.employeeId, max + 1]);
    return rows.map((r) => String(r.scope));
  }

  // What one attempt used under a grant (each scope once per attempt: the first use is kept).
  async used(orbitId: string, run: { id: string; employeeId: string; assignmentId: string }, scopes: readonly string[], at: Date): Promise<void> {
    if (scopes.length === 0) return;
    await this.db.query(
      `INSERT INTO intelligence.grant_uses (account_id, run_id, employee_id, assignment_id, scope, first_used_at)
       SELECT $1, $2, $3, $4, s, $6 FROM unnest($5::text[]) AS s
       ON CONFLICT (account_id, run_id, scope) DO NOTHING`,
      [orbitId, run.id, run.employeeId, run.assignmentId, [...new Set(scopes)], at],
    );
  }
}
