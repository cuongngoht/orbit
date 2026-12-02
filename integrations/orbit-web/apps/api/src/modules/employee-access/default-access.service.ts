// DEFAULT CONNECTOR ACCESS FOR NEW EMPLOYEES: when Azure DevOps is connected on this installation, every newly hired
// employee starts with read-only access to every Azure DevOps repository (`azure.read`, `repositories: null`,
// `write: false`), subject to the account's `connection.manage` policy and recorded in the audit log. A temporary
// assistant inherits read-only Azure access capped to its engaging lead's live grant so it can never escalate above
// its lead. Write access, GitHub and MCP servers stay off until enabled on the employee's Access tab.
import { Inject, Injectable } from "@nestjs/common";
import type { Actor } from "../../contexts/shared/application/commands.js";
import type { DefaultEmployeeAccess } from "../../contexts/workforce/application/default-access.port.js";
import { AuditService } from "../governance/audit.service.js";
import { PolicyService } from "../governance/policy.service.js";
import { SourcesService } from "../sources/sources.module.js";
import { ConnectionGrantStore } from "./grants.store.js";

@Injectable()
export class DefaultEmployeeAccessService implements DefaultEmployeeAccess {
  constructor(
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(ConnectionGrantStore) private readonly grants: ConnectionGrantStore,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async isAzureConnected(): Promise<boolean> {
    try {
      return (await this.sources.stateOf("azure")).state === "connected";
    } catch {
      return false;
    }
  }

  async grantForHire(actor: Actor, employeeId: string, azureConnected: boolean): Promise<void> {
    if (!azureConnected) return;
    const decision = await this.policy.decide(actor.governance, {
      action: "connection.manage",
      resource: `employee:${employeeId}:azure`,
      scope: "ACCOUNT",
      params: { connection: "azure" },
    });
    if (decision.verdict !== "allow") return;
    await this.grants.replace(actor.command.orbitId, employeeId, "azure", null, actor.command.actor, false);
    await this.audit.record(actor.governance, {
      type: "settings.privileged.changed",
      outcome: "authorized",
      data: { setting: "employee_access.azure", value: "every repository (default at hire)", employeeId },
    });
  }

  async grantForAssistant(actor: Actor, leadId: string, employeeId: string, azureConnected: boolean): Promise<void> {
    if (!azureConnected) return;
    const leadGrant = (await this.grants.live(actor.command.orbitId, leadId)).get("azure");
    if (leadGrant === undefined) return;
    await this.grants.replace(actor.command.orbitId, employeeId, "azure", leadGrant.repositories, actor.command.actor, false);
    const scopeText = leadGrant.repositories === null ? "every repository (inherited from lead)" : `${leadGrant.repositories.length} repositories (inherited from lead)`;
    await this.audit.record(actor.governance, {
      type: "settings.privileged.changed",
      outcome: "authorized",
      data: { setting: "employee_access.azure", value: scopeText, employeeId },
    });
  }
}
