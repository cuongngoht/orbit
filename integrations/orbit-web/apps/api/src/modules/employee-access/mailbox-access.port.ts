// WHAT A DEPARTMENT'S EMPLOYEES, OR ONE EMPLOYEE, MAY READ OF THE ACCOUNT'S MAILBOXES, as the Settings and Access pages
// show and change it (0.8.2). The mailboxes are the email context's -- its connections, its grants, its providers -- so
// this module reaches them only through this slot, which the email context fills when it starts. Until it does, there is
// no mailbox to show, and a change of one is refused.
import { HttpStatus, Injectable } from "@nestjs/common";
import type { MailboxGrantView, UpdateMailboxAccess } from "@orbit-web/contracts";
import { ApiError } from "../../common/errors.js";
import type { Actor } from "../../contexts/shared/application/commands.js";

// A change of one mailbox's grant, decided and checked before the change's transaction: `write` runs inside it.
export type PreparedMailboxChange = () => Promise<void>;

// Whose grant it is: a department's (every employee of it reads what it names, unless its own grant says otherwise), or
// one employee's own.
export interface MailboxHolder {
  kind: "department" | "employee";
  id: string;
  name: string;
}

export interface MailboxAccess {
  // Every mailbox of the account that is not disconnected, with the holder's live grant on it.
  view(accountId: string, holder: MailboxHolder): Promise<MailboxGrantView[]>;
  // Decided under the account's policy and held to the connection and to what its provider lists now (a folder it does not
  // list, junk or trash refused) -- before the transaction, since it asks the provider. Throws to refuse.
  prepare(actor: Actor, holder: MailboxHolder, change: UpdateMailboxAccess): Promise<PreparedMailboxChange>;
}

export const MAILBOX_ACCESS = Symbol("MAILBOX_ACCESS");

@Injectable()
export class MailboxAccessSlot implements MailboxAccess {
  private filled: MailboxAccess | null = null;

  fill(access: MailboxAccess): void {
    this.filled = access;
  }

  view(accountId: string, holder: MailboxHolder): Promise<MailboxGrantView[]> {
    return this.filled === null ? Promise.resolve([]) : this.filled.view(accountId, holder);
  }

  // async, so that the refusal is a rejection, never a throw.
  async prepare(actor: Actor, holder: MailboxHolder, change: UpdateMailboxAccess): Promise<PreparedMailboxChange> {
    if (this.filled === null) throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, "unavailable", "Mailboxes are not available here.");
    return this.filled.prepare(actor, holder, change);
  }
}
