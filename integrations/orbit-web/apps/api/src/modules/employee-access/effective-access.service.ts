// WHAT AN EMPLOYEE (OR A DEPARTMENT'S EMPLOYEES) HOLDS NOW (0.8.2): every reader of access asks here -- the Access pages,
// a mission's repositories, an attempt's clone, the connector and MCP tools, the mailbox and the Teams tools, the access
// watch, an experience's dependencies, the CEO's context -- and here asks the ONE resolver
// (contexts/workforce/domain/access.ts), with every layer read live: the company's rules, the employee's department's, the
// employee's own, the grants on the mailboxes and on the Teams accounts, and -- a temporary assistant's -- its lead's. Nothing is cached and nothing is copied: a department's change
// is what each of its employees holds at the next ask, a transferred employee holds its new department's at once.
import { Inject, Injectable } from "@nestjs/common";
import { MODE_RANK, type AccessResourceKind, type EffectiveAccessView, type RepositoryCatalogEntry, type RepositorySource } from "@orbit-web/contracts";
import { conversationModeOf, grantLayers, mailboxModeOf, resolveAccess, ruleLayers, type CompanyRule, type LayerRule, type Resolved } from "../../contexts/workforce/domain/access.js";
import { Db } from "../../infra/db/db.js";
import { McpRegistry, type StoredServer } from "../mcp-servers/mcp-registry.js";
import { AccessStore, type ConversationGrantLayerRow, type DatabaseResource, type MailboxGrantLayerRow, type MailboxResource, type StoredRule, type TeamsAccountResource } from "./access.store.js";

// The employee whose access is resolved: employed now (probation or active, a temporary assistant's engagement not over)
// or not, its department, and -- an assistant -- the lead that engaged it.
export interface AccessHolder {
  id: string;
  name: string;
  assistant: boolean;
  departmentId: string | null;
  engagedBy: string | null;
  active: boolean;
}

export interface RepositoryAccess {
  entry: RepositoryCatalogEntry;
  access: Resolved;
}

export interface McpServerAccess {
  server: StoredServer;
  access: Resolved;
}

export interface MailboxAccessEntry {
  connection: MailboxResource;
  access: Resolved;
  // The grant it reads the mailbox through (its own, else its department's), whatever the mode says.
  grant: MailboxGrantLayerRow | null;
}

export interface TeamsAccountAccessEntry {
  connection: TeamsAccountResource;
  access: Resolved;
  // The grant it reads the account's conversations through, likewise.
  grant: ConversationGrantLayerRow | null;
}

export interface DatabaseAccessEntry {
  database: DatabaseResource;
  access: Resolved;
}

export interface AccessMap {
  repositories: RepositoryAccess[];
  mcpServers: McpServerAccess[];
  mailboxes: MailboxAccessEntry[];
  teams: TeamsAccountAccessEntry[];
  databases?: DatabaseAccessEntry[];
}

export interface EmployeeAccessResolution {
  holder: AccessHolder;
  lead: AccessHolder | null;
  map: AccessMap;
}

export const readable = (a: Resolved): boolean => MODE_RANK[a.mode] >= MODE_RANK.READ_ONLY;
export const writable = (a: Resolved): boolean => a.mode === "READ_WRITE";

const same = (a: string | null, b: string | null): boolean => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

// The company's repository a connector call names (by owner, project and name, as connectors name them), if it is one.
export function repositoryNamed(map: AccessMap, source: RepositorySource, t: { owner: string; project: string | null; name: string }): RepositoryAccess | null {
  return map.repositories.find((r) => r.entry.source === source && same(r.entry.owner, t.owner) && same(r.entry.project, t.project) && same(r.entry.name, t.name)) ?? null;
}

// What a view says of one resolved resource.
export function viewOf(kind: AccessResourceKind, resourceId: string, name: string, a: Resolved): EffectiveAccessView {
  return { kind, resourceId, name, mode: a.mode, decidedBy: a.decidedBy, branches: a.branches, protectedBranches: a.protectedBranches };
}

