// DURABLE 6-STEP EXTERNAL-EFFECT PROTOCOL, GOVERNED GIT/PR & TRUSTED CI/MERGE (Factory context; ADR 0065 §§15, 16.1):
// Single verified effect path for all Factory external writes (PR creation, Merge, Staging/Production Deploy, Rollback,
// External Database Writes):
//   Step 1: Immutable normalized proposal (factory.external_proposals) bound to exact canonical operationDigest & approval fingerprint.
//   Step 2: Live revalidation on grant/consumption (employee active, access live, policy live, Factory not suspended, preconditions current;
//           base drift / stale CI rejects as ACTION_NOT_CURRENT WITHOUT spending the approval).
//   Step 3: Atomic approval consumption + durable dispatch intent (factory.dispatch_intents, permanent UNIQUE on proposal & operationKey)
//           inside ApprovalService.commitInConsume — ZERO external calls inside a DB transaction.
//   Step 4: Leased external attempt (factory.external_attempts saved BEFORE provider call, lease token fencing, stale lease rejected,
//           remote tree & base commit verification on PR reconstruction, queued merge kept in_flight).
//   Step 5: Ambiguous/timeout/reclaimed attempts stay UNKNOWN — NEVER blindly retried; reconciled via trusted provider readback
//           (branch-only partial write completes ONLY PR creation without re-pushing; zero/multiple matches open a Needs me reconciliation).
//   Step 6: Late cancellation/revocation halts pending intents while preserving read-only reconciliation so remote effects are never hidden.
import { Inject, Injectable, Optional, type OnModuleInit } from "@nestjs/common";
import { type DeliveryTarget } from "@orbit-web/contracts";
import { canonicalJson, fingerprintOf, type ActionKind, type Environment } from "@orbit-web/governance-core";
import { createHash, randomUUID } from "node:crypto";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION, type Row } from "../../../infra/db/db.js";
import { sha256, type ApprovalRecord } from "../../../infra/governance/stores.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { contextOf, systemContext } from "../../../modules/auth/principal.js";
import { EffectiveAccessService } from "../../../modules/employee-access/effective-access.service.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../shared/domain.js";
import { appendEvents, Outbox } from "../../shared/infrastructure/outbox.js";
import { DecisionRepository } from "../../work/infrastructure/decisions.js";
import { EmployeeRepository } from "../../workforce/infrastructure/repositories.js";
import {
  evaluateTrustedCi,
  validateBranchTarget,
  validatePatchFidelity,
  type CiGateEvaluation,
  type CiReceiptRecord,
  type RequiredWorkflowSpec,
} from "../domain/git-ci.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";
import { FactoryVerifierService } from "./factory-verifier.service.js";

export const EXTERNAL_EFFECT_DRIVER = Symbol("FACTORY_EXTERNAL_EFFECT_DRIVER");
export const EXTERNAL_EFFECT_FAULT = Symbol("FACTORY_EXTERNAL_EFFECT_FAULT");

export type ExternalOperationKind =
  | "git_push"
  | "pull_request"
  | "git_merge"
  | "staging_deploy"
  | "db_external_write"
  | "production_deploy"
  | "production_migrate"
  | "rollback";

export type ExternalCrashPoint =
  | "before_consume"
  | "after_consume_before_dispatch"
  | "after_attempt_before_send"
  | "after_provider_before_persist"
  | "after_result_before_wake";

export type ExternalEffectFaultHook = (point: ExternalCrashPoint, ctx: Record<string, unknown>) => void | Promise<void>;

