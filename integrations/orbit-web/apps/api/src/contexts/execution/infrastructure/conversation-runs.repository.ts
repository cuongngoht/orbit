// CONVERSATION RUNS (Execution, ADR 0062): one bounded inference of an employee with no tool -- the CEO answering in CEO
// Chat, or (0.9.0, ADR 0067) preparing the plan of its owner's day; or (0.9.1, ADR 0069) any employee, asked what something
// is that one of its responsibilities found, or what its owner's words say it is to look after. Requested by the context it is for, admitted by the same pass as the attempts
// (admission.service.ts), driven by the process its lease names, and released once its process is gone. Every write is held
// to the state it moves from, so two processes never both drive one.
import { Inject, Injectable } from "@nestjs/common";
import type { ConversationPurpose } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

export type ConversationRunState = "requested" | "waiting" | "starting" | "running" | "succeeded" | "failed" | "interrupted" | "cancelled";

// (0.9.1) An employee is at one thing at a time, and a run without tools is one -- but for one in which its AI reads what its
// owner wrote it is to look after: that is no work of its own, so it waits for none and nothing waits for it. (`c`: the table,
// as a query calls it.)
export const keepsBusy = (c: string): string => `${c}.purpose <> 'draft'`;

export const LIVE_CONVERSATION_STATES: readonly ConversationRunState[] = ["starting", "running"];
export const PENDING_CONVERSATION_STATES: readonly ConversationRunState[] = ["requested", "waiting"];

// What a conversation run asks to run on: the employee's execution as resolved when it was asked, and the appointment
// it answers under (a different CEO since is not this run's).
export interface ConversationRunRequest {
  runtime: string;
  connectionId: string | null;
  model: string;
  effort: string | null;
  appointmentId: string | null;
  appointmentRevision: number | null;
}

// What its CLI said of what it took (null each: it did not).
export interface ModelUsage {
  costUsd: number | null;
  turns: number | null;
  durationMs: number | null;
}

export interface ConversationRunRecord {
  id: string;
  orbitId: string;
  employeeId: string;
  // What it is for: who runs it, and its place among everything that waits to start, follow from this.
  purpose: ConversationPurpose;
  state: ConversationRunState;
  requested: ConversationRunRequest;
  priority: number;
  // (0.9.1) What it is about was marked as critical: it comes before all that does not run yet.
  critical: boolean;
  cpuMillis: number | null;
  memoryMiB: number | null;
  reservedAt: string | null;
  releasedAt: string | null;
  leaseOwner: string | null;
  leaseUntil: string | null;
  stopRequested: string | null;
  waitingReason: string | null;
  waitingSince: string;
  startedAt: string | null;
  endedAt: string | null;
  detail: string | null;
  version: number;
}

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(String(v)).toISOString());

export function conversationRunOf(r: Row): ConversationRunRecord {
  return {
    id: String(r.id),
    orbitId: String(r.account_id),
    employeeId: String(r.employee_id),
    purpose: String(r.purpose) as ConversationPurpose,
    state: String(r.state) as ConversationRunState,
    requested: r.requested as ConversationRunRequest,
    priority: Number(r.priority),
    critical: r.critical === true,
    cpuMillis: r.cpu_millis === null ? null : Number(r.cpu_millis),
    memoryMiB: r.memory_mib === null ? null : Number(r.memory_mib),
    reservedAt: iso(r.reserved_at),
    releasedAt: iso(r.released_at),
    leaseOwner: r.lease_owner === null ? null : String(r.lease_owner),
    leaseUntil: iso(r.lease_until),
    stopRequested: r.stop_requested === null ? null : String(r.stop_requested),
    waitingReason: r.waiting_reason === null ? null : String(r.waiting_reason),
    waitingSince: iso(r.waiting_since) as string,
    startedAt: iso(r.started_at),
    endedAt: iso(r.ended_at),
    detail: r.detail === null ? null : String(r.detail),
    version: Number(r.version),
  };
}