export function viewsOf(map: AccessMap): EffectiveAccessView[] {
  return [
    ...map.repositories.map((r) => viewOf("repository", r.entry.id, r.entry.fullName, r.access)),
    ...map.mcpServers.map((m) => viewOf("mcp_server", m.server.id, m.server.name, m.access)),
    ...map.mailboxes.map((m) => viewOf("mailbox", m.connection.id, m.connection.mailbox, m.access)),
    ...map.teams.map((t) => viewOf("teams_account", t.connection.id, t.connection.account, t.access)),
    ...(map.databases ?? []).map((d) => viewOf("database", d.database.id, d.database.name, d.access)),
  ];
}

// The rules read for one resolution, found by their scope, subject and resource.
class RuleIndex {
  private readonly byKey = new Map<string, StoredRule>();

  constructor(rules: readonly StoredRule[]) {
    for (const r of rules) this.byKey.set(RuleIndex.key(r.scope, r.departmentId ?? r.employeeId, r.kind, r.resourceId), r);
  }

  static key(scope: string, subject: string | null, kind: string, resourceId: string): string {
    return `${scope}|${subject ?? ""}|${kind}|${resourceId}`;
  }

  company(kind: AccessResourceKind, resourceId: string): CompanyRule | null {
    const r = this.byKey.get(RuleIndex.key("company", null, kind, resourceId));
    return r === undefined ? null : { mode: r.mode === "INHERIT" ? "NO_ACCESS" : r.mode, ceiling: r.ceiling, branches: r.branches };
  }

  layer(scope: "department" | "employee", subject: string | null, kind: AccessResourceKind, resourceId: string): LayerRule | null {
    if (subject === null) return null;
    const r = this.byKey.get(RuleIndex.key(scope, subject, kind, resourceId));
    return r === undefined ? null : { mode: r.mode, branches: r.branches };
  }
}

interface Inputs {
  rules: RuleIndex;
  catalog: RepositoryCatalogEntry[];
  servers: StoredServer[];
  mailboxes: MailboxResource[];
  databases: DatabaseResource[];
  grants: MailboxGrantLayerRow[];
  teams: TeamsAccountResource[];
  conversationGrants: ConversationGrantLayerRow[];
}

// What is granted in parts, and what each grant of it lets.
interface Granted {
  id: string;
  connectionId: string;
  employeeId: string | null;
  departmentId: string | null;
}

// What somebody holds of each thing that is granted in parts, and the grant it holds it through: one employee (`who.id`),
// or a department's employees through it (`who.id` null).
function grantedMap<C extends { id: string; usable: boolean }, G extends Granted>(
  kind: "mailbox" | "teams_account",
  connections: readonly C[],
  grants: readonly G[],
  modeOf: (g: G) => Resolved["mode"],
  who: { id: string | null; departmentId: string | null; assistant: boolean; active: boolean },
  lead: readonly { connection: C; access: Resolved; grant: G | null }[] | undefined,
  rules: RuleIndex,
): { connection: C; access: Resolved; grant: G | null }[] {
  const layer = (g: G | undefined) => (g === undefined ? null : { id: g.id, mode: modeOf(g) });
  return connections.map((connection) => {
    const of = grants.filter((g) => g.connectionId === connection.id);
    const leadEntry = who.assistant ? lead?.find((m) => m.connection.id === connection.id) : undefined;
    const m = grantLayers({
      kind,
      usable: who.active && connection.usable,
      company: rules.company(kind, connection.id),
      departmentGrant: layer(of.find((g) => g.departmentId !== null && g.departmentId === who.departmentId)),
      ownGrant: layer(of.find((g) => g.employeeId !== null && g.employeeId === who.id)),
      rule: rules.layer("employee", who.id, kind, connection.id),
      ...(who.assistant ? { assistantOfGrant: leadEntry?.grant?.id ?? null } : {}),
    });
    return { connection, access: resolveAccess(m.layers, leadEntry?.access ?? null), grant: of.find((g) => g.id === m.grant?.id) ?? null };
  });
}

