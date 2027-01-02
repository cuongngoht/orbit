// RUNS (Execution context): one attempt of an assignment, from its durable INTENT (requested -- written in the claim's
// transaction) to its end. A worker drives a run only while it holds its LEASE (owner + deadline, renewed by heartbeat);
// every write a worker makes names the run's FENCE (the assignment's at the attempt) and the run's state it expects, so
// a worker that lost its lease -- or a run replaced by a newer attempt -- changes nothing.
import { Inject, Injectable } from "@nestjs/common";
import type { ExecutionProfile, RanCommand, ResourceEvidence, RunPurpose, RunState, SandboxAttestation, SchedulingClass, UsageView } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { AttemptHandle } from "../application/sandbox.port.js";
import type { Tells } from "../domain/command-line.js";

export interface RunRecord {
  id: string;
  orbitId: string;
  assignmentId: string;
  employeeId: string;
  attemptNo: number;
  state: RunState;
  dispatchKey: string;
  fence: number;
  leaseOwner: string | null;
  leaseUntil: string | null;
  requested: Partial<ExecutionProfile> & { brief?: unknown };
  resolved: ExecutionProfile | null;
  observed: Record<string, unknown> | null;
  resourceRevision: number | null;
  resources: ResourceEvidence | null;
  usage: { modelPlane: UsageView | null; toolPlane: UsageView | null } | null;
  modelUsage: { costUsd: number | null; turns: number | null; durationMs: number | null } | null;
  sandbox: SandboxAttestation | null;
  handle: AttemptHandle | null;
  waitingReason: string | null;
  // Its code (concurrency, reserved_for_reviews ...): what admission said it waits on.
  waitingCode: string | null;
  waitingSince: string | null;
  priority: number;
  stopRequested: string | null;
  // Why this attempt was started (claimed, an answer, its team to review ...).
  wakeReason: string | null;
  // The same, typed, and the class admission orders it by (contracts/scheduling.ts).
  purpose: RunPurpose;
  schedulingClass: SchedulingClass;
  startedAt: string | null;
  endedAt: string | null;
  detail: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

const s = (v: unknown): string => String(v);
const sn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export const runOf = (r: Row): RunRecord => ({
  id: s(r.id),
  orbitId: s(r.account_id),
  assignmentId: s(r.assignment_id),
  employeeId: s(r.employee_id),
  attemptNo: Number(r.attempt_no),
  state: s(r.state) as RunState,
  dispatchKey: s(r.dispatch_key),
  fence: Number(r.fence),
  leaseOwner: sn(r.lease_owner),
  leaseUntil: sn(r.lease_until),
  requested: (r.requested ?? {}) as RunRecord["requested"],
  resolved: (r.resolved as ExecutionProfile | null) ?? null,
  observed: (r.observed as Record<string, unknown> | null) ?? null,
  resourceRevision: r.resource_revision === null ? null : Number(r.resource_revision),
  resources: (r.resources as ResourceEvidence | null) ?? null,
  usage: (r.usage as RunRecord["usage"]) ?? null,
  modelUsage: (r.model_usage as RunRecord["modelUsage"]) ?? null,
  sandbox: (r.sandbox as SandboxAttestation | null) ?? null,
  handle: (r.sandbox_handle as AttemptHandle | null) ?? null,
  waitingReason: sn(r.waiting_reason),
  waitingCode: sn(r.waiting_code),
  waitingSince: sn(r.waiting_since),
  priority: Number(r.priority),
  stopRequested: sn(r.stop_requested),
  wakeReason: sn(r.wake_reason),
  purpose: s(r.purpose) as RunPurpose,
  schedulingClass: s(r.scheduling_class) as SchedulingClass,
  startedAt: sn(r.started_at),
  endedAt: sn(r.ended_at),
  detail: sn(r.detail),
  createdAt: s(r.created_at),
  updatedAt: s(r.updated_at),
  version: Number(r.version),
});

// An assignment has at most one attempt in each (0.8.2): a new one may be asked for while the previous one is still
// stopping, and waits for it.
export const STARTED_RUN_STATES: readonly RunState[] = ["starting", "running", "unknown"];
export const PENDING_RUN_STATES: readonly RunState[] = ["requested", "waiting_for_resources", "unschedulable"];
export const ACTIVE_OR_PENDING_RUN_STATES: readonly RunState[] = [...PENDING_RUN_STATES, ...STARTED_RUN_STATES];
export const TERMINAL_RUN_STATES: readonly RunState[] = ["succeeded", "failed", "interrupted", "cancelled"];

@Injectable()
export class RunRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // (0.9.0) A command an attempt ran in its sandbox, as Orbit Web saw it: a hand-in says what was found, this says what was run.
  // (The answer: its number among those of this attempt, 1 for the first. Two at once are numbered one after the other.)
  async ran(orbitId: string, runId: string, c: RanCommand & { tells: Tells }): Promise<number> {
    return this.db.tx(async () => {
      await this.db.query("SELECT 1 AS x FROM workforce.runs WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [orbitId, runId]);
      await this.db.query(
        "INSERT INTO workforce.run_commands (account_id, run_id, command, exit_code, timed_out, seconds, ran_at, tells) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [orbitId, runId, c.command.slice(0, 2000), c.exitCode, c.timedOut, c.seconds, c.at, c.tells],
      );
      return Number((await this.db.one("SELECT count(*) AS n FROM workforce.run_commands WHERE account_id = $1 AND run_id = $2", [orbitId, runId]))?.n ?? 0);
    });
  }

  async get(orbitId: string, id: string, lock = false): Promise<RunRecord | null> {
    const row = await this.db.one(`SELECT * FROM workforce.runs WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id]);
    return row === null ? null : runOf(row);
  }

  // Found by id alone: only for the run token's own binding (the token names the run), and for the worker's own leases.
  async byId(id: string): Promise<RunRecord | null> {
    const row = await this.db.one("SELECT * FROM workforce.runs WHERE id = $1", [id]);
    return row === null ? null : runOf(row);
  }

  // The attempt of an assignment that started and has not ended -- at most one (one_started_run): a new one is admitted
  // only once it ended.
  async started(orbitId: string, assignmentId: string, lock = false): Promise<RunRecord | null> {
    const row = await this.db.one(`SELECT * FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND state = ANY($3)${lock ? " FOR UPDATE" : ""}`, [orbitId, assignmentId, [...STARTED_RUN_STATES]]);
    return row === null ? null : runOf(row);
  }

  // The attempt of an assignment asked for and not started yet -- at most one (one_pending_run).
  async pendingOf(orbitId: string, assignmentId: string, lock = false): Promise<RunRecord | null> {
    const row = await this.db.one(`SELECT * FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND state = ANY($3)${lock ? " FOR UPDATE" : ""}`, [orbitId, assignmentId, [...PENDING_RUN_STATES]]);
    return row === null ? null : runOf(row);
  }

  // The attempt of an employee that is live now (at most one: admission starts none beside it).
  async liveOfEmployee(orbitId: string, employeeId: string): Promise<RunRecord | null> {
    const row = await this.db.one("SELECT * FROM workforce.runs WHERE account_id = $1 AND employee_id = $2 AND state IN ('starting', 'running', 'unknown') ORDER BY created_at DESC LIMIT 1", [orbitId, employeeId]);
    return row === null ? null : runOf(row);
  }

  async latest(orbitId: string, assignmentId: string): Promise<RunRecord | null> {
    const row = await this.db.one("SELECT * FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY attempt_no DESC LIMIT 1", [orbitId, assignmentId]);
    return row === null ? null : runOf(row);
  }

  async ofAssignments(orbitId: string, ids: readonly string[]): Promise<RunRecord[]> {
    if (ids.length === 0) return [];
    return (await this.db.query("SELECT * FROM workforce.runs WHERE account_id = $1 AND assignment_id = ANY($2) ORDER BY assignment_id, attempt_no", [orbitId, [...ids]])).map(runOf);
  }

  // Whether everything of a mission comes before all that does not run yet (0.9.1).
  async isCritical(orbitId: string, missionId: string): Promise<boolean> {
    return (await this.db.one("SELECT critical FROM workforce.missions WHERE account_id = $1 AND id = $2", [orbitId, missionId]))?.critical === true;
  }

  async attempts(orbitId: string, assignmentId: string): Promise<number> {
    return Number((await this.db.one("SELECT COALESCE(MAX(attempt_no), 0) AS n FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2", [orbitId, assignmentId]))?.n ?? 0);
  }

  async insert(r: { id: string; orbitId: string; assignmentId: string; employeeId: string; attemptNo: number; fence: number; requested: RunRecord["requested"]; priority: number; at: string; wake?: string | null; purpose: RunPurpose; schedulingClass: SchedulingClass }): Promise<void> {
    await this.db.query(
      `INSERT INTO workforce.runs (id, account_id, assignment_id, employee_id, attempt_no, state, dispatch_key, fence, requested, priority, waiting_since, created_at, updated_at, wake_reason, purpose, scheduling_class)
       VALUES ($1, $2, $3, $4, $5, 'requested', $6, $7, $8::jsonb, $9, $10, $10, $10, $11, $12, $13)`,
      [r.id, r.orbitId, r.assignmentId, r.employeeId, r.attemptNo, `${r.assignmentId}:${r.attemptNo}`, r.fence, jsonParam(r.requested), r.priority, r.at, r.wake?.slice(0, 200) ?? null, r.purpose, r.schedulingClass],
    );
  }

  // Moves a run from one of `from` to `to`, with the given fields -- under its fence, and (a worker's write) only while
  // `owner` holds its lease. False: it was not in `from` (or another fence, or another holder), and nothing changed.
  async transition(orbitId: string, id: string, from: readonly RunState[], to: RunState, fields: Partial<Record<RunColumn, unknown>> = {}, fence: number | null = null, owner: string | null = null): Promise<boolean> {
    const sets = ["state = $4", "updated_at = $5", "version = version + 1"];
    const params: unknown[] = [orbitId, id, [...from], to, new Date().toISOString()];
    for (const [k, v] of Object.entries(fields)) {
      const col = COLUMNS[k as RunColumn];
      params.push(JSONB.has(k as RunColumn) ? (v === null ? null : jsonParam(v)) : v);
      sets.push(`${col} = $${params.length}${JSONB.has(k as RunColumn) ? "::jsonb" : ""}`);
    }
    let where = "account_id = $1 AND id = $2 AND state = ANY($3)";
    if (fence !== null) {
      params.push(fence);
      where += ` AND fence = $${params.length}`;
    }
    if (owner !== null) {
      params.push(owner);
      where += ` AND lease_owner = $${params.length}`;
    }
    return (await this.db.run(`UPDATE workforce.runs SET ${sets.join(", ")} WHERE ${where}`, params as never)) > 0;
  }

  async set(orbitId: string, id: string, fields: Partial<Record<RunColumn, unknown>>): Promise<void> {
    const sets: string[] = ["updated_at = $3"];
    const params: unknown[] = [orbitId, id, new Date().toISOString()];
    for (const [k, v] of Object.entries(fields)) {
      params.push(JSONB.has(k as RunColumn) ? (v === null ? null : jsonParam(v)) : v);
      sets.push(`${COLUMNS[k as RunColumn]} = $${params.length}${JSONB.has(k as RunColumn) ? "::jsonb" : ""}`);
    }
    await this.db.run(`UPDATE workforce.runs SET ${sets.join(", ")} WHERE account_id = $1 AND id = $2`, params as never);
  }

  // The lease: taken only when free or expired; renewed only by its holder.
  async lease(orbitId: string, id: string, owner: string, ms: number): Promise<boolean> {
    const until = new Date(Date.now() + ms).toISOString();
    return (await this.db.run("UPDATE workforce.runs SET lease_owner = $3, lease_until = $4, heartbeat_at = now() WHERE account_id = $1 AND id = $2 AND (lease_owner IS NULL OR lease_owner = $3 OR lease_until < now())", [orbitId, id, owner, until])) > 0;
  }

  // Renewed only by the worker that holds it (a heartbeat). False: the lease was lost (expired and taken by another).
  async renew(orbitId: string, id: string, owner: string, ms: number): Promise<boolean> {
    const until = new Date(Date.now() + ms).toISOString();
    return (await this.db.run("UPDATE workforce.runs SET lease_until = $4, heartbeat_at = now() WHERE account_id = $1 AND id = $2 AND lease_owner = $3", [orbitId, id, owner, until])) > 0;
  }

  // Ended runs whose reservation is still held (their containers were not verified gone): the reconciler's to finish.
  async unreleased(limit = 20): Promise<RunRecord[]> {
    const rows = await this.db.query(
      `SELECT r.* FROM workforce.runs r JOIN workforce.compute_reservations c ON c.account_id = r.account_id AND c.run_id = r.id
       WHERE c.released_at IS NULL AND r.state IN ('succeeded', 'failed', 'interrupted', 'cancelled') AND (r.lease_until IS NULL OR r.lease_until < now())
       ORDER BY r.updated_at LIMIT $1`,
      [limit],
    );
    return rows.map(runOf);
  }

  async releaseLease(orbitId: string, id: string, owner: string): Promise<void> {
    await this.db.run("UPDATE workforce.runs SET lease_owner = NULL, lease_until = NULL WHERE account_id = $1 AND id = $2 AND lease_owner = $3", [orbitId, id, owner]);
  }

  // Runs whose worker is gone: started (or unknown) and their lease ran out.
  async orphaned(limit = 20): Promise<RunRecord[]> {
    return (await this.db.query("SELECT * FROM workforce.runs WHERE state IN ('starting', 'running', 'unknown') AND (lease_until IS NULL OR lease_until < now()) ORDER BY updated_at LIMIT $1", [limit])).map(runOf);
  }

  // Assignments still in an acting state (ASSIGNED, RUNNING, REVIEWING, ANSWERING, RECOVERING) whose current-fence run
  // already ended with its lease released and compute reservation cleared, yet Work never received or committed the end
  // (e.g. crash between run transition and Work outcome, or REVIEWING/ANSWERING missed by an earlier release): replay
  // the terminal outcome into Work so it either auto-retries cleanly or moves to BLOCKED with a Needs-me item.
  async unsettledEndedRuns(limit = 20): Promise<RunRecord[]> {
    const rows = await this.db.query(
      `SELECT r.*
       FROM workforce.assignments a
       JOIN workforce.runs r ON r.account_id = a.account_id AND r.assignment_id = a.id AND r.fence = a.fence
       WHERE a.state IN ('ASSIGNED', 'RUNNING', 'REVIEWING', 'ANSWERING', 'RECOVERING')
         AND r.state = ANY($1::text[])
         AND (r.lease_until IS NULL OR r.lease_until < now())
         AND NOT EXISTS (
           SELECT 1 FROM workforce.compute_reservations c
           WHERE c.account_id = r.account_id AND c.run_id = r.id AND c.released_at IS NULL
         )
         AND NOT EXISTS (
           SELECT 1 FROM workforce.runs r2
           WHERE r2.account_id = a.account_id AND r2.assignment_id = a.id
             AND r2.state = ANY($2::text[])
         )
         AND ${notDeleting("a.account_id")}
       ORDER BY a.updated_at LIMIT $3`,
      [[...TERMINAL_RUN_STATES], [...ACTIVE_OR_PENDING_RUN_STATES], limit],
    );
    return rows.map(runOf);
  }

  // Acting assignments with NO run at all for their current fence and no active/pending run (e.g. lost run intent):
  // Work re-verifies under lock and either requests the missing attempt or moves cleanly to BLOCKED.
  async missingRunOrphans(graceSeconds = 15, limit = 20): Promise<{ orbitId: string; assignmentId: string; fence: number }[]> {
    const rows = await this.db.query(
      `SELECT a.account_id, a.id, a.fence
       FROM workforce.assignments a
       WHERE a.state IN ('ASSIGNED', 'RUNNING', 'REVIEWING', 'ANSWERING')
         AND a.updated_at < now() - make_interval(secs => $1)
         AND NOT EXISTS (
           SELECT 1 FROM workforce.runs r
           WHERE r.account_id = a.account_id AND r.assignment_id = a.id
             AND (r.fence = a.fence OR r.state = ANY($2::text[]))
         )
         AND ${notDeleting("a.account_id")}
       ORDER BY a.updated_at LIMIT $3`,
      [graceSeconds, [...ACTIVE_OR_PENDING_RUN_STATES], limit],
    );
    return rows.map((r) => ({ orbitId: String(r.account_id), assignmentId: String(r.id), fence: Number(r.fence) }));
  }

  // CANCELLING assignments whose runs have all ended (no live or pending run remains): Work settles them to CANCELLED
  // so their employee reservation is freed and queued work behind them can start.
  async orphanedCancelling(limit = 20): Promise<{ orbitId: string; assignmentId: string; fence: number }[]> {
    const rows = await this.db.query(
      `SELECT a.account_id, a.id, a.fence
       FROM workforce.assignments a
       WHERE a.state = 'CANCELLING'
         AND NOT EXISTS (
           SELECT 1 FROM workforce.runs r
           WHERE r.account_id = a.account_id AND r.assignment_id = a.id
             AND r.state = ANY($1::text[])
         )
         AND ${notDeleting("a.account_id")}
       ORDER BY a.updated_at LIMIT $2`,
      [[...ACTIVE_OR_PENDING_RUN_STATES], limit],
    );
    return rows.map((r) => ({ orbitId: String(r.account_id), assignmentId: String(r.id), fence: Number(r.fence) }));
  }

  async pending(limit = 200): Promise<RunRecord[]> {
    return (await this.db.query("SELECT * FROM workforce.runs WHERE state = ANY($1) ORDER BY waiting_since, id LIMIT $2", [[...PENDING_RUN_STATES], limit])).map(runOf);
  }

  // Asks every live attempt (starting or running) of an account that runs on one AI connection to stop -- the ones already
  // asked to stop keep what they were asked for. The ids asked.
  async requestStopOnConnection(orbitId: string, connectionId: string, reason: string): Promise<string[]> {
    const rows = await this.db.query(
      `UPDATE workforce.runs SET stop_requested = $3, updated_at = $4
       WHERE account_id = $1 AND state IN ('starting', 'running') AND stop_requested IS NULL AND resolved->>'connectionId' = $2
       RETURNING id`,
      [orbitId, connectionId, reason, new Date().toISOString()],
    );
    return rows.map((r) => String(r.id));
  }

  // Where an attempt that has not started stands among what waits; since when it waits stays what it was.
  async prioritize(orbitId: string, id: string, priority: number): Promise<void> {
    await this.db.run("UPDATE workforce.runs SET priority = $3, version = version + 1 WHERE account_id = $1 AND id = $2 AND state = ANY($4)", [orbitId, id, priority, [...PENDING_RUN_STATES]]);
  }

  // One live attempt asked to stop (the first reason stays): whether it was.
  async requestStopOf(orbitId: string, runId: string, reason: string): Promise<boolean> {
    const r = await this.db.one("UPDATE workforce.runs SET stop_requested = $3, updated_at = $4 WHERE account_id = $1 AND id = $2 AND state IN ('starting', 'running') AND stop_requested IS NULL RETURNING id", [orbitId, runId, reason, new Date().toISOString()]);
    return r !== null;
  }

  // (0.9.1) Every attempt of the account's ends: what never started is cancelled here, and a live one is asked to stop (the
  // first reason stays). Whether any was.
  async endAll(orbitId: string, reason: string): Promise<boolean> {
    const at = new Date().toISOString();
    const waiting = await this.db.run("UPDATE workforce.runs SET state = 'cancelled', detail = $3, waiting_reason = NULL, waiting_code = NULL, ended_at = $4, updated_at = $4, version = version + 1 WHERE account_id = $1 AND state = ANY($2)", [orbitId, [...PENDING_RUN_STATES], reason, at]);
    const live = await this.db.run("UPDATE workforce.runs SET stop_requested = $2, updated_at = $3 WHERE account_id = $1 AND state IN ('starting', 'running') AND stop_requested IS NULL", [orbitId, reason, at]);
    return waiting + live > 0;
  }

  // The live attempts of an account (of one employee, when named) nobody asked to stop yet.
  // The live attempts of the account -- of one employee, when named, and of the temporary assistants it engaged (whose
  // access its own bounds).
  async liveOf(orbitId: string, employeeId: string | null): Promise<RunRecord[]> {
    return (
      await this.db.query(
        `SELECT * FROM workforce.runs
          WHERE account_id = $1 AND state IN ('starting', 'running') AND stop_requested IS NULL
            AND ($2::uuid IS NULL OR employee_id = $2 OR employee_id IN (SELECT e.id FROM workforce.employees e WHERE e.account_id = $1 AND e.engaged_by = $2))
          ORDER BY created_at`,
        [orbitId, employeeId],
      )
    ).map(runOf);
  }

  // The accounts with live attempts (the access watch's heartbeat).
  async accountsLive(): Promise<string[]> {
    return (await this.db.query("SELECT DISTINCT account_id FROM workforce.runs WHERE state IN ('starting', 'running') AND stop_requested IS NULL")).map((r) => String(r.account_id));
  }

  async withStopRequested(): Promise<RunRecord[]> {
    return (await this.db.query("SELECT * FROM workforce.runs WHERE stop_requested IS NOT NULL AND state IN ('starting', 'running')")).map(runOf);
  }
}

const COLUMNS = {
  leaseOwner: "lease_owner",
  leaseUntil: "lease_until",
  resolved: "resolved",
  observed: "observed",
  resourceRevision: "resource_revision",
  resources: "resources",
  usage: "usage",
  modelUsage: "model_usage",
  sandbox: "sandbox",
  handle: "sandbox_handle",
  waitingReason: "waiting_reason",
  waitingSince: "waiting_since",
  stopRequested: "stop_requested",
  startedAt: "started_at",
  endedAt: "ended_at",
  detail: "detail",
} as const;

type RunColumn = keyof typeof COLUMNS;

const JSONB = new Set<RunColumn>(["resolved", "observed", "resources", "usage", "modelUsage", "sandbox", "handle"]);
