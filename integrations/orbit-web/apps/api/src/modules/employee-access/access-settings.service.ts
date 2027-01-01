// THE COMPANY'S AND ITS DEPARTMENTS' ACCESS SETTINGS (0.8.2): the repositories the company registered, what the company
// lets everybody use (its defaults, its ceilings, its mandatory restrictions, the branches it protects), and what each
// department's employees hold through it (its rules, its grants of mailboxes and of Teams conversations). Each change is a person's of the account, the
// policy's to allow (`access.manage`, people only), recorded, and -- once committed -- told to whoever keeps live attempts
// honest (the access hooks). Registering a repository opens company read-write access by default (with its default
// branch protected) until narrowed in Access; archiving one takes it from everybody.
import { Inject, Injectable } from "@nestjs/common";
import { ACCESS_LIMITS, checkAccessRules, checkRegisterRepository, checkUpdateDepartmentAccess, type AccessRule, type CompanyAccess, type DepartmentAccess, type RepositoryCatalogEntry } from "@orbit-web/contracts";
import { accepted } from "../../common/errors.js";
import type { Actor } from "../../contexts/shared/application/commands.js";
import { enterCompany } from "../../contexts/shared/infrastructure/company-gate.js";
import { conflictWith, missing, refused } from "../../contexts/shared/domain.js";
import { Db } from "../../infra/db/db.js";
import { AccessHooks } from "../governance/access-hooks.js";
import { AuditService } from "../governance/audit.service.js";
import { PolicyService } from "../governance/policy.service.js";
import { SourcesService } from "../sources/sources.module.js";
import { AccessRuleChanges } from "./access-rules.js";
import { AccessStore, type StoredRule } from "./access.store.js";
import { EffectiveAccessService, viewsOf } from "./effective-access.service.js";
import { CONVERSATION_ACCESS, MAILBOX_ACCESS, type ConversationAccess, type MailboxAccess, type PreparedGrant } from "./granted-access.js";

export const ruleView = (r: StoredRule): AccessRule => ({ kind: r.kind, resourceId: r.resourceId, mode: r.mode, ceiling: r.ceiling, branches: r.branches, setBy: r.setBy, setAt: r.setAt, version: r.version });