// One employee's access to every resource (`lead`: the map of the lead that engaged a temporary assistant).
function employeeMap(h: AccessHolder, x: Inputs, lead: AccessMap | null): AccessMap {
  const ofKind = (kind: AccessResourceKind, id: string, usable: boolean, leadAccess: Resolved | null): Resolved =>
    resolveAccess(ruleLayers({ kind, usable, company: x.rules.company(kind, id), department: x.rules.layer("department", h.departmentId, kind, id), own: x.rules.layer("employee", h.id, kind, id), assistant: h.assistant }), leadAccess);
  const leadOf = <T extends { access: Resolved }>(list: readonly T[] | undefined, pick: (t: T) => boolean): Resolved | null => (h.assistant ? (list?.find(pick)?.access ?? null) : null);
  // An assistant whose lead is not resolved (gone) holds nothing: its lead bounds it.
  const unbounded = h.assistant && lead === null;
  const who = { ...h, active: h.active && !unbounded };
  return {
    repositories: x.catalog.map((entry) => ({ entry, access: ofKind("repository", entry.id, h.active && !unbounded, leadOf(lead?.repositories, (r) => r.entry.id === entry.id)) })),
    mcpServers: x.servers.map((server) => ({ server, access: ofKind("mcp_server", server.id, h.active && !unbounded, leadOf(lead?.mcpServers, (m) => m.server.id === server.id)) })),
    mailboxes: grantedMap("mailbox", x.mailboxes, x.grants, mailboxModeOf, who, lead?.mailboxes, x.rules),
    teams: grantedMap("teams_account", x.teams, x.conversationGrants, conversationModeOf, who, lead?.teams, x.rules),
    databases: x.databases.map((database) => ({
      database,
      access: ofKind("database", database.id, h.active && !unbounded && database.usable, leadOf(lead?.databases, (d) => d.database.id === database.id)),
    })),
  };
}

// What a department's employees hold through it: the company's layers and the department's (no employee's own rule).
function departmentMap(departmentId: string, usable: boolean, x: Inputs): AccessMap {
  const members = { id: null, departmentId, assistant: false, active: usable };
  const ofKind = (kind: AccessResourceKind, id: string, live: boolean): Resolved =>
    resolveAccess({ kind, usable: live, company: x.rules.company(kind, id), department: x.rules.layer("department", departmentId, kind, id), employee: null, restriction: null });
  return {
    repositories: x.catalog.map((entry) => ({ entry, access: ofKind("repository", entry.id, usable) })),
    mcpServers: x.servers.map((server) => ({ server, access: ofKind("mcp_server", server.id, usable) })),
    mailboxes: grantedMap("mailbox", x.mailboxes, x.grants, mailboxModeOf, members, undefined, x.rules),
    teams: grantedMap("teams_account", x.teams, x.conversationGrants, conversationModeOf, members, undefined, x.rules),
    databases: x.databases.map((database) => ({
      database,
      access: ofKind("database", database.id, usable && database.usable),
    })),
  };
}

