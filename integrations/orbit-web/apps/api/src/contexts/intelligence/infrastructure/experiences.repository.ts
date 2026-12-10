// THE EXPERIENCE AN EMPLOYEE'S WORK LEFT, kept (intelligence.experiences, its history, and the grant uses it rests on):
// what was taken never changes, only its state moves -- each move one line of its history, numbered by the record's
// version, so two moves of one record are made one after the other by its row lock.
import { Inject, Injectable } from "@nestjs/common";
import { noteBodyOf, type ExperienceCounts, type ExperienceEvidenceEntry, type ExperienceHistoryEntry, type ExperienceKind, type ExperienceState, type ExperienceSummary } from "@orbit-web/contracts";
import { Db, jsonParam, type Param, type Row } from "../../../infra/db/db.js";
import type { PageQuery } from "../../shared/application/paging.js";
import { searchVectorOf } from "../domain/recall.js";
import type { NoteToSettle, WorkFacts, MissionEnd } from "../domain/settlement.js";

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

function summaryOf(r: Row): ExperienceSummary {
  return {
    id: String(r.id),
    employeeId: String(r.employee_id),
    missionId: String(r.mission_id),
    assignmentId: String(r.assignment_id),
    runId: String(r.run_id),
    revision: Number(r.handoff_revision),
    name: String(r.name),
    kind: r.kind === null ? null : (String(r.kind) as ExperienceKind),
    title: r.title === null ? null : String(r.title),
    summary: r.summary === null ? null : String(r.summary),
    tags: (r.tags as string[] | null) ?? [],
    dependencies: (r.dependencies as string[] | null) ?? [],
    size: Number(r.size),
    digest: r.content_digest === null ? null : String(r.content_digest),
    state: String(r.state) as ExperienceState,
    reason: r.reason === null ? null : String(r.reason),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    version: Number(r.version),
  };
}

export interface ExperienceFilter {
  state?: ExperienceState | null;
  kind?: ExperienceKind | null;
  q?: string | null;
}

export interface ExperienceWithDeps {
  id: string;
  employeeId: string;
  name: string;
  state: ExperienceState;
  dependencies: string[];
}

export interface OpenExperienceOfLeft {
  id: string;
  employeeId: string;
  name: string;
  state: ExperienceState;
  employment: string | null;
  sandbox: string | null;
}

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

// A note a person accepted, as keeping it needs it -- with its employee's employment and its sandbox as they are now.
export interface NoteToKeep {
  id: string;
  employeeId: string;
  name: string;
  state: string;
  content: string | null;
  digest: string | null;
  dependencies: string[];
  version: number;
  // null: no such employee, or it has no sandbox.
  employment: string | null;
  sandboxId: string | null;
  sandbox: string | null;
}