export interface ExternalProposalRecord {
  readonly id: string;
  readonly orbitId: string;
  readonly orderId: string;
  readonly actionKind: ActionKind;
  readonly operationKind: ExternalOperationKind;
  readonly environment: string;
  readonly providerTarget: string;
  readonly operationDigest: string;
  readonly payload: Record<string, unknown>;
  readonly preconditions: Record<string, unknown>;
  readonly approvalKey: string | null;
  readonly fingerprint: string;
  readonly state: "proposed" | "approval_requested" | "dispatched" | "reconciling" | "completed" | "failed" | "cancelled" | "superseded";
  readonly expiresAt: string;
  readonly requestedBy: string;
  readonly employeeId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DispatchIntentRecord {
  readonly id: string;
  readonly orbitId: string;
  readonly proposalId: string;
  readonly orderId: string;
  readonly approvalKey: string;
  readonly operationKey: string;
  readonly state: "pending" | "in_flight" | "unknown" | "completed" | "failed" | "cancelled" | "needs_human_reconciliation";
  readonly leaseToken: string | null;
  readonly leaseExpiresAt: string | null;
  readonly validUntil: string;
  readonly resultSummary: Record<string, unknown> | null;
  readonly errorDetail: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ExternalAttemptRecord {
  readonly id: string;
  readonly orbitId: string;
  readonly intentId: string;
  readonly proposalId: string;
  readonly orderId: string;
  readonly attemptNo: number;
  readonly leaseToken: string;
  readonly idempotencyToken: string;
  readonly state: "in_flight" | "unknown" | "confirmed" | "failed" | "ambiguous";
  readonly remoteRef: string | null;
  readonly remoteSha: string | null;
  readonly remoteTree: string | null;
  readonly providerPayload: Record<string, unknown> | null;
  readonly reconciledAt: string | null;
  readonly reconciledBy: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

export type DriverExecuteOutcome =
  | {
      readonly status: "confirmed";
      readonly remoteRef: string;
      readonly remoteSha?: string | null;
      readonly remoteTree?: string | null;
      readonly baseCommit?: string | null;
      readonly queued?: boolean;
      readonly providerPayload?: Record<string, unknown>;
    }
  | {
      readonly status: "partial_branch_pushed";
      readonly remoteRef: string;
      readonly remoteSha: string;
      readonly remoteTree: string;
      readonly baseCommit: string;
      readonly error: string;
      readonly providerPayload?: Record<string, unknown>;
    }
  | {
      readonly status: "unknown";
      readonly reason: string;
      readonly providerPayload?: Record<string, unknown>;
    }
  | {
      readonly status: "failed";
      readonly reason: string;
      readonly providerPayload?: Record<string, unknown>;
    };

export type DriverReadbackOutcome =
  | {
      readonly outcome: "confirmed";
      readonly remoteRef: string;
      readonly remoteSha?: string | null;
      readonly remoteTree?: string | null;
      readonly baseCommit?: string | null;
      readonly providerPayload?: Record<string, unknown>;
    }
  | {
      readonly outcome: "branch_only";
      readonly remoteRef: string;
      readonly remoteSha: string;
      readonly remoteTree: string;
      readonly baseCommit: string;
      readonly providerPayload?: Record<string, unknown>;
    }
  | { readonly outcome: "not_found" }
  | { readonly outcome: "ambiguous"; readonly matches: number; readonly reason: string };

export interface ExternalEffectDriver {
  checkPreconditions(proposal: ExternalProposalRecord): Promise<{ ok: boolean; reason?: string }>;
  executeEffect(input: {
    proposal: ExternalProposalRecord;
    intent: DispatchIntentRecord;
    attemptNo: number;
    idempotencyToken: string;
  }): Promise<DriverExecuteOutcome>;
  readback(input: {
    proposal: ExternalProposalRecord;
    intent: DispatchIntentRecord;
    latestAttempt: ExternalAttemptRecord | null;
  }): Promise<DriverReadbackOutcome>;
  completePrFromExistingBranch?(input: {
    proposal: ExternalProposalRecord;
    intent: DispatchIntentRecord;
    remoteBranchRef: string;
    remoteSha: string;
    remoteTree: string;
  }): Promise<DriverExecuteOutcome>;
}

// Fail-closed default driver when no external connector/pipeline driver is bound to the runtime.
export class DefaultExternalEffectDriver implements ExternalEffectDriver {
  async checkPreconditions(): Promise<{ ok: boolean; reason?: string }> {
    return { ok: true };
  }
  async executeEffect(input: { proposal: ExternalProposalRecord }): Promise<DriverExecuteOutcome> {
    return {
      status: "failed",
      reason: `External provider driver is not configured for ${input.proposal.operationKind} on ${input.proposal.providerTarget}.`,
    };
  }
  async readback(): Promise<DriverReadbackOutcome> {
    return { outcome: "not_found" };
  }
}

export interface ProposeExternalEffectInput {
  readonly operationKind: ExternalOperationKind;
  readonly environment: string;
  readonly providerTarget: string;
  readonly payload: Record<string, unknown>;
  readonly preconditions?: Record<string, unknown>;
  readonly summary?: string;
  readonly ttlSeconds?: number;
  readonly allowSensitiveChanges?: boolean;
  readonly requiredWorkflows?: readonly RequiredWorkflowSpec[];
}

export interface RecordCiReceiptInput {
  readonly repositoryRef: string;
  readonly headSha: string;
  readonly trustedProvider: string;
  readonly workflowKey: string;
  readonly workflowRevision: string;
  readonly runKey: string;
  readonly attemptNo: number;
  readonly conclusion: CiReceiptRecord["conclusion"];
  readonly trusted: boolean;
  readonly rejectionReason?: string | null;
}

const OPERATION_TO_ACTION: Record<ExternalOperationKind, ActionKind> = {
  git_push: "repository.pull_request",
  pull_request: "repository.pull_request",
  git_merge: "repository.merge",
  staging_deploy: "deployment.staging",
  db_external_write: "database.external.write",
  production_deploy: "deployment.production",
  production_migrate: "database.production.migrate",
  rollback: "deployment.rollback",
};

const TARGET_ALLOWED_OPERATIONS: Record<DeliveryTarget, readonly ExternalOperationKind[]> = {
  LOCAL_VERIFIED: [],
  PR_VERIFIED: ["git_push", "pull_request"],
  STAGING_VERIFIED: ["git_push", "pull_request", "git_merge", "staging_deploy", "rollback", "db_external_write"],
  PRODUCTION_VERIFIED: ["git_push", "pull_request", "git_merge", "staging_deploy", "production_deploy", "production_migrate", "rollback", "db_external_write"],
};

const VALID_ENVIRONMENTS: readonly Environment[] = ["unknown", "local", "test", "development", "staging", "production"];

function asEnvironment(env: string): Environment {
  return (VALID_ENVIRONMENTS as readonly string[]).includes(env) ? (env as Environment) : "unknown";
}

const LEASE_TTL_MS = 120_000;
const DEFAULT_PROPOSAL_TTL_SECONDS = 24 * 60 * 60;

const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

const proposalOf = (r: Row): ExternalProposalRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  orderId: str(r.order_id),
  actionKind: str(r.action_kind) as ActionKind,
  operationKind: str(r.operation_kind) as ExternalOperationKind,
  environment: str(r.environment),
  providerTarget: str(r.provider_target),
  operationDigest: str(r.operation_digest),
  payload: (r.payload as Record<string, unknown>) ?? {},
  preconditions: (r.preconditions as Record<string, unknown>) ?? {},
  approvalKey: strOrNull(r.approval_key),
  fingerprint: str(r.fingerprint),
  state: str(r.state) as ExternalProposalRecord["state"],
  expiresAt: iso(r.expires_at),
  requestedBy: str(r.requested_by),
  employeeId: strOrNull(r.employee_id),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

const intentOf = (r: Row): DispatchIntentRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  proposalId: str(r.proposal_id),
  orderId: str(r.order_id),
  approvalKey: str(r.approval_key),
  operationKey: str(r.operation_key),
  state: str(r.state) as DispatchIntentRecord["state"],
  leaseToken: strOrNull(r.lease_token),
  leaseExpiresAt: isoOrNull(r.lease_expires_at),
  validUntil: iso(r.valid_until),
  resultSummary: (r.result_summary as Record<string, unknown> | null) ?? null,
  errorDetail: strOrNull(r.error_detail),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

const attemptOf = (r: Row): ExternalAttemptRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  intentId: str(r.intent_id),
  proposalId: str(r.proposal_id),
  orderId: str(r.order_id),
  attemptNo: Number(r.attempt_no),
  leaseToken: str(r.lease_token),
  idempotencyToken: str(r.idempotency_token),
  state: str(r.state) as ExternalAttemptRecord["state"],
  remoteRef: strOrNull(r.remote_ref),
  remoteSha: strOrNull(r.remote_sha),
  remoteTree: strOrNull(r.remote_tree),
  providerPayload: (r.provider_payload as Record<string, unknown> | null) ?? null,
  reconciledAt: isoOrNull(r.reconciled_at),
  reconciledBy: strOrNull(r.reconciled_by),
  startedAt: iso(r.started_at),
  endedAt: isoOrNull(r.ended_at),
});

function fingerprintParamsFor(proposal: {
  id: string;
  actionKind: ActionKind;
  environment: string;
  providerTarget: string;
  operationDigest: string;
  payload: Record<string, unknown>;
}): Record<string, string | number | boolean> {
  const p = proposal.payload;
  switch (proposal.actionKind) {
    case "repository.pull_request":
      return {
        proposalId: proposal.id,
        repository: proposal.providerTarget,
        baseCommit: String(p.baseCommit ?? ""),
        candidateTree: String(p.candidateTree ?? ""),
        headBranch: String(p.headBranch ?? ""),
        baseBranch: String(p.baseBranch ?? ""),
        operationDigest: proposal.operationDigest,
      };
    case "repository.merge":
      return {
        proposalId: proposal.id,
        repository: proposal.providerTarget,
        prNumber: Number(p.prNumber ?? 0),
        expectedHeadSha: String(p.expectedHeadSha ?? ""),
        baseBranch: String(p.baseBranch ?? ""),
        mergeMethod: String(p.mergeMethod ?? "squash"),
        operationDigest: proposal.operationDigest,
      };
    case "deployment.staging":
      return {
        proposalId: proposal.id,
        pipeline: proposal.providerTarget,
        environment: proposal.environment,
        revision: String(p.revision ?? ""),
        artifactDigest: String(p.artifactDigest ?? ""),
        inputDigest: String(p.inputDigest ?? proposal.operationDigest),
      };
    case "deployment.rollback":
      return {
        proposalId: proposal.id,
        pipeline: proposal.providerTarget,
        environment: proposal.environment,
        targetRevision: String(p.targetRevision ?? ""),
        artifactDigest: String(p.artifactDigest ?? ""),
      };
    case "database.external.write":
      return {
        proposalId: proposal.id,
        connection: proposal.providerTarget,
        environment: proposal.environment,
        statementDigest: String(p.statementDigest ?? ""),
        paramsDigest: String(p.paramsDigest ?? ""),
        maxAffectedRows: Number(p.maxAffectedRows ?? 0),
      };
    case "deployment.production":
    case "database.production.migrate":
      return {
        environment: proposal.environment,
        target: `${proposal.providerTarget}:${proposal.id}`,
        revision: `${String(p.revision ?? p.migrationDigest ?? "")}:${proposal.operationDigest.slice(0, 16)}`,
      };
    default:
      return { proposalId: proposal.id, operationDigest: proposal.operationDigest };
  }
}

@Injectable()
export class ExternalEffectsService implements OnModuleInit {
  private readonly driver: ExternalEffectDriver;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(FactoryVerifierService) private readonly verifier: FactoryVerifierService,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Optional() @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService | null = null,
    @Optional() @Inject(EXTERNAL_EFFECT_DRIVER) driver: ExternalEffectDriver | null = null,
    @Optional() @Inject(EXTERNAL_EFFECT_FAULT) private readonly fault: ExternalEffectFaultHook | null = null,
  ) {
    this.driver = driver ?? new DefaultExternalEffectDriver();
  }

  onModuleInit(): void {
    const actions: ActionKind[] = [
      "repository.pull_request",
      "repository.merge",
      "deployment.staging",
      "deployment.rollback",
      "database.external.write",
      "deployment.production",
      "database.production.migrate",
    ];
    for (const action of actions) {
      this.approvals.registerExecutor(action, this.executorFor(action));
    }
  }

  // Allows F9b to register production boundary executors on the exact same durable 6-step protocol.
  registerProductionBoundary(action: "deployment.production" | "database.production.migrate"): void {
    this.approvals.registerExecutor(action, this.executorFor(action));
  }

  private executorFor(action: ActionKind): Executor {
    return {
      fingerprintNow: async (approval: ApprovalRecord): Promise<string> => {
        const proposal = await this.getProposal(approval.accountId, String(approval.params.proposalId ?? ""));
        if (proposal === null) throw new Error("External proposal no longer exists.");
        const bound = fingerprintParamsFor(proposal);
        return fingerprintOf(action, asEnvironment(proposal.environment), bound, sha256);
      },
      revalidate: async (approval: ApprovalRecord): Promise<string | null> => {
        return this.revalidateApproval(approval);
      },
      commitInConsume: async (approval: ApprovalRecord): Promise<ExecutionResult> => {
        return this.commitDispatchIntent(approval);
      },
    };
  }