@Injectable()
export class EffectiveAccessService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AccessStore) private readonly store: AccessStore,
    @Inject(McpRegistry) private readonly registry: McpRegistry,
  ) {}

  // What one employee holds of every resource the company has, and which layer decided each (null: no such employee).
  // `configured`: what its configuration lets it hold whatever its employment now (a suspension takes nothing it was let
  // use away for good) -- what an experience note it keeps stands on; without it, what it may use NOW.
  async ofEmployee(orbitId: string, employeeId: string, configured = false): Promise<EmployeeAccessResolution | null> {
    return [...(await this.ofEmployees(orbitId, [employeeId], configured)).values()][0] ?? null;
  }

  // The same of several at once, by who they are: as many queries as for one (one who is not there is not in it).
  async ofEmployees(orbitId: string, employeeIds: readonly string[], configured = false): Promise<Map<string, EmployeeAccessResolution>> {
    const holders = await this.holders(orbitId, employeeIds, configured);
    if (holders.length === 0) return new Map();
    const leads = new Map((await this.holders(orbitId, holders.flatMap((h) => (h.assistant && h.engagedBy !== null ? [h.engagedBy] : [])), configured)).map((l) => [l.id, l]));
    const all = [...holders, ...leads.values()];
    const x = await this.inputs(orbitId, all.map((h) => h.departmentId), all.map((h) => h.id));
    return new Map(holders.map((holder) => {
      const lead = holder.assistant && holder.engagedBy !== null ? (leads.get(holder.engagedBy) ?? null) : null;
      // A lead is resolved as the employee it is (never itself an assistant: an assistant engages none).
      const leadMap = lead === null ? null : employeeMap({ ...lead, assistant: false }, x, null);
      return [holder.id, { holder, lead, map: employeeMap(holder, x, leadMap) }];
    }));
  }

  // What a department's employees hold through it (before any employee's own rule).
  async ofDepartment(orbitId: string, departmentId: string): Promise<AccessMap | null> {
    const d = /^[0-9a-f-]{36}$/i.test(departmentId) ? await this.db.one("SELECT archived_at FROM workforce.departments WHERE account_id = $1 AND id = $2", [orbitId, departmentId]) : null;
    if (d === null) return null;
    return departmentMap(departmentId, d.archived_at === null, await this.inputs(orbitId, [departmentId], []));
  }

  // Each department in office (not archived) and what its employees hold through it.
  async ofDepartments(orbitId: string): Promise<{ departmentId: string; map: AccessMap }[]> {
    const ids = (await this.db.query("SELECT id FROM workforce.departments WHERE account_id = $1 AND archived_at IS NULL ORDER BY position, lower(name), id", [orbitId])).map((r) => String(r.id));
    if (ids.length === 0) return [];
    const x = await this.inputs(orbitId, ids, []);
    return ids.map((departmentId) => ({ departmentId, map: departmentMap(departmentId, true, x) }));
  }

  // Ordinary business departments only (excludes built-in system departments such as SOFTWARE_FACTORY):
  // Factory-only repository access must never contribute to CEO context or ordinary CEO mission offers (ADR 0065 §5).
  async ofBusinessDepartments(orbitId: string): Promise<{ departmentId: string; map: AccessMap }[]> {
    const ids = (await this.db.query("SELECT id FROM workforce.departments WHERE account_id = $1 AND archived_at IS NULL AND system_kind IS NULL ORDER BY position, lower(name), id", [orbitId])).map((r) => String(r.id));
    if (ids.length === 0) return [];
    const x = await this.inputs(orbitId, ids, []);
    return ids.map((departmentId) => ({ departmentId, map: departmentMap(departmentId, true, x) }));
  }

  // The mode one employee holds of one mailbox, and the grant it reads through (what the email tools read with).
  async mailboxesOf(orbitId: string, employeeId: string): Promise<MailboxAccessEntry[]> {
    return (await this.ofEmployee(orbitId, employeeId))?.map.mailboxes ?? [];
  }

  // The same of one Teams account (what the Teams tools read with).
  async teamsOf(orbitId: string, employeeId: string): Promise<TeamsAccountAccessEntry[]> {
    return (await this.ofEmployee(orbitId, employeeId))?.map.teams ?? [];
  }

  async databasesOf(orbitId: string, employeeId: string): Promise<DatabaseAccessEntry[]> {
    return (await this.ofEmployee(orbitId, employeeId))?.map.databases ?? [];
  }

  // ---- inside -------------------------------------------------------------------------------------------------------

  private async holders(orbitId: string, employeeIds: readonly string[], configured: boolean): Promise<AccessHolder[]> {
    const ids = [...new Set(employeeIds)].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    if (ids.length === 0) return [];
    const rows = await this.db.query(
      `SELECT id, name, kind, department_id, engaged_by,
              employment IN ('probation', 'active') AND (expires_at IS NULL OR expires_at > now()) AS active
         FROM workforce.employees WHERE account_id = $1 AND id = ANY($2::uuid[]) ORDER BY name, id`,
      [orbitId, ids],
    );
    return rows.map((r) => ({ id: String(r.id), name: String(r.name), assistant: r.kind === "assistant", departmentId: r.department_id === null ? null : String(r.department_id), engagedBy: r.engaged_by === null ? null : String(r.engaged_by), active: configured || r.active === true }));
  }

  private async inputs(orbitId: string, departments: readonly (string | null)[], employees: readonly (string | null)[]): Promise<Inputs> {
    const d = [...new Set(departments.filter((x): x is string => x !== null))];
    const e = [...new Set(employees.filter((x): x is string => x !== null))];
    const [rules, catalog, servers, mailboxes, databases, grants, teams, conversationGrants] = await Promise.all([
      this.store.rulesFor(orbitId, d, e),
      this.store.catalog(orbitId),
      this.registry.servers(orbitId),
      this.store.mailboxes(orbitId),
      this.store.databases(orbitId),
      this.store.mailboxGrants(orbitId, d, e),
      this.store.teamsAccounts(orbitId),
      this.store.conversationGrants(orbitId, d, e),
    ]);
    return { rules: new RuleIndex(rules), catalog, servers, mailboxes, databases, grants, teams, conversationGrants };
  }
}

