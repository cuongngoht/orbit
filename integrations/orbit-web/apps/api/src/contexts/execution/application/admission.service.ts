// RESOURCE ADMISSION, applied: ONE pass at a time across the whole deployment (it holds the capacity row FOR UPDATE, and
// every account's budget row it touches), so two workers can never both take the last capacity. A pass reads every
// pending attempt, works out its demand from what is CURRENT (an attempt is not pinned before it is admitted: a lowered
// budget or a revised profile moves it between waiting, unschedulable and admitted), decides (domain/admission.ts) and
// writes, in the same transaction: the compute reservations and the counters of the admitted attempts (their resource
// revision PINNED), the reason of every waiting one, and a Needs-me item for each that can never start as configured.
//
// RELEASE is idempotent (a reservation is released once: `released_at IS NULL`), and is done only once the attempt's
// containers are verified gone -- never because a lease ran out.
//
// CONVERSATION RUNS (ADR 0062: the CEO's answer in CEO Chat, with no tool; ADR 0067: its plan of the owner's day; ADR 0069:
// what an employee is asked about something found -- nobody waits for either of these, so they come last) are candidates of
// the same pass, under the same locks and the same decision, and count in the same budget (their demand: their runtime's
// model plane). ONE RUN OF AN EMPLOYEE AT A TIME, both ways: a conversation run waits while an attempt of its employee is
// live, an attempt waits while a conversation run of its employee is, and one pass admits at most one run of an employee.
// One that can never start fails with why -- never a Needs-me item: its caller says it where it was asked.
//
// THE DESK FIRST (0.8.2): an attempt of an employee whose accepted work has not reached its desk waits -- for the
// publication Orbit Web finishes, or for the owner to publish or let go a tree the desk could not take -- because once
// admitted it never waits again, and its work tree would be made from a desk without what was accepted.
//
// REVIEW FIRST (0.8.2): every waiting run carries its scheduling class (contracts/scheduling.ts), and the pass reads its
// candidates class first -- a review is never left out of a pass by 500 older runs of new work -- and orders each
// account's queue by it. Every review that could start and is not running holds back the capacity it needs from that
// account's new work (domain/admission.ts): its run waiting in this pass, or its lead about to be woken for a hand-in
// (reviewHolds). A transaction that makes a review ready takes the admission fence first (RunRequests.fence), so the pass
// sees it wholly or not at all.
//
// THE CHAINS FIRST (0.8.2): a pass records on the chains of the accounts it admits for (AuditService), and a person's
// command holds its account's chain from its start (its decision is recorded) before it locks that account's rows -- a
// run it stops, the office's version it moves. So the pass takes its locks in this order: the capacity row, then the
// chain of every account with work waiting -- only the chains nobody holds now, never waiting for one -- then those
// accounts' rows. An account whose chain a command holds is left wholly for the next pass: none of its rows is locked or
// written. Before, the pass locked an account's waiting runs and only then waited for its chain to record an admission,
// while a command that held that chain waited for one of those runs: PostgreSQL aborted one of the two for a deadlock.
// Releasing an attempt's compute takes the account's chain before its budget for the same reason (release).
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { conversationClassOf, SCHEDULING_CLASSES, type AccountResourceBudget, type ResourceAllocationStrategy, type ResourceProfile, type RunCeiling, type SchedulingClass } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { systemActor } from "../../shared/application/commands.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { classNow, decideAdmissions, resolveMaxAuthorized, WAITED_LONG_HOURS, within, type AccountState, type Candidate, type HostState, type ReviewHold, type Verdict } from "../domain/admission.js";
import { ConversationRunRepository, conversationRunOf, type ConversationRunRecord } from "../infrastructure/conversation-runs.repository.js";
import { ResourcesService, SYSTEM_ACCOUNT } from "./resources.service.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "./sandbox.port.js";

export interface AdmissionPolicy {
  agingMinutes: number;
  guardMinutes: number;
}

export interface Admitted {
  runId: string;
  orbitId: string;
  // An attempt's run (the worker drives it) or a conversation run (its caller does: CONVERSATION_DISPATCH).
  kind: "attempt" | "conversation";
}

// A conversation run whose wait changed, or that can never start: its caller is told.
export interface ConversationHeld {
  runId: string;
  orbitId: string;
  kind: "wait" | "unschedulable";
  reason: string;
}

export interface PassResult {
  admitted: Admitted[];
  held: ConversationHeld[];
}

interface PendingConversation {
  run: ConversationRunRecord;
  // A run of its employee is live now: it waits for it, and is no candidate.
  busy: boolean;
}

