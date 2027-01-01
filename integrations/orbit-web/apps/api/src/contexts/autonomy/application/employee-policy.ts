// WHAT THE ACCOUNT'S POLICY WOULD SAY OF AN EMPLOYEE'S OWN WORK (0.9.1, ADR 0069): asked by the one evaluation that decides
// it -- the company's rules, its department's, what was narrowed for it alone -- and without deciding. Nothing is recorded
// and nothing may be done because of it: whatever then happens is decided again when it happens.
import { Inject, Injectable } from "@nestjs/common";
import type { ResponsibilityAction } from "@orbit-web/contracts";
import type { Effect, Environment } from "@orbit-web/governance-core";
import type { RunBinding } from "../../../infra/governance/stores.js";
import { contextOf } from "../../../modules/auth/principal.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { employeeAgent } from "../../../modules/governance/run-governance.service.js";
import { autonomyActor, grantOf } from "../../shared/application/commands.js";

export interface Whose {
  id: string;
  // Null: the CEO.
  departmentId: string | null;
}
export interface PolicySays {
  policy: Effect;
  reasonCodes: string[];
}

// The environment each action of an employee's work is decided in, where it is not the usual one.
const ENVIRONMENTS: Partial<Record<ResponsibilityAction, Environment>> = { "connector.write": "development" };

// The binding its attempt would have: what makes the policy answer as it will for the attempt.
const bindingOf = (orbitId: string, e: Whose): RunBinding => ({
  runId: "preview", accountId: orbitId, kind: "assignment", resourceKind: "employee", resourceId: e.id, researchSessionId: null, agentId: employeeAgent(e.id), policyRevision: "", startedBy: "preview", workBranch: null,
  departmentId: e.departmentId, createdAt: "", expiresAt: "", endedAt: null,
});

@Injectable()
export class EmployeePolicy {
  constructor(@Inject(PolicyService) private readonly policy: PolicyService) {}

  // Whether a piece of its own work may begin.
  async begins(orbitId: string, e: Whose): Promise<PolicySays> {
    const actor = autonomyActor(orbitId, e, "preview");
    const d = await this.policy.preview(actor.governance, { action: "autonomy.execute", resource: e.id, scope: "ACCOUNT", ...grantOf(actor) });
    return { policy: d.verdict, reasonCodes: d.reasonCodes };
  }

  // Whether it could do this at its work. `held`: whether it holds what the action needs (null: it needs nothing).
  async atWork(orbitId: string, e: Whose, action: ResponsibilityAction, resource: string, held: boolean | null): Promise<PolicySays> {
    const d = await this.policy.preview(contextOf({ kind: "agent", binding: bindingOf(orbitId, e) }), {
      action, resource, scope: "ACCOUNT_EMPLOYEE", ...(ENVIRONMENTS[action] !== undefined ? { environment: ENVIRONMENTS[action] } : {}), ...(held !== null ? { grant: held ? "held" as const : "not_held" as const } : {}),
    });
    return { policy: d.verdict, reasonCodes: d.reasonCodes };
  }

  // The actions some rule in effect speaks of for particular resources only, for this employee.
  async byResource(orbitId: string, e: Whose): Promise<Set<string>> {
    const [effective, department, overrides] = await Promise.all([this.policy.effective(orbitId), e.departmentId === null ? null : this.policy.departmentEffective(orbitId, e.departmentId), this.policy.overrideList(orbitId)]);
    const own = overrides.filter((o) => o.metadata.level === "employee" && o.metadata.target === e.id).flatMap((o) => o.rules);
    return new Set([...(effective?.constitution.rules ?? []), ...(department?.policy.rules ?? []), ...own].filter((r) => r.resource !== undefined && r.resource !== "*").map((r) => r.action));
  }
}
