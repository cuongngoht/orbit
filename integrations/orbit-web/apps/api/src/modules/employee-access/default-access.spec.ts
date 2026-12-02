// DEFAULT AZURE DEVOPS READ ACCESS AT HIRE: when Azure DevOps is connected, newly hired employees start with
// read-only access to every Azure DevOps repository (subject to connection.manage policy and audited); temporary
// assistants inherit read-only Azure access capped to their engaging lead's live grant (never escalating, never write).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AccessConnector, GrantedRepository, SourceState } from "@orbit-web/contracts";
import type { Actor } from "../../contexts/shared/application/commands.js";
import type { GovernanceContext } from "../auth/principal.js";
import type { AuditService } from "../governance/audit.service.js";
import type { PolicyService } from "../governance/policy.service.js";
import type { SourcesService } from "../sources/sources.module.js";
import { DefaultEmployeeAccessService } from "./default-access.service.js";
import type { ConnectionGrantStore, LiveGrant } from "./grants.store.js";

const ACCOUNT_ID = "00000000-0000-4000-8000-000000000001";
const EMPLOYEE_ID = "00000000-0000-4000-8000-000000000010";
const LEAD_ID = "00000000-0000-4000-8000-000000000020";

const ACTOR = {
  owner: null,
  principal: { kind: "owner", id: "user-1", accountId: ACCOUNT_ID },
  command: { orbitId: ACCOUNT_ID, actor: "owner:user-1", correlationId: "cor-1" },
  governance: { principal: { kind: "owner", id: "user-1", accountId: ACCOUNT_ID }, correlationId: "cor-1" } as unknown as GovernanceContext,
} as unknown as Actor;

interface HarnessOptions {
  azureState?: SourceState["state"];
  throwOnState?: boolean;
  policyVerdict?: "allow" | "deny";
  leadGrants?: Map<AccessConnector, LiveGrant>;
}

function makeService(opts: HarnessOptions = {}) {
  const replaced: Array<{ accountId: string; employeeId: string; connector: AccessConnector; repositories: GrantedRepository[] | null | undefined; by: string; write: boolean }> = [];
  const audited: unknown[] = [];
  const policyAsks: Array<{ action: string; resource: string }> = [];

  const sources = {
    stateOf: async (source: string): Promise<SourceState> => {
      if (opts.throwOnState) throw new Error("az unavailable");
      return { source: source as "azure", state: opts.azureState ?? "connected", account: opts.azureState === "connected" || opts.azureState === undefined ? "octo@fabrikam.example" : null };
    },
  } as unknown as SourcesService;

  const grants = {
    live: async () => opts.leadGrants ?? new Map<AccessConnector, LiveGrant>(),
    replace: async (accountId: string, employeeId: string, connector: AccessConnector, repositories: GrantedRepository[] | null | undefined, by: string, write = false) => {
      replaced.push({ accountId, employeeId, connector, repositories, by, write });
    },
  } as unknown as ConnectionGrantStore;

  const policy = {
    decide: async (_ctx: unknown, ask: { action: string; resource: string }) => {
      policyAsks.push(ask);
      return { verdict: opts.policyVerdict ?? "allow", reasonCodes: [], decisionId: "dec-1" };
    },
  } as unknown as PolicyService;

  const audit = {
    record: async (_ctx: unknown, event: unknown) => {
      audited.push(event);
    },
  } as unknown as AuditService;

  return {
    service: new DefaultEmployeeAccessService(sources, grants, policy, audit),
    replaced,
    audited,
    policyAsks,
  };
}

