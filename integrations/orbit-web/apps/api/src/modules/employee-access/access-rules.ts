// A CHANGE OF THE RULES ONE SCOPE SETS (0.8.2) -- the company's, a department's, an employee's -- as each Settings page
// and Access page makes it. Each rule names a resource the company has now (a registered repository, one of its MCP
// servers, one of its mailboxes, one of the Teams accounts a person connected); below the company, nothing is set above the company's ceiling (what the resolver would
// cap anyway, refused so that a page never shows a setting that cannot hold). A rule naming the version a person read is
// refused when it moved meanwhile (stale_rule); a rule set back to what it inherits is removed. Every rule changed is
// recorded with what it was and what it is (office.access.changed), in the change's one transaction, which holds the
// account's audit chain first and then the scope's own lock: one change of a scope's rules at a time.
import { Inject, Injectable } from "@nestjs/common";
import { ACCESS_RESOURCE_LABELS, MAX_MODE, MODE_RANK, type AccessResource, type AccessResourceKind, type AccessRuleChange, type GrantedMode } from "@orbit-web/contracts";
import type { Actor } from "../../contexts/shared/application/commands.js";
import { conflictWith, missing, unprocessable } from "../../contexts/shared/domain.js";
import { Db } from "../../infra/db/db.js";
import { AuditService } from "../governance/audit.service.js";
import { McpRegistry } from "../mcp-servers/mcp-registry.js";
import { AccessStore, type RuleSubject, type StoredRule } from "./access.store.js";

const LABEL: Record<RuleSubject["scope"], string> = { company: "the company", department: "the department", employee: "the employee" };

// What a rule says, in a record's words.
function said(r: { mode: string; ceiling: string | null; branches: readonly string[] } | null): string {
  if (r === null) return "not set";
  return [r.mode, r.ceiling === null ? null : `ceiling ${r.ceiling}`, r.branches.length === 0 ? null : `branches ${r.branches.join(", ")}`].filter((x) => x !== null).join("; ").slice(0, 600);
}

// What a change sets a rule to (null: the rule goes -- it says nothing a layer above does not).
function target(scope: RuleSubject["scope"], c: AccessRuleChange): { mode: AccessRuleChange["mode"]; ceiling: GrantedMode | null; branches: string[] } | null {
  const branches = c.kind === "repository" ? [...new Set(c.branches ?? [])] : [];
  if (scope !== "company") return c.mode === "INHERIT" && branches.length === 0 ? null : { mode: c.mode, ceiling: null, branches };
  const ceiling = c.ceiling ?? null;
  return c.mode === "NO_ACCESS" && (ceiling === null || ceiling === MAX_MODE[c.kind]) && branches.length === 0 ? null : { mode: c.mode, ceiling, branches };
}

