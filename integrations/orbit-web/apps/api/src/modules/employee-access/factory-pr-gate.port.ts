// WHERE THE FACTORY MEETS AN EMPLOYEE'S CONNECTORS (employee-access module, a port; ADR 0065 §§14, 15; ADR 0067 F8). The
// pull request tools are the same for every employee. An attempt of the Software Factory's work order is the Factory's own
// matter: its pull request is proposed, decided, carried out and followed there, and by nobody else -- so there is one way
// for it, whichever tool asked. The other employees' pull requests stay the connectors' (connector-writes.ts).
//
// The office fills the slot when it starts, so that this module needs nothing of the Factory's. Unfilled, no attempt is an
// order's.
import { Injectable } from "@nestjs/common";
import type { AccessConnector } from "@orbit-web/contracts";
import type { RunToolScope } from "../../contexts/execution/application/connector-tools.port.js";
import type { ToolAnswer } from "../../contexts/execution/application/tools.service.js";
import type { GovernanceContext } from "../auth/principal.js";

// What an employee asked its connector's tool for, checked for its shape alone.
export interface PullRequestAsk {
  readonly connector: AccessConnector;
  // GitHub: the owner and the repository. Azure DevOps: the organization, the project and the repository.
  readonly owner: string;
  readonly project: string | null;
  readonly repository: string;
  // Null: wherever its project says, or else the repository's default branch.
  readonly baseBranch: string | null;
  readonly headBranch: string;
  readonly title: string;
  readonly body: string;
  readonly commitMessage: string;
  readonly draft: boolean;
  // Where the change is: a clone in the attempt's work tree (or a task of the Orbit engine's there), or the patch itself.
  readonly repositoryLeaf: string | null;
  readonly orbitTaskId: string | null;
  readonly patch: string | null;
}

export interface WorkspacePatchAsk {
  readonly repositoryLeaf: string;
  readonly baseBranch: string | null;
  readonly orbitTaskId?: string | null;
}

export type WorkspacePatchResult = { readonly ok: true; readonly patch: string } | { readonly ok: false; readonly message: string };

export interface FactoryPrGate {
  // Null: the attempt is no work order's, and the connector goes on with it.
  propose(ctx: GovernanceContext, orbitId: string, employeeId: string, scope: RunToolScope, ask: PullRequestAsk): Promise<ToolAnswer | null>;
  // The committed change of a clone in an attempt's work tree, as a patch: any employee's.
  extractWorkspacePatch(scope: RunToolScope, ask: WorkspacePatchAsk): Promise<WorkspacePatchResult>;
}

export const FACTORY_PR_GATE = Symbol("FACTORY_PR_GATE");

@Injectable()
export class FactoryPrGateSlot implements FactoryPrGate {
  private filled: FactoryPrGate | null = null;

  fill(gate: FactoryPrGate): void {
    this.filled = gate;
  }

  propose(ctx: GovernanceContext, orbitId: string, employeeId: string, scope: RunToolScope, ask: PullRequestAsk): Promise<ToolAnswer | null> {
    return this.filled === null ? Promise.resolve(null) : this.filled.propose(ctx, orbitId, employeeId, scope, ask);
  }

  extractWorkspacePatch(scope: RunToolScope, ask: WorkspacePatchAsk): Promise<WorkspacePatchResult> {
    if (this.filled === null) return Promise.resolve({ ok: false, message: "Workspace patch extraction is not configured on this installation; provide `patch` directly." });
    return this.filled.extractWorkspacePatch(scope, ask);
  }
}
