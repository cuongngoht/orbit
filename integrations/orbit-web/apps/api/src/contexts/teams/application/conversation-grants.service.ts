// WHAT A DEPARTMENT'S EMPLOYEES, OR ONE EMPLOYEE, MAY READ OF A PERSON'S TEAMS ACCOUNTS (a department's Settings → Access, an
// employee's Access). Connecting an account lets no employee read a word of it: its person chooses the conversations, one by
// one, and says for how long. When they say so, and the account's sign-in may send, the same people may propose messages to
// the chats among them. A grant gives nothing while the account is not signed in, and what an employee holds through one is
// the access resolver's to say at every use: the company's ceiling and the employee's own restriction bound it, and a
// temporary assistant reads only through its lead's.
//
// A change is decided by the account's policy -- `connection.manage` for an employee's own grant, `access.manage` for a
// department's (both people only) -- and held to what Microsoft says of the conversations NOW, asked before the change's
// transaction. Only those that are new to the grant in force are asked about: a person who shortens a grant, or adds one
// conversation to it, is not refused for another that Microsoft could not name just then. Inside the transaction the account
// is read again under a lock, and so is the holder; the live grant is revoked and the next one written, so the history
// stays, each with its record naming the holder. Once all of the change is written, what was let go by what was held before
// is held to it, in the same transaction (outbound-sender.ts).
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { ConversationGrantView, TeamsConversation, UpdateConversationAccess } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import { assertGrantee, ConversationAccessSlot, endOfGrant, isInForce, type ConversationAccess, type Grantee, type PreparedGrant } from "../../../modules/employee-access/granted-access.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import type { Actor } from "../../shared/application/commands.js";
import { conflictWith, refused } from "../../shared/domain.js";
import type { TodayConnection } from "../../today/infrastructure/connections.repository.js";
import { ConversationGrantRepository, type GrantHolder, type NewConversationGrant } from "../infrastructure/conversation-grants.repository.js";
import { ConversationDirectory } from "./conversation-directory.js";
import { OutboundSender } from "./outbound-sender.js";
import { TeamsAccounts } from "./teams-accounts.js";

// What a grant gives, as its record says it (never what a conversation is called: that is its people's).
function valueOf(g: NewConversationGrant): string {
  const parts = [`${g.conversations.length} ${g.conversations.length === 1 ? "conversation" : "conversations"}`];
  if (g.propose) parts.push("proposing messages");
  if (g.expiresAt !== null) parts.push(`until ${g.expiresAt}`);
  return parts.join(", ");
}

// What a grant's record says it is (an employee's own, or a department's).
export function grantSetting(holder: GrantHolder, connectionId: string, value: string): Record<string, string> {
  return holder.kind === "employee" ? { setting: `employee_access.teams.${connectionId}`, value, employeeId: holder.id } : { setting: `department_access.${holder.id}.teams.${connectionId}`, value };
}

function assertMaySend(c: TodayConnection, propose: boolean): void {
  if (propose && c.view.canWrite !== true) {
    throw conflictWith("connection_cannot_send", `${c.view.login} was not let send messages through Orbit Web: its person allows that first (Settings › Connections), before an employee may propose one.`);
  }
}

