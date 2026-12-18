// SERVICE ACCOUNTS (0.8.2, Settings › API access): the external systems an account's owner lets ask ONE department for
// work through the Enterprise API. Only a person changes them (`service_account.manage`, whose ceiling is people): what
// one may do is its GRANT -- its department, its scopes, the templates it may use, its limits -- kept as revisions that
// never change (a request names the revision it was let in under); what it presents is a KEY, issued with its secret
// shown once and kept as a hash, revoked with a reason, never deleted.
//
// A grant names a department that is there (not archived) and only templates whose current revision sends its missions
// to that department: a key of one department never makes work for another. Nothing here makes, reads or decides work.
import { Inject, Injectable } from "@nestjs/common";
import { checkCreateServiceAccount, checkIssueApiKey, checkRevokeApiKey, checkUpdateServiceAccount, ENTERPRISE_LIMITS, isWorkforceId, type ApiKeyView, type IssuedApiKey, type ServiceAccountGrant, type ServiceAccountGrantView, type ServiceAccountView } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { newApiKey } from "../../../infra/enterprise/api-keys.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { requestDigest } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { EnterpriseOfficeReader } from "../infrastructure/office.reader.js";
import { canonicalGrant, ServiceAccountRepository } from "../infrastructure/service-accounts.repository.js";

const SERVICE_ACCOUNT = "Service account";
const DAY_MS = 86_400_000;
const now = (): string => new Date().toISOString();

