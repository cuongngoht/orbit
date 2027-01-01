// WHAT AN EMPLOYEE MAY USE OF THE COMPANY'S REPOSITORIES, MCP SERVERS, MAILBOXES AND TEAMS CONVERSATIONS, as its Access page
// shows and changes it (0.8.2). What it HOLDS is the resolver's answer over every layer (the company's, its department's, its own
// -- and a temporary assistant's lead), each with the layer that decided it; what a person CHANGES here is the
// employee's own settings: a restriction below what its department gives, an exception up to the company's ceiling,
// branches it is held to, its own grants of mailboxes and of Teams conversations. A change is a signed-in person's of that
// account, the policy's to allow (`access.manage` for its rules, as for the company's and a department's;
// `connection.manage` for such a grant, as for every change of a connection), and recorded.
//
// A change is ALL OR NOTHING: every part of it is decided and checked first (what that asks of a provider happens before
// anything is written), then written with its records in one transaction -- one change of an employee's
// access at a time. Once it is committed, whoever keeps live attempts honest is told (the access hooks), and every ask an
// employee makes resolves its access again. The transaction holds the account's audit chain before it locks anything.
import { Inject, Injectable } from "@nestjs/common";
import { checkUpdateEmployeeAccess, type EmployeeAccess } from "@orbit-web/contracts";
import { accepted } from "../../common/errors.js";
import type { Actor } from "../../contexts/shared/application/commands.js";
import { enterCompany } from "../../contexts/shared/infrastructure/company-gate.js";
import { missing, refused } from "../../contexts/shared/domain.js";
import { Db } from "../../infra/db/db.js";
import { AccessHooks } from "../governance/access-hooks.js";
import { AuditService } from "../governance/audit.service.js";
import { PolicyService } from "../governance/policy.service.js";
import { AccessRuleChanges } from "./access-rules.js";
import { ruleView } from "./access-settings.service.js";
import { AccessStore } from "./access.store.js";
import { EffectiveAccessService, viewsOf } from "./effective-access.service.js";
import { CONVERSATION_ACCESS, MAILBOX_ACCESS, type ConversationAccess, type MailboxAccess, type PreparedGrant } from "./granted-access.js";

@Injectable()
export class EmployeeAccessService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AccessStore) private readonly store: AccessStore,
    @Inject(AccessRuleChanges) private readonly rules: AccessRuleChanges,
    @Inject(EffectiveAccessService) private readonly effective: EffectiveAccessService,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
    @Inject(MAILBOX_ACCESS) private readonly mailboxes: MailboxAccess,
    @Inject(CONVERSATION_ACCESS) private readonly conversations: ConversationAccess,
  ) {}

  async view(accountId: string, employeeId: string): Promise<EmployeeAccess> {
    const r = await this.effective.ofEmployee(accountId, employeeId);
    if (r === null) throw missing("Employee");
    const holder = { kind: "employee" as const, id: employeeId, name: r.holder.name };
    const [own, mailboxes, conversations] = await Promise.all([this.store.rulesOf(accountId, { scope: "employee", id: employeeId }), this.mailboxes.view(accountId, holder), this.conversations.view(accountId, holder)]);
    const effective = viewsOf(r.map);
    const known = new Set(effective.map((e) => `${e.kind}:${e.resourceId}`));
    return {
      employeeId,
      departmentId: r.holder.departmentId,
      assistantOf: r.lead === null ? null : { employeeId: r.lead.id, name: r.lead.name },
      rules: own.filter((x) => known.has(`${x.kind}:${x.resourceId}`)).map(ruleView),
      effective,
      mailboxes,
      conversations,
    };
  }

  async update(actor: Actor, employeeId: string, body: unknown): Promise<EmployeeAccess> {
    const asked = accepted(checkUpdateEmployeeAccess(body));
    const accountId = actor.command.orbitId;
    const name = await this.nameOf(accountId, employeeId);
    const subject = { scope: "employee" as const, id: employeeId };
    if (asked.rules.length > 0) {
      const decision = await this.policy.decide(actor.governance, { action: "access.manage", resource: `employee:${employeeId}:access`, scope: "ACCOUNT", params: { account: accountId } });
      if (decision.verdict !== "allow") throw refused("policy_denied", `The account's policy in effect does not let a person change what ${name} may use (${decision.reasonCodes.join(", ") || decision.verdict}). Decision ${decision.decisionId}.`, { decisionId: decision.decisionId });
      await this.rules.check(accountId, subject, asked.rules);
    }
    const holder = { kind: "employee" as const, id: employeeId, name };
    const writes: PreparedGrant[] = [];
    for (const m of asked.mailboxes) writes.push(await this.mailboxes.prepare(actor, holder, m));
    for (const c of asked.conversations) writes.push(await this.conversations.prepare(actor, holder, c));
    await this.db.tx(async () => {
      await enterCompany(this.db, accountId);
      await this.audit.holdChain(accountId);
      // One employee's access changes one at a time: a change made meanwhile waits for this one.
      await this.db.one("SELECT id FROM workforce.employees WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [accountId, employeeId]);
      await this.rules.apply(actor, subject, asked.rules);
      for (const write of writes) await write();
      await this.conversations.lookAgain(accountId, employeeId);
    });
    this.hooks.changed(accountId, { employeeId, cause: "the employee's access changed" });
    return this.view(accountId, employeeId);
  }

  private async nameOf(accountId: string, employeeId: string): Promise<string> {
    const row = /^[0-9a-f-]{36}$/i.test(employeeId) ? await this.db.one("SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2", [accountId, employeeId]) : null;
    if (row === null) throw missing("Employee");
    return String(row.name);
  }
}