@Injectable()
export class ConversationRunRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async request(o: { orbitId: string; employeeId: string; requested: ConversationRunRequest; purpose?: ConversationPurpose; priority?: number; critical?: boolean }): Promise<ConversationRunRecord> {
    const at = new Date().toISOString();
    const row = await this.db.one(
      `INSERT INTO workforce.conversation_runs (id, account_id, employee_id, state, requested, purpose, priority, waiting_since, created_at, updated_at, critical)
       VALUES ($1, $2, $3, 'requested', $4::jsonb, $5, $6, $7, $7, $7, $8) RETURNING *`,
      [randomUUID(), o.orbitId, o.employeeId, jsonParam(o.requested), o.purpose ?? "answer", o.priority ?? 5, at, o.critical === true],
    );
    return conversationRunOf(row as Row);
  }

  async get(orbitId: string, id: string, lock = false): Promise<ConversationRunRecord | null> {
    const row = await this.db.one(`SELECT * FROM workforce.conversation_runs WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id]);
    return row === null ? null : conversationRunOf(row);
  }

  // Whether any conversation run waits to be admitted (the worker asks before a pass).
  async anyPending(): Promise<boolean> {
    return (await this.db.one("SELECT 1 AS x FROM workforce.conversation_runs WHERE state IN ('requested', 'waiting') LIMIT 1")) !== null;
  }

  // Those asked to stop before they were admitted -- their connection was disconnected while they waited. The pass takes
  // them for no candidate, so nothing would ever end them.
  async stoppedWaiting(): Promise<ConversationRunRecord[]> {
    return (await this.db.query("SELECT * FROM workforce.conversation_runs WHERE state IN ('requested', 'waiting') AND stop_requested IS NOT NULL ORDER BY waiting_since, id LIMIT 100")).map(conversationRunOf);
  }

  // The live one an employee is at (starting or running), if any.
  async liveOfEmployee(orbitId: string, employeeId: string): Promise<ConversationRunRecord | null> {
    const row = await this.db.one(`SELECT * FROM workforce.conversation_runs c WHERE c.account_id = $1 AND c.employee_id = $2 AND c.state IN ('starting', 'running') AND ${keepsBusy("c")} LIMIT 1`, [orbitId, employeeId]);
    return row === null ? null : conversationRunOf(row);
  }

  // From `from` to `to`, with the fields given; false when it was no longer in `from` (someone else moved it first).
  async move(orbitId: string, id: string, from: readonly ConversationRunState[], to: ConversationRunState, set: { detail?: string | null; waitingReason?: string | null; startedAt?: string; endedAt?: string; modelUsage?: ModelUsage | null } = {}): Promise<boolean> {
    const sets = ["state = $4", "updated_at = now()", "version = version + 1"];
    const params: unknown[] = [orbitId, id, [...from], to];
    const add = (column: string, v: unknown) => {
      params.push(v);
      sets.push(`${column} = $${params.length}`);
    };
    if (set.detail !== undefined) add("detail", set.detail === null ? null : set.detail.slice(0, 2000));
    if (set.waitingReason !== undefined) add("waiting_reason", set.waitingReason);
    if (set.startedAt !== undefined) add("started_at", set.startedAt);
    if (set.endedAt !== undefined) add("ended_at", set.endedAt);
    if (set.modelUsage !== undefined) add("model_usage", set.modelUsage === null ? null : jsonParam(set.modelUsage));
    return (await this.db.run(`UPDATE workforce.conversation_runs SET ${sets.join(", ")} WHERE account_id = $1 AND id = $2 AND state = ANY($3)`, params as never)) > 0;
  }

  // The lease of the process that drives it, renewed while it does; false when another process holds it now.
  async renew(orbitId: string, id: string, owner: string, leaseMs: number): Promise<boolean> {
    return (await this.db.run("UPDATE workforce.conversation_runs SET lease_until = $4 WHERE account_id = $1 AND id = $2 AND lease_owner = $3 AND state IN ('starting', 'running')", [orbitId, id, owner, new Date(Date.now() + leaseMs).toISOString()])) > 0;
  }

  // A person (or a disconnected connection) asked it to stop: read by the process that drives it.
  async requestStop(orbitId: string, id: string, reason: string): Promise<boolean> {
    return (await this.db.run("UPDATE workforce.conversation_runs SET stop_requested = COALESCE(stop_requested, $3), updated_at = now() WHERE account_id = $1 AND id = $2 AND state IN ('requested', 'waiting', 'starting', 'running')", [orbitId, id, reason])) > 0;
  }

  // Every live or waiting conversation run on a connection, asked to stop (it was disconnected).
  async requestStopOnConnection(orbitId: string, connectionId: string, reason: string): Promise<ConversationRunRecord[]> {
    const rows = await this.db.query(
      "UPDATE workforce.conversation_runs SET stop_requested = COALESCE(stop_requested, $3), updated_at = now() WHERE account_id = $1 AND requested->>'connectionId' = $2 AND state IN ('requested', 'waiting', 'starting', 'running') RETURNING *",
      [orbitId, connectionId, reason],
    );
    return rows.map(conversationRunOf);
  }

  // (0.9.1) Every one of the account's that waits or runs, asked to stop. Whether any was.
  async endAll(orbitId: string, reason: string): Promise<boolean> {
    return (await this.db.run("UPDATE workforce.conversation_runs SET stop_requested = $2, updated_at = now() WHERE account_id = $1 AND stop_requested IS NULL AND state IN ('requested', 'waiting', 'starting', 'running')", [orbitId, reason])) > 0;
  }

  // Live runs whose lease ran out (the process that drove them is gone).
  async expired(): Promise<ConversationRunRecord[]> {
    return (await this.db.query("SELECT * FROM workforce.conversation_runs WHERE state IN ('starting', 'running') AND (lease_until IS NULL OR lease_until < now()) ORDER BY lease_until NULLS FIRST LIMIT 100")).map(conversationRunOf);
  }

  // Runs an earlier process of this host drove: recovered now, not after their lease runs out.
  async expireHost(hostPrefix: string, owner: string): Promise<void> {
    await this.db.run("UPDATE workforce.conversation_runs SET lease_until = now() WHERE state IN ('starting', 'running') AND lease_owner LIKE $1 AND lease_owner <> $2", [`${hostPrefix}:%`, owner]);
  }
}