// (The CEO's own context says it in its words: executive/application.)
export const EMPLOYEE_RUNNING = "Its employee is running work now: this starts once that run ends.";
// An attempt of an employee whose other run (an attempt, or its answer in CEO Chat) is live: it waits, and says so (0.8.2;
// before, it was left out of the pass and showed no wait at all).
const ATTEMPT_BEHIND = "Its employee is running other work now: this attempt starts once that run ends.";
// A new attempt of an assignment whose previous attempt has not ended (asked to stop -- a resume, a revision, a lead's
// answer -- and still stopping): it waits for that end (0.8.2; before, asking for it was refused by the database).
const PREVIOUS_ATTEMPT = "Its previous attempt is still stopping: this one starts once that attempt has ended.";
// ... and one whose previous attempt's end could not be established (its worker went away): it waits for that too.
const PREVIOUS_UNKNOWN = "Whether its previous attempt still runs could not be established: Orbit Web keeps checking, and this one starts once that attempt is gone.";
// An attempt whose employee's accepted work has not reached its desk (0.8.2): started now, its work tree would be made
// from a desk without what was accepted. It waits for the publication -- Orbit Web's to finish -- or, for a tree the desk
// could not take, for the owner to publish it or let it go (Needs me).
const DESK_PUBLISHING = "Its employee's accepted work is still being published to its desk: this attempt starts from the desk once it holds that work.";
const DESK_KEPT = "Its employee's desk could not take accepted work: this attempt waits until you publish that work or let it go (Needs me).";

interface PendingRow {
  run: Row;
  profile: ResourceProfile;
  // Immutable effective profile resolved ONCE per admission pass (agrees across Candidate, reservation, run evidence, allocator & UI).
  effectiveProfile: ResourceProfile;
  resourceRevision: number;
  runtime: string;
  scratchCommitted: boolean;
  missionId: string;
  factoryStrategy: ResourceAllocationStrategy | null;
  workOrderCpuCeilingMillis: number | null;
  workOrderMemoryCeilingMiB: number | null;
  // A run of its employee (an attempt, or an answer in CEO Chat) is live now.
  busy: boolean;
  // The state of this assignment's own previous attempt that has not ended (null: none) -- still stopping, or not known.
  previous: string | null;
  // Accepted work of its employee that has not reached the desk (0.8.2): a tree kept for the owner, or a publication still
  // to happen. Null: none (or no sandbox provider here, which publishes nothing).
  desk: "kept" | "publishing" | null;
  // Its class (contracts/scheduling.ts), written when it was asked for.
  schedulingClass: SchedulingClass;
}

// A review's class: what holds capacity while it waits (its lead deciding on hand-ins, or integrating them -- of a critical
// incident too).
const REVIEW_CLASSES: readonly SchedulingClass[] = ["REVIEW", "FINALIZATION_PUBLICATION", "CRITICAL_INCIDENT"];

type Held = Exclude<Verdict, { kind: "admit" }>;

// Why an attempt that is no candidate waits: a tree kept for the owner first (a person's to answer), then another live
// run of its employee or its own previous attempt, then a publication Orbit Web is finishing. Null: a candidate.
function heldBy(p: PendingRow): Held | null {
  const at = { kind: "wait" as const, runId: String(p.run.id), orbitId: String(p.run.account_id) };
  if (p.desk === "kept") return { ...at, code: "desk_kept", reason: DESK_KEPT };
  if (p.busy) return { ...at, ...(p.previous === null ? { code: "employee_running", reason: ATTEMPT_BEHIND } : { code: "previous_attempt", reason: p.previous === "unknown" ? PREVIOUS_UNKNOWN : PREVIOUS_ATTEMPT }) };
  if (p.desk === "publishing") return { ...at, code: "desk_publishing", reason: DESK_PUBLISHING };
  return null;
}