@Injectable()
export class AccessRuleChanges {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AccessStore) private readonly store: AccessStore,
    @Inject(McpRegistry) private readonly registry: McpRegistry,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // Every resource a rule may name now: registered repositories, MCP servers, mailboxes, Teams accounts, and registered
  // databases.
  async resources(orbitId: string): Promise<AccessResource[]> {
    const [catalog, servers, mailboxes, teams, databases] = await Promise.all([
      this.store.catalog(orbitId),
      this.registry.servers(orbitId),
      this.store.mailboxes(orbitId),
      this.store.teamsAccounts(orbitId),
      this.store.databases(orbitId),
    ]);
    return [
      ...catalog.map((e): AccessResource => ({ kind: "repository", id: e.id, name: e.fullName, detail: `${e.source === "github" ? "GitHub" : "Azure DevOps"} · ${e.fullName}`, available: true })),
      ...servers.map((s): AccessResource => ({ kind: "mcp_server", id: s.id, name: s.name, detail: s.url, available: true })),
      ...mailboxes.map((m): AccessResource => ({ kind: "mailbox", id: m.id, name: m.mailbox, detail: `${m.provider} · ${m.state}`, available: m.usable })),
      ...teams.map((t): AccessResource => ({ kind: "teams_account", id: t.id, name: t.account, detail: `Microsoft Teams · ${t.state === "connected" ? "connected" : "sign in again"}`, available: t.usable })),
      ...databases.map((d): AccessResource => ({ kind: "database", id: d.id, name: d.name, detail: `${d.engine} · ${d.environment} · ${d.databaseName}`, available: d.usable })),
    ];
  }

  // The resources a rule list may name: a change naming another is refused before anything is written. A temporary
  // assistant holds at most what its lead holds: its own rule may only restrict that, never open anything.
  async check(orbitId: string, subject: RuleSubject, changes: readonly AccessRuleChange[]): Promise<void> {
    if (changes.length === 0) return;
    const known = new Map((await this.resources(orbitId)).map((r) => [`${r.kind}:${r.id}`, r]));
    const company = subject.scope === "company" ? [] : await this.store.rulesOf(orbitId, { scope: "company" });
    const assistant = subject.scope === "employee" ? await this.assistantNamed(orbitId, subject.id) : null;
    for (const c of changes) {
      if (!known.has(`${c.kind}:${c.resourceId}`)) throw missing(`That ${ACCESS_RESOURCE_LABELS[c.kind].toLowerCase()}`);
      if (subject.scope === "company" || c.mode === "INHERIT") continue;
      if (assistant !== null && c.mode === MAX_MODE[c.kind]) {
        throw unprocessable("assistant_restricts_only", `${assistant} is a temporary assistant: it holds at most what its lead holds, and its own setting may only restrict that (${c.mode} opens nothing).`);
      }
      const ceiling = company.find((r) => r.kind === c.kind && r.resourceId === c.resourceId)?.ceiling ?? MAX_MODE[c.kind];
      if (MODE_RANK[c.mode] > MODE_RANK[ceiling]) {
        const name = known.get(`${c.kind}:${c.resourceId}`)?.name ?? c.resourceId;
        throw unprocessable("above_ceiling", ceiling === "NO_ACCESS" ? `The company closed ${name} to everybody: nothing below it may open it.` : `The company lets nobody hold more than ${ceiling} of ${name}: ${LABEL[subject.scope]} may not be given ${c.mode}.`);
      }
    }
  }

  // Writes the changes, inside the caller's transaction (which already holds the account's audit chain): each rule is
  // compared with the version read, set or removed, and recorded. Whether anything changed.
  async apply(actor: Actor, subject: RuleSubject, changes: readonly AccessRuleChange[]): Promise<boolean> {
    const orbitId = actor.command.orbitId;
    await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`access-rules:${orbitId}:${subject.scope}:${subject.scope === "company" ? "" : subject.id}`]);
    let changed = false;
    for (const c of changes) {
      const before = await this.store.rule(orbitId, subject, c.kind, c.resourceId, true);
      if (c.version !== undefined && c.version !== (before?.version ?? 0)) {
        throw conflictWith("stale_rule", `The ${ACCESS_RESOURCE_LABELS[c.kind].toLowerCase()} rule changed since it was read (version ${before?.version ?? 0} now, ${c.version} read): read it again.`, { kind: c.kind, resourceId: c.resourceId, version: before?.version ?? 0 });
      }
      const to = target(subject.scope, c);
      if (said(before) === said(to)) continue;
      await this.store.setRule(orbitId, subject, c.kind, c.resourceId, to, actor.command.actor);
      await this.recorded(actor, subject, c.kind, c.resourceId, before, to);
      changed = true;
    }
    return changed;
  }

  // A resource gone (an archived repository): its rules at every scope go too, each recorded.
  async dropAll(actor: Actor, kind: AccessResourceKind, resourceId: string): Promise<void> {
    for (const r of await this.store.dropRulesOf(actor.command.orbitId, kind, resourceId)) {
      const subject: RuleSubject = r.scope === "company" ? { scope: "company" } : r.scope === "department" ? { scope: "department", id: r.departmentId ?? "" } : { scope: "employee", id: r.employeeId ?? "" };
      await this.recorded(actor, subject, kind, resourceId, r, null);
    }
  }

  private async recorded(actor: Actor, subject: RuleSubject, kind: AccessResourceKind, resourceId: string, before: StoredRule | null, after: { mode: string; ceiling: string | null; branches: readonly string[] } | null): Promise<void> {
    await this.audit.record(actor.governance, {
      type: "office.access.changed",
      outcome: "done",
      data: { scope: subject.scope, departmentId: subject.scope === "department" ? subject.id : null, employeeId: subject.scope === "employee" ? subject.id : null, kind, resourceId, before: said(before), after: said(after) },
    });
  }

  // The name of the temporary assistant an employee is (null: it is none).
  private async assistantNamed(orbitId: string, employeeId: string): Promise<string | null> {
    const row = await this.db.one("SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2 AND kind = 'assistant'", [orbitId, employeeId]);
    return row === null ? null : String(row.name);
  }
}
