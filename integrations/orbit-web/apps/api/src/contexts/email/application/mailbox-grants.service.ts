// WHAT A DEPARTMENT'S EMPLOYEES, OR ONE EMPLOYEE, MAY READ OF THE ACCOUNT'S MAILBOXES (0.8.2: a department's Settings →
// Access, an employee's Access → Mailboxes). Connecting a mailbox lets no employee read it: a person of the account lets a
// department's employees -- or one employee, beyond or instead of its department's grant -- read chosen folders
// (Microsoft) or labels (Gmail) of one mailbox, never its junk or its trash, and, when they say so, their messages'
// attachments; for a while, or until they take it back. A grant gives nothing while its connection does not work, and
// what an employee holds through one is the access resolver's to say at every use (the company's ceiling for the mailbox
// and the employee's own restriction bound it; a temporary assistant reads only through its lead's).
//
// A change is decided by the account's policy -- `connection.manage` for an employee's own grant, `access.manage` for a
// department's (both people only) -- and held to what the mailbox's provider lists NOW, asked before the change's
// transaction (the Access and Settings pages run every part of a change in one). Inside it, the connection is read again
// under a lock -- still connected, still able to read -- and so is the holder (an employee still employed, a department
// not archived): a disconnect or an archive committed meanwhile refuses the change, and a disconnect that waited for it
// takes back what it wrote. The live grant is revoked and the next one written, so the history stays, each with its
// record naming the holder. A person's look at a mailbox's folders (GET /api/email/connections/:id/folders) is what a
// grant's form chooses from.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { EMAIL_LIMITS, isWorkforceId, UNGRANTED_FOLDER_KINDS, type MailboxFoldersView, type MailboxGrantView, type UpdateMailboxAccess } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import { MailboxAccessSlot, type MailboxAccess, type MailboxHolder, type PreparedMailboxChange } from "../../../modules/employee-access/mailbox-access.port.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import type { Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, refused, unprocessable } from "../../shared/domain.js";
import { EmailConnectionRepository, type EmailConnectionRecord } from "../infrastructure/connections.repository.js";
import { MailboxGrantRepository, type NewMailboxGrant } from "../infrastructure/mailbox-grants.repository.js";
import { notConnected, readRefusal } from "./email-access.js";
import type { MailFolders } from "./email-provider.port.js";
import { MailboxReader } from "./mailbox-reader.js";

const DAY_MS = 86_400_000;
const CONNECTION = "Mailbox connection";

// What a grant gives, as its record says it (never a folder's name: those are the mailbox's).
function valueOf(g: NewMailboxGrant): string {
  const parts = [`${g.folders.length} ${g.folders.length === 1 ? "folder" : "folders"}`];
  if (g.attachments) parts.push("attachments");
  if (g.reply) parts.push("replies");
  if (g.send) parts.push("new mail");
  if (g.recipients.length > 0) parts.push(`${g.recipients.length} allowed recipients`);
  if (g.expiresAt !== null) parts.push(`until ${g.expiresAt}`);
  return parts.join(", ");
}

const isLive = (expiresAt: string | null): boolean => expiresAt === null || Date.parse(expiresAt) > Date.now();

// What a grant's record says it is (an employee's own, or a department's).
function settingOf(holder: MailboxHolder, connectionId: string, value: string): Record<string, string> {
  return holder.kind === "employee" ? { setting: `employee_access.mailbox.${connectionId}`, value, employeeId: holder.id } : { setting: `department_access.${holder.id}.mailbox.${connectionId}`, value };
}

// When a grant given at `at` ends: never, so many days later, or -- "keep" -- exactly when the grant it replaces was to,
// which must be still to come (a grant that never ran out, or ran out already, has no end to keep).
function endOf(days: number | null | "keep", at: string, replaced: { expiresAt: string | null } | undefined, nothing: () => string): string | null {
  if (days === null) return null;
  if (days !== "keep") return new Date(Date.parse(at) + days * DAY_MS).toISOString();
  const end = replaced?.expiresAt ?? null;
  if (end === null || Date.parse(end) <= Date.parse(at)) throw conflictWith("nothing_to_keep", nothing());
  return end;
}

// Replying and sending are let only on a mailbox whose sign-in sends: a person signs in to it again, letting it send,
// first (a sign-in again that stops sending takes them back at every send, as the grant is read then).
function mayWrite(c: EmailConnectionRecord, change: { reply: boolean; send: boolean }): void {
  if ((change.reply || change.send) && !c.view.canSend) {
    throw conflictWith("connection_cannot_send", `${c.view.mailbox}'s sign-in does not let Orbit Web send mail: a person signs in to it again, letting it send, before an employee may reply or send from it.`);
  }
}

