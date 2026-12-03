// AUTOMATION GRANTS (0.8.2, Automation › Grants): what automation may start at all -- the owner's. A grant names the
// event sources whose events may start work, the mission templates that work is made from and the departments it may be
// started in, and how much of it: an hour, a day, open at once; until it expires, or is revoked for ever. It AUTHORIZES
// THE INTAKE OF BOUNDED WORK AND NOTHING ELSE: a mission it lets start is given, done and accepted as any mission is, and
// whatever that work then does is decided under its own actions. Only a person changes a grant (`automation.configure`,
// whose ceiling is people); every change of its scope is a new revision that never changes. A grant is never deleted.
//
// Revoking a grant stops what it would start from then on: an execution waiting for the owner's approval under it is
// refused when it is approved, and a mission it started is not undone.
import { Inject, Injectable } from "@nestjs/common";
import { AUTOMATION_LIMITS, checkCreateAutomationGrant, checkRevokeAutomationGrant, checkUpdateAutomationGrant, isWorkforceId, type AutomationGrantRevisionView, type AutomationGrantScope, type AutomationGrantView } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { AutomationGrantRepository, canonicalScope } from "../infrastructure/grants.repository.js";
import { AutomationOfficeReader } from "../infrastructure/office.reader.js";
import { EventSourceRepository } from "../infrastructure/sources.repository.js";

const GRANT = "Automation grant";
const DAY_MS = 86_400_000;
const now = (): string => new Date().toISOString();
const sameScope = (a: AutomationGrantScope, b: AutomationGrantScope): boolean => JSON.stringify(canonicalScope(a)) === JSON.stringify(canonicalScope(b));
const expiryOf = (days: number | null, at: string): string | null => (days === null ? null : new Date(Date.parse(at) + days * DAY_MS).toISOString());