@Injectable()
export class ConversationGrantsService implements ConversationAccess, OnModuleInit {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(TeamsAccounts) private readonly accounts: TeamsAccounts,
    @Inject(ConversationGrantRepository) private readonly grants: ConversationGrantRepository,
    @Inject(ConversationDirectory) private readonly directory: ConversationDirectory,
    @Inject(OutboundSender) private readonly sender: OutboundSender,
    @Inject(ConversationAccessSlot) private readonly slot: ConversationAccessSlot,
  ) {}

  onModuleInit(): void {
    this.slot.fill(this);
  }

  // Every Teams account of the person, with the holder's grant on it: one that expired is shown off, as it was, with when it
  // expired -- so a person may give it again.
  async view(accountId: string, holder: Grantee): Promise<ConversationGrantView[]> {
    const [accounts, grants] = await Promise.all([this.accounts.list(accountId), this.grants.current(accountId, holder)]);
    return accounts.map(({ view: c }) => {
      const g = grants.find((x) => x.connectionId === c.id);
      return {
        connectionId: c.id,
        account: c.login,
        connectionState: c.state,
        canSend: c.canWrite === true,
        enabled: g !== undefined && isInForce(g.expiresAt),
        conversations: g?.conversations ?? [],
        propose: g?.propose ?? false,
        expiresAt: g?.expiresAt ?? null,
        grantedAt: g?.createdAt ?? null,
        grantedBy: g?.createdBy ?? null,
      };
    });
  }

  // One account's part of a change of a department's or an employee's access: decided, and held to the account and to what
  // Microsoft says of the conversations -- before the change's transaction. What it returns writes it, inside that
  // transaction.
  async prepare(actor: Actor, holder: Grantee, change: UpdateConversationAccess): Promise<PreparedGrant> {
    const { orbitId } = actor.command;
    const c = await this.accounts.account(orbitId, change.connectionId);
    await this.decided(actor, holder, c);
    if (!change.enabled) return () => this.turnOff(actor, holder, c.view.id);
    await this.accounts.working(orbitId, c.view.id);
    assertMaySend(c, change.propose);
    await assertGrantee(this.db, orbitId, holder, null, "conversation");
    const conversations = await this.called(c, holder, change.conversations);
    return () => this.give(actor, holder, c.view.id, change, conversations);
  }

  lookAgain(accountId: string, employeeId: string | null): Promise<void> {
    return this.sender.lookAgain(accountId, employeeId);
  }

  private async decided(actor: Actor, holder: Grantee, c: TodayConnection): Promise<void> {
    const d = await this.policy.decide(
      actor.governance,
      holder.kind === "employee"
        ? { action: "connection.manage", resource: `employee:${holder.id}:teams:${c.view.id}`, scope: "ACCOUNT", params: { connection: "teams" } }
        : { action: "access.manage", resource: `department:${holder.id}:teams:${c.view.id}`, scope: "ACCOUNT", params: { account: actor.command.orbitId } },
    );
    if (d.verdict === "allow") return;
    throw refused("policy_denied", `The account's policy in effect does not let a person change what ${holder.name} may read of ${c.view.login} (${d.reasonCodes.join(", ") || d.verdict}). Decision ${d.decisionId}.`, { decisionId: d.decisionId });
  }

  // The conversations a change names, each by what it is called: as the grant in force has it, or as Microsoft says it now.
  private async called(c: TodayConnection, holder: Grantee, keys: readonly string[]): Promise<TeamsConversation[]> {
    const held = (await this.grants.current(c.orbitId, holder)).find((g) => g.connectionId === c.view.id);
    const known = new Map((held !== undefined && isInForce(held.expiresAt) ? held.conversations : []).map((x) => [x.key, x]));
    for (const x of await this.directory.named(c, keys.filter((k) => !known.has(k)))) known.set(x.key, x);
    return keys.map((k) => known.get(k) as TeamsConversation);
  }

  private async give(actor: Actor, holder: Grantee, connectionId: string, change: UpdateConversationAccess, conversations: TeamsConversation[]): Promise<void> {
    const { orbitId, actor: by } = actor.command;
    const at = new Date().toISOString();
    // Read again under locks: an account that was removed or signed out, or a holder who left, since the change was prepared
    // refuses it.
    const c = await this.accounts.working(orbitId, connectionId, "share");
    assertMaySend(c, change.propose);
    await assertGrantee(this.db, orbitId, holder, "share", "conversation");
    const replaced = await this.grants.revokeLive(orbitId, holder, connectionId, by, at, "replaced by a change");
    const grant: NewConversationGrant = {
      id: randomUUID(),
      employeeId: holder.kind === "employee" ? holder.id : null,
      departmentId: holder.kind === "department" ? holder.id : null,
      connectionId,
      conversations,
      propose: change.propose,
      expiresAt: endOfGrant(change.expiresInDays, at, replaced, () => `${holder.name} holds no grant on ${c.view.login} that runs out later: there is no end to keep. Choose when it ends.`),
    };
    await this.grants.insert(orbitId, grant, by, at);
    await this.audit.record(actor.governance, { type: "settings.privileged.changed", outcome: "authorized", data: grantSetting(holder, connectionId, valueOf(grant)) });
  }

  // Taken back: nothing to record when there was nothing to take back.
  private async turnOff(actor: Actor, holder: Grantee, connectionId: string): Promise<void> {
    const had = await this.grants.revokeLive(actor.command.orbitId, holder, connectionId, actor.command.actor, new Date().toISOString(), "turned off");
    if (had) await this.audit.record(actor.governance, { type: "settings.privileged.changed", outcome: "narrowed", data: grantSetting(holder, connectionId, "off") });
  }
}
