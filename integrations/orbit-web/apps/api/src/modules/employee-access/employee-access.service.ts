// WHAT AN EMPLOYEE MAY USE OF THE ACCOUNT'S CONNECTORS, MCP SERVERS AND MAILBOXES, as a person sees and changes it. A
// change is a signed-in person's of that account, the policy's to allow (`connection.manage`), and recorded; a repository
// is granted only as the connector lists it now (one it does not list is refused, as opening a chat on it is), an MCP
// server only while the account has it, and a mailbox's folders only as its provider lists them now.
//
// A change is ALL OR NOTHING: every part of it is decided and checked first (what that asks of a connector or a provider
// happens before anything is written), then every grant is written with its record in one transaction -- a record that
// cannot be written takes the whole change with it -- one change of an employee's access at a time. Once it is
// committed, whoever keeps live attempts honest is told (the access hooks), and every ask an employee makes reads its
// grants again. The transaction holds the account's audit chain before it locks anything: a disconnect, a sign-in again
// or a change of the employment, which hold it from their decision on, then wait for the change or it for them -- never
// each for the other.
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { ACCESS_CONNECTOR_LABELS, ACCESS_CONNECTORS, checkUpdateEmployeeAccess, type AccessConnector, type EmployeeAccess, type GrantedRepository, type UpdateConnectorAccess, type UpdateKnowledgeAccess } from "@orbit-web/contracts";
import { accepted, ApiError } from "../../common/errors.js";
import type { Actor } from "../../contexts/shared/application/commands.js";
import { Db } from "../../infra/db/db.js";
import { AccessHooks } from "../governance/access-hooks.js";
import { AuditService } from "../governance/audit.service.js";
import { PolicyService } from "../governance/policy.service.js";
import { McpRegistry, type StoredServer } from "../mcp-servers/mcp-registry.js";
import { SourcesService } from "../sources/sources.module.js";
import { ConnectionGrantStore } from "./grants.store.js";
import { MAILBOX_ACCESS, type MailboxAccess } from "./mailbox-access.port.js";

// One part of a change, decided and checked: what it writes, inside the change's transaction.
type Write = () => Promise<void>;