  // ---- Step 1: Create immutable normalized proposal + request explicit owner approval ------------------------------

  async propose(
    actor: Actor,
    orderId: string,
    input: ProposeExternalEffectInput,
  ): Promise<{ proposal: ExternalProposalRecord; approvalId: string; fingerprint: string }> {
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    if (order.missionState === "cancelled" || order.missionState === "completed" || order.state === "CANCELLED") {
      throw conflictWith("order_not_active", `Order ${order.id} is ${order.missionState}/${order.state} and cannot propose external effects.`);
    }

    const pos = await this.factory.position(orbitId);
    if (pos === null || pos.suspendedAt !== null) {
      throw conflictWith("factory_suspended", "Software Factory is suspended and cannot propose external effects.");
    }

    // Scenario U: Strict delivery-target enforcement!
    const allowedOps = TARGET_ALLOWED_OPERATIONS[order.deliveryTarget];
    if (!allowedOps.includes(input.operationKind)) {
      throw refused(
        "delivery_target_forbids_operation",
        `Delivery target "${order.deliveryTarget}" forbids external operation "${input.operationKind}".`,
      );
    }
    if (order.deliveryTarget === "STAGING_VERIFIED" && input.environment.toLowerCase() === "production") {
      throw refused("delivery_target_forbids_production", 'Delivery target "STAGING_VERIFIED" cannot target production.');
    }

    const binding = order.projectBindingId ? await this.factory.getBinding(orbitId, order.projectBindingId) : null;
    const normalizedPayload: Record<string, unknown> = { ...input.payload };

    if (input.operationKind === "pull_request" || input.operationKind === "git_push") {
      const baseCommit = String(input.payload.baseCommit ?? "").trim();
      const candidateTree = String(input.payload.candidateTree ?? "").trim();
      const headBranch = String(input.payload.headBranch ?? "").trim();
      const baseBranch = String(input.payload.baseBranch ?? "").trim();
      const patch = String(input.payload.patch ?? "");
      if (!baseCommit || !candidateTree) {
        throw invalid("unpinned_candidate", "Pull request proposal must pin both baseCommit and candidateTree.");
      }
      const patchCheck = validatePatchFidelity(patch, binding?.config.protectedPaths ?? [], {
        allowSensitiveChanges: input.allowSensitiveChanges === true,
      });
      if (!patchCheck.ok) {
        throw invalid("invalid_patch_fidelity", patchCheck.errors.join(" "));
      }
      const branchCheck = validateBranchTarget({
        headBranch,
        baseBranch,
        defaultBranch: typeof input.payload.defaultBranch === "string" ? input.payload.defaultBranch : null,
        allowedBranches: binding?.config.allowedBranches ?? [],
        protectedBranches: Array.isArray(input.payload.protectedBranches) ? (input.payload.protectedBranches as string[]) : [],
        force: input.payload.force === true,
      });
      if (!branchCheck.ok) {
        throw refused(branchCheck.code, branchCheck.message);
      }
      // Require independent local verification PASS for the exact candidate tree before external push/PR.
      const gate = await this.verifier.checkOrderGate(orbitId, order.id);
      if (!gate.ok) {
        throw conflictWith("local_verification_required", `Local independent verification must pass before proposing ${input.operationKind}: ${gate.problems.join("; ")}`);
      }
      const latestCp = await this.factory.latestCheckpoint(orbitId, order.id);
      if (latestCp?.candidateTree && latestCp.candidateTree !== candidateTree) {
        throw conflictWith("candidate_tree_mismatch", `Proposed candidateTree (${candidateTree.slice(0, 12)}) does not match verified tree (${latestCp.candidateTree.slice(0, 12)}).`);
      }
      normalizedPayload.patch = patchCheck.normalizedPatch;
      normalizedPayload.touchedPaths = patchCheck.touchedPaths;
      normalizedPayload.patchDigest = createHash("sha256").update(patchCheck.normalizedPatch).digest("hex");
    }

    if (input.operationKind === "git_merge") {
      const prNumber = Number(input.payload.prNumber ?? 0);
      const expectedHeadSha = String(input.payload.expectedHeadSha ?? "").trim();
      const baseBranch = String(input.payload.baseBranch ?? "").trim();
      const mergeMethod = String(input.payload.mergeMethod ?? "squash");
      if (!Number.isInteger(prNumber) || prNumber <= 0 || !expectedHeadSha || !baseBranch) {
        throw invalid("invalid_merge_proposal", "Merge proposal requires prNumber, expectedHeadSha, and baseBranch.");
      }
      if (!["squash", "merge", "rebase"].includes(mergeMethod)) {
        throw invalid("invalid_merge_method", `Unsupported merge method "${mergeMethod}".`);
      }
      const requiredWorkflows = input.requiredWorkflows ?? (Array.isArray(input.payload.requiredWorkflows) ? (input.payload.requiredWorkflows as RequiredWorkflowSpec[]) : []);
      const ciEval = await this.evaluateOrderCi(orbitId, order.id, expectedHeadSha, requiredWorkflows);
      if (!ciEval.ok) {
        throw conflictWith("trusted_ci_required", `Cannot propose merge: ${ciEval.problems.join(" ")}`);
      }
      normalizedPayload.requiredWorkflows = requiredWorkflows;
    }

    const actionKind = OPERATION_TO_ACTION[input.operationKind];
    const proposalId = randomUUID();
    const now = new Date();
    const at = now.toISOString();
    const ttlSeconds = Math.max(60, Math.min(input.ttlSeconds ?? DEFAULT_PROPOSAL_TTL_SECONDS, 7 * 24 * 60 * 60));
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();

    const operationDigest = createHash("sha256")
      .update(
        canonicalJson({
          orderId: order.id,
          actionKind,
          operationKind: input.operationKind,
          environment: input.environment,
          providerTarget: input.providerTarget,
          payload: normalizedPayload,
          preconditions: input.preconditions ?? {},
        }),
      )
      .digest("hex");

    const boundParams = fingerprintParamsFor({
      id: proposalId,
      actionKind,
      environment: input.environment,
      providerTarget: input.providerTarget,
      operationDigest,
      payload: normalizedPayload,
    });

    // Enforce live account policy at proposal time for production boundaries: under the default policy (`effect: "deny"`),
    // actual production execution stays closed until the owner explicitly authorizes `require_approval` in policy!
    if (actionKind === "deployment.production" || actionKind === "database.production.migrate") {
      const policyCheck = await this.policy.decide(systemContext("factory-external-effects", orbitId), {
        action: actionKind,
        resource: input.providerTarget,
        environment: asEnvironment(input.environment),
        scope: "ACCOUNT_EMPLOYEE",
        params: boundParams,
      });
      if (policyCheck.verdict === "deny") {
        throw refused(
          "production_policy_denied",
          `Account policy currently denies ${actionKind} (${policyCheck.reasonCodes.join(", ") || "deny"}); explicit policy authorization and per-action approval are required.`,
        );
      }
    }

    const fingerprint = fingerprintOf(actionKind, asEnvironment(input.environment), boundParams, sha256);

    let proposal!: ExternalProposalRecord;
    await this.governance.command(actor, "factory.external_effect.propose", proposalId, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", proposalId, { account: orbitId, order: order.id });
      else await this.governance.holdChain(actor);

      try {
        const row = await this.db.one(
          `INSERT INTO factory.external_proposals (
             id, account_id, order_id, action_kind, operation_kind, environment, provider_target,
             operation_digest, payload, preconditions, approval_key, fingerprint, state,
             expires_at, requested_by, employee_id, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9::jsonb, $10::jsonb, NULL, $11, 'proposed',
             $12, $13, $14, $15, $15
           ) RETURNING *`,
          [
            proposalId,
            orbitId,
            order.id,
            actionKind,
            input.operationKind,
            input.environment,
            input.providerTarget,
            operationDigest,
            jsonParam(normalizedPayload),
            jsonParam(input.preconditions ?? {}),
            fingerprint,
            expiresAt,
            actor.command.actor,
            order.employeeId,
            at,
          ],
        );
        proposal = proposalOf(row as Row);
      } catch (err) {
        if (pgCode(err) === UNIQUE_VIOLATION) {
          throw conflictWith("duplicate_external_proposal", "An identical normalized external proposal already exists for this order.");
        }
        throw err;
      }

      await this.outbox.append(actor.command, [
        {
          type: "FactoryExternalEffectSettled",
          aggregateType: "factory_effect",
          aggregateId: proposal.id,
          aggregateVersion: 1,
          missionId: order.missionId,
          payload: {
            phase: "proposed",
            proposalId: proposal.id,
            orderId: order.id,
            actionKind,
            operationKind: input.operationKind,
            providerTarget: input.providerTarget,
            operationDigest,
            fingerprint,
          },
        },
      ]);
    });

