// SOFTWARE FACTORY PR GATE PORT & SLOT (employee-access module; ADR 0065 §§14, 15):
// Decouples EmployeeAccessModule (ConnectorBroker / ConnectorWrites) from Factory internals using the same
// Slot pattern as MailboxAccessSlot (zero circular module dependencies). OfficeModule fills the slot on startup.
import { Injectable } from "@nestjs/common";
import type { RunToolScope } from "../../contexts/execution/application/connector-tools.port.js";

export type FactoryPrPrecheckResult =
  | { readonly isFactoryOrder: false; readonly ok: true }
  | {
      readonly isFactoryOrder: true;
      readonly ok: true;
      readonly orderId: string;
      readonly verifiedCandidateTree: string;
      readonly verifiedBaseCommit: string | null;
      readonly verificationSummary: string;
      readonly autoExecuteVerifiedPr?: boolean;
    }
  | {
      readonly isFactoryOrder: true;
      readonly ok: false;
      readonly code: string;
      readonly message: string;
    };

export type WorkspacePatchResult =
  | { readonly ok: true; readonly patch: string; readonly headBranch: string }
  | { readonly ok: false; readonly message: string };

export interface FactoryPrGate {
  checkBeforePullRequest(
    orbitId: string,
    assignmentId: string,
    input: { repository: string; headBranch: string; baseBranch: string | null },
  ): Promise<FactoryPrPrecheckResult>;
  verifyReconstructedTree(
    orbitId: string,
    orderId: string,
    reconstructedTree: string | null,
    expectedVerifiedTree: string,
  ): Promise<{ ok: true } | { ok: false; message: string }>;
  extractWorkspacePatch(
    scope: RunToolScope,
    input: { repositoryLeaf: string; baseBranch: string | null; headBranch: string; orbitTaskId?: string | null },
  ): Promise<WorkspacePatchResult>;
  onPullRequestProposed(
    orbitId: string,
    orderId: string,
    info: { approvalId: string; target: string; headBranch: string; baseBranch: string; candidateTree: string | null; fence?: number; runtime?: string | null },
  ): Promise<void>;
  onPullRequestExecuted(
    orbitId: string,
    orderId: string,
    info: {
      approvalId: string;
      ok: boolean;
      outcome: string;
      prUrl: string | null;
      target?: string;
      headBranch?: string;
      baseBranch?: string;
      title?: string;
      candidateTree?: string | null;
    },
  ): Promise<void>;
}

export const FACTORY_PR_GATE = Symbol("FACTORY_PR_GATE");

@Injectable()
export class FactoryPrGateSlot implements FactoryPrGate {
  private filled: FactoryPrGate | null = null;

  fill(gate: FactoryPrGate): void {
    this.filled = gate;
  }

  checkBeforePullRequest(
    orbitId: string,
    assignmentId: string,
    input: { repository: string; headBranch: string; baseBranch: string | null },
  ): Promise<FactoryPrPrecheckResult> {
    if (this.filled === null) return Promise.resolve({ isFactoryOrder: false, ok: true });
    return this.filled.checkBeforePullRequest(orbitId, assignmentId, input);
  }

  verifyReconstructedTree(
    orbitId: string,
    orderId: string,
    reconstructedTree: string | null,
    expectedVerifiedTree: string,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    if (this.filled === null) return Promise.resolve({ ok: true });
    return this.filled.verifyReconstructedTree(orbitId, orderId, reconstructedTree, expectedVerifiedTree);
  }

  extractWorkspacePatch(
    scope: RunToolScope,
    input: { repositoryLeaf: string; baseBranch: string | null; headBranch: string; orbitTaskId?: string | null },
  ): Promise<WorkspacePatchResult> {
    if (this.filled === null) {
      return Promise.resolve({ ok: false, message: "Workspace patch extraction is not configured on this installation; provide `patch` directly." });
    }
    return this.filled.extractWorkspacePatch(scope, input);
  }

  onPullRequestProposed(
    orbitId: string,
    orderId: string,
    info: { approvalId: string; target: string; headBranch: string; baseBranch: string; candidateTree: string | null; fence?: number; runtime?: string | null },
  ): Promise<void> {
    return this.filled === null ? Promise.resolve() : this.filled.onPullRequestProposed(orbitId, orderId, info);
  }

  onPullRequestExecuted(
    orbitId: string,
    orderId: string,
    info: {
      approvalId: string;
      ok: boolean;
      outcome: string;
      prUrl: string | null;
      target?: string;
      headBranch?: string;
      baseBranch?: string;
      title?: string;
      candidateTree?: string | null;
    },
  ): Promise<void> {
    return this.filled === null ? Promise.resolve() : this.filled.onPullRequestExecuted(orbitId, orderId, info);
  }
}
