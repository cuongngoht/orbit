// WHAT IS GRANTED IN PARTS, as the Settings and Access pages show and change it: a mailbox by its folders (0.8.2), a Teams
// account by its conversations (0.9.0). What each is, and who may read which part of it, is the context's that has it --
// its connections, its grants, its provider -- so this module reaches it only through a slot, which that context fills
// when it starts. Until it does, there is nothing of the kind to show, and a change of one is refused.
//
// The grants of both keep the same rules, so those are here once: whose a grant is, when it ends, and that nobody holds
// one for somebody who left, or through a department that was archived.
import { HttpStatus, Injectable } from "@nestjs/common";
import type { ConversationGrantView, MailboxGrantView, UpdateConversationAccess, UpdateMailboxAccess } from "@orbit-web/contracts";
import { ApiError } from "../../common/errors.js";
import type { Actor } from "../../contexts/shared/application/commands.js";
import { conflictWith, missing } from "../../contexts/shared/domain.js";
import type { Db } from "../../infra/db/db.js";

const DAY_MS = 86_400_000;

// Whose a grant is: a department's (every employee of it reads what it names, unless its own grant says otherwise), or one
// employee's own.
export interface Grantee {
  kind: "department" | "employee";
  id: string;
  name: string;
}

// A change of one grant, decided and checked before the change's transaction: it is written inside it.
export type PreparedGrant = () => Promise<void>;

export interface GrantedAccess<View, Change> {
  // Everything of the kind the account has now, with the holder's grant on it.
  view(accountId: string, holder: Grantee): Promise<View[]>;
  // Decided under the account's policy and held to the connection and to what its provider says now -- before the
  // transaction, since it asks the provider. Throws to refuse.
  prepare(actor: Actor, holder: Grantee, change: Change): Promise<PreparedGrant>;
}

class GrantedAccessSlot<View, Change, Access extends GrantedAccess<View, Change> = GrantedAccess<View, Change>> implements GrantedAccess<View, Change> {
  protected filled: Access | null = null;

  constructor(private readonly what: string) {}

  fill(access: Access): void {
    this.filled = access;
  }

  view(accountId: string, holder: Grantee): Promise<View[]> {
    return this.filled === null ? Promise.resolve([]) : this.filled.view(accountId, holder);
  }

  // async, so that the refusal is a rejection, never a throw.
  async prepare(actor: Actor, holder: Grantee, change: Change): Promise<PreparedGrant> {
    if (this.filled === null) throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, "unavailable", `${this.what} are not available here.`);
    return this.filled.prepare(actor, holder, change);
  }
}

export type MailboxAccess = GrantedAccess<MailboxGrantView, UpdateMailboxAccess>;
export const MAILBOX_ACCESS = Symbol("MAILBOX_ACCESS");
@Injectable()
export class MailboxAccessSlot extends GrantedAccessSlot<MailboxGrantView, UpdateMailboxAccess> {
  constructor() {
    super("Mailboxes");
  }
}

export interface ConversationAccess extends GrantedAccess<ConversationGrantView, UpdateConversationAccess> {
  // What was let go by what somebody held -- a message that waits for its next try -- is held to what they hold now. Inside the
  // change's transaction, once all of it is written. (`employeeId` null: anybody's.)
  lookAgain(accountId: string, employeeId: string | null): Promise<void>;
}
export const CONVERSATION_ACCESS = Symbol("CONVERSATION_ACCESS");
@Injectable()
export class ConversationAccessSlot extends GrantedAccessSlot<ConversationGrantView, UpdateConversationAccess, ConversationAccess> implements ConversationAccess {
  constructor() {
    super("Teams conversations");
  }

  async lookAgain(accountId: string, employeeId: string | null): Promise<void> {
    await this.filled?.lookAgain(accountId, employeeId);
  }
}

// ---- the rules every such grant keeps -----------------------------------------------------------------------------------

export const isInForce = (expiresAt: string | null): boolean => expiresAt === null || Date.parse(expiresAt) > Date.now();

// When a grant given at `at` ends: never, so many days later, or -- "keep" -- exactly when the grant it replaces was to,
// which must be still to come (a grant that never ran out, or ran out already, has no end to keep).
export function endOfGrant(days: number | null | "keep", at: string, replaced: { expiresAt: string | null } | undefined, nothing: () => string): string | null {
  if (days === null) return null;
  if (days !== "keep") return new Date(Date.parse(at) + days * DAY_MS).toISOString();
  const end = replaced?.expiresAt ?? null;
  if (end === null || Date.parse(end) <= Date.parse(at)) throw conflictWith("nothing_to_keep", nothing());
  return end;
}

// The holder may be given one: an employee who works here (or is to), a department that was not archived. `lock`: it stays
// so until the caller's transaction ends. `what`: "mailbox", "conversation".
export async function assertGrantee(db: Db, orbitId: string, holder: Grantee, lock: "share" | null, what: string): Promise<void> {
  const forShare = lock === "share" ? " FOR SHARE" : "";
  if (holder.kind === "department") {
    const d = await db.one(`SELECT archived_at FROM workforce.departments WHERE account_id = $1 AND id = $2${forShare}`, [orbitId, holder.id]);
    if (d === null) throw missing("Department");
    if (d.archived_at !== null) throw conflictWith("department_archived", `${holder.name} is archived: no ${what} is opened to it.`);
    return;
  }
  const row = await db.one(`SELECT employment FROM workforce.employees WHERE account_id = $1 AND id = $2${forShare}`, [orbitId, holder.id]);
  if (row === null) throw missing("Employee");
  if (row.employment === "archived" || row.employment === "deleted") throw conflictWith("employee_not_employed", `${holder.name} is no longer employed here: no ${what} is opened to them.`);
}
