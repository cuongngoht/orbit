// ATTEMPT-BOUNDARY RUNTIME SELECTOR SERVICE (Factory context, application; ADR 0065 §9):
// Evaluates eligible account AI connections across Claude Code, OpenAI Codex and Google Antigravity at a NEW attempt
// boundary only. Refuses while an attempt is actively executing, persists selection rationale in
// `factory.runtime_selections`, updates the employee's execution profile for the next fresh provider session without
// transferring another provider's credentials, and preserves Orbit-owned knowledge, evidence, checkpoints & permissions.
import { Inject, Injectable } from "@nestjs/common";
import { RUNTIME_KINDS, type RuntimeKind } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { employeeReadiness } from "../../execution/infrastructure/employee-runtimes.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, refused } from "../../shared/domain.js";
import { ConnectionsReader } from "../../workforce/infrastructure/connections.reader.js";
import { EmployeeRepository } from "../../workforce/infrastructure/repositories.js";
import {
  selectAttemptRuntime,
  type CostVisibility,
  type ExcludedCandidate,
  type RuntimeCandidate,
  type RuntimeSelectionMode,
} from "../domain/runtime-selection.js";
import { endOf } from "../domain/order-end.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FactoryProvisioningService } from "./factory-provisioning.service.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";

export interface RuntimeSelectionView {
  id: string;
  orderId: string;
  assignmentId: string;
  fence: number;
  selectionMode: RuntimeSelectionMode;
  selectedRuntime: RuntimeKind;
  connectionId: string;
  model: string;
  effort: string | null;
  costVisibility: CostVisibility;
  reasons: string[];
  excludedCandidates: ExcludedCandidate[];
  previousRuntime: RuntimeKind | null;
  decidedBy: string;
  createdAt: string;
}

export interface SelectNextAttemptRuntimeRequest {
  mode?: RuntimeSelectionMode;
  preferredRuntime?: RuntimeKind | null;
  preferenceOrder?: RuntimeKind[];
  requiredModel?: string | null;
  requiredEffort?: string | null;
  note?: string;
}

const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

