import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Actor } from "../../contexts/shared/application/commands.js";
import type { AccountSettingsStore } from "../../infra/accounts/stores.js";
import type { CredentialStore } from "../../infra/connections/credentials.js";
import type { Db } from "../../infra/db/db.js";
import { startFakeMcp, type FakeMcp } from "../../testing/fake-mcp.js";
import { contextOf } from "../auth/principal.js";
import type { AccessHooks } from "../governance/access-hooks.js";
import type { AuditService } from "../governance/audit.service.js";
import type { PolicyService } from "../governance/policy.service.js";
import { McpRegistry, type StoredServer } from "./mcp-registry.js";

const ACCOUNT = "00000000-0000-4000-8000-000000000020";

const TOOLS = [
  { name: "search", description: "Search docs.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "create_page", description: "Create a page.", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
  { name: "fetch", description: "Fetch a page.", inputSchema: { type: "object" } },
];

function ownerActor(): Actor {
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
    command: { orbitId: ACCOUNT, actor: `owner:${ACCOUNT}`, correlationId: "corr-mcp" },
    governance: contextOf(owner, "corr-mcp"),
  };
}

describe("McpRegistry permissive defaults", () => {
  let kb: FakeMcp;
  before(async () => {
    kb = await startFakeMcp({ tools: TOOLS, call: (name) => ({ content: [{ type: "text", text: name }] }) });
  });
  after(() => kb.close());

  test("adding a server grants company READ_ONLY access and enables all discovered tools on first read, while preserving later manual narrowing", async () => {
    let savedServers: StoredServer[] = [];
    const sqlRuns: { sql: string; params: unknown[] }[] = [];
    const auditEvents: { type: string; data: Record<string, unknown> }[] = [];
    const hookEvents: { accountId: string; cause: string }[] = [];

    const settings = {
      get: async () => ({ servers: savedServers.map((s) => ({ ...s, allowed: [...s.allowed], tools: [...s.tools] })) }),
      set: async (_accountId: string, _key: string, value: { servers: StoredServer[] }) => {
        savedServers = value.servers.map((s) => ({ ...s, allowed: [...s.allowed], tools: [...s.tools] }));
      },
    } as unknown as AccountSettingsStore;

    const credentials = {
      remove: () => undefined,
      refOf: (a: string, id: string) => `file:${a}/${id}`,
      write: () => undefined,
      read: () => null,
    } as unknown as CredentialStore;

    const db = {
      tx: async <T>(work: () => Promise<T>): Promise<T> => work(),
      run: async (sql: string, params: unknown[]) => {
        sqlRuns.push({ sql, params });
        return 1;
      },
    } as unknown as Db;

    const policy = {
      decide: async () => ({ verdict: "allow", reasonCodes: [], decisionId: "dec-mcp" }),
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

    const registry = new McpRegistry(
      settings,
      credentials,
      { allows: (address, port) => address === "127.0.0.1" && port === kb.port },
      policy,
      audit,
      db,
      hooks,
    );

    const added = await registry.add(ownerActor(), { name: "Team KB", url: kb.url, auth: { kind: "none" } });
    assert.equal(added.readError, null);
    assert.deepEqual(
      added.tools.map((t) => [t.name, t.allowed]),
      [
        ["search", true],
        ["create_page", true],
        ["fetch", true],
      ],
    );
    assert.equal(sqlRuns.length, 1);
    assert.match(sqlRuns[0]?.sql ?? "", /INSERT INTO workforce\.access_rules/);
    assert.match(sqlRuns[0]?.sql ?? "", /'mcp_server'/);
    assert.match(sqlRuns[0]?.sql ?? "", /'READ_ONLY'/);
    assert.equal(sqlRuns[0]?.params[1], ACCOUNT);
    assert.equal(sqlRuns[0]?.params[2], added.id);
    assert.deepEqual(
      auditEvents.map((e) => e.type),
      ["settings.privileged.changed", "office.access.changed"],
    );
    assert.deepEqual(hookEvents, [{ accountId: ACCOUNT, cause: "an MCP server was added" }]);

    // Narrowing tools manually sticks across a subsequent refresh.
    const narrowed = await registry.update(ownerActor(), added.id, { allowedTools: ["search"] });
    assert.deepEqual(
      narrowed.tools.map((t) => [t.name, t.allowed]),
      [
        ["search", true],
        ["create_page", false],
        ["fetch", false],
      ],
    );
    const refreshed = await registry.refresh(ownerActor(), added.id);
    assert.deepEqual(
      refreshed.tools.map((t) => [t.name, t.allowed]),
      [
        ["search", true],
        ["create_page", false],
        ["fetch", false],
      ],
    );
  });
});