@Injectable()
export class ServiceAccountsService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(ServiceAccountRepository) private readonly accounts: ServiceAccountRepository,
    @Inject(EnterpriseOfficeReader) private readonly office: EnterpriseOfficeReader,
  ) {}

  // ---- reading ------------------------------------------------------------------------------------------------------

  list(orbitId: string): Promise<ServiceAccountView[]> {
    return this.accounts.list(orbitId, now());
  }

  async get(orbitId: string, id: string): Promise<ServiceAccountView> {
    const a = isWorkforceId(id) ? await this.accounts.get(orbitId, id, now()) : null;
    if (a === null) throw missing(SERVICE_ACCOUNT);
    return a;
  }

  async grants(orbitId: string, id: string): Promise<ServiceAccountGrantView[]> {
    await this.get(orbitId, id);
    return this.accounts.grants(orbitId, id);
  }

  // ---- changing (a person's) -----------------------------------------------------------------------------------------

  async create(actor: Actor, body: unknown): Promise<ServiceAccountView> {
    const req = accepted(checkCreateServiceAccount(body));
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    await this.governance.command(actor, "service_account.create", id, async () => {
      await this.governance.authorize(actor, "service_account.manage", id, { serviceAccount: id });
      if ((await this.accounts.countLocked(orbitId)) >= ENTERPRISE_LIMITS.serviceAccounts) throw conflictWith("service_account_limit", `An account has at most ${ENTERPRISE_LIMITS.serviceAccounts} service accounts: remove the need for one first.`);
      await this.assertGrant(orbitId, req.grant);
      await this.accounts.insert(orbitId, id, req, actor.command.actor, now());
      await this.outbox.touched(orbitId, ["enterprise"]);
      await this.governance.recorded(actor, "service_account.create", "service_account", id, 1, `grant revision 1: ${this.grantText(req.grant)}`);
    });
    return this.get(orbitId, id);
  }

  // A new name or description, disabled or active again, a new revision of its grant (only when the grant changed).
  async update(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<ServiceAccountView> {
    const req = accepted(checkUpdateServiceAccount(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "service_account.update", id, async () => {
      const a = await this.locked(orbitId, id);
      if (a.version !== expectedVersion) throw stale("This service account changed since you read it: load the latest.", { version: a.version });
      await this.governance.authorize(actor, "service_account.manage", id, { serviceAccount: id });
      const grant = req.grant === undefined || requestDigest(canonicalGrant(req.grant)) === requestDigest(canonicalGrant(a.grant)) ? null : req.grant;
      if (grant !== null) await this.assertGrant(orbitId, grant);
      const change = { name: req.name ?? a.name, description: req.description ?? a.description, state: req.state ?? a.state, grant };
      const revision = await this.accounts.update(a, orbitId, change, actor.command.actor, now());
      await this.outbox.touched(orbitId, ["enterprise"]);
      await this.governance.recorded(actor, "service_account.update", "service_account", id, a.version + 1, `${change.state}, grant revision ${revision}${grant === null ? "" : `: ${this.grantText(grant)}`}`);
    });
    return this.get(orbitId, id);
  }

  // A new key: the one answer that holds its secret. A service account holds at most a few live keys (two make a rotation
  // without a gap), and a disabled one is issued none.
  async issueKey(actor: Actor, id: string, body: unknown): Promise<IssuedApiKey> {
    const req = accepted(checkIssueApiKey(body));
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "service_account.key.issue", id, async () => {
      const a = await this.locked(orbitId, id);
      await this.governance.authorize(actor, "service_account.manage", id, { serviceAccount: id });
      if (a.state !== "active") throw conflictWith("service_account_disabled", "This service account is disabled: make it active before issuing it a key.");
      const at = now();
      if ((await this.accounts.liveKeys(orbitId, id, at)) >= ENTERPRISE_LIMITS.liveKeys) throw conflictWith("key_limit", `A service account holds at most ${ENTERPRISE_LIMITS.liveKeys} live keys: revoke one first.`);
      const keyId = randomUUID();
      const { key, hash } = newApiKey(keyId);
      const expiresAt = req.expiresInDays === null ? null : new Date(Date.parse(at) + req.expiresInDays * DAY_MS).toISOString();
      const view = await this.accounts.insertKey(orbitId, id, { id: keyId, hash, expiresAt }, actor.command.actor, at);
      await this.accounts.touched(orbitId, id, at);
      await this.outbox.touched(orbitId, ["enterprise"]);
      await this.governance.recorded(actor, "service_account.key.issue", "service_account", id, a.version + 1, `key ${view.prefix}, ${expiresAt === null ? "no expiry" : `expires ${expiresAt}`}`);
      return { key: view, secret: key };
    });
  }

  async revokeKey(actor: Actor, id: string, keyId: string, body: unknown): Promise<ApiKeyView> {
    const req = accepted(checkRevokeApiKey(body));
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "service_account.key.revoke", id, async () => {
      const a = await this.locked(orbitId, id);
      const at = now();
      const k = isWorkforceId(keyId) ? await this.accounts.key(orbitId, id, keyId, at) : null;
      if (k === null) throw missing("Key");
      await this.governance.authorize(actor, "service_account.manage", id, { serviceAccount: id });
      if (k.state === "revoked") throw conflictWith("key_revoked", "This key is revoked already.");
      const view = await this.accounts.revokeKey(orbitId, keyId, actor.command.actor, req.reason, at);
      await this.accounts.touched(orbitId, id, at);
      await this.outbox.touched(orbitId, ["enterprise"]);
      await this.governance.recorded(actor, "service_account.key.revoke", "service_account", id, a.version + 1, `key ${view.prefix}: ${req.reason}`);
      return view;
    });
  }

  private async locked(orbitId: string, id: string): Promise<ServiceAccountView> {
    const a = isWorkforceId(id) ? await this.accounts.get(orbitId, id, now(), "update") : null;
    if (a === null) throw missing(SERVICE_ACCOUNT);
    return a;
  }

  // Its department is there to take work, and every template it names sends its missions to that department.
  private async assertGrant(orbitId: string, grant: ServiceAccountGrant): Promise<void> {
    const department = await this.office.department(orbitId, grant.departmentId);
    if (department === null) throw missing("The department");
    if (department === "archived") throw conflictWith("department_archived", "That department is archived: it takes no work.");
    const targets = await this.office.templateTargets(orbitId, grant.templateIds);
    const unknown = grant.templateIds.filter((t) => !targets.has(t));
    if (unknown.length > 0) throw unprocessable("template_unknown", `No mission template of this account has the id ${unknown.join(", ")}.`, { templateIds: unknown });
    const elsewhere = grant.templateIds.filter((t) => {
      const target = targets.get(t);
      return target?.kind !== "department" || target.departmentId !== grant.departmentId;
    });
    if (elsewhere.length > 0) throw unprocessable("template_not_for_department", "A service account may use only templates whose missions go to its department.", { templateIds: elsewhere });
  }

  private grantText(g: ServiceAccountGrant): string {
    return `department ${g.departmentId}, ${g.scopes.join(" ")}, ${g.templateIds.length} template(s)`;
  }
}
