// WHAT AN EMPLOYEE READS THE ACCOUNT'S MAILBOXES WITH, NOW (0.8.2): for each mailbox, the grant the access resolver says
// it reads through -- its own, else its department's; a temporary assistant only its lead's -- when the resolver lets it
// read at all (the company's ceiling, its own restriction, its employment), on a connection that works now. Replying and
// sending are what the grant says only where the resolver lets it write (READ_WRITE): a READ_ONLY holder reads. Asked at
// every call of an email tool and every mail proposed or sent, so what was taken back since gives nothing.
import { Inject, Injectable } from "@nestjs/common";
import { EffectiveAccessService, readable, writable } from "../../../modules/employee-access/effective-access.service.js";
import { MailboxGrantRepository, type ReadableGrant } from "../infrastructure/mailbox-grants.repository.js";

@Injectable()
export class ReadableMailboxes {
  constructor(
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(MailboxGrantRepository) private readonly grants: MailboxGrantRepository,
  ) {}

  async readable(orbitId: string, employeeId: string): Promise<ReadableGrant[]> {
    const held = (await this.access.mailboxesOf(orbitId, employeeId)).filter((m) => readable(m.access) && m.grant !== null);
    const live = await this.grants.live(orbitId, held.map((m) => m.grant?.id ?? ""));
    return live.map((g) => (held.some((m) => m.grant?.id === g.id && writable(m.access)) ? g : { ...g, reply: false, send: false }));
  }

  // Whether the employee may read one folder of one mailbox (whatever the mailbox's sign-in says now).
  async mayRead(orbitId: string, employeeId: string, connectionId: string, folderId: string): Promise<boolean> {
    const m = (await this.access.mailboxesOf(orbitId, employeeId)).find((x) => x.connection.id === connectionId);
    return m !== undefined && readable(m.access) && m.grant !== null && m.grant.folderIds.includes(folderId);
  }
}
