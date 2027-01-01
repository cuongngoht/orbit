// WORK LIVENESS RECONCILER (Work context): level-triggered safety net guaranteeing assigned work never stalls silently
// in QUEUED or CANCELLING when an edge-triggered event was lost, dead-lettered, or cut short by a restart.
//
//   1. Dependent QUEUED parts whose dependencies are all COMPLETED become eligible (or cancel if a dependency failed).
//   2. Eligible QUEUED work of an idle, ready employee (no reservation) is claimed via the same claimNext path as events.
//   3. Orphaned CANCELLING assignments with no live or pending run settle to CANCELLED and free their employee slot.
//
// Pairs with ClarificationsService.sweep (wakes WAITING_FOR_SUBORDINATES leads) and ExecutionWorker.recover (reconciles
// dead leases, unreleased compute reservations, unsettled ended runs, and missing run intents across all acting states).
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import type { RunState } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db } from "../../../infra/db/db.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { systemActor } from "../../shared/application/commands.js";
import { MissionsService } from "./missions.service.js";

const DEFAULT_SWEEP_MS = 30_000;
const FIRST_SWEEP_MS = 2_000;
const ACTIVE_OR_PENDING_STATES: readonly RunState[] = ["requested", "waiting_for_resources", "unschedulable", "starting", "running", "unknown"];

export interface LivenessSweepResult {
  releasedParts: number;
  cancelledBlockedParts: number;
  claimedEmployees: number;
  settledCancelling: number;
}

const sweepMsOf = (env: AppConfig["sourceEnv"]): number => {
  const raw = env.ORBIT_WEB_WORK_LIVENESS_SWEEP_MS ?? env.ORBIT_WEB_RECOVERY_SWEEP_MS;
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 100 ? n : DEFAULT_SWEEP_MS;
};

const brief = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300);

@Injectable()
export class WorkLivenessService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("WorkLiveness");
  private readonly sweepMs: number;
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private running: Promise<LivenessSweepResult> | null = null;
  private stopped = false;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(Db) private readonly db: Db,
    @Inject(MissionsService) private readonly missions: MissionsService,
  ) {
    this.sweepMs = sweepMsOf(config.sourceEnv);
  }

  onApplicationBootstrap(): void {
    const run = (): void => {
      if (this.stopped) return;
      void this.sweep().catch((err: unknown) => this.logger.warn(`Work liveness sweep failed: ${brief(err)}`));
    };
    this.timer = setInterval(run, this.sweepMs);
    this.timer.unref();
    this.first = setTimeout(run, Math.min(FIRST_SWEEP_MS, this.sweepMs));
    this.first.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    if (this.first !== null) clearTimeout(this.first);
    await this.running?.catch(() => undefined);
  }

  // One idempotent reconciliation pass (coalesced: at most one in flight at a time).
  sweep(): Promise<LivenessSweepResult> {
    if (this.running !== null) return this.running;
    this.running = this.runPass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runPass(): Promise<LivenessSweepResult> {
    const result: LivenessSweepResult = { releasedParts: 0, cancelledBlockedParts: 0, claimedEmployees: 0, settledCancelling: 0 };
    await this.reconcileCancelling(result);
    await this.reconcileDependentParts(result);
    await this.claimIdleEmployees(result);
    return result;
  }

  private async reconcileCancelling(result: LivenessSweepResult): Promise<void> {
    const rows = await this.db.query(
      `SELECT a.account_id, a.id, a.fence
       FROM workforce.assignments a
       WHERE a.state = 'CANCELLING'
         AND NOT EXISTS (
           SELECT 1 FROM workforce.runs r
           WHERE r.account_id = a.account_id AND r.assignment_id = a.id AND r.state = ANY($1::text[])
         )
         AND ${notDeleting("a.account_id")}
       ORDER BY a.updated_at LIMIT 50`,
      [[...ACTIVE_OR_PENDING_STATES]],
    );
    for (const r of rows) {
      if (this.stopped) return;
      const orbitId = String(r.account_id);
      const id = String(r.id);
      try {
        await this.missions.settleOrphaned(systemActor(orbitId, "liveness", `cancelling:${id}`), id, Number(r.fence));
        result.settledCancelling += 1;
      } catch (err) {
        this.logger.warn(`Settling orphaned CANCELLING assignment ${id} failed: ${brief(err)}`);
      }
    }
  }

  private async reconcileDependentParts(result: LivenessSweepResult): Promise<void> {
    const rows = await this.db.query(
      `SELECT a.account_id, a.id
       FROM workforce.assignments a
       WHERE a.state = 'QUEUED'
         AND a.parent_id IS NOT NULL
         AND a.eligible_at > now()
         AND jsonb_array_length(COALESCE(a.brief->'dependsOn', '[]'::jsonb)) > 0
         AND ${notDeleting("a.account_id")}
       ORDER BY a.created_at LIMIT 100`,
    );
    for (const r of rows) {
      if (this.stopped) return;
      const orbitId = String(r.account_id);
      const id = String(r.id);
      try {
        const outcome = await this.missions.reconcileQueuedPart(orbitId, id, `deps:${id}`);
        if (outcome === "released") result.releasedParts += 1;
        else if (outcome === "cancelled") result.cancelledBlockedParts += 1;
      } catch (err) {
        this.logger.warn(`Reconciling queued dependent part ${id} failed: ${brief(err)}`);
      }
    }
  }

  private async claimIdleEmployees(result: LivenessSweepResult): Promise<void> {
    const rows = await this.db.query(
      `SELECT DISTINCT a.account_id, a.employee_id
       FROM workforce.assignments a
       JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
       JOIN workforce.sandboxes s ON s.account_id = e.account_id AND s.employee_id = e.id
       WHERE a.state = 'QUEUED'
         AND a.eligible_at <= now()
         AND e.employment IN ('probation', 'active')
         AND (e.expires_at IS NULL OR e.expires_at > now())
         AND s.state = 'READY'
         AND (a.apart OR NOT EXISTS (
           SELECT 1 FROM workforce.reservations res
           WHERE res.account_id = a.account_id AND res.employee_id = a.employee_id
         ))
         AND ${notDeleting("a.account_id")}
       LIMIT 100`,
    );
    for (const r of rows) {
      if (this.stopped) return;
      const orbitId = String(r.account_id);
      const employeeId = String(r.employee_id);
      try {
        const claimed = await this.missions.claimNext(orbitId, employeeId, `liveness-claim:${employeeId}`, null);
        if (claimed !== null) result.claimedEmployees += 1;
      } catch (err) {
        this.logger.warn(`Claiming queued work for idle employee ${employeeId} failed: ${brief(err)}`);
      }
    }
  }
}