@Injectable()
export class EmployeeAccessService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ConnectionGrantStore) private readonly grants: ConnectionGrantStore,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(McpRegistry) private readonly registry: McpRegistry,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
    @Inject(MAILBOX_ACCESS) private readonly mailboxes: MailboxAccess,
  ) {}

  async view(accountId: string, employeeId: string): Promise<EmployeeAccess> {
    await this.nameOf(accountId, employeeId);
    const [live, knowledge, servers, mailboxes] = await Promise.all([this.grants.live(accountId, employeeId), this.grants.liveKnowledge(accountId, employeeId), this.registry.servers(accountId), this.mailboxes.view(accountId, employeeId)]);
    return {
      employeeId,
      connectors: ACCESS_CONNECTORS.map((connector) => {
        const g = live.get(connector);
        return { connector, enabled: g !== undefined, repositories: g?.repositories ?? null, write: g?.write ?? false, grantedAt: g?.grantedAt ?? null };
      }),
      knowledge: servers.map((s) => ({ serverId: s.id, name: s.name, enabled: knowledge.has(s.id), grantedAt: knowledge.get(s.id) ?? null, tools: s.allowed.length })),
      mailboxes,
    };
  }

  async update(actor: Actor, employeeId: string, body: unknown): Promise<EmployeeAccess> {
    const asked = accepted(checkUpdateEmployeeAccess(body));
    const accountId = actor.command.orbitId;
    const name = await this.nameOf(accountId, employeeId);
    const writes: Write[] = [];
    for (const c of asked.connectors) writes.push(await this.connector(actor, employeeId, name, c));
    const servers = asked.knowledge.length > 0 ? await this.registry.servers(accountId) : [];
    for (const k of asked.knowledge) writes.push(await this.knowledge(actor, employeeId, name, servers, k));
    for (const m of asked.mailboxes) writes.push(await this.mailboxes.prepare(actor, employeeId, name, m));
    await this.db.tx(async () => {
      await this.audit.holdChain(accountId);
      // One employee's access changes one at a time: a change made meanwhile waits for this one, then replaces what it
      // wrote (each section revokes its live grant before it writes the next, and only one may be live).
      await this.db.one("SELECT id FROM workforce.employees WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [accountId, employeeId]);
      for (const write of writes) await write();
    });
    this.hooks.changed(accountId, { employeeId, cause: "the employee's access changed" });
    return this.view(accountId, employeeId);
  }

  // A connector's part of a change: decided, its repositories as the connector lists them now.
  private async connector(actor: Actor, employeeId: string, name: string, c: UpdateConnectorAccess): Promise<Write> {
    const accountId = actor.command.orbitId;
    const label = ACCESS_CONNECTOR_LABELS[c.connector];
    const decision = await this.policy.decide(actor.governance, { action: "connection.manage", resource: `employee:${employeeId}:${c.connector}`, scope: "ACCOUNT", params: { connection: c.connector } });
    if (decision.verdict !== "allow") throw new ApiError(HttpStatus.FORBIDDEN, "policy_denied", `The account's policy in effect does not let a person change what ${name} may use of ${label} (${decision.reasonCodes.join(", ") || decision.verdict}).`);
    const repositories = c.enabled ? (c.repositories === null ? null : await this.listed(c.connector, c.repositories)) : undefined;
    const write = c.enabled && c.write === true;
    return async () => {
      await this.grants.replace(accountId, employeeId, c.connector, repositories, actor.command.actor, write);
      const value = `${repositories === undefined ? "off" : repositories === null ? "every repository" : `${repositories.length} repositories`}${repositories !== undefined && write ? ", may write" : ""}`;
      await this.audit.record(actor.governance, { type: "settings.privileged.changed", outcome: c.enabled ? "authorized" : "narrowed", data: { setting: `employee_access.${c.connector}`, value, employeeId } });
    };
  }

  // An MCP server's part of a change: decided, while the account has the server.
  private async knowledge(actor: Actor, employeeId: string, name: string, servers: StoredServer[], k: UpdateKnowledgeAccess): Promise<Write> {
    const server = servers.find((s) => s.id === k.serverId);
    if (server === undefined) throw new ApiError(HttpStatus.NOT_FOUND, "not_found", "No such MCP server in this account.");
    const decision = await this.policy.decide(actor.governance, { action: "connection.manage", resource: `employee:${employeeId}:mcp:${server.slug}`, scope: "ACCOUNT", params: { connection: "mcp" } });
    if (decision.verdict !== "allow") throw new ApiError(HttpStatus.FORBIDDEN, "policy_denied", `The account's policy in effect does not let a person change what ${name} may use of "${server.name}" (${decision.reasonCodes.join(", ") || decision.verdict}).`);
    return async () => {
      await this.grants.replaceKnowledge(actor.command.orbitId, employeeId, server.id, k.enabled, actor.command.actor);
      await this.audit.record(actor.governance, { type: "settings.privileged.changed", outcome: k.enabled ? "authorized" : "narrowed", data: { setting: `employee_access.mcp.${server.slug}`, value: k.enabled ? "on" : "off", employeeId } });
    };
  }

  // Each repository chosen, as the connector lists it now.
  private async listed(connector: AccessConnector, ids: string[]): Promise<GrantedRepository[]> {
    const out: GrantedRepository[] = [];
    for (const id of [...new Set(ids)]) {
      const r = await this.sources.authorized(connector, id);
      out.push({ id: r.id, fullName: r.fullName, owner: r.owner, project: r.project, name: r.name });
    }
    return out;
  }

  private async nameOf(accountId: string, employeeId: string): Promise<string> {
    const row = /^[0-9a-f-]{36}$/i.test(employeeId) ? await this.db.one("SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2", [accountId, employeeId]) : null;
    if (row === null) throw new ApiError(HttpStatus.NOT_FOUND, "not_found", "No such employee.");
    return String(row.name);
  }
}