@Injectable()
export class AccessSettingsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AccessStore) private readonly store: AccessStore,
    @Inject(AccessRuleChanges) private readonly rules: AccessRuleChanges,
    @Inject(EffectiveAccessService) private readonly effective: EffectiveAccessService,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
    @Inject(MAILBOX_ACCESS) private readonly mailboxes: MailboxAccess,
    @Inject(CONVERSATION_ACCESS) private readonly conversations: ConversationAccess,
  ) {}

  // ---- the company ---------------------------------------------------------------------------------------------------

  async company(orbitId: string): Promise<CompanyAccess> {
    const [resources, rules, repositories] = await Promise.all([this.rules.resources(orbitId), this.store.rulesOf(orbitId, { scope: "company" }), this.store.catalog(orbitId, true)]);
    const known = new Set(resources.map((r) => `${r.kind}:${r.id}`));
    return { resources, rules: rules.filter((r) => known.has(`${r.kind}:${r.resourceId}`)).map(ruleView), repositories };
  }

  async setCompany(actor: Actor, body: unknown): Promise<CompanyAccess> {
    const asked = accepted(checkAccessRules(body, "company"));
    const orbitId = actor.command.orbitId;
    await this.decide(actor, "company:access", "change what the company lets its employees use");
    await this.rules.check(orbitId, { scope: "company" }, asked.rules);
    const changed = await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      await this.audit.holdChain(orbitId);
      const applied = await this.rules.apply(actor, { scope: "company" }, asked.rules);
      await this.conversations.lookAgain(orbitId, null);
      return applied;
    });
    if (changed) this.hooks.changed(orbitId, { cause: "the company's access changed" });
    return this.company(orbitId);
  }

  // ---- its repositories ------------------------------------------------------------------------------------------

  repositories(orbitId: string): Promise<RepositoryCatalogEntry[]> {
    return this.store.catalog(orbitId, true);
  }

  // A repository registered as its connector lists it now (one it does not list is refused, as a chat on it is).
  // Opens company READ_WRITE by default (protecting its default branch) until restricted in Access.
  async register(actor: Actor, body: unknown): Promise<RepositoryCatalogEntry> {
    const asked = accepted(checkRegisterRepository(body));
    const orbitId = actor.command.orbitId;
    await this.decide(actor, "company:repositories", "register the company's repositories");
    const repo = await this.sources.authorized(asked.source, asked.id);
    const entry = await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      await this.audit.holdChain(orbitId);
      await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`repository-catalog:${orbitId}`]);
      const had = await this.store.entryOf(orbitId, repo.source, repo.id, true);
      if (had !== null && had.archivedAt === null) throw conflictWith("already_registered", `${had.fullName} is registered already.`, { id: had.id });
      if ((await this.store.countLive(orbitId)) >= ACCESS_LIMITS.catalogSize) throw conflictWith("catalog_full", `The company has ${ACCESS_LIMITS.catalogSize} repositories registered: archive one first.`);
      const registered = await this.store.register(orbitId, { source: repo.source, externalId: repo.id, fullName: repo.fullName, owner: repo.owner, project: repo.project, name: repo.name, defaultBranch: repo.defaultBranch }, actor.command.actor);
      await this.audit.record(actor.governance, { type: "office.access.changed", outcome: "done", data: { scope: "company", departmentId: null, employeeId: null, kind: "repository", resourceId: registered.id, before: had === null ? "not registered" : "archived", after: `registered: ${registered.fullName}` } });
      await this.rules.apply(actor, { scope: "company" }, [{ kind: "repository", resourceId: registered.id, mode: "READ_WRITE", branches: registered.defaultBranch ? [registered.defaultBranch] : [] }]);
      return registered;
    });
    this.hooks.changed(orbitId, { cause: `${entry.fullName} was registered` });
    return entry;
  }

  // Archived: nobody holds it, and its rules at every scope go (each recorded). Live attempts holding it are stopped.
  async archive(actor: Actor, id: string): Promise<RepositoryCatalogEntry> {
    const orbitId = actor.command.orbitId;
    await this.decide(actor, "company:repositories", "archive the company's repositories");
    const entry = await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      await this.audit.holdChain(orbitId);
      const e = await this.store.entry(orbitId, id, true);
      if (e === null) throw missing("That repository");
      if (e.archivedAt !== null) return e;
      await this.store.archive(orbitId, e.id, actor.command.actor);
      await this.rules.dropAll(actor, "repository", e.id);
      await this.audit.record(actor.governance, { type: "office.access.changed", outcome: "done", data: { scope: "company", departmentId: null, employeeId: null, kind: "repository", resourceId: e.id, before: `registered: ${e.fullName}`, after: "archived" } });
      return (await this.store.entry(orbitId, e.id)) ?? e;
    });
    this.hooks.changed(orbitId, { cause: `${entry.fullName} was archived` });
    return entry;
  }

  // ---- a department ----------------------------------------------------------------------------------------------

  async department(orbitId: string, departmentId: string): Promise<DepartmentAccess> {
    const d = await this.departmentOf(orbitId, departmentId);
    const holder = { kind: "department" as const, id: d.id, name: d.name };
    const [map, rules, mailboxes, conversations] = await Promise.all([this.effective.ofDepartment(orbitId, d.id), this.store.rulesOf(orbitId, { scope: "department", id: d.id }), this.mailboxes.view(orbitId, holder), this.conversations.view(orbitId, holder)]);
    const effective = map === null ? [] : viewsOf(map);
    const known = new Set(effective.map((e) => `${e.kind}:${e.resourceId}`));
    return { departmentId: d.id, name: d.name, rules: rules.filter((r) => known.has(`${r.kind}:${r.resourceId}`)).map(ruleView), effective, mailboxes, conversations };
  }

  async setDepartment(actor: Actor, departmentId: string, body: unknown): Promise<DepartmentAccess> {
    const asked = accepted(checkUpdateDepartmentAccess(body));
    const orbitId = actor.command.orbitId;
    const d = await this.departmentOf(orbitId, departmentId);
    if (d.archived) throw conflictWith("department_archived", `${d.name} is archived: its access is nobody's to change.`);
    const subject = { scope: "department" as const, id: d.id };
    if (asked.rules.length > 0) {
      await this.decide(actor, `department:${d.id}:access`, `change what ${d.name}'s employees may use`);
      await this.rules.check(orbitId, subject, asked.rules);
    }
    const holder = { kind: "department" as const, id: d.id, name: d.name };
    const writes: PreparedGrant[] = [];
    for (const m of asked.mailboxes) writes.push(await this.mailboxes.prepare(actor, holder, m));
    for (const c of asked.conversations) writes.push(await this.conversations.prepare(actor, holder, c));
    await this.db.tx(async () => {
      await enterCompany(this.db, orbitId);
      await this.audit.holdChain(orbitId);
      const row = await this.db.one("SELECT archived_at FROM workforce.departments WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [orbitId, d.id]);
      if (row === null || row.archived_at !== null) throw conflictWith("department_archived", `${d.name} was archived meanwhile: its access is nobody's to change.`);
      await this.rules.apply(actor, subject, asked.rules);
      for (const write of writes) await write();
      await this.conversations.lookAgain(orbitId, null);
    });
    this.hooks.changed(orbitId, { departmentId: d.id, cause: `${d.name}'s access changed` });
    return this.department(orbitId, d.id);
  }

  // ---- inside -------------------------------------------------------------------------------------------------------

  private async decide(actor: Actor, resource: string, what: string): Promise<void> {
    const d = await this.policy.decide(actor.governance, { action: "access.manage", resource, scope: "ACCOUNT", params: { account: actor.command.orbitId } });
    if (d.verdict !== "allow") throw refused("policy_denied", `The account's policy in effect does not let a person ${what} (${d.reasonCodes.join(", ") || d.verdict}). Decision ${d.decisionId}.`, { decisionId: d.decisionId });
  }

  private async departmentOf(orbitId: string, id: string): Promise<{ id: string; name: string; archived: boolean }> {
    const r = /^[0-9a-f-]{36}$/i.test(id) ? await this.db.one("SELECT id, name, archived_at FROM workforce.departments WHERE account_id = $1 AND id = $2", [orbitId, id]) : null;
    if (r === null) throw missing("Department");
    return { id: String(r.id), name: String(r.name), archived: r.archived_at !== null };
  }
}