@Injectable()
export class AutomationGrantsService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(AutomationGrantRepository) private readonly grants: AutomationGrantRepository,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(AutomationOfficeReader) private readonly office: AutomationOfficeReader,
  ) {}

  // ---- reading ------------------------------------------------------------------------------------------------------

  list(orbitId: string): Promise<AutomationGrantView[]> {
    return this.grants.list(orbitId, now());
  }

  async get(orbitId: string, id: string): Promise<AutomationGrantView> {
    const g = isWorkforceId(id) ? await this.grants.get(orbitId, id, now()) : null;
    if (g === null) throw missing(GRANT);
    return g;
  }

  async revisions(orbitId: string, id: string): Promise<AutomationGrantRevisionView[]> {
    await this.get(orbitId, id);
    return this.grants.revisions(orbitId, id);
  }

  // ---- changing (a person's) -----------------------------------------------------------------------------------------

  async create(actor: Actor, body: unknown): Promise<AutomationGrantView> {
    const req = accepted(checkCreateAutomationGrant(body));
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    await this.governance.command(actor, "automation_grant.create", id, async () => {
      await this.governance.authorize(actor, "automation.configure", id, { subject: `automation_grant:${id}` });
      if ((await this.grants.countLocked(orbitId)) >= AUTOMATION_LIMITS.grants) throw conflictWith("automation_grant_limit", `An account has at most ${AUTOMATION_LIMITS.grants} automation grants in force: revoke one it no longer needs first.`);
      await this.assertScope(orbitId, req.scope);
      const at = now();
      const expiresAt = expiryOf(req.expiresInDays, at);
      await this.grants.insert(orbitId, id, { name: req.name, description: req.description, scope: req.scope, expiresAt }, actor.command.actor, at);
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "automation_grant.create", "automation_grant", id, 1, `revision 1, ${scopeText(req.scope)}, ${expiresAt === null ? "no expiry" : `expires ${expiresAt}`}`);
    });
    return this.get(orbitId, id);
  }

  // A new name or description, a new revision of its scope (only when it says something new), a new expiry (counted from
  // now; null: none). A revoked grant changes no more.
  async update(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<AutomationGrantView> {
    const req = accepted(checkUpdateAutomationGrant(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "automation_grant.update", id, async () => {
      const g = await this.locked(orbitId, id);
      if (g.version !== expectedVersion) throw stale("This automation grant changed since you read it: load the latest.", { version: g.version });
      await this.governance.authorize(actor, "automation.configure", id, { subject: `automation_grant:${id}` });
      if (g.state === "revoked") throw conflictWith("automation_grant_revoked", "This automation grant is revoked: it changes no more. Add a new one.");
      const scope = req.scope === undefined || sameScope(req.scope, g.scope) ? null : req.scope;
      if (scope !== null) await this.assertScope(orbitId, scope);
      const at = now();
      const expiresAt = req.expiresInDays === undefined ? g.expiresAt : expiryOf(req.expiresInDays, at);
      const revision = await this.grants.update(g, orbitId, { name: req.name ?? g.name, description: req.description ?? g.description, scope, expiresAt }, actor.command.actor, at);
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "automation_grant.update", "automation_grant", id, g.version + 1, `revision ${revision}, ${expiresAt === null ? "no expiry" : `expires ${expiresAt}`}`);
    });
    return this.get(orbitId, id);
  }

  // Revoked for ever, whatever version the owner read: what it would start, it starts no more.
  async revoke(actor: Actor, id: string, body: unknown): Promise<AutomationGrantView> {
    const req = accepted(checkRevokeAutomationGrant(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "automation_grant.revoke", id, async () => {
      const g = await this.locked(orbitId, id);
      await this.governance.authorize(actor, "automation.configure", id, { subject: `automation_grant:${id}` });
      if (g.state === "revoked") throw conflictWith("automation_grant_revoked", "This automation grant is revoked already.");
      await this.grants.revoke(orbitId, id, actor.command.actor, req.reason, now());
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "automation_grant.revoke", "automation_grant", id, g.version + 1, `revoked: ${req.reason}`);
    });
    return this.get(orbitId, id);
  }

  private async locked(orbitId: string, id: string): Promise<AutomationGrantView> {
    const g = isWorkforceId(id) ? await this.grants.get(orbitId, id, now(), "update") : null;
    if (g === null) throw missing(GRANT);
    return g;
  }

  // Every source, template and department a scope names is this account's: a source that still takes events, a template
  // (retired too: it makes nothing until it is active again), a department not archived.
  private async assertScope(orbitId: string, scope: AutomationGrantScope): Promise<void> {
    const sources = await this.sources.states(orbitId, scope.sourceIds);
    const unknownSources = scope.sourceIds.filter((id) => !sources.has(id));
    if (unknownSources.length > 0) throw unprocessable("event_source_unknown", `No event source of this account has the id ${unknownSources.join(", ")}.`, { sourceIds: unknownSources });
    const retired = scope.sourceIds.filter((id) => sources.get(id) === "retired");
    if (retired.length > 0) throw unprocessable("event_source_retired", "A grant names no retired event source: a retired source takes no event again.", { sourceIds: retired });
    const templates = await this.office.templates(orbitId, scope.templateIds);
    const unknownTemplates = scope.templateIds.filter((id) => !templates.has(id));
    if (unknownTemplates.length > 0) throw unprocessable("template_unknown", `No mission template of this account has the id ${unknownTemplates.join(", ")}.`, { templateIds: unknownTemplates });
    const departments = await this.office.departments(orbitId, scope.departmentIds);
    const unknownDepartments = scope.departmentIds.filter((id) => !departments.has(id));
    if (unknownDepartments.length > 0) throw unprocessable("department_unknown", `No department of this account that takes work has the id ${unknownDepartments.join(", ")}.`, { departmentIds: unknownDepartments });
  }
}

function scopeText(g: AutomationGrantScope): string {
  const limit = (n: number | null, what: string): string => (n === null ? `no limit ${what}` : `${n} ${what}`);
  return `${g.sourceIds.length} source(s), ${g.templateIds.length} template(s), ${g.departmentIds.length} department(s), ${limit(g.limits.missionsPerHour, "an hour")}, ${limit(g.limits.missionsPerDay, "a day")}, ${limit(g.limits.openMissions, "open")}`;
}
