// WHAT THE ACCOUNT'S POLICY WOULD SAY OF AN EMPLOYEE'S OWN WORK (0.9.1, ADR 0069): asked by the one evaluation that decides
// it -- the company's rules, its department's, what was narrowed for it alone -- and without deciding. Nothing is recorded
// and nothing may be done because of it: whatever then happens is decided again when it happens.
import { Inject, Injectable } from "@nestjs/common";
import { isOutsideAction, modeReaches, type AutonomyActionView, type AutonomyMode, type ResponsibilityAction } from "@orbit-web/contracts";
import type { Effect, Environment } from "@orbit-web/governance-core";
import type { RunBinding } from "../../../infra/governance/stores.js";
import { contextOf } from "../../../modules/auth/principal.js";
import { readable, writable, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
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

export const NOTHING_HELD: AccessMap = { repositories: [], mcpServers: [], mailboxes: [], teams: [] };

// What an action of its work needs the employee to hold (not named here: nothing of the kind).
const HOLDS: Partial<Record<ResponsibilityAction, (m: AccessMap, leads: boolean) => boolean>> = {
  "repository.read": (m) => m.repositories.some((r) => readable(r.access)),
  "tool.connector": (m) => m.repositories.some((r) => readable(r.access)) || m.mcpServers.some((s) => readable(s.access)),
  "connector.write": (m) => m.repositories.some((r) => writable(r.access)),
  "email.read": (m) => m.mailboxes.some((x) => readable(x.access)),
  "email.send": (m) => m.mailboxes.some((x) => writable(x.access)),
  "teams.read": (m) => m.teams.some((t) => readable(t.access)),
  "teams.send": (m) => m.teams.some((t) => writable(t.access)),
  "work.delegate": (_, leads) => leads,
};
// What an action is asked of when nobody says of what: a host nobody named, for a connection; the employee, for the rest.
const ANY_HOST = "example.com:443";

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

  // Each of these actions, as its work would get it now: what its mode and the policy let it, of what it holds of `map`.
  // (`leads`: whether there is anybody it could give a part to.)
  async actions(orbitId: string, e: Whose, map: AccessMap, leads: boolean, mode: AutonomyMode | null, of: readonly ResponsibilityAction[]): Promise<AutonomyActionView[]> {
    const byResource = await this.byResource(orbitId, e);
    return Promise.all(
      of.map(async (action) => {
        const holds = HOLDS[action]?.(map, leads) ?? null;
        const says = await this.atWork(orbitId, e, action, action === "network.egress" ? ANY_HOST : e.id, holds);
        return { action, external: isOutsideAction(action), inMode: modeReaches(mode, action), holds, ...says, byResource: byResource.has(action) };
      }),
    );
  }

  // The actions some rule in effect speaks of for particular resources only, for this employee.
  private async byResource(orbitId: string, e: Whose): Promise<Set<string>> {
    const [effective, department, overrides] = await Promise.all([this.policy.effective(orbitId), e.departmentId === null ? null : this.policy.departmentEffective(orbitId, e.departmentId), this.policy.overrideList(orbitId)]);
    const own = overrides.filter((o) => o.metadata.level === "employee" && o.metadata.target === e.id).flatMap((o) => o.rules);
    return new Set([...(effective?.constitution.rules ?? []), ...(department?.policy.rules ?? []), ...own].filter((r) => r.resource !== undefined && r.resource !== "*").map((r) => r.action));
  }
}