describe("DefaultEmployeeAccessService", () => {
  test("isAzureConnected returns true only when Azure DevOps is connected, and false when disconnected or unavailable", async () => {
    assert.equal(await makeService({ azureState: "connected" }).service.isAzureConnected(), true);
    assert.equal(await makeService({ azureState: "not_connected" }).service.isAzureConnected(), false);
    assert.equal(await makeService({ azureState: "unavailable" }).service.isAzureConnected(), false);
    assert.equal(await makeService({ throwOnState: true }).service.isAzureConnected(), false);
  });

  test("grantForHire grants read-only access to every Azure DevOps repo and records an audit event when connected and allowed", async () => {
    const { service, replaced, audited, policyAsks } = makeService({ policyVerdict: "allow" });
    await service.grantForHire(ACTOR, EMPLOYEE_ID, true);
    assert.deepEqual(policyAsks, [{ action: "connection.manage", resource: `employee:${EMPLOYEE_ID}:azure`, scope: "ACCOUNT", params: { connection: "azure" } }]);
    assert.deepEqual(replaced, [{ accountId: ACCOUNT_ID, employeeId: EMPLOYEE_ID, connector: "azure", repositories: null, by: "owner:user-1", write: false }]);
    assert.equal(audited.length, 1);
    assert.deepEqual(audited[0], {
      type: "settings.privileged.changed",
      outcome: "authorized",
      data: { setting: "employee_access.azure", value: "every repository (default at hire)", employeeId: EMPLOYEE_ID },
    });
  });

  test("grantForHire does nothing when Azure DevOps is not connected or when policy denies connection.manage", async () => {
    const off = makeService({ policyVerdict: "allow" });
    await off.service.grantForHire(ACTOR, EMPLOYEE_ID, false);
    assert.deepEqual(off.policyAsks, []);
    assert.deepEqual(off.replaced, []);
    assert.deepEqual(off.audited, []);

    const denied = makeService({ policyVerdict: "deny" });
    await denied.service.grantForHire(ACTOR, EMPLOYEE_ID, true);
    assert.equal(denied.policyAsks.length, 1);
    assert.deepEqual(denied.replaced, []);
    assert.deepEqual(denied.audited, []);
  });

  test("grantForAssistant inherits read-only Azure access capped to the engaging lead's scope, never write", async () => {
    const narrowed: GrantedRepository[] = [{ id: "Fabrikam/repo-1", fullName: "Fabrikam/Fiber/Web", owner: "Fabrikam", project: "Fiber", name: "Web" }];
    const withNarrowLead = makeService({
      leadGrants: new Map([["azure", { repositories: narrowed, write: true, grantedAt: "2026-12-01T00:00:00.000Z" }]]),
    });
    await withNarrowLead.service.grantForAssistant(ACTOR, LEAD_ID, EMPLOYEE_ID, true);
    assert.deepEqual(withNarrowLead.replaced, [{ accountId: ACCOUNT_ID, employeeId: EMPLOYEE_ID, connector: "azure", repositories: narrowed, by: "owner:user-1", write: false }]);
    assert.equal(withNarrowLead.audited.length, 1);

    const withAllLead = makeService({
      leadGrants: new Map([["azure", { repositories: null, write: false, grantedAt: "2026-12-01T00:00:00.000Z" }]]),
    });
    await withAllLead.service.grantForAssistant(ACTOR, LEAD_ID, EMPLOYEE_ID, true);
    assert.deepEqual(withAllLead.replaced, [{ accountId: ACCOUNT_ID, employeeId: EMPLOYEE_ID, connector: "azure", repositories: null, by: "owner:user-1", write: false }]);

    const withoutLeadGrant = makeService({ leadGrants: new Map() });
    await withoutLeadGrant.service.grantForAssistant(ACTOR, LEAD_ID, EMPLOYEE_ID, true);
    assert.deepEqual(withoutLeadGrant.replaced, []);

    const disconnected = makeService({
      leadGrants: new Map([["azure", { repositories: null, write: false, grantedAt: "2026-12-01T00:00:00.000Z" }]]),
    });
    await disconnected.service.grantForAssistant(ACTOR, LEAD_ID, EMPLOYEE_ID, false);
    assert.deepEqual(disconnected.replaced, []);
  });
});