    // Always request explicit owner governance approval (never bypassed by broad connector policies!).
    const govCtx = actor.owner !== null ? contextOf(actor.owner) : systemContext("factory-external-effects", orbitId);
    const approval = await this.approvals.request(govCtx, {
      action: actionKind,
      environment: input.environment,
      fingerprint,
      params: {
        proposalId: proposal.id,
        orderId: order.id,
        operationKind: input.operationKind,
        providerTarget: input.providerTarget,
        operationDigest,
        ...boundParams,
      },
      summary:
        input.summary ??
        `Software Factory ${input.operationKind} on ${input.providerTarget} (${input.environment}) [order ${order.id.slice(0, 8)}]`,
      decisionId: null,
      workspaceId: null,
      agentId: order.employeeId,
      runId: null,
      change: null,
    });

    const updated = await this.db.one(
      `UPDATE factory.external_proposals
          SET approval_key = $3, state = 'approval_requested', updated_at = $4
        WHERE account_id = $1 AND id = $2
        RETURNING *`,
      [orbitId, proposal.id, approval.id, new Date().toISOString()],
    );
    proposal = proposalOf(updated as Row);

    return { proposal, approvalId: approval.id, fingerprint };
  }

  // ---- Step 2: Live revalidation before approval consumption -------------------------------------------------------

  private async revalidateApproval(approval: ApprovalRecord): Promise<string | null> {
    const proposalId = String(approval.params.proposalId ?? "");
    const proposal = await this.getProposal(approval.accountId, proposalId);
    if (proposal === null) return "external proposal does not exist";
    if (this.fault) await this.fault("before_consume", { proposalId: proposal.id, approvalId: approval.id });
    if (proposal.state === "cancelled" || proposal.state === "superseded") {
      return `external proposal is ${proposal.state}`;
    }
    if (Date.parse(proposal.expiresAt) <= Date.now()) {
      return "external proposal has expired";
    }

    const pos = await this.factory.position(approval.accountId);
    if (pos === null || pos.suspendedAt !== null) {
      return "Software Factory is suspended";
    }
    if (proposal.employeeId !== null) {
      const emp = await this.employees.get(approval.accountId, proposal.employeeId);
      if (emp === null || emp.data.employment !== "active") {
        return "Software Factory Engineer is no longer active";
      }
      if (this.access !== null) {
        const held = await this.access.ofEmployee(approval.accountId, proposal.employeeId);
        if (held === null || !held.holder.active) {
          return "employee access profile is no longer active";
        }
        const repoId = typeof proposal.payload.repositoryId === "string" ? proposal.payload.repositoryId : null;
        if (repoId !== null) {
          const entry = held.map.repositories.find((r) => r.entry.id === repoId);
          if (entry && entry.access.mode !== "READ_WRITE") {
            return `employee no longer holds READ_WRITE access to repository ${repoId}`;
          }
        }
      }
    }

    const order = await this.factory.getOrder(approval.accountId, proposal.orderId);
    if (order === null) return "Software Work Order no longer exists";
    if (order.missionState === "cancelled" || order.state === "CANCELLED") {
      return "Software Work Order was cancelled";
    }

    // Check live policy (if account policy explicitly denies the action, refuse without spending approval).
    const policyDecision = await this.policy.decide(systemContext("factory-external-effects", approval.accountId), {
      action: proposal.actionKind,
      resource: proposal.providerTarget,
      environment: asEnvironment(proposal.environment),
      scope: "ACCOUNT_EMPLOYEE",
      params: fingerprintParamsFor(proposal),
    });
    if (policyDecision.verdict === "deny") {
      return `live account policy denies ${proposal.actionKind} (${policyDecision.reasonCodes.join(", ") || "deny"})`;
    }

    // Re-check live trusted CI for merge proposals!
    if (proposal.operationKind === "git_merge") {
      const requiredWorkflows = Array.isArray(proposal.payload.requiredWorkflows)
        ? (proposal.payload.requiredWorkflows as RequiredWorkflowSpec[])
        : [];
      const expectedHeadSha = String(proposal.payload.expectedHeadSha ?? "");
      const ciEval = await this.evaluateOrderCi(approval.accountId, proposal.orderId, expectedHeadSha, requiredWorkflows);
      if (!ciEval.ok) {
        return `trusted CI is no longer green: ${ciEval.problems.join(" ")}`;
      }
    }

    // Re-check live remote preconditions (e.g., upstream baseCommit drift, PR head SHA drift, branch protection)!
    const pre = await this.driver.checkPreconditions(proposal);
    if (!pre.ok) {
      return pre.reason ?? "external preconditions no longer hold";
    }

    return null;
  }

  // ---- Step 3: Atomic approval consumption + durable dispatch intent (NO external calls inside DB tx!) -------------

  private async commitDispatchIntent(approval: ApprovalRecord): Promise<ExecutionResult> {
    const proposalId = String(approval.params.proposalId ?? "");
    const proposal = await this.getProposal(approval.accountId, proposalId);
    if (proposal === null) return { ok: false, outcome: "External proposal not found." };

    const intentId = randomUUID();
    const operationKey = `op:${proposal.operationKind}:${proposal.operationDigest.slice(0, 32)}`;
    const at = new Date().toISOString();
    try {
      await this.db.query(
        `INSERT INTO factory.dispatch_intents (
           id, account_id, proposal_id, order_id, approval_key, operation_key,
           state, lease_token, lease_expires_at, valid_until, result_summary, error_detail,
           created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           'pending', NULL, NULL, $7, NULL, NULL,
           $8, $8
         )`,
        [intentId, approval.accountId, proposal.id, proposal.orderId, approval.id, operationKey, proposal.expiresAt, at],
      );
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) {
        return { ok: false, outcome: "A durable dispatch intent already exists for this external proposal." };
      }
      throw err;
    }

    await this.db.query(
      `UPDATE factory.external_proposals SET state = 'dispatched', updated_at = $3 WHERE account_id = $1 AND id = $2`,
      [approval.accountId, proposal.id, at],
    );

    await appendEvents(
      this.db,
      { orbitId: approval.accountId, actor: `approval:${approval.id}`, correlationId: `intent:${intentId}` },
      [
        {
          type: "FactoryExternalEffectSettled",
          aggregateType: "factory_effect",
          aggregateId: intentId,
          aggregateVersion: 1,
          payload: {
            phase: "intent_created",
            intentId,
            proposalId: proposal.id,
            orderId: proposal.orderId,
            approvalKey: approval.id,
            operationKey,
            actionKind: proposal.actionKind,
            operationKind: proposal.operationKind,
          },
        },
      ],
    );

    return { ok: true, outcome: `pending:dispatch_intent:${intentId}` };
  }

  // ---- Step 4: Leased external attempt execution (outside any DB transaction) --------------------------------------

  async dispatchIntent(
    actor: Actor,
    intentId: string,
    opts: { expectedLeaseToken?: string } = {},
  ): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord }> {
    const orbitId = actor.command.orbitId;
    const existing = await this.getIntent(orbitId, intentId);
    if (existing === null) throw missing("Dispatch intent");
    if (this.fault) await this.fault("after_consume_before_dispatch", { intentId: existing.id, proposalId: existing.proposalId });

    if (existing.state !== "pending") {
      throw conflictWith("intent_not_pending", `Dispatch intent ${existing.id} is "${existing.state}" and cannot be dispatched again.`);
    }
    if (Date.parse(existing.validUntil) <= Date.now()) {
      await this.markIntentFailed(orbitId, existing.id, existing.proposalId, "Dispatch intent validity window expired before execution.");
      throw conflictWith("intent_expired", "Dispatch intent validity window expired before execution.");
    }

    const proposal = await this.getProposal(orbitId, existing.proposalId);
    if (proposal === null) throw missing("External proposal");
    if (proposal.state === "cancelled" || proposal.state === "superseded") {
      await this.markIntentCancelled(orbitId, existing.id, "Proposal cancelled before dispatch.");
      throw conflictWith("proposal_cancelled", `Proposal ${proposal.id} was ${proposal.state} before dispatch.`);
    }

    const pos = await this.factory.position(orbitId);
    if (pos === null || pos.suspendedAt !== null) {
      throw conflictWith("factory_suspended", "Software Factory is suspended; pending dispatch cannot start.");
    }

    // Revalidate live preconditions just before acquiring lease!
    const pre = await this.driver.checkPreconditions(proposal);
    if (!pre.ok) {
      await this.markIntentFailed(orbitId, existing.id, proposal.id, pre.reason ?? "Preconditions drifted before dispatch.");
      throw conflictWith("preconditions_drifted", pre.reason ?? "Preconditions drifted before dispatch.");
    }

    const leaseToken = opts.expectedLeaseToken ?? `lease-${randomUUID()}`;
    const now = new Date();
    const at = now.toISOString();
    const leaseExpiresAt = new Date(now.getTime() + LEASE_TTL_MS).toISOString();

    // Atomically acquire lease AND persist the in_flight external_attempts row BEFORE calling the external provider!
    let leasedIntent!: DispatchIntentRecord;
    let attempt!: ExternalAttemptRecord;
    await this.db.tx(async () => {
      const updated = await this.db.one(
        `UPDATE factory.dispatch_intents
            SET state = 'in_flight', lease_token = $3, lease_expires_at = $4, updated_at = $5
          WHERE account_id = $1 AND id = $2 AND state = 'pending'
          RETURNING *`,
        [orbitId, existing.id, leaseToken, leaseExpiresAt, at],
      );
      if (updated === null) {
        throw conflictWith("intent_already_claimed", "Dispatch intent was already claimed by another worker.");
      }
      leasedIntent = intentOf(updated);
      const countRow = await this.db.one(
        "SELECT COALESCE(MAX(attempt_no), 0) AS n FROM factory.external_attempts WHERE account_id = $1 AND intent_id = $2",
        [orbitId, leasedIntent.id],
      );
      const attemptNo = Number(countRow?.n ?? 0) + 1;
      const attemptRow = await this.db.one(
        `INSERT INTO factory.external_attempts (
           id, account_id, intent_id, proposal_id, order_id, attempt_no,
           lease_token, idempotency_token, state, started_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, 'in_flight', $9
         ) RETURNING *`,
        [randomUUID(), orbitId, leasedIntent.id, proposal.id, proposal.orderId, attemptNo, leaseToken, leasedIntent.operationKey, at],
      );
      attempt = attemptOf(attemptRow as Row);
    });

    if (this.fault) {
      try {
        await this.fault("after_attempt_before_send", { intentId: leasedIntent.id, attemptId: attempt.id, leaseToken });
      } catch (err) {
        await this.markAttemptUnknown(orbitId, leasedIntent.id, attempt.id, leaseToken, `Interrupted before provider call: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
        throw err;
      }
    }

    // Call external provider strictly OUTSIDE any DB transaction!
    let outcome: DriverExecuteOutcome;
    try {
      outcome = await this.driver.executeEffect({
        proposal,
        intent: leasedIntent,
        attemptNo: attempt.attemptNo,
        idempotencyToken: attempt.idempotencyToken,
      });
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      const { intent: unkIntent, attempt: unkAttempt } = await this.markAttemptUnknown(
        orbitId,
        leasedIntent.id,
        attempt.id,
        leaseToken,
        `Ambiguous provider exception (requires readback): ${msg}`,
      );
      return { intent: unkIntent, attempt: unkAttempt };
    }

    if (this.fault) {
      try {
        await this.fault("after_provider_before_persist", { intentId: leasedIntent.id, attemptId: attempt.id, leaseToken, outcome });
      } catch (err) {
        await this.markAttemptUnknown(orbitId, leasedIntent.id, attempt.id, leaseToken, `Interrupted after provider response before persistence: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
        throw err;
      }
    }

    // Persist outcome strictly fenced by lease_token (stale lease token CANNOT overwrite state!).
    const persisted = await this.commitAttemptOutcome(actor, proposal, leasedIntent.id, attempt.id, leaseToken, outcome);

    if (this.fault) {
      await this.fault("after_result_before_wake", { intentId: leasedIntent.id, attemptId: attempt.id, state: persisted.intent.state });
    }

    await this.maybeWakeOrder(actor, proposal.orderId, leasedIntent.id, persisted.intent.state);
    return persisted;
  }

  // Commits an external attempt outcome ONLY if the caller still holds the active lease_token.
  async commitAttemptOutcome(
    actor: Actor,
    proposal: ExternalProposalRecord,
    intentId: string,
    attemptId: string,
    leaseToken: string,
    outcome: DriverExecuteOutcome,
  ): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord }> {
    const orbitId = actor.command.orbitId;
    const endedAt = new Date().toISOString();

    // Verify remote tree & base commit fidelity for PR / push reconstruction!
    if (
      outcome.status === "confirmed" &&
      (proposal.operationKind === "pull_request" || proposal.operationKind === "git_push")
    ) {
      const expectedTree = String(proposal.payload.candidateTree ?? "");
      const expectedBase = String(proposal.payload.baseCommit ?? "");
      if (expectedTree && outcome.remoteTree && outcome.remoteTree !== expectedTree) {
        outcome = {
          status: "failed",
          reason: `Remote reconstructed tree (${outcome.remoteTree.slice(0, 12)}) does not match pinned candidateTree (${expectedTree.slice(0, 12)}).`,
          providerPayload: outcome.providerPayload,
        };
      } else if (expectedBase && outcome.baseCommit && outcome.baseCommit !== expectedBase) {
        outcome = {
          status: "failed",
          reason: `Remote base commit (${outcome.baseCommit.slice(0, 12)}) does not match pinned baseCommit (${expectedBase.slice(0, 12)}).`,
          providerPayload: outcome.providerPayload,
        };
      }
    }

    let finalIntent!: DispatchIntentRecord;
    let finalAttempt!: ExternalAttemptRecord;
    await this.db.tx(async () => {
      const current = await this.db.one(
        "SELECT * FROM factory.dispatch_intents WHERE account_id = $1 AND id = $2 FOR UPDATE",
        [orbitId, intentId],
      );
      if (current === null) throw missing("Dispatch intent");
      if (String(current.lease_token ?? "") !== leaseToken) {
        throw conflictWith("stale_lease_token", "Attempt lease token is stale and refused to prevent duplicate state mutation.");
      }

      if (outcome.status === "confirmed" && outcome.queued === true) {
        // Queued merge remains in_flight until verified!
        const aRow = await this.db.one(
          `UPDATE factory.external_attempts
              SET state = 'in_flight', remote_ref = $3, remote_sha = $4, remote_tree = $5, provider_payload = $6::jsonb
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, attemptId, outcome.remoteRef, outcome.remoteSha ?? null, outcome.remoteTree ?? null, jsonParam({ ...(outcome.providerPayload ?? {}), queued: true })],
        );
        const iRow = await this.db.one(
          `UPDATE factory.dispatch_intents
              SET state = 'in_flight', result_summary = $3::jsonb, updated_at = $4
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, intentId, jsonParam({ queued: true, remoteRef: outcome.remoteRef, remoteSha: outcome.remoteSha ?? null }), endedAt],
        );
        finalAttempt = attemptOf(aRow as Row);
        finalIntent = intentOf(iRow as Row);
        return;
      }

      if (outcome.status === "confirmed") {
        const aRow = await this.db.one(
          `UPDATE factory.external_attempts
              SET state = 'confirmed', remote_ref = $3, remote_sha = $4, remote_tree = $5, provider_payload = $6::jsonb, ended_at = $7
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, attemptId, outcome.remoteRef, outcome.remoteSha ?? null, outcome.remoteTree ?? null, jsonParam(outcome.providerPayload ?? {}), endedAt],
        );
        const summary = {
          remoteRef: outcome.remoteRef,
          remoteSha: outcome.remoteSha ?? null,
          remoteTree: outcome.remoteTree ?? null,
          baseCommit: outcome.baseCommit ?? null,
          providerPayload: outcome.providerPayload ?? {},
        };
        const iRow = await this.db.one(
          `UPDATE factory.dispatch_intents
              SET state = 'completed', result_summary = $3::jsonb, error_detail = NULL, updated_at = $4
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, intentId, jsonParam(summary), endedAt],
        );
        await this.db.query(
          `UPDATE factory.external_proposals SET state = CASE WHEN state = 'cancelled' THEN state ELSE 'completed' END, updated_at = $3 WHERE account_id = $1 AND id = $2`,
          [orbitId, proposal.id, endedAt],
        );
        finalAttempt = attemptOf(aRow as Row);
        finalIntent = intentOf(iRow as Row);
      } else if (outcome.status === "partial_branch_pushed") {
        const aRow = await this.db.one(
          `UPDATE factory.external_attempts
              SET state = 'unknown', remote_ref = $3, remote_sha = $4, remote_tree = $5, provider_payload = $6::jsonb, ended_at = $7
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, attemptId, outcome.remoteRef, outcome.remoteSha, outcome.remoteTree, jsonParam({ partialBranchPushed: true, baseCommit: outcome.baseCommit, error: outcome.error, ...(outcome.providerPayload ?? {}) }), endedAt],
        );
        const iRow = await this.db.one(
          `UPDATE factory.dispatch_intents
              SET state = 'unknown', result_summary = $3::jsonb, error_detail = $4, updated_at = $5
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, intentId, jsonParam({ partialBranchPushed: true, remoteRef: outcome.remoteRef, remoteSha: outcome.remoteSha, remoteTree: outcome.remoteTree, baseCommit: outcome.baseCommit }), outcome.error.slice(0, 500), endedAt],
        );
        await this.db.query(
          `UPDATE factory.external_proposals SET state = 'reconciling', updated_at = $3 WHERE account_id = $1 AND id = $2`,
          [orbitId, proposal.id, endedAt],
        );
        finalAttempt = attemptOf(aRow as Row);
        finalIntent = intentOf(iRow as Row);
      } else if (outcome.status === "unknown") {
        const aRow = await this.db.one(
          `UPDATE factory.external_attempts
              SET state = 'unknown', provider_payload = $3::jsonb, ended_at = $4
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, attemptId, jsonParam({ reason: outcome.reason, ...(outcome.providerPayload ?? {}) }), endedAt],
        );
        const iRow = await this.db.one(
          `UPDATE factory.dispatch_intents
              SET state = 'unknown', error_detail = $3, updated_at = $4
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, intentId, outcome.reason.slice(0, 500), endedAt],
        );
        await this.db.query(
          `UPDATE factory.external_proposals SET state = 'reconciling', updated_at = $3 WHERE account_id = $1 AND id = $2`,
          [orbitId, proposal.id, endedAt],
        );
        finalAttempt = attemptOf(aRow as Row);
        finalIntent = intentOf(iRow as Row);
      } else {
        const aRow = await this.db.one(
          `UPDATE factory.external_attempts
              SET state = 'failed', provider_payload = $3::jsonb, ended_at = $4
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, attemptId, jsonParam({ reason: outcome.reason, ...(outcome.providerPayload ?? {}) }), endedAt],
        );
        const iRow = await this.db.one(
          `UPDATE factory.dispatch_intents
              SET state = 'failed', error_detail = $3, updated_at = $4
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, intentId, outcome.reason.slice(0, 500), endedAt],
        );
        await this.db.query(
          `UPDATE factory.external_proposals SET state = 'failed', updated_at = $3 WHERE account_id = $1 AND id = $2`,
          [orbitId, proposal.id, endedAt],
        );
        finalAttempt = attemptOf(aRow as Row);
        finalIntent = intentOf(iRow as Row);
      }

      await appendEvents(
        this.db,
        { orbitId, actor: actor.command.actor, correlationId: `intent:${intentId}` },
        [
          {
            type: "FactoryExternalEffectSettled",
            aggregateType: "factory_effect",
            aggregateId: intentId,
            aggregateVersion: finalAttempt.attemptNo + 1,
            payload: {
              phase: finalIntent.state,
              intentId,
              proposalId: proposal.id,
              orderId: proposal.orderId,
              state: finalIntent.state,
              attemptState: finalAttempt.state,
              remoteRef: finalAttempt.remoteRef,
              remoteSha: finalAttempt.remoteSha,
            },
          },
        ],
      );
    });

    return { intent: finalIntent, attempt: finalAttempt };
  }

  // ---- Step 5: Trusted readback reconciliation for UNKNOWN / in_flight intents ------------------------------------

  async reconcileUnknown(
    actor: Actor,
    intentId: string,
  ): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null; action: "confirmed" | "completed_pr" | "needs_human_reconciliation" | "unchanged" }> {
    const orbitId = actor.command.orbitId;
    const intent = await this.getIntent(orbitId, intentId);
    if (intent === null) throw missing("Dispatch intent");
    if (intent.state === "completed") {
      const latest = await this.latestAttempt(orbitId, intent.id);
      return { intent, attempt: latest, action: "unchanged" };
    }
    if (!["unknown", "in_flight", "needs_human_reconciliation"].includes(intent.state)) {
      throw conflictWith("intent_not_reconcilable", `Dispatch intent ${intent.id} is "${intent.state}" and does not need reconciliation.`);
    }

    const proposal = await this.getProposal(orbitId, intent.proposalId);
    if (proposal === null) throw missing("External proposal");
    const latest = await this.latestAttempt(orbitId, intent.id);

    // Note: Read-only readback is PERMITTED even if proposal/order was cancelled or Factory suspended (Section 16.1 Step 6)!
    const readback = await this.driver.readback({ proposal, intent, latestAttempt: latest });
    const at = new Date().toISOString();

    if (readback.outcome === "confirmed") {
      // Verify tree/base fidelity on PR readback too!
      if (proposal.operationKind === "pull_request" || proposal.operationKind === "git_push") {
        const expectedTree = String(proposal.payload.candidateTree ?? "");
        const expectedBase = String(proposal.payload.baseCommit ?? "");
        if ((expectedTree && readback.remoteTree && readback.remoteTree !== expectedTree) || (expectedBase && readback.baseCommit && readback.baseCommit !== expectedBase)) {
          return this.escalateAmbiguous(actor, proposal, intent, latest, "Readback found remote ref whose tree or base commit mismatches pinned candidate.");
        }
      }
      let updatedIntent!: DispatchIntentRecord;
      let updatedAttempt: ExternalAttemptRecord | null = latest;
      await this.db.tx(async () => {
        if (latest !== null) {
          const aRow = await this.db.one(
            `UPDATE factory.external_attempts
                SET state = 'confirmed', remote_ref = $3, remote_sha = $4, remote_tree = $5,
                    provider_payload = $6::jsonb, reconciled_at = $7, reconciled_by = $8, ended_at = COALESCE(ended_at, $7)
              WHERE account_id = $1 AND id = $2 RETURNING *`,
            [orbitId, latest.id, readback.remoteRef, readback.remoteSha ?? null, readback.remoteTree ?? null, jsonParam(readback.providerPayload ?? {}), at, actor.command.actor],
          );
          updatedAttempt = attemptOf(aRow as Row);
        }
        const iRow = await this.db.one(
          `UPDATE factory.dispatch_intents
              SET state = 'completed', result_summary = $3::jsonb, error_detail = NULL, updated_at = $4
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, intent.id, jsonParam({ reconciled: true, remoteRef: readback.remoteRef, remoteSha: readback.remoteSha ?? null, remoteTree: readback.remoteTree ?? null, providerPayload: readback.providerPayload ?? {} }), at],
        );
        updatedIntent = intentOf(iRow as Row);
        await this.db.query(
          `UPDATE factory.external_proposals SET state = CASE WHEN state = 'cancelled' THEN 'cancelled' ELSE 'completed' END, updated_at = $3 WHERE account_id = $1 AND id = $2`,
          [orbitId, proposal.id, at],
        );
        await this.decisions.close(orbitId, `factory:reconcile:${intent.id}`, "resolved", `Reconciled remote effect: ${readback.remoteRef}`, actor.command.actor);
      });
      await this.maybeWakeOrder(actor, proposal.orderId, intent.id, "completed");
      return { intent: updatedIntent, attempt: updatedAttempt, action: "confirmed" };
    }

    if (readback.outcome === "branch_only") {
      const expectedTree = String(proposal.payload.candidateTree ?? "");
      const expectedBase = String(proposal.payload.baseCommit ?? "");
      if (readback.remoteTree !== expectedTree || readback.baseCommit !== expectedBase) {
        return this.escalateAmbiguous(actor, proposal, intent, latest, "Remote branch exists but does not match pinned candidate tree/base; refusing overwrite.");
      }
      // If proposal was cancelled or Factory suspended, surface the remote branch without creating a new PR!
      const pos = await this.factory.position(orbitId);
      if (proposal.state === "cancelled" || pos === null || pos.suspendedAt !== null || !this.driver.completePrFromExistingBranch) {
        return this.escalateAmbiguous(
          actor,
          proposal,
          intent,
          latest,
          `Remote branch ${readback.remoteRef} (${readback.remoteSha.slice(0, 12)}) already exists without PR while ${proposal.state === "cancelled" ? "proposal is cancelled" : "PR completion requires owner confirmation"}.`,
        );
      }
      // Complete ONLY PR creation (never re-push or overwrite the branch!).
      const prOutcome = await this.driver.completePrFromExistingBranch({
        proposal,
        intent,
        remoteBranchRef: readback.remoteRef,
        remoteSha: readback.remoteSha,
        remoteTree: readback.remoteTree,
      });
      if (prOutcome.status === "confirmed") {
        let updatedIntent!: DispatchIntentRecord;
        let updatedAttempt: ExternalAttemptRecord | null = latest;
        await this.db.tx(async () => {
          if (latest !== null) {
            const aRow = await this.db.one(
              `UPDATE factory.external_attempts
                  SET state = 'confirmed', remote_ref = $3, remote_sha = $4, remote_tree = $5,
                      provider_payload = $6::jsonb, reconciled_at = $7, reconciled_by = $8, ended_at = COALESCE(ended_at, $7)
                WHERE account_id = $1 AND id = $2 RETURNING *`,
              [orbitId, latest.id, prOutcome.remoteRef, prOutcome.remoteSha ?? readback.remoteSha, prOutcome.remoteTree ?? readback.remoteTree, jsonParam({ reconciledFromBranchOnly: true, ...(prOutcome.providerPayload ?? {}) }), at, actor.command.actor],
            );
            updatedAttempt = attemptOf(aRow as Row);
          }
          const iRow = await this.db.one(
            `UPDATE factory.dispatch_intents
                SET state = 'completed', result_summary = $3::jsonb, error_detail = NULL, updated_at = $4
              WHERE account_id = $1 AND id = $2 RETURNING *`,
            [orbitId, intent.id, jsonParam({ reconciledFromBranchOnly: true, remoteRef: prOutcome.remoteRef, remoteSha: prOutcome.remoteSha ?? readback.remoteSha, remoteTree: prOutcome.remoteTree ?? readback.remoteTree }), at],
          );
          updatedIntent = intentOf(iRow as Row);
          await this.db.query(`UPDATE factory.external_proposals SET state = 'completed', updated_at = $3 WHERE account_id = $1 AND id = $2`, [orbitId, proposal.id, at]);
          await this.decisions.close(orbitId, `factory:reconcile:${intent.id}`, "resolved", `Reconciled branch & created PR: ${prOutcome.remoteRef}`, actor.command.actor);
        });
        await this.maybeWakeOrder(actor, proposal.orderId, intent.id, "completed");
        return { intent: updatedIntent, attempt: updatedAttempt, action: "completed_pr" };
      }
      return this.escalateAmbiguous(actor, proposal, intent, latest, `Branch ${readback.remoteRef} exists, but PR completion did not confirm (${prOutcome.status}).`);
    }

    // Zero proof (not_found) or multiple matches (ambiguous): NEVER blindly retry! Escalate to Needs me.
    const reason =
      readback.outcome === "ambiguous"
        ? `Multiple matching remote artifacts (${readback.matches}): ${readback.reason}`
        : "Trusted provider readback found no conclusive proof of the remote operation; manual owner verification is required (automatic blind retry is forbidden).";
    return this.escalateAmbiguous(actor, proposal, intent, latest, reason);
  }

  private async escalateAmbiguous(
    actor: Actor,
    proposal: ExternalProposalRecord,
    intent: DispatchIntentRecord,
    latest: ExternalAttemptRecord | null,
    reason: string,
  ): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null; action: "needs_human_reconciliation" }> {
    const orbitId = actor.command.orbitId;
    const at = new Date().toISOString();
    const order = await this.factory.getOrder(orbitId, proposal.orderId);
    let updatedIntent!: DispatchIntentRecord;
    let updatedAttempt: ExternalAttemptRecord | null = latest;
    await this.db.tx(async () => {
      if (latest !== null) {
        const aRow = await this.db.one(
          `UPDATE factory.external_attempts
              SET state = 'ambiguous', provider_payload = COALESCE(provider_payload, '{}'::jsonb) || $3::jsonb, ended_at = COALESCE(ended_at, $4)
            WHERE account_id = $1 AND id = $2 RETURNING *`,
          [orbitId, latest.id, jsonParam({ reconciliationNote: reason }), at],
        );
        updatedAttempt = attemptOf(aRow as Row);
      }
      const iRow = await this.db.one(
        `UPDATE factory.dispatch_intents
            SET state = 'needs_human_reconciliation', error_detail = $3, updated_at = $4
          WHERE account_id = $1 AND id = $2 RETURNING *`,
        [orbitId, intent.id, reason.slice(0, 500), at],
      );
      updatedIntent = intentOf(iRow as Row);
      await this.db.query(
        `UPDATE factory.external_proposals SET state = 'reconciling', updated_at = $3 WHERE account_id = $1 AND id = $2`,
        [orbitId, proposal.id, at],
      );
      if (order !== null) {
        await this.decisions.open({
          orbitId,
          kind: "reconciliation",
          missionId: order.missionId,
          assignmentId: order.rootAssignmentId,
          title: `Reconcile ${proposal.operationKind} on ${proposal.providerTarget}`,
          reason,
          waiting: `intent:${intent.id}`,
          deadline: null,
          pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null },
          dedupKey: `factory:reconcile:${intent.id}`,
        });
      }
    });
    return { intent: updatedIntent, attempt: updatedAttempt, action: "needs_human_reconciliation" };
  }

  // ---- Step 6: Cancellation & revocation (halt pending, keep read-only reconciliation for in-flight) ---------------

  async cancelProposal(actor: Actor, proposalId: string, reason: string): Promise<{ proposal: ExternalProposalRecord; intent: DispatchIntentRecord | null }> {
    const orbitId = actor.command.orbitId;
    const proposal = await this.getProposal(orbitId, proposalId);
    if (proposal === null) throw missing("External proposal");
    const at = new Date().toISOString();

    let updatedProposal!: ExternalProposalRecord;
    let updatedIntent: DispatchIntentRecord | null = null;
    await this.governance.command(actor, "factory.external_effect.cancel", proposal.id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", proposal.id, { account: orbitId });
      else await this.governance.holdChain(actor);

      const intentRow = await this.db.one(
        "SELECT * FROM factory.dispatch_intents WHERE account_id = $1 AND proposal_id = $2 FOR UPDATE",
        [orbitId, proposal.id],
      );
      let nextProposalState: ExternalProposalRecord["state"] = "cancelled";
      if (intentRow !== null) {
        const currentIntent = intentOf(intentRow);
        if (currentIntent.state === "pending") {
          const r = await this.db.one(
            `UPDATE factory.dispatch_intents SET state = 'cancelled', error_detail = $3, updated_at = $4 WHERE account_id = $1 AND id = $2 RETURNING *`,
            [orbitId, currentIntent.id, reason.slice(0, 500), at],
          );
          updatedIntent = intentOf(r as Row);
        } else {
          // In-flight / unknown / completed remote effect: NEVER hide it! Keep reconciliation open.
          updatedIntent = currentIntent;
          if (currentIntent.state === "in_flight" || currentIntent.state === "unknown" || currentIntent.state === "needs_human_reconciliation") {
            nextProposalState = "reconciling";
          }
        }
      }
      const pRow = await this.db.one(
        `UPDATE factory.external_proposals SET state = $3, updated_at = $4 WHERE account_id = $1 AND id = $2 RETURNING *`,
        [orbitId, proposal.id, nextProposalState, at],
      );
      updatedProposal = proposalOf(pRow as Row);
    });

    return { proposal: updatedProposal, intent: updatedIntent };
  }

  // ---- Trusted CI receipts & evaluation (Section 15; Scenario I) ---------------------------------------------------

  async recordCiReceipt(actor: Actor, orderId: string, input: RecordCiReceiptInput): Promise<CiReceiptRecord & { id: string; observedAt: string }> {
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    if (!input.headSha.trim() || !input.workflowKey.trim() || !input.runKey.trim()) {
      throw invalid("invalid_ci_receipt", "headSha, workflowKey, and runKey are required.");
    }
    const id = randomUUID();
    const at = new Date().toISOString();

    await this.governance.command(actor, "factory.ci.record", id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", id, { account: orbitId, order: order.id });
      else await this.governance.holdChain(actor);
      await this.db.query(
        `INSERT INTO factory.ci_receipts (
           id, account_id, order_id, repository_ref, head_sha, trusted_provider,
           workflow_key, workflow_revision, run_key, attempt_no, conclusion, trusted, rejection_reason, observed_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12, $13, $14
         ) ON CONFLICT (account_id, order_id, head_sha, workflow_key, run_key, attempt_no)
           DO UPDATE SET conclusion = excluded.conclusion, trusted = excluded.trusted,
                         rejection_reason = excluded.rejection_reason, observed_at = excluded.observed_at`,
        [
          id,
          orbitId,
          order.id,
          input.repositoryRef,
          input.headSha,
          input.trustedProvider,
          input.workflowKey,
          input.workflowRevision,
          input.runKey,
          input.attemptNo,
          input.conclusion,
          input.trusted,
          input.rejectionReason ?? null,
          at,
        ],
      );
    });

    return {
      id,
      headSha: input.headSha,
      trustedProvider: input.trustedProvider,
      workflowKey: input.workflowKey,
      workflowRevision: input.workflowRevision,
      runKey: input.runKey,
      attemptNo: input.attemptNo,
      conclusion: input.conclusion,
      trusted: input.trusted,
      observedAt: at,
    };
  }

  async listCiReceipts(orbitId: string, orderId: string): Promise<(CiReceiptRecord & { id: string; repositoryRef: string; observedAt: string })[]> {
    const rows = await this.db.query(
      "SELECT * FROM factory.ci_receipts WHERE account_id = $1 AND order_id = $2 ORDER BY observed_at DESC, attempt_no DESC",
      [orbitId, orderId],
    );
    return rows.map((r) => ({
      id: str(r.id),
      repositoryRef: str(r.repository_ref),
      headSha: str(r.head_sha),
      trustedProvider: str(r.trusted_provider),
      workflowKey: str(r.workflow_key),
      workflowRevision: str(r.workflow_revision),
      runKey: str(r.run_key),
      attemptNo: Number(r.attempt_no),
      conclusion: str(r.conclusion) as CiReceiptRecord["conclusion"],
      trusted: Boolean(r.trusted),
      observedAt: iso(r.observed_at),
    }));
  }

  async evaluateOrderCi(
    orbitId: string,
    orderId: string,
    expectedHeadSha: string,
    requiredWorkflows: readonly RequiredWorkflowSpec[],
  ): Promise<CiGateEvaluation> {
    const receipts = await this.listCiReceipts(orbitId, orderId);
    return evaluateTrustedCi({ expectedHeadSha, requiredWorkflows, receipts });
  }

  // ---- Queries & internal helpers ----------------------------------------------------------------------------------

  async getProposal(orbitId: string, proposalId: string): Promise<ExternalProposalRecord | null> {
    if (!proposalId) return null;
    const row = await this.db.one("SELECT * FROM factory.external_proposals WHERE account_id = $1 AND id = $2", [orbitId, proposalId]);
    return row === null ? null : proposalOf(row);
  }

  async listProposalsForOrder(orbitId: string, orderId: string): Promise<ExternalProposalRecord[]> {
    const rows = await this.db.query("SELECT * FROM factory.external_proposals WHERE account_id = $1 AND order_id = $2 ORDER BY created_at DESC", [orbitId, orderId]);
    return rows.map(proposalOf);
  }

  async getIntent(orbitId: string, intentId: string): Promise<DispatchIntentRecord | null> {
    const row = await this.db.one("SELECT * FROM factory.dispatch_intents WHERE account_id = $1 AND id = $2", [orbitId, intentId]);
    return row === null ? null : intentOf(row);
  }

  async getIntentByProposal(orbitId: string, proposalId: string): Promise<DispatchIntentRecord | null> {
    const row = await this.db.one("SELECT * FROM factory.dispatch_intents WHERE account_id = $1 AND proposal_id = $2", [orbitId, proposalId]);
    return row === null ? null : intentOf(row);
  }

  async listAttempts(orbitId: string, intentId: string): Promise<ExternalAttemptRecord[]> {
    const rows = await this.db.query("SELECT * FROM factory.external_attempts WHERE account_id = $1 AND intent_id = $2 ORDER BY attempt_no ASC", [orbitId, intentId]);
    return rows.map(attemptOf);
  }

  async latestAttempt(orbitId: string, intentId: string): Promise<ExternalAttemptRecord | null> {
    const row = await this.db.one("SELECT * FROM factory.external_attempts WHERE account_id = $1 AND intent_id = $2 ORDER BY attempt_no DESC LIMIT 1", [orbitId, intentId]);
    return row === null ? null : attemptOf(row);
  }

  // Helper for tests/maintenance to reclaim an expired in_flight attempt into UNKNOWN before readback.
  async reclaimExpiredInFlight(orbitId: string, intentId: string): Promise<DispatchIntentRecord | null> {
    const at = new Date().toISOString();
    const row = await this.db.one(
      `UPDATE factory.dispatch_intents
          SET state = 'unknown', error_detail = COALESCE(error_detail, 'In-flight attempt reclaimed after crash/lease expiry.'), updated_at = $3
        WHERE account_id = $1 AND id = $2 AND state = 'in_flight'
        RETURNING *`,
      [orbitId, intentId, at],
    );
    if (row !== null) {
      await this.db.query(
        `UPDATE factory.external_attempts SET state = 'unknown', ended_at = COALESCE(ended_at, $3) WHERE account_id = $1 AND intent_id = $2 AND state = 'in_flight'`,
        [orbitId, intentId, at],
      );
    }
    return row === null ? null : intentOf(row);
  }

  private async markAttemptUnknown(
    orbitId: string,
    intentId: string,
    attemptId: string,
    leaseToken: string,
    reason: string,
  ): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord }> {
    const at = new Date().toISOString();
    let intent!: DispatchIntentRecord;
    let attempt!: ExternalAttemptRecord;
    await this.db.tx(async () => {
      const aRow = await this.db.one(
        `UPDATE factory.external_attempts SET state = 'unknown', provider_payload = $4::jsonb, ended_at = $5
          WHERE account_id = $1 AND id = $2 AND lease_token = $3 RETURNING *`,
        [orbitId, attemptId, leaseToken, jsonParam({ reason }), at],
      );
      const iRow = await this.db.one(
        `UPDATE factory.dispatch_intents SET state = 'unknown', error_detail = $4, updated_at = $5
          WHERE account_id = $1 AND id = $2 AND lease_token = $3 RETURNING *`,
        [orbitId, intentId, leaseToken, reason.slice(0, 500), at],
      );
      attempt = attemptOf(aRow as Row);
      intent = intentOf(iRow as Row);
      await this.db.query(`UPDATE factory.external_proposals SET state = 'reconciling', updated_at = $3 WHERE account_id = $1 AND id = $2`, [orbitId, intent.proposalId, at]);
    });
    return { intent, attempt };
  }

  private async markIntentFailed(orbitId: string, intentId: string, proposalId: string, reason: string): Promise<void> {
    const at = new Date().toISOString();
    await this.db.tx(async () => {
      await this.db.query(`UPDATE factory.dispatch_intents SET state = 'failed', error_detail = $3, updated_at = $4 WHERE account_id = $1 AND id = $2`, [orbitId, intentId, reason.slice(0, 500), at]);
      await this.db.query(`UPDATE factory.external_proposals SET state = 'failed', updated_at = $3 WHERE account_id = $1 AND id = $2`, [orbitId, proposalId, at]);
    });
  }

  private async markIntentCancelled(orbitId: string, intentId: string, reason: string): Promise<void> {
    await this.db.query(`UPDATE factory.dispatch_intents SET state = 'cancelled', error_detail = $3, updated_at = $4 WHERE account_id = $1 AND id = $2`, [orbitId, intentId, reason.slice(0, 500), new Date().toISOString()]);
  }

  private async maybeWakeOrder(actor: Actor, orderId: string, intentId: string, intentState: string): Promise<void> {
    if (intentState !== "completed") return;
    const latest = await this.factory.latestCheckpoint(actor.command.orbitId, orderId);
    if (latest !== null && latest.waitingReason !== null && latest.externalOpRef === intentId) {
      await this.orchestrator.wakeFromWaiting(actor, orderId, {
        expectedWaitingReason: latest.waitingReason,
        nextStage: latest.stage,
        completedStep: `external_effect_completed:${intentId.slice(0, 8)}`,
      });
    }
  }
}