@Injectable()
export class RuntimeSelectorService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(ConnectionsReader) private readonly connections: ConnectionsReader,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(FactoryProvisioningService) private readonly provisioning: FactoryProvisioningService,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
  ) {}

  async listSelections(orbitId: string, orderId: string): Promise<RuntimeSelectionView[]> {
    const rows = await this.db.query(
      "SELECT * FROM factory.runtime_selections WHERE account_id = $1 AND order_id = $2 ORDER BY created_at DESC, id DESC LIMIT 50",
      [orbitId, orderId],
    );
    return rows.map((r) => this.rowToView(r));
  }

  async selectForNextAttempt(actor: Actor, orderId: string, req: SelectNextAttemptRuntimeRequest = {}): Promise<RuntimeSelectionView> {
    if (actor.owner === null) {
      throw refused("owner_required", "Only the account's owner can authorize a Software Factory runtime selection override.");
    }
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    await this.assertBetweenAttempts(orbitId, order.id);

    const emp = await this.employees.get(orbitId, order.employeeId);
    if (emp === null) throw missing("Software Factory Engineer");
    const curProfile = await this.employees.profile(orbitId, emp.id, emp.data.profileRevision);
    const previousRuntime = (curProfile?.execution.runtime ?? null) as RuntimeKind | null;

    // Resolve project binding export constraints & spend ceiling.
    let allowedProviders: RuntimeKind[] = [...RUNTIME_KINDS];
    let mandatoryMaxSpendUsd: number | null = null;
    if (order.projectBindingId !== null) {
      const binding = await this.factory.getBinding(orbitId, order.projectBindingId);
      if (binding !== null) {
        allowedProviders = binding.config.dataExportPolicy.allowedProviders;
        mandatoryMaxSpendUsd = binding.config.maxSpendUsd;
      }
    }

    // Gather live account connections and evaluate provider-specific readiness probes.
    const rawConns = await this.db.query(
      "SELECT id FROM app.ai_connections WHERE account_id = $1 AND removed_at IS NULL ORDER BY is_default DESC, created_at ASC",
      [orbitId],
    );
    const candidates: RuntimeCandidate[] = [];
    for (const row of rawConns) {
      const conn = await this.connections.get(orbitId, str(row.id));
      if (conn === null) continue;
      const r = employeeReadiness(conn);
      // Subscription cost & quota are strictly UNKNOWN unless measured; API-key connections still stay UNKNOWN until metered.
      const costVisibility: CostVisibility = "UNKNOWN";
      candidates.push({
        connectionId: conn.id,
        label: conn.label,
        runtime: conn.runtime,
        ready: r.ready,
        readinessReason: r.reason,
        models: conn.catalog.models.map((m) => ({ id: m.id, efforts: m.efforts })),
        isolationSupported: conn.capabilities.toolPlaneSplit === "yes",
        costVisibility,
        estimatedSpendUsd: null,
      });
    }

    const mode: RuntimeSelectionMode = req.mode ?? "FIXED";
    const preferenceOrder: RuntimeKind[] =
      req.preferenceOrder && req.preferenceOrder.length > 0
        ? req.preferenceOrder
        : req.preferredRuntime
          ? [req.preferredRuntime, ...RUNTIME_KINDS.filter((k) => k !== req.preferredRuntime)]
          : [...RUNTIME_KINDS];

    const decision = selectAttemptRuntime({
      mode,
      preferredRuntime: req.preferredRuntime ?? previousRuntime,
      preferenceOrder,
      allowedProviders,
      requiredModel: req.requiredModel ?? null,
      requiredEffort: req.requiredEffort ?? null,
      requireIsolation: true,
      mandatoryMaxSpendUsd,
      candidates,
    });
    if (!decision.ok) {
      throw conflictWith(decision.code, decision.message, { excluded: decision.excluded });
    }

    // Update the Factory Engineer's execution profile for the next fresh provider session (keeps same employee identity
    // & Orbit-owned knowledge/checkpoints/permissions, never touching another provider's credentials).
    await this.provisioning.updateEngineer(
      actor,
      {
        runtime: decision.selected.runtime,
        connectionId: decision.selected.connectionId,
        model: decision.selected.model,
        effort: decision.selected.effort,
        note: req.note ?? `Attempt-boundary runtime selection (${mode}) -> ${decision.selected.runtime}/${decision.selected.model}`,
      },
      emp.data.version,
    );

    // Update the assignment's pinned execution profile for the next fresh attempt (explicitly keeping orbitPlugin: false).
    const latestCp = await this.factory.latestCheckpoint(orbitId, order.id);
    const nextFence = (latestCp?.fence ?? 1) + 1;
    let saved!: RuntimeSelectionView;

    await this.governance.command(actor, "factory.runtime.select", order.id, async () => {
      await this.governance.authorize(actor, "factory.manage", order.id, { account: orbitId, order: order.id });
      await this.assertBetweenAttempts(orbitId, order.id);
      const at = new Date().toISOString();
      const updatedEmp = await this.employees.get(orbitId, emp.id);
      const pinnedExec = {
        runtime: decision.selected.runtime,
        connectionId: decision.selected.connectionId,
        model: decision.selected.model,
        effort: decision.selected.effort,
        webSearch: curProfile?.execution.webSearch ?? false,
        orbitPlugin: false,
      };
      // Update assignment pinned execution safely at the attempt boundary so the next attempt uses the selected runtime!
      await this.db.query(
        `UPDATE workforce.assignments
            SET pinned = jsonb_set(jsonb_set(pinned, '{execution}', $3::jsonb), '{profileRevision}', to_jsonb($4::int)),
                updated_at = $5
          WHERE account_id = $1 AND id = $2`,
        [orbitId, order.rootAssignmentId, jsonParam(pinnedExec), updatedEmp?.data.profileRevision ?? emp.data.profileRevision, at],
      );

      const row = await this.db.one(
        `INSERT INTO factory.runtime_selections (
           id, account_id, order_id, assignment_id, fence, selection_mode, selected_runtime,
           connection_id, model, effort, cost_visibility, reasons, excluded_candidates,
           previous_runtime, decided_by, created_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12::jsonb, $13::jsonb,
           $14, $15, $16
         ) RETURNING *`,
        [
          randomUUID(),
          orbitId,
          order.id,
          order.rootAssignmentId,
          nextFence,
          mode,
          decision.selected.runtime,
          decision.selected.connectionId,
          decision.selected.model,
          decision.selected.effort,
          decision.selected.costVisibility,
          jsonParam(decision.reasons),
          jsonParam(decision.excluded),
          previousRuntime,
          actor.command.actor,
          at,
        ],
      );
      saved = this.rowToView(row as Row);
    });

    // Persist durable continuation checkpoint carrying the new runtime & fence while preserving externalOpRef & pins!
    await this.orchestrator.recordCheckpoint(actor, order.id, {
      stage: order.stage,
      completedStep: `attempt-boundary runtime switched from ${previousRuntime ?? "none"} to ${decision.selected.runtime}/${decision.selected.model}`,
      fence: nextFence,
      currentRuntime: decision.selected.runtime,
      waitingReason: null,
    });

    return saved;
  }

  // A runtime is chosen for an attempt that is still to come: NEVER for one that is executing, nor for work that is over.
  private async assertBetweenAttempts(orbitId: string, orderId: string): Promise<void> {
    const order = await this.factory.orderById(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    const end = endOf(order);
    if (end !== null) throw conflictWith("order_over", `No further attempt is made of this work order: ${end}.`);
    const live = await this.db.one("SELECT id, state FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND state IN ('admitted', 'starting', 'running') LIMIT 1", [orbitId, order.rootAssignmentId]);
    if (live !== null) throw conflictWith("runtime_change_while_executing", `Cannot change runtime while attempt ${String(live.id)} is ${String(live.state)}; settle or park the active attempt first.`);
  }

  private rowToView(r: Row): RuntimeSelectionView {
    return {
      id: str(r.id),
      orderId: str(r.order_id),
      assignmentId: str(r.assignment_id),
      fence: Number(r.fence),
      selectionMode: str(r.selection_mode) as RuntimeSelectionMode,
      selectedRuntime: str(r.selected_runtime) as RuntimeKind,
      connectionId: str(r.connection_id),
      model: str(r.model),
      effort: strOrNull(r.effort),
      costVisibility: str(r.cost_visibility) as CostVisibility,
      reasons: (r.reasons as string[]) ?? [],
      excludedCandidates: (r.excluded_candidates as ExcludedCandidate[]) ?? [],
      previousRuntime: strOrNull(r.previous_runtime) as RuntimeKind | null,
      decidedBy: str(r.decided_by),
      createdAt: iso(r.created_at),
    };
  }
}