@Injectable()
export class AdmissionService {
  private readonly logger = new Logger("Admission");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConversationRunRepository) private readonly conversations: ConversationRunRepository,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly provider: SandboxProvider | null = null,
  ) {}

  // One pass. The admitted runs are leased to `owner` (the worker that will dispatch them).
  async pass(owner: string, policy: AdmissionPolicy, leaseMs: number): Promise<PassResult> {
    return this.db.tx(async () => {
      const capacity = await this.resources.capacity(true);
      // The chains first: of the accounts with work waiting, those whose chain this pass could hold now -- and only
      // their rows from here on.
      const chains = await this.audit.holdFreeChains(await this.waitingAccounts());
      if (chains.length === 0) return { admitted: [], held: [] };
      const all = await this.pending(chains);
      const conversations = await this.pendingConversations(chains);
      if (all.length === 0 && conversations.length === 0) return { admitted: [], held: [] };
      const reviews = await this.reviewHolds();
      const waits: ConversationHeld[] = [];
      for (const c of conversations.filter((x) => x.busy)) {
        const h = await this.holdConversation(c.run, { kind: "wait", code: "employee_running", reason: EMPLOYEE_RUNNING });
        if (h !== null) waits.push(h);
      }
      // One live run per employee, and one started attempt per assignment: an attempt whose employee runs something else
      // now, or whose own previous attempt is still stopping, is no candidate -- it waits, saying why (its code and words
      // written only when they changed). So is one whose employee's accepted work has not reached its desk (0.8.2).
      // An attempt that can never start as configured keeps that verdict and its open decision meanwhile.
      for (const p of all) {
        const why = heldBy(p);
        if (why !== null && String(p.run.state) !== "unschedulable") await this.hold(p, why);
      }
      const pending = all.filter((x) => heldBy(x) === null);
      const free = conversations.filter((x) => !x.busy);
      const accounts = new Map<string, AccountState>();
      const budgets = new Map<string, AccountResourceBudget>();
      for (const id of [...new Set([...pending.map((p) => String(p.run.account_id)), ...free.map((c) => c.run.orbitId)])].sort()) {
        const b = await this.resources.budget(id, true);
        const r = await this.resources.reserved(id);
        budgets.set(id, b);
        accounts.set(id, { cpuMillis: b.cpuMillis, memoryMiB: b.memoryMiB, storageMiB: b.storageMiB, maxConcurrent: b.maxConcurrent, reservedCpu: r.cpuMillis, reservedMemory: r.memoryMiB, running: r.running, committedStorage: await this.resources.committedStorage(id) });
      }
      const held = await this.db.one("SELECT COALESCE(SUM(reserved_cpu_millis), 0) AS c, COALESCE(SUM(reserved_memory_mib), 0) AS m FROM workforce.budgets");
      const host: HostState = { usableCpu: capacity.usable.cpuMillis, usableMemory: capacity.usable.memoryMiB, reservedCpu: Number(held?.c ?? 0), reservedMemory: Number(held?.m ?? 0) };
      const byRun = new Map(pending.map((p) => [String(p.run.id), p]));
      const byConversation = new Map(free.map((c) => [c.run.id, c.run]));
      const candidates: Candidate[] = [
        ...pending.map((p): Candidate => {
          const orbitId = String(p.run.account_id);
          const mp = this.resources.modelPlane(p.runtime);
          const strategy: ResourceAllocationStrategy = p.factoryStrategy ?? p.profile.strategy ?? "FIXED";
          if (strategy === "MAX_AUTHORIZED") {
            const b = budgets.get(orbitId) as AccountResourceBudget;
            const resolved = resolveMaxAuthorized({
              modelPlane: mp,
              effectiveAccountBudget: b,
              usableHost: host,
              employeeCeiling: b.perEmployee,
              workOrderCeiling:
                p.workOrderCpuCeilingMillis !== null || p.workOrderMemoryCeilingMiB !== null
                  ? { cpuMillis: p.workOrderCpuCeilingMillis, memoryMiB: p.workOrderMemoryCeilingMiB, scope: "total" }
                  : null,
            });
            if (!resolved.ok) {
              p.effectiveProfile = { ...p.profile, strategy: "MAX_AUTHORIZED", cpuMillis: resolved.tool.cpuMillis, memoryMiB: resolved.tool.memoryMiB };
              return {
                runId: String(p.run.id),
                orbitId,
                priority: Number(p.run.priority),
                waitingSince: String(p.run.waiting_since ?? p.run.created_at),
                demand: { cpuMillis: resolved.tool.cpuMillis + mp.cpuMillis, memoryMiB: resolved.tool.memoryMiB + mp.memoryMiB, scratchMiB: p.scratchCommitted ? 0 : p.profile.scratchStorageMiB },
                employeeId: String(p.run.employee_id),
                schedulingClass: p.schedulingClass,
                impossible: { code: resolved.code, reason: resolved.reason },
              };
            }
            p.effectiveProfile = { ...p.profile, strategy: "MAX_AUTHORIZED", cpuMillis: resolved.tool.cpuMillis, memoryMiB: resolved.tool.memoryMiB };
            return {
              runId: String(p.run.id),
              orbitId,
              priority: Number(p.run.priority),
              waitingSince: String(p.run.waiting_since ?? p.run.created_at),
              demand: { cpuMillis: resolved.total.cpuMillis, memoryMiB: resolved.total.memoryMiB, scratchMiB: p.scratchCommitted ? 0 : p.effectiveProfile.scratchStorageMiB },
              employeeId: String(p.run.employee_id),
              schedulingClass: p.schedulingClass,
            };
          }
          p.effectiveProfile = { ...p.profile, strategy: "FIXED" };
          return {
            runId: String(p.run.id),
            orbitId,
            priority: Number(p.run.priority),
            waitingSince: String(p.run.waiting_since ?? p.run.created_at),
            demand: { cpuMillis: p.effectiveProfile.cpuMillis + mp.cpuMillis, memoryMiB: p.effectiveProfile.memoryMiB + mp.memoryMiB, scratchMiB: p.scratchCommitted ? 0 : p.effectiveProfile.scratchStorageMiB },
            employeeId: String(p.run.employee_id),
            schedulingClass: p.schedulingClass,
          };
        }),
        // A conversation run needs its runtime's model plane alone: it has no tool plane and no scratch. Its class is
        // what it is for: a person who waits in CEO Chat is never held for reviews, and a plan of the day is.
        ...free.map((c): Candidate => {
          const mp = this.resources.modelPlane(c.run.requested.runtime);
          return { runId: c.run.id, orbitId: c.run.orbitId, priority: c.run.priority, waitingSince: c.run.waitingSince, demand: { cpuMillis: mp.cpuMillis, memoryMiB: mp.memoryMiB, scratchMiB: 0 }, employeeId: c.run.employeeId, schedulingClass: conversationClassOf(c.run.purpose, c.run.critical) };
        }),
      ];
      const verdicts = decideAdmissions(candidates, accounts, host, { now: Date.now(), ...policy }, reviews);
      const admitted: Admitted[] = [];
      for (const v of verdicts) {
        const conversation = byConversation.get(v.runId);
        if (conversation !== undefined) {
          if (v.kind === "admit") {
            await this.admitConversation(conversation, (candidates.find((c) => c.runId === v.runId) as Candidate).demand, owner, leaseMs);
            admitted.push({ runId: v.runId, orbitId: v.orbitId, kind: "conversation" });
          } else {
            const h = await this.holdConversation(conversation, v);
            if (h !== null) waits.push(h);
          }
          continue;
        }
        const p = byRun.get(v.runId) as PendingRow;
        if (v.kind === "admit") {
          await this.admit(p, candidates.find((c) => c.runId === v.runId) as Candidate, owner, leaseMs);
          admitted.push({ runId: v.runId, orbitId: v.orbitId, kind: "attempt" });
        } else await this.hold(p, v);
      }
      return { admitted, held: waits };
    });
  }

  // The accounts with work waiting to start -- an attempt asked for, waiting, or that cannot start as configured; a
  // conversation run waiting and not asked to stop -- read without a lock: the pass holds their chains before it reads
  // (and locks) any of their rows. Nothing of a company being deleted starts.
  private async waitingAccounts(): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT w.account_id FROM (
         SELECT account_id FROM workforce.runs WHERE state IN ('requested', 'waiting_for_resources', 'unschedulable')
         UNION
         SELECT account_id FROM workforce.conversation_runs WHERE state IN ('requested', 'waiting') AND stop_requested IS NULL
       ) w WHERE ${notDeleting("w.account_id")}`,
    );
    return rows.map((r) => String(r.account_id));
  }

  // The conversation runs waiting to start (one asked to stop is its caller's to end, not a candidate), each said busy
  // when a run of its employee is live now. Of the accounts whose chains the pass holds only.
  private async pendingConversations(accounts: readonly string[]): Promise<PendingConversation[]> {
    const rows = await this.db.query(
      `SELECT c.*,
              (EXISTS (SELECT 1 FROM workforce.runs o WHERE o.account_id = c.account_id AND o.employee_id = c.employee_id AND o.state IN ('starting', 'running', 'unknown'))
               OR EXISTS (SELECT 1 FROM workforce.conversation_runs o WHERE o.account_id = c.account_id AND o.employee_id = c.employee_id AND o.id <> c.id AND o.state IN ('starting', 'running'))) AS busy
       FROM workforce.conversation_runs c
       WHERE c.state IN ('requested', 'waiting') AND c.stop_requested IS NULL AND c.account_id = ANY($1::uuid[])
       ORDER BY c.waiting_since, c.id LIMIT 500 FOR UPDATE OF c SKIP LOCKED`,
      [accounts],
    );
    return rows.map((r) => ({ run: conversationRunOf(r), busy: r.busy === true }));
  }

  private async admitConversation(run: ConversationRunRecord, demand: Candidate["demand"], owner: string, leaseMs: number): Promise<void> {
    await this.db.query("UPDATE workforce.budgets SET reserved_cpu_millis = reserved_cpu_millis + $2, reserved_memory_mib = reserved_memory_mib + $3, running = running + 1 WHERE account_id = $1", [run.orbitId, demand.cpuMillis, demand.memoryMiB]);
    await this.db.query(
      `UPDATE workforce.conversation_runs SET state = 'starting', cpu_millis = $3, memory_mib = $4, reserved_at = now(), waiting_reason = NULL, lease_owner = $5, lease_until = $6, updated_at = now(), version = version + 1
       WHERE account_id = $1 AND id = $2`,
      [run.orbitId, run.id, demand.cpuMillis, demand.memoryMiB, owner, new Date(Date.now() + leaseMs).toISOString()],
    );
    const actor = systemActor(run.orbitId, "admission", `admission:${run.id}`);
    await this.audit.record(actor.governance, { type: "office.conversation.admitted", outcome: "admitted", runId: run.id, data: { runId: run.id, employeeId: run.employeeId, cpuMillis: demand.cpuMillis, memoryMiB: demand.memoryMiB } });
    await this.outbox.touched(run.orbitId, ["roster"]);
  }

  // Waiting (its reason written only when it changed), or failed for good: its caller is told either way.
  private async holdConversation(run: ConversationRunRecord, v: { kind: "wait" | "unschedulable"; code: string; reason: string }): Promise<ConversationHeld | null> {
    if (v.kind === "unschedulable") {
      const failed = await this.conversations.move(run.orbitId, run.id, ["requested", "waiting"], "failed", { detail: v.reason, waitingReason: v.reason, endedAt: new Date().toISOString() });
      return failed ? { runId: run.id, orbitId: run.orbitId, kind: "unschedulable", reason: v.reason } : null;
    }
    if (run.state === "waiting" && run.waitingReason === v.reason) return null;
    await this.conversations.move(run.orbitId, run.id, ["requested", "waiting"], "waiting", { waitingReason: v.reason });
    return { runId: run.id, orbitId: run.orbitId, kind: "wait", reason: v.reason };
  }

  // A conversation run's compute given back once its process is gone. Idempotent; true when this call released it.
  async releaseConversation(orbitId: string, runId: string, reason: string): Promise<boolean> {
    return this.db.tx(async () => {
      // The account's chain before its budget: the order the pass takes them in (release).
      await this.audit.holdChain(orbitId);
      await this.resources.budget(orbitId, true);
      const r = await this.db.one("UPDATE workforce.conversation_runs SET released_at = now() WHERE account_id = $1 AND id = $2 AND reserved_at IS NOT NULL AND released_at IS NULL RETURNING cpu_millis, memory_mib", [orbitId, runId]);
      if (r === null) return false;
      await this.db.query("UPDATE workforce.budgets SET reserved_cpu_millis = GREATEST(0, reserved_cpu_millis - $2), reserved_memory_mib = GREATEST(0, reserved_memory_mib - $3), running = GREATEST(0, running - 1) WHERE account_id = $1", [orbitId, Number(r.cpu_millis), Number(r.memory_mib)]);
      const actor = systemActor(orbitId, "admission", `release:${runId}`);
      await this.audit.record(actor.governance, { type: "office.conversation.released", outcome: "released", runId, data: { runId, reason: reason.slice(0, 200) } });
      await this.outbox.touched(orbitId, ["roster"]);
      return true;
    });
  }

  // Of the accounts whose chains the pass holds only.
  private async pending(accounts: readonly string[]): Promise<PendingRow[]> {
    const rows = await this.db.query(
      `SELECT r.*, e.resource_revision AS current_resources, er.profile AS resource_profile, a.mission_id, COALESCE(m.confined->'run', m.run_ceiling) AS run_ceiling, b.busy, d.desk,
              fp.resource_strategy AS factory_strategy,
              fo.work_order_cpu_ceiling_millis, fo.work_order_memory_ceiling_mib,
              EXISTS (SELECT 1 FROM workforce.storage_usage su WHERE su.account_id = r.account_id AND su.category = 'scratch' AND su.owner_ref = r.assignment_id::text) AS scratch_committed,
              (SELECT o.state FROM workforce.runs o WHERE o.account_id = r.account_id AND o.assignment_id = r.assignment_id AND o.id <> r.id AND o.state IN ('starting', 'running', 'unknown') LIMIT 1) AS previous
       FROM workforce.runs r
       JOIN workforce.employees e ON e.account_id = r.account_id AND e.id = r.employee_id
       JOIN workforce.employee_resources er ON er.account_id = e.account_id AND er.employee_id = e.id AND er.revision = e.resource_revision
       JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id
       JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
       LEFT JOIN factory.positions fp ON fp.account_id = r.account_id AND fp.employee_id = r.employee_id
       LEFT JOIN factory.orders fo ON fo.account_id = r.account_id AND fo.mission_id = a.mission_id
       -- One live run per employee: a new attempt waits until its employee's previous one -- an attempt, or its answer in
       -- CEO Chat -- has ended; and one started attempt per assignment (one_started_run): a new attempt waits until its
       -- own previous one, still stopping, has ended.
       CROSS JOIN LATERAL (SELECT (EXISTS (SELECT 1 FROM workforce.runs o WHERE o.account_id = r.account_id AND o.employee_id = r.employee_id AND o.id <> r.id AND o.state IN ('starting', 'running', 'unknown'))
               OR EXISTS (SELECT 1 FROM workforce.conversation_runs c WHERE c.account_id = r.account_id AND c.employee_id = r.employee_id AND c.state IN ('starting', 'running'))
               OR EXISTS (SELECT 1 FROM workforce.runs o WHERE o.account_id = r.account_id AND o.assignment_id = r.assignment_id AND o.id <> r.id AND o.state IN ('starting', 'running', 'unknown'))) AS busy) b
       -- Its employee's accepted work reached the desk (0.8.2): none is kept for the owner, none is being published (a
       -- claim the desk has not answered), and its latest accepted assignment has a publication (publications follow the
       -- order work was accepted in). Only where a provider publishes. (0.9.1) What an employee began by itself works on a
       -- copy of the desk as it stands and gives it nothing back: it waits for no publication, and none waits for it.
       CROSS JOIN LATERAL (SELECT CASE
               WHEN NOT $1::boolean OR a.apart THEN NULL
               WHEN EXISTS (SELECT 1 FROM workforce.desk_publications k WHERE k.account_id = r.account_id AND k.employee_id = r.employee_id AND k.state = 'kept') THEN 'kept'
               WHEN EXISTS (SELECT 1 FROM workforce.desk_publications k WHERE k.account_id = r.account_id AND k.employee_id = r.employee_id AND k.state = 'publishing') THEN 'publishing'
               WHEN (SELECT NOT EXISTS (SELECT 1 FROM workforce.desk_publications p WHERE p.account_id = l.account_id AND p.assignment_id = l.id)
                     FROM workforce.assignments l
                     WHERE l.account_id = r.account_id AND l.employee_id = r.employee_id AND l.state = 'COMPLETED' AND NOT l.apart AND l.id <> r.assignment_id
                     ORDER BY l.finished_at DESC, l.id DESC LIMIT 1) THEN 'publishing'
             END AS desk) d
       WHERE r.state IN ('requested', 'waiting_for_resources', 'unschedulable') AND r.account_id = ANY($3::uuid[])
       -- Candidates first: attempts held behind their employee's other run, or its desk, never crowd them out of a pass;
       -- then by class (0.8.2), so a review is never left out of a pass behind 500 older runs of new work.
       ORDER BY (b.busy OR d.desk IS NOT NULL), array_position($2::text[], CASE WHEN r.scheduling_class = 'BACKGROUND' AND r.waiting_since <= now() - make_interval(hours => $4) THEN 'NEW_WORK' ELSE r.scheduling_class END), r.waiting_since, r.id
       LIMIT 500 FOR UPDATE OF r SKIP LOCKED`,
      [this.provider !== null, [...SCHEDULING_CLASSES], accounts, WAITED_LONG_HOURS],
    );
    const now = Date.now();
    return rows.map((r) => {
      const profile = within(r.resource_profile as ResourceProfile, r.run_ceiling as Partial<RunCeiling> | null);
      return {
        run: r,
        profile,
        effectiveProfile: profile,
        resourceRevision: Number(r.current_resources),
        runtime: String((r.requested as { runtime?: string }).runtime ?? "claude"),
        scratchCommitted: r.scratch_committed === true,
        missionId: String(r.mission_id),
        factoryStrategy: r.factory_strategy === null || r.factory_strategy === undefined ? null : (String(r.factory_strategy) as ResourceAllocationStrategy),
        workOrderCpuCeilingMillis: r.work_order_cpu_ceiling_millis === null || r.work_order_cpu_ceiling_millis === undefined ? null : Number(r.work_order_cpu_ceiling_millis),
        workOrderMemoryCeilingMiB: r.work_order_memory_ceiling_mib === null || r.work_order_memory_ceiling_mib === undefined ? null : Number(r.work_order_memory_ceiling_mib),
        busy: r.busy === true,
        previous: r.previous === null || r.previous === undefined ? null : String(r.previous),
        desk: r.desk === "kept" || r.desk === "publishing" ? r.desk : null,
        schedulingClass: classNow(String(r.scheduling_class) as SchedulingClass, String(r.waiting_since ?? r.created_at), now),
      };
    });
  }

  // THE REVIEWS THAT HOLD CAPACITY (0.8.2): a lead with something to review -- a part's hand-in waiting for its decision,
  // or every part ended -- whose review could start and is not running: its run waits (never one that can never start,
  // nor one asked to stop), or it waits for its team with no run asked for yet (the wake that asks for it is on its way,
  // or was lost and the sweep makes it again). Left out, because nothing held for them could help or because they take
  // over capacity they already hold: a lead whose employee cannot work, whose employee runs something else now (its
  // review starts in what that run frees, first in its account's queue), whose own previous attempt is still stopping, or
  // whose desk waits for a person.
  private async reviewHolds(): Promise<ReviewHold[]> {
    const rows = await this.db.query(
      `SELECT l.account_id, l.id AS lead_id, e.name, er.profile, COALESCE(m.confined->'run', m.run_ceiling) AS run_ceiling, pr.id AS run_id, pr.scheduling_class,
              COALESCE(pr.requested->>'runtime', l.pinned->'execution'->>'runtime', 'claude') AS runtime,
              EXISTS (SELECT 1 FROM workforce.storage_usage su WHERE su.account_id = l.account_id AND su.category = 'scratch' AND su.owner_ref = l.id::text) AS scratch_committed
       FROM workforce.assignments l
       JOIN workforce.missions m ON m.account_id = l.account_id AND m.id = l.mission_id
       JOIN workforce.employees e ON e.account_id = l.account_id AND e.id = l.employee_id
       JOIN workforce.employee_resources er ON er.account_id = e.account_id AND er.employee_id = e.id AND er.revision = e.resource_revision
       LEFT JOIN workforce.runs pr ON pr.account_id = l.account_id AND pr.assignment_id = l.id AND pr.state IN ('requested', 'waiting_for_resources', 'unschedulable')
       WHERE l.state IN ('WAITING_FOR_SUBORDINATES', 'REVIEWING') AND ${notDeleting("l.account_id")}
         AND e.employment IN ('probation', 'active') AND (e.expires_at IS NULL OR e.expires_at > now())
         AND (EXISTS (SELECT 1 FROM workforce.assignments p WHERE p.account_id = l.account_id AND p.parent_id = l.id AND p.state = 'AWAITING_ACCEPTANCE')
              OR (EXISTS (SELECT 1 FROM workforce.assignments p WHERE p.account_id = l.account_id AND p.parent_id = l.id)
                  AND NOT EXISTS (SELECT 1 FROM workforce.assignments p WHERE p.account_id = l.account_id AND p.parent_id = l.id AND p.state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED_FINAL'))))
         AND CASE WHEN l.state = 'WAITING_FOR_SUBORDINATES' THEN pr.id IS NULL
                  ELSE pr.id IS NOT NULL AND pr.state <> 'unschedulable' AND pr.stop_requested IS NULL AND pr.scheduling_class = ANY($2::text[]) END
         AND NOT EXISTS (SELECT 1 FROM workforce.runs o WHERE o.account_id = l.account_id AND (o.employee_id = l.employee_id OR o.assignment_id = l.id) AND o.state IN ('starting', 'running', 'unknown'))
         AND NOT EXISTS (SELECT 1 FROM workforce.conversation_runs c WHERE c.account_id = l.account_id AND c.employee_id = l.employee_id AND c.state IN ('starting', 'running'))
         AND (l.apart OR NOT ($1::boolean AND EXISTS (SELECT 1 FROM workforce.desk_publications k WHERE k.account_id = l.account_id AND k.employee_id = l.employee_id AND k.state = 'kept')))
       ORDER BY l.account_id, l.id LIMIT 500`,
      [this.provider !== null, [...REVIEW_CLASSES]],
    );
    return rows.map((r) => {
      const profile = within(r.profile as ResourceProfile, r.run_ceiling as Partial<RunCeiling> | null);
      const mp = this.resources.modelPlane(String(r.runtime));
      return {
        orbitId: String(r.account_id),
        leadAssignmentId: String(r.lead_id),
        runId: r.run_id === null ? null : String(r.run_id),
        name: String(r.name),
        demand: { cpuMillis: profile.cpuMillis + mp.cpuMillis, memoryMiB: profile.memoryMiB + mp.memoryMiB, scratchMiB: r.scratch_committed === true ? 0 : profile.scratchStorageMiB },
      };
    });
  }

  private async admit(p: PendingRow, c: Candidate, owner: string, leaseMs: number): Promise<void> {
    const orbitId = String(p.run.account_id);
    const runId = String(p.run.id);
    const mp = this.resources.modelPlane(p.runtime);
    const at = new Date().toISOString();
    await this.db.query("INSERT INTO workforce.compute_reservations (account_id, run_id, cpu_millis, memory_mib, scratch_mib, model_plane, reserved_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)", [orbitId, runId, c.demand.cpuMillis, c.demand.memoryMiB, p.effectiveProfile.scratchStorageMiB, jsonParam(mp), at]);
    await this.db.query("UPDATE workforce.budgets SET reserved_cpu_millis = reserved_cpu_millis + $2, reserved_memory_mib = reserved_memory_mib + $3, running = running + 1 WHERE account_id = $1", [orbitId, c.demand.cpuMillis, c.demand.memoryMiB]);
    if (!p.scratchCommitted) await this.resources.commit(orbitId, "scratch", String(p.run.assignment_id), p.effectiveProfile.scratchStorageMiB);
    const evidence = { requested: { ...p.effectiveProfile, modelPlane: mp }, applied: null, observed: null };
    await this.db.query(
      `UPDATE workforce.runs SET state = 'starting', resource_revision = $3, resources = $4::jsonb, waiting_reason = NULL, waiting_code = NULL, lease_owner = $5, lease_until = $6, updated_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2`,
      [orbitId, runId, p.resourceRevision, jsonParam(evidence), owner, new Date(Date.now() + leaseMs).toISOString(), at],
    );
    const actor = systemActor(orbitId, "admission", `admission:${runId}`);
    await this.outbox.append(actor.command, [{ type: "ResourcesReserved", aggregateType: "run", aggregateId: runId, aggregateVersion: Number(p.run.version) + 1, missionId: p.missionId, payload: { cpuMillis: c.demand.cpuMillis, memoryMiB: c.demand.memoryMiB, scratchMiB: p.effectiveProfile.scratchStorageMiB, resourceRevision: p.resourceRevision } }]);
    await this.db.query("UPDATE workforce.decisions SET state = 'withdrawn', resolution = 'admitted', resolved_at = $3 WHERE account_id = $1 AND dedup_key = $2 AND state = 'open'", [orbitId, `unschedulable:${String(p.run.assignment_id)}`, at]);
    await this.audit.record(actor.governance, { type: "office.run.admitted", outcome: "admitted", runId, data: { runId, cpuMillis: c.demand.cpuMillis, memoryMiB: c.demand.memoryMiB, scratchMiB: p.effectiveProfile.scratchStorageMiB, resourceRevision: p.resourceRevision } });
    await this.outbox.touched(orbitId, ["roster", "missions"], p.missionId);
  }

  private async hold(p: PendingRow, v: Exclude<Verdict, { kind: "admit" }>): Promise<void> {
    const orbitId = String(p.run.account_id);
    const runId = String(p.run.id);
    const state = v.kind === "unschedulable" ? "unschedulable" : "waiting_for_resources";
    const changed = String(p.run.state) !== state || String(p.run.waiting_reason ?? "") !== v.reason || String(p.run.waiting_code ?? "") !== v.code;
    if (!changed) return;
    await this.db.query("UPDATE workforce.runs SET state = $3, waiting_reason = $4, waiting_code = $5, updated_at = $6, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, runId, state, v.reason, v.code, new Date().toISOString()]);
    const actor = systemActor(orbitId, "admission", `admission:${runId}`);
    if (String(p.run.state) !== state) await this.outbox.append(actor.command, [{ type: state === "unschedulable" ? "RunUnschedulable" : "RunWaitingForResources", aggregateType: "run", aggregateId: runId, aggregateVersion: Number(p.run.version) + 1, missionId: p.missionId, payload: { code: v.code, reason: v.reason } }]);
    const dedupKey = `unschedulable:${String(p.run.assignment_id)}`;
    if (state === "unschedulable") {
      await this.db.query(
        `INSERT INTO workforce.decisions (id, account_id, kind, state, mission_id, assignment_id, run_id, title, reason, waiting, deadline, pin, dedup_key, created_at)
         VALUES (gen_random_uuid(), $1, 'unschedulable', 'open', $2, $3, $4, 'Work that can never start as configured', $5, NULL, NULL, $6::jsonb, $7, $8)
         ON CONFLICT (account_id, dedup_key) WHERE state = 'open' DO UPDATE SET reason = excluded.reason, version = workforce.decisions.version + 1`,
        [orbitId, p.missionId, String(p.run.assignment_id), runId, `${v.reason} Lower the employee's resources (Office → the employee → Sandbox & resources), or ask the operator to raise the account's authorization (cli/governance.js budget set).`, jsonParam({ assignmentVersion: null, handoffDigest: null, deliveryId: null }), dedupKey, new Date().toISOString()],
      );
    } else await this.db.query("UPDATE workforce.decisions SET state = 'withdrawn', resolution = 'it can fit now', resolved_at = $3 WHERE account_id = $1 AND dedup_key = $2 AND state = 'open'", [orbitId, dedupKey, new Date().toISOString()]);
    await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], p.missionId);
  }

  // Released once its containers are VERIFIED gone. Idempotent; true when this call released it.
  async release(orbitId: string, runId: string, reason: string): Promise<boolean> {
    return this.db.tx(async () => {
      // The account's chain before its budget, as the pass takes them (THE CHAINS FIRST): a release that locked the budget
      // and then waited for the chain to record could meet a pass holding that chain and waiting for the budget.
      await this.audit.holdChain(orbitId);
      await this.resources.budget(orbitId, true);
      const r = await this.db.one("UPDATE workforce.compute_reservations SET released_at = $3, release_reason = $4 WHERE account_id = $1 AND run_id = $2 AND released_at IS NULL RETURNING cpu_millis, memory_mib", [orbitId, runId, new Date().toISOString(), reason.slice(0, 200)]);
      if (r === null) return false;
      await this.db.query("UPDATE workforce.budgets SET reserved_cpu_millis = GREATEST(0, reserved_cpu_millis - $2), reserved_memory_mib = GREATEST(0, reserved_memory_mib - $3), running = GREATEST(0, running - 1) WHERE account_id = $1", [orbitId, Number(r.cpu_millis), Number(r.memory_mib)]);
      const actor = systemActor(orbitId, "admission", `release:${runId}`);
      const run = await this.db.one("SELECT r.version, a.mission_id FROM workforce.runs r JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id WHERE r.account_id = $1 AND r.id = $2", [orbitId, runId]);
      await this.outbox.append(actor.command, [{ type: "ResourcesReleased", aggregateType: "run", aggregateId: runId, aggregateVersion: Number(run?.version ?? 1), missionId: run?.mission_id === undefined ? null : String(run.mission_id), payload: { reason: reason.slice(0, 200) } }]);
      await this.audit.record(actor.governance, { type: "office.run.released", outcome: "released", runId, data: { runId, reason: reason.slice(0, 200) } });
      await this.outbox.touched(orbitId, ["roster"]);
      return true;
    });
  }

  // The scratch an assignment's workspace committed, given back once the workspace is removed.
  async releaseScratch(orbitId: string, assignmentId: string): Promise<void> {
    await this.db.query("DELETE FROM workforce.storage_usage WHERE account_id = $1 AND category = 'scratch' AND owner_ref = $2", [orbitId, assignmentId]);
  }

  // A host with capacity known: kept for the deployment's own row (the pass refuses nothing for the system account).
  get system(): string {
    return SYSTEM_ACCOUNT;
  }

  warn(message: string): void {
    this.logger.warn(message);
  }
}
