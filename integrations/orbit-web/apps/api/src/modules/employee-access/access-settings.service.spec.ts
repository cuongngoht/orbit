import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AccessRuleChange, RepositoryCatalogEntry } from "@orbit-web/contracts";
import type { Actor } from "../../contexts/shared/application/commands.js";
import type { Db } from "../../infra/db/db.js";
import { contextOf } from "../auth/principal.js";
import type { AccessHooks } from "../governance/access-hooks.js";
import type { AuditService } from "../governance/audit.service.js";
import type { PolicyService } from "../governance/policy.service.js";
import type { SourcesService } from "../sources/sources.module.js";
import type { AccessRuleChanges } from "./access-rules.js";
import { AccessSettingsService } from "./access-settings.service.js";
import type { AccessStore, RuleSubject } from "./access.store.js";
import type { EffectiveAccessService } from "./effective-access.service.js";
import type { ConversationAccess, MailboxAccess } from "./granted-access.js";

const ACCOUNT = "00000000-0000-4000-8000-000000000010";
const REPO_ID = "00000000-0000-4000-8000-000000000099";

function actor(): Actor {
  const owner = {
    kind: "owner" as const,
    accountId: ACCOUNT,
    userId: "u-1",
    sessionId: "s-1",
    username: "owner",
    fullName: "Owner",
    email: "owner@example.com",
    csrfToken: "csrf",
    expiresAt: "2027-01-01T00:00:00.000Z",
  };
  return {
    owner,
    principal: owner,
    command: { orbitId: ACCOUNT, actor: `owner:${ACCOUNT}`, correlationId: "corr-1" },
    governance: contextOf(owner, "corr-1"),
  };
}

function makeService(defaultBranch: string | null) {
  const applied: { subject: RuleSubject; changes: readonly AccessRuleChange[] }[] = [];
  const auditEvents: { type: string; data: Record<string, unknown> }[] = [];
  const hookEvents: { accountId: string; cause: string }[] = [];

  const db = {
    tx: async <T>(work: () => Promise<T>): Promise<T> => work(),
    query: async () => [],
    // No company of this account is being deleted (company-gate.ts).
    one: async () => ({ ok: true }),
  } as unknown as Db;

  const store = {
    entryOf: async () => null,
    countLive: async () => 0,
    register: async (_orbitId: string, r: Omit<RepositoryCatalogEntry, "id" | "registeredBy" | "registeredAt" | "archivedAt" | "version">, by: string): Promise<RepositoryCatalogEntry> => ({
      ...r,
      id: REPO_ID,
      registeredBy: by,
      registeredAt: "2026-12-18T00:00:00.000Z",
      archivedAt: null,
      version: 1,
    }),
  } as unknown as AccessStore;

  const rules = {
    apply: async (_actor: Actor, subject: RuleSubject, changes: readonly AccessRuleChange[]) => {
      applied.push({ subject, changes });
      return true;
    },
  } as unknown as AccessRuleChanges;

  const sources = {
    authorized: async () => ({
      source: "github" as const,
      id: "acme/app",
      fullName: "acme/app",
      owner: "acme",
      project: null,
      name: "app",
      defaultBranch,
    }),
  } as unknown as SourcesService;

  const policy = {
    decide: async () => ({ verdict: "allow", reasonCodes: [], decisionId: "dec-1" }),
  } as unknown as PolicyService;

  const audit = {
    holdChain: async () => undefined,
    record: async (_ctx: unknown, input: { type: string; data?: Record<string, unknown> }) => {
      auditEvents.push({ type: input.type, data: input.data ?? {} });
    },
  } as unknown as AuditService;

  const hooks = {
    changed: (accountId: string, change: { cause: string }) => {
      hookEvents.push({ accountId, cause: change.cause });
    },
  } as unknown as AccessHooks;

  const service = new AccessSettingsService(
    db,
    store,
    rules,
    {} as EffectiveAccessService,
    sources,
    policy,
    audit,
    hooks,
    {} as MailboxAccess,
    {} as ConversationAccess,
  );
  return { service, applied, auditEvents, hookEvents };
}

describe("AccessSettingsService.register default company access", () => {
  test("opens company READ_WRITE access protecting defaultBranch on repository registration", async () => {
    const h = makeService("main");
    const entry = await h.service.register(actor(), { source: "github", id: "acme/app" });
    assert.equal(entry.id, REPO_ID);
    assert.deepEqual(h.applied, [
      {
        subject: { scope: "company" },
        changes: [{ kind: "repository", resourceId: REPO_ID, mode: "READ_WRITE", branches: ["main"] }],
      },
    ]);
    assert.equal(h.auditEvents.length, 1);
    assert.equal(h.auditEvents[0]?.data.after, "registered: acme/app");
    assert.deepEqual(h.hookEvents, [{ accountId: ACCOUNT, cause: "acme/app was registered" }]);
  });

  test("opens company READ_WRITE access with no protected branches when defaultBranch is null", async () => {
    const h = makeService(null);
    await h.service.register(actor(), { source: "github", id: "acme/app" });
    assert.deepEqual(h.applied, [
      {
        subject: { scope: "company" },
        changes: [{ kind: "repository", resourceId: REPO_ID, mode: "READ_WRITE", branches: [] }],
      },
    ]);
  });
});