@Injectable()
export class MailboxGrantsService implements MailboxAccess, OnModuleInit {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EmailConnectionRepository) private readonly connections: EmailConnectionRepository,
    @Inject(MailboxGrantRepository) private readonly grants: MailboxGrantRepository,
    @Inject(MailboxReader) private readonly reader: MailboxReader,
    @Inject(MailboxAccessSlot) private readonly slot: MailboxAccessSlot,
  ) {}

  onModuleInit(): void {
    this.slot.fill(this);
  }

  // ---- a person's look at a mailbox ---------------------------------------------------------------------------------

  // The folders (or labels) a grant may name, as the provider lists them now: junk and trash listed, never grantable.
  async folders(actor: Actor, connectionId: string): Promise<MailboxFoldersView> {
    if (actor.owner === null) throw refused("person_only", "Only a person of the account looks into a mailbox's folders.");
    const c = await this.connection(actor.command.orbitId, connectionId);
    if (c.view.state !== "connected") throw conflictWith("connection_not_connected", notConnected(c.view).message);
    const listed = await this.listed(actor.command.orbitId, c);
    return { connectionId: c.view.id, folders: listed.folders.map((f) => ({ ...f, grantable: !UNGRANTED_FOLDER_KINDS.includes(f.kind) })), truncated: listed.truncated };
  }

  // ---- the Access page's mailboxes (MailboxAccess) ------------------------------------------------------------------

  // Every mailbox of the account that is not disconnected, with the holder's grant on it: one that expired is shown off,
  // as it was, with when it expired -- so a person may give it again.
  async view(accountId: string, holder: MailboxHolder): Promise<MailboxGrantView[]> {
    const [connections, grants] = await Promise.all([this.connections.list(accountId), this.grants.current(accountId, holder)]);
    const byConnection = new Map(grants.map((g) => [g.connectionId, g]));
    return connections
      .filter((c) => c.state !== "disconnected")
      .map((c) => {
        const g = byConnection.get(c.id);
        return {
          connectionId: c.id,
          provider: c.provider,
          mailbox: c.mailbox,
          connectionState: c.state,
          canSend: c.canSend,
          enabled: g !== undefined && isLive(g.expiresAt),
          folders: g?.folders ?? [],
          attachments: g?.attachments ?? false,
          reply: g?.reply ?? false,
          send: g?.send ?? false,
          recipients: g?.recipients ?? [],
          expiresAt: g?.expiresAt ?? null,
          grantedAt: g?.createdAt ?? null,
          grantedBy: g?.createdBy ?? null,
        };
      });
  }

  // One mailbox's part of a change of a department's or an employee's access: decided, and held to the connection and to
  // the folders its provider lists now -- before the change's transaction. What it returns writes it, inside that
  // transaction.
  async prepare(actor: Actor, holder: MailboxHolder, change: UpdateMailboxAccess): Promise<PreparedMailboxChange> {
    const orbitId = actor.command.orbitId;
    const c = await this.connection(orbitId, change.connectionId);
    const decision =
      holder.kind === "employee"
        ? await this.policy.decide(actor.governance, { action: "connection.manage", resource: `employee:${holder.id}:mailbox:${c.view.id}`, scope: "ACCOUNT", params: { connection: "email" } })
        : await this.policy.decide(actor.governance, { action: "access.manage", resource: `department:${holder.id}:mailbox:${c.view.id}`, scope: "ACCOUNT", params: { account: orbitId } });
    if (decision.verdict !== "allow") {
      throw refused("policy_denied", `The account's policy in effect does not let a person change what ${holder.name} may read of ${c.view.mailbox} (${decision.reasonCodes.join(", ") || decision.verdict}). Decision ${decision.decisionId}.`, { decisionId: decision.decisionId });
    }
    if (!change.enabled) return () => this.turnOff(actor, holder, c.view.id);
    if (c.view.state !== "connected" || !c.view.canRead) throw conflictWith("connection_not_connected", `${notConnected(c.view).message} Until then no employee is let read ${c.view.mailbox}.`);
    mayWrite(c, change);
    await this.holding(orbitId, holder, null);
    const folders = this.chosen(c, change.folders, await this.listed(orbitId, c));
    return () => this.give(actor, holder, c.view.id, { ...change, folders });
  }

  // ---- inside -------------------------------------------------------------------------------------------------------

  private async give(actor: Actor, holder: MailboxHolder, connectionId: string, change: Omit<UpdateMailboxAccess, "folders"> & { folders: { id: string; name: string }[] }): Promise<void> {
    const orbitId = actor.command.orbitId;
    const at = new Date().toISOString();
    // Read again under locks: a disconnect, a lost sign-in or an archive since the change was prepared refuses it.
    const c = await this.connections.get(orbitId, connectionId, "share");
    if (c === null) throw missing(CONNECTION);
    if (c.view.state !== "connected" || !c.view.canRead) throw conflictWith("connection_not_connected", `${c.view.mailbox} stopped working while the change was made: ${notConnected(c.view).message}`);
    mayWrite(c, change);
    await this.holding(orbitId, holder, "share");
    const replaced = await this.grants.revokeLive(orbitId, holder, connectionId, actor.command.actor, at, "replaced by a change");
    const grant: NewMailboxGrant = {
      id: randomUUID(),
      employeeId: holder.kind === "employee" ? holder.id : null,
      departmentId: holder.kind === "department" ? holder.id : null,
      connectionId,
      folders: change.folders,
      attachments: change.attachments,
      reply: change.reply,
      send: change.send,
      recipients: change.recipients,
      expiresAt: endOf(change.expiresInDays, at, replaced, () => `${holder.name} holds no grant on ${c.view.mailbox} that runs out later: there is no end to keep. Choose when it ends.`),
    };
    await this.grants.insert(orbitId, grant.id, grant, actor.command.actor, at);
    await this.audit.record(actor.governance, { type: "settings.privileged.changed", outcome: "authorized", data: settingOf(holder, connectionId, valueOf(grant)) });
  }

  // Taken back: nothing to record when there was nothing to take back.
  private async turnOff(actor: Actor, holder: MailboxHolder, connectionId: string): Promise<void> {
    const had = await this.grants.revokeLive(actor.command.orbitId, holder, connectionId, actor.command.actor, new Date().toISOString(), "turned off");
    if (had) await this.audit.record(actor.governance, { type: "settings.privileged.changed", outcome: "narrowed", data: settingOf(holder, connectionId, "off") });
  }

  // The folders a change names, as the provider lists them now: one it does not list, junk and trash refused.
  private chosen(c: EmailConnectionRecord, ids: string[], listed: MailFolders): { id: string; name: string }[] {
    const byId = new Map(listed.folders.map((f) => [f.id, f]));
    return ids.map((id) => {
      const f = byId.get(id);
      if (f === undefined) {
        const more = listed.truncated ? " (it holds more folders than Orbit Web lists: choose among those listed)" : "";
        throw unprocessable("folder_unknown", `${JSON.stringify(id.slice(0, 80))} is not a folder ${c.view.mailbox} has now${more}: choose again from its folders.`);
      }
      if (UNGRANTED_FOLDER_KINDS.includes(f.kind)) throw unprocessable("folder_not_grantable", `${JSON.stringify(f.name)} is ${c.view.mailbox}'s ${f.kind}: no employee is ever let read it.`);
      return { id: f.id, name: f.name.slice(0, EMAIL_LIMITS.folderNameLength) };
    });
  }

  private async listed(orbitId: string, c: EmailConnectionRecord): Promise<MailFolders> {
    try {
      return await this.reader.read(orbitId, c.view.id, (provider, call) => provider.folders(call));
    } catch (err) {
      throw readRefusal(err);
    }
  }

  private async connection(orbitId: string, id: string): Promise<EmailConnectionRecord> {
    const c = isWorkforceId(id) ? await this.connections.get(orbitId, id) : null;
    if (c === null) throw missing(CONNECTION);
    return c;
  }

  // Nobody is let read a mailbox for an employee who left (or never was this account's), nor through a department that
  // was archived.
  private async holding(orbitId: string, holder: MailboxHolder, lock: "share" | null): Promise<void> {
    const forShare = lock === "share" ? " FOR SHARE" : "";
    if (holder.kind === "department") {
      const d = await this.db.one(`SELECT archived_at FROM workforce.departments WHERE account_id = $1 AND id = $2${forShare}`, [orbitId, holder.id]);
      if (d === null) throw missing("Department");
      if (d.archived_at !== null) throw conflictWith("department_archived", `${holder.name} is archived: no mailbox is opened to it.`);
      return;
    }
    const row = await this.db.one(`SELECT employment FROM workforce.employees WHERE account_id = $1 AND id = $2${forShare}`, [orbitId, holder.id]);
    if (row === null) throw missing("Employee");
    if (row.employment === "archived" || row.employment === "deleted") throw conflictWith("employee_not_employed", `${holder.name} is no longer employed here: no mailbox is opened to them.`);
  }
}