// A note its employee keeps (active), as recalling it needs it.
export interface KeptNote {
  id: string;
  name: string;
  kind: string;
  title: string;
  summary: string;
  tags: string[];
  dependencies: string[];
  content: string;
  digest: string;
  keptAt: string;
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
      `INSERT INTO intelligence.experiences (id, account_id, employee_id, mission_id, assignment_id, run_id, handoff_revision, name, kind, title, summary, tags, evidence, dependencies, content, size, content_digest, state, reason, search, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $21::tsvector, $20, $20, 2)
       ON CONFLICT (account_id, assignment_id, handoff_revision, name) DO NOTHING
       RETURNING id`,
      [n.id, orbitId, n.employeeId, n.missionId, n.assignmentId, n.runId, n.revision, n.name, n.kind, n.title, n.summary, n.tags, jsonParam(n.evidence), n.dependencies, n.content, n.size, n.digest, n.state, n.reason, at, searchVectorOf(n)],
    );
    if (made === null) return false;
    await this.history(orbitId, n.id, 1, "candidate", `Taken with hand-in ${n.revision}.`, INTAKE_ACTOR, null, at);
    await this.history(orbitId, n.id, 2, n.state, n.reason, INTAKE_ACTOR, null, at);
    return true;
  }

  // An experience moved from one of `from` to `to`, with its line of history: the version it is at now -- null when it was
  // not in one of `from`.
  async move(orbitId: string, id: string, from: readonly string[], to: string, reason: string, actor: string, decisionId: string | null, at: Date): Promise<number | null> {
    const r = await this.db.one(
      `UPDATE intelligence.experiences SET state = $4, reason = $5, updated_at = $6, version = version + 1
        WHERE account_id = $1 AND id = $2 AND state = ANY($3::text[])
        RETURNING version`,
      [orbitId, id, [...from], to, reason, at],
    );
    if (r === null) return null;
    await this.history(orbitId, id, Number(r.version), to, reason, actor, decisionId, at);
    return Number(r.version);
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

  // ---- what keeping a note reads -------------------------------------------------------------------------------------

  // Who a note is of, and its name (neither ever changes): what its publishing is held by.
  async ownerOf(orbitId: string, id: string): Promise<{ employeeId: string; name: string } | null> {
    const r = await this.db.one("SELECT employee_id, name FROM intelligence.experiences WHERE account_id = $1 AND id = $2", [orbitId, id]);
    return r === null ? null : { employeeId: String(r.employee_id), name: String(r.name) };
  }

  // Notes of one employee and name are kept one at a time (a later one replaces the one before it): whoever keeps or
  // retires one holds this first, before it locks the note.
  async lockName(orbitId: string, employeeId: string, name: string): Promise<void> {
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`experience-name:${orbitId}:${employeeId}:${name}`]);
  }

  // A note, locked, with its employee's employment and its sandbox as they are now.
  async toKeep(orbitId: string, id: string): Promise<NoteToKeep | null> {
    const r = await this.db.one(
      `SELECT x.id, x.employee_id, x.name, x.state, x.content, x.content_digest, x.dependencies, x.version,
              e.employment, s.id AS sandbox_id, s.state AS sandbox_state
         FROM intelligence.experiences x
         LEFT JOIN workforce.employees e ON e.account_id = x.account_id AND e.id = x.employee_id
         LEFT JOIN workforce.sandboxes s ON s.account_id = x.account_id AND s.employee_id = x.employee_id
        WHERE x.account_id = $1 AND x.id = $2
          FOR UPDATE OF x`,
      [orbitId, id],
    );
    if (r === null) return null;
    return {
      id: String(r.id),
      employeeId: String(r.employee_id),
      name: String(r.name),
      state: String(r.state),
      content: r.content === null ? null : String(r.content),
      digest: r.content_digest === null ? null : String(r.content_digest),
      dependencies: (r.dependencies as string[] | null) ?? [],
      version: Number(r.version),
      employment: r.employment === null ? null : String(r.employment),
      sandboxId: r.sandbox_id === null ? null : String(r.sandbox_id),
      sandbox: r.sandbox_state === null ? null : String(r.sandbox_state),
    };
  }

  // A note of the same employee and name, accepted after this one (by when each was accepted, then taken, then by id),
  // that is kept: the one that replaced it.
  async newerKept(orbitId: string, n: Pick<NoteToKeep, "id" | "employeeId" | "name">): Promise<string | null> {
    const r = await this.db.one(
      `WITH acceptance AS (
         SELECT x.id, x.created_at, (SELECT max(hi.at) FROM intelligence.experience_history hi WHERE hi.account_id = x.account_id AND hi.experience_id = x.id AND hi.state = 'accepted') AS at
           FROM intelligence.experiences x
          WHERE x.account_id = $1 AND x.employee_id = $2 AND x.name = $3
       )
       SELECT y.id FROM intelligence.experiences y
         JOIN acceptance ya ON ya.id = y.id
         JOIN acceptance me ON me.id = $4
        WHERE y.account_id = $1 AND y.employee_id = $2 AND y.name = $3 AND y.id <> $4 AND y.state IN ('published', 'active')
          AND (ya.at, ya.created_at, ya.id) > (me.at, me.created_at, me.id)
        LIMIT 1`,
      [orbitId, n.employeeId, n.name, n.id],
    );
    return r === null ? null : String(r.id);
  }

  // The other kept notes of the same employee and name (each older than this one, which is about to replace them), locked.
  async keptBefore(orbitId: string, n: NoteToKeep): Promise<string[]> {
    const rows = await this.db.query("SELECT id FROM intelligence.experiences WHERE account_id = $1 AND employee_id = $2 AND name = $3 AND id <> $4 AND state IN ('published', 'active') ORDER BY created_at, id FOR UPDATE", [orbitId, n.employeeId, n.name, n.id]);
    return rows.map((r) => String(r.id));
  }

  // What a note rests on that its employee is not let use now: a connector's reads or a knowledge base whose grant to it
  // was revoked or ran out, a mailbox likewise, a share of its mission's data that was revoked. A connector stands only
  // while its employee holds a grant of its own: one used through its mission's repositories alone is not its to keep.
  async ungranted(orbitId: string, employeeId: string, scopes: readonly string[]): Promise<string[]> {
    if (scopes.length === 0) return [];
    const rows = await this.db.query(
      `SELECT d FROM unnest($3::text[]) AS d
        WHERE NOT CASE
          WHEN d ~ '^connector:(github|azure)$' THEN EXISTS (
            SELECT 1 FROM workforce.connection_grants g
             WHERE g.account_id = $1 AND g.grantee_kind = 'employee' AND g.grantee_id = $2 AND g.operation = substr(d, 11) || '.read'
               AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()))
          WHEN d ~ '^knowledge:[0-9a-f-]{36}$' THEN EXISTS (
            SELECT 1 FROM workforce.connection_grants g
             WHERE g.account_id = $1 AND g.grantee_kind = 'employee' AND g.grantee_id = $2 AND g.operation = 'mcp:' || substr(d, 11) || '.read'
               AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()))
          WHEN d ~ '^mailbox:[0-9a-f-]{36}$' THEN EXISTS (
            SELECT 1 FROM email.mailbox_grants m
             WHERE m.account_id = $1 AND m.employee_id = $2 AND m.connection_id = substr(d, 9)::uuid
               AND m.revoked_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > now()))
          WHEN d ~ '^share:[0-9a-f-]{36}$' THEN EXISTS (
            SELECT 1 FROM workforce.data_shares s WHERE s.account_id = $1 AND s.id = substr(d, 7)::uuid AND s.revoked_at IS NULL)
          ELSE false
        END
        ORDER BY d`,
      [orbitId, employeeId, [...scopes]],
    );
    return rows.map((r) => String(r.d));
  }

  // What removing a note's file needs: its state and version, and its employee's sandbox.
  async toRemove(orbitId: string, id: string): Promise<{ state: string; employeeId: string; sandboxId: string | null; sandbox: string | null } | null> {
    const r = await this.db.one(
      `SELECT x.state, x.employee_id, s.id AS sandbox_id, s.state AS sandbox_state
         FROM intelligence.experiences x
         LEFT JOIN workforce.sandboxes s ON s.account_id = x.account_id AND s.employee_id = x.employee_id
        WHERE x.account_id = $1 AND x.id = $2`,
      [orbitId, id],
    );
    return r === null ? null : { state: String(r.state), employeeId: String(r.employee_id), sandboxId: r.sandbox_id === null ? null : String(r.sandbox_id), sandbox: r.sandbox_state === null ? null : String(r.sandbox_state) };
  }

  // ---- what recalling reads -----------------------------------------------------------------------------------------

  // Whether an employee keeps any note (what offers it experience_search).
  async keepsAny(orbitId: string, employeeId: string): Promise<boolean> {
    const r = await this.db.one("SELECT EXISTS (SELECT 1 FROM intelligence.experiences WHERE account_id = $1 AND employee_id = $2 AND state = 'active') AS kept", [orbitId, employeeId]);
    return r?.kept === true;
  }

  // An employee's OWN kept notes that a search matches (`query`: a text search made only of quoted words, tsqueryOf),
  // best first: a title matched before a summary or tags, those before the text; then the most lately kept.
  async searchKept(orbitId: string, employeeId: string, query: string, limit: number): Promise<KeptNote[]> {
    const rows = await this.db.query(
      `SELECT x.id, x.name, x.kind, x.title, x.summary, x.tags, x.dependencies, x.content, x.content_digest, x.updated_at
         FROM intelligence.experiences x, CAST($3 AS tsquery) q
        WHERE x.account_id = $1 AND x.employee_id = $2 AND x.state = 'active' AND x.search @@ q
        ORDER BY ts_rank(x.search, q) DESC, x.updated_at DESC, x.id
        LIMIT $4`,
      [orbitId, employeeId, query, limit],
    );
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      kind: String(r.kind),
      title: String(r.title),
      summary: String(r.summary),
      tags: (r.tags as string[] | null) ?? [],
      dependencies: (r.dependencies as string[] | null) ?? [],
      content: String(r.content),
      digest: String(r.content_digest),
      keptAt: new Date(r.updated_at as string).toISOString(),
    }));
  }

  // An employee's desk (its sandbox), as it is now.
  async deskOf(orbitId: string, employeeId: string): Promise<{ sandboxId: string; state: string } | null> {
    const r = await this.db.one("SELECT id, state FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2", [orbitId, employeeId]);
    return r === null ? null : { sandboxId: String(r.id), state: String(r.state) };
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

  // ---- owner inspection and lifecycle sweep (P6-4) -------------------------------------------------------------------

  async employeeExists(orbitId: string, employeeId: string): Promise<boolean> {
    const r = await this.db.one("SELECT 1 AS ok FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, employeeId]);
    return r !== null;
  }

  // All note ids of an employee (used when waking deferred publish/unpublish jobs on SandboxReady).
  async idsOfEmployee(orbitId: string, employeeId: string): Promise<string[]> {
    const rows = await this.db.query("SELECT id FROM intelligence.experiences WHERE account_id = $1 AND employee_id = $2", [orbitId, employeeId]);
    return rows.map((r) => String(r.id));
  }

  // Paginated list of one employee's experiences, newest updated first, plus total counts by state.
  async page(orbitId: string, employeeId: string, filter: ExperienceFilter, paging: PageQuery): Promise<{ rows: ExperienceSummary[]; more: boolean; counts: ExperienceCounts }> {
    const where: string[] = ["account_id = $1", "employee_id = $2"];
    const params: Param[] = [orbitId, employeeId];
    if (filter.state) {
      params.push(filter.state);
      where.push(`state = $${params.length}`);
    }
    if (filter.kind) {
      params.push(filter.kind);
      where.push(`kind = $${params.length}`);
    }
    if (filter.q) {
      params.push(`%${filter.q.toLowerCase()}%`);
      where.push(`(lower(name) LIKE $${params.length} OR lower(COALESCE(title, '')) LIKE $${params.length} OR lower(COALESCE(summary, '')) LIKE $${params.length})`);
    }
    if (paging.cursor !== null) {
      params.push(paging.cursor.at, paging.cursor.id);
      where.push(`(updated_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(paging.limit + 1);
    const list = await this.db.query(
      `SELECT id, employee_id, mission_id, assignment_id, run_id, handoff_revision, name, kind, title, summary, tags, dependencies, size, content_digest, state, reason, created_at, updated_at, version
         FROM intelligence.experiences
        WHERE ${where.join(" AND ")}
        ORDER BY updated_at DESC, id DESC
        LIMIT $${params.length}`,
      params,
    );
    const more = list.length > paging.limit;
    const rows = list.slice(0, paging.limit).map(summaryOf);
    const counts = await this.countsOf(orbitId, employeeId);
    return { rows, more, counts };
  }

  async countsOf(orbitId: string, employeeId: string): Promise<ExperienceCounts> {
    const rows = await this.db.query("SELECT state, count(*)::int AS n FROM intelligence.experiences WHERE account_id = $1 AND employee_id = $2 GROUP BY state", [orbitId, employeeId]);
    const by = new Map(rows.map((r) => [String(r.state), Number(r.n)]));
    const n = (s: string): number => by.get(s) ?? 0;
    const active = n("active");
    const accepted = n("accepted");
    const quarantined = n("quarantined");
    const retired = n("retired");
    const invalid = n("invalid");
    const discarded = n("discarded");
    const waiting = n("candidate") + n("validated") + n("published");
    return { total: active + accepted + quarantined + retired + invalid + discarded + waiting, active, accepted, quarantined, retired, invalid, discarded, waiting };
  }

  // One note with its full text, resolved evidence and immutable history.
  async detail(orbitId: string, id: string): Promise<{ summary: ExperienceSummary; content: string | null; body: string | null; evidence: ExperienceEvidenceEntry[]; history: ExperienceHistoryEntry[] } | null> {
    const r = await this.db.one(
      `SELECT id, employee_id, mission_id, assignment_id, run_id, handoff_revision, name, kind, title, summary, tags, evidence, dependencies, content, size, content_digest, state, reason, created_at, updated_at, version
         FROM intelligence.experiences
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id],
    );
    if (r === null) return null;
    const histRows = await this.db.query(
      "SELECT seq, state, reason, actor, decision_id, at FROM intelligence.experience_history WHERE account_id = $1 AND experience_id = $2 ORDER BY seq ASC",
      [orbitId, id],
    );
    const content = r.content === null ? null : String(r.content);
    const rawEvidence = Array.isArray(r.evidence) ? (r.evidence as ExperienceEvidenceEntry[]) : [];
    const history: ExperienceHistoryEntry[] = histRows.map((h) => ({
      seq: Number(h.seq),
      state: String(h.state) as ExperienceState,
      reason: String(h.reason),
      actor: String(h.actor),
      decisionId: h.decision_id === null ? null : String(h.decision_id),
      at: iso(h.at),
    }));
    return { summary: summaryOf(r), content, body: content === null ? null : noteBodyOf(content), evidence: rawEvidence, history };
  }

  // Open notes (accepted, published, active) of an employee, for retirement when the employee leaves or its desk is deleted.
  async openOfEmployee(orbitId: string, employeeId: string): Promise<{ id: string; name: string; state: ExperienceState }[]> {
    const rows = await this.db.query(
      "SELECT id, name, state FROM intelligence.experiences WHERE account_id = $1 AND employee_id = $2 AND state IN ('accepted', 'published', 'active') ORDER BY created_at, id",
      [orbitId, employeeId],
    );
    return rows.map((r) => ({ id: String(r.id), name: String(r.name), state: String(r.state) as ExperienceState }));
  }

  // Open notes that rest on one or more grants (of one employee when named, else the whole account).
  async withDependencies(orbitId: string, employeeId: string | null): Promise<ExperienceWithDeps[]> {
    const rows =
      employeeId === null
        ? await this.db.query(
            "SELECT id, employee_id, name, state, dependencies FROM intelligence.experiences WHERE account_id = $1 AND state IN ('accepted', 'published', 'active') AND cardinality(dependencies) > 0 ORDER BY employee_id, created_at, id",
            [orbitId],
          )
        : await this.db.query(
            "SELECT id, employee_id, name, state, dependencies FROM intelligence.experiences WHERE account_id = $1 AND employee_id = $2 AND state IN ('accepted', 'published', 'active') AND cardinality(dependencies) > 0 ORDER BY created_at, id",
            [orbitId, employeeId],
          );
    return rows.map((r) => ({
      id: String(r.id),
      employeeId: String(r.employee_id),
      name: String(r.name),
      state: String(r.state) as ExperienceState,
      dependencies: (r.dependencies as string[] | null) ?? [],
    }));
  }

  // Open notes whose employee has left (archived/deleted) or whose desk was deleted/frozen.
  async ofDepartedOrDeleted(orbitId: string): Promise<OpenExperienceOfLeft[]> {
    const rows = await this.db.query(
      `SELECT x.id, x.employee_id, x.name, x.state, e.employment, s.state AS sandbox_state
         FROM intelligence.experiences x
         LEFT JOIN workforce.employees e ON e.account_id = x.account_id AND e.id = x.employee_id
         LEFT JOIN workforce.sandboxes s ON s.account_id = x.account_id AND s.employee_id = x.employee_id
        WHERE x.account_id = $1 AND x.state IN ('accepted', 'published', 'active')
          AND (e.employment IS NULL OR e.employment IN ('archived', 'deleted') OR s.state IS NULL OR s.state IN ('ARCHIVED', 'DELETING', 'DELETED'))
        ORDER BY x.created_at, x.id`,
      [orbitId],
    );
    return rows.map((r) => ({
      id: String(r.id),
      employeeId: String(r.employee_id),
      name: String(r.name),
      state: String(r.state) as ExperienceState,
      employment: r.employment === null ? null : String(r.employment),
      sandbox: r.sandbox_state === null ? null : String(r.sandbox_state),
    }));
  }

  // Employees with deferred experience publish/unpublish jobs whose desk is now READY.
  async readyDeskEmployeeIds(orbitId: string): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT DISTINCT x.employee_id
         FROM workforce.jobs j
         JOIN intelligence.experiences x ON x.account_id = j.account_id AND x.id = (j.payload->>'experienceId')::uuid
         JOIN workforce.sandboxes s ON s.account_id = x.account_id AND s.employee_id = x.employee_id
        WHERE j.account_id = $1 AND j.kind IN ('experience.publish', 'experience.unpublish')
          AND j.state = 'retry_wait' AND j.run_at > now()
          AND s.state = 'READY'`,
      [orbitId],
    );
    return rows.map((r) => String(r.employee_id));
  }

  // Accounts that currently hold any open note or deferred experience job (for deployment-wide sweep).
  async accountsToSweep(): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT DISTINCT account_id FROM intelligence.experiences WHERE state IN ('accepted', 'published', 'active')
       UNION
       SELECT DISTINCT account_id FROM workforce.jobs WHERE kind IN ('experience.publish', 'experience.unpublish') AND state = 'retry_wait' AND run_at > now()`,
    );
    return rows.map((r) => String(r.account_id));
  }
}
