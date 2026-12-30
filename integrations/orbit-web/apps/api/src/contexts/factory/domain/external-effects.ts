// WHAT THE FACTORY DOES OUTSIDE ORBIT WEB, as it is written down (Factory domain, pure; ADR 0065 §§15, 16.1; ADR 0067 F8).
//
//   a proposal   one exact thing to be done out there, whole and never changed again: what is decided on
//   an intent    that proposal let go: a person's approval spent on it, or the policy and the project's own word
//   an attempt   one try of one step of it, written down before anybody out there is asked
//
// A write has three outcomes: done, not done, not known. What is not known is read back at its provider, never sent again.
import type { DeliveryTarget } from "@orbit-web/contracts";
import { digestOf, type ActionKind, type Environment, type Sha256 } from "@orbit-web/governance-core";

export type ExternalOperationKind =
  | "pull_request"
  | "git_merge"
  | "staging_deploy"
  | "db_external_write"
  | "production_deploy"
  | "production_migrate"
  | "rollback";

// The steps of an intent. A pull request is two writes: its branch, then itself. Anything else is one.
export type EffectStep = "effect" | "branch" | "pull_request";

export type ProposalState = "proposed" | "approval_requested" | "dispatched" | "reconciling" | "completed" | "failed" | "cancelled" | "superseded";
export type IntentState = "pending" | "in_flight" | "unknown" | "completed" | "failed" | "cancelled" | "needs_human_reconciliation";
export type AttemptState = "in_flight" | "unknown" | "confirmed" | "failed" | "ambiguous";

// Something of it may stand out there: it was sent, and it is not known to have come to nothing.
export const MAY_STAND: readonly IntentState[] = ["in_flight", "unknown", "needs_human_reconciliation", "completed"];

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
  readonly state: ProposalState;
  readonly expiresAt: string;
  readonly requestedBy: string;
  readonly employeeId: string | null;
  // Whose attempt proposed it (null: no attempt did), and the project's binding as it was then.
  readonly runId: string | null;
  readonly bindingId: string | null;
  readonly bindingRevision: number | null;
  // Of a pull request: the company's repository, its branch, and the one commit that branch is made at.
  readonly repositoryId: string | null;
  readonly headBranch: string | null;
  readonly headCommit: string | null;
  // Let go without a person's approval, and the policy's decision it stands on.
  readonly automatic: boolean;
  readonly decisionKey: string | null;
  readonly cancelledAt: string | null;
  readonly endedReason: string | null;
  readonly supersededBy: string | null;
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
  readonly state: IntentState;
  readonly step: EffectStep;
  readonly branchAt: string | null;
  // When Orbit Web takes it up by itself (null: it does not).
  readonly dueAt: string | null;
  readonly tries: number;
  readonly leaseToken: string | null;
  readonly leaseExpiresAt: string | null;
  readonly validUntil: string;
  // When somebody let it go last: how often the Factory had been suspended, and the revision its project's rules were at (0:
  // its work names no project).
  readonly suspendedCount: number;
  readonly bindingRevision: number;
  readonly resultSummary: Record<string, unknown> | null;
  readonly errorDetail: string | null;
  readonly version: number;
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
  readonly step: EffectStep;
  readonly leaseToken: string;
  readonly idempotencyToken: string;
  readonly state: AttemptState;
  readonly remoteRef: string | null;
  readonly remoteSha: string | null;
  readonly remoteTree: string | null;
  readonly providerPayload: Record<string, unknown> | null;
  readonly reconciledAt: string | null;
  readonly reconciledBy: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

export const OPERATION_TO_ACTION: Record<ExternalOperationKind, ActionKind> = {
  pull_request: "repository.pull_request",
  git_merge: "repository.merge",
  staging_deploy: "deployment.staging",
  db_external_write: "database.external.write",
  production_deploy: "deployment.production",
  production_migrate: "database.production.migrate",
  rollback: "deployment.rollback",
};

export const TARGET_ALLOWED_OPERATIONS: Record<DeliveryTarget, readonly ExternalOperationKind[]> = {
  LOCAL_VERIFIED: [],
  PR_VERIFIED: ["pull_request"],
  STAGING_VERIFIED: ["pull_request", "git_merge", "staging_deploy", "rollback", "db_external_write"],
  PRODUCTION_VERIFIED: ["pull_request", "git_merge", "staging_deploy", "production_deploy", "production_migrate", "rollback", "db_external_write"],
};

const ENVIRONMENTS: readonly Environment[] = ["unknown", "local", "test", "development", "staging", "production"];

export const asEnvironment = (env: string): Environment => ((ENVIRONMENTS as readonly string[]).includes(env) ? (env as Environment) : "unknown");

export const firstStepOf = (kind: ExternalOperationKind): EffectStep => (kind === "pull_request" ? "branch" : "effect");

// A key the provider could tell two sendings of one attempt's write by. It holds the proposal's id: the same content
// proposed again after it came to nothing is another operation.
export const operationKeyOf = (p: Pick<ExternalProposalRecord, "operationKind" | "id">): string => `op:${p.operationKind}:${p.id}`;

// What a proposal is, in one value: of its content as it is kept, and of nothing that changes afterwards.
export const operationDigestOf = (p: Pick<ExternalProposalRecord, "orderId" | "actionKind" | "operationKind" | "environment" | "providerTarget" | "payload" | "preconditions">, sha256: Sha256): string =>
  digestOf({ orderId: p.orderId, actionKind: p.actionKind, operationKind: p.operationKind, environment: p.environment, providerTarget: p.providerTarget, payload: p.payload, preconditions: p.preconditions }, sha256);

// What an approval is bound to, by action (governance-core's vocabulary names each action's parameters).
export function fingerprintParamsFor(proposal: Pick<ExternalProposalRecord, "id" | "actionKind" | "environment" | "providerTarget" | "operationDigest" | "payload">): Record<string, string | number | boolean> {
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
