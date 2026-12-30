// The Factory's side of the slot an employee's connectors ask (modules/employee-access/factory-pr-gate.port.ts): whose a
// pull request is, and the change of an attempt's work tree as a patch.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import { FactoryPrGateSlot, type FactoryPrGate, type PullRequestAsk, type WorkspacePatchAsk, type WorkspacePatchResult } from "../../../modules/employee-access/factory-pr-gate.port.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import type { ToolAnswer } from "../../execution/application/tools.service.js";
import { PullRequestProposals } from "./pull-request-proposals.service.js";
import { WorkspacePatches } from "./workspace-patch.js";

@Injectable()
export class FactoryPrGateAdapter implements FactoryPrGate, OnModuleInit {
  constructor(
    @Inject(FactoryPrGateSlot) private readonly slot: FactoryPrGateSlot,
    @Inject(PullRequestProposals) private readonly proposals: PullRequestProposals,
    @Inject(WorkspacePatches) private readonly patches: WorkspacePatches,
  ) {}

  onModuleInit(): void {
    this.slot.fill(this);
  }

  propose(ctx: GovernanceContext, orbitId: string, employeeId: string, scope: RunToolScope, ask: PullRequestAsk): Promise<ToolAnswer | null> {
    return this.proposals.propose(ctx, orbitId, employeeId, scope, ask);
  }

  extractWorkspacePatch(scope: RunToolScope, ask: WorkspacePatchAsk): Promise<WorkspacePatchResult> {
    return this.patches.extract(scope, ask);
  }
}
