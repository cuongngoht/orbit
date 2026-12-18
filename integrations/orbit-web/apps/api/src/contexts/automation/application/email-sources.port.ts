// AN EMAIL SOURCE'S MAILBOX (0.8.2): what automation asks of the email context about the folder an email source watches.
// Automation keeps the source (its name, its state, its revisions, its events); the email context keeps which folder of
// which mailbox it watches and how Orbit Web's sync of that folder stands, and reads the mailbox. Bound by the composition
// (office.module.ts) to the email context; automation never reads a mailbox itself.
import type { MissionTarget, SourceMailboxRequest, SourceMailboxView } from "@orbit-web/contracts";

export const EMAIL_SOURCES = Symbol("EMAIL_SOURCES");

// A folder a new email source would watch, as its mailbox's provider listed it, and where its sync would start from.
export interface PreparedWatch {
  connectionId: string;
  folderId: string;
  folderName: string;
  // The provider's own place in the folder's changes, taken as the source was prepared: what arrives from then on.
  cursor: string;
  // When that place was asked for (taken just before the provider was asked): the source watches mail received from
  // then on, so none received while the source is being made is left out.
  from: string;
}

export interface EmailSources {
  // The folder a new email source would watch, held to what its mailbox's provider lists now -- refused when the mailbox
  // does not work, or the folder is not one it lists, or is its junk or its trash. Asked of the provider, so never inside
  // a transaction.
  prepare(orbitId: string, mailbox: SourceMailboxRequest): Promise<PreparedWatch>;
  // Inside the new source's transaction: the connection read again under a lock (still connected, still able to read)
  // and the folder watched. A folder no other source that is not retired watches is read from the prepared cursor on.
  watch(orbitId: string, sourceId: string, prepared: PreparedWatch, at: string): Promise<void>;
  // The folders these sources watch, with how their sync stands (a source that is not an email source is absent).
  describe(orbitId: string, sourceIds: readonly string[]): Promise<Map<string, SourceMailboxView>>;
  // The folder an email source watches, and whether an employee may read it: a grant of theirs on it that is neither
  // revoked nor expired (null: the source watches no folder). Read as it stands (inside a transaction, as that
  // transaction sees it).
  standing(orbitId: string, sourceId: string, employeeId: string): Promise<MailboxStanding | null>;
}

export interface MailboxStanding {
  mailbox: string;
  folderName: string;
  granted: boolean;
}

// Why the work a rule of an email source starts may not go where its template revision sends it (null: it may): to one
// employee by name -- who is let read the folder the source watches, since the work is about mail of that folder and
// reading it is what the work takes. A department's work goes to whoever leads it then, whom no grant names. Said as a
// clause, for an answer to the owner, an execution's reason and a simulation's blockers alike.
export async function mailboxGap(mail: EmailSources, orbitId: string, sourceId: string, target: MissionTarget): Promise<{ code: string; words: string } | null> {
  if (target.kind !== "employee") return { code: "email_target_not_employee", words: `the template revision's missions go to ${target.kind === "ceo" ? "the CEO" : "a department"}, and work an email source starts goes to one employee by name, who is let read its folder` };
  const w = await mail.standing(orbitId, sourceId, target.employeeId);
  if (w === null) return { code: "mailbox_not_granted", words: "the event source watches no mailbox folder" };
  if (!w.granted) return { code: "mailbox_not_granted", words: `the employee the template revision's missions go to may not read ${JSON.stringify(w.folderName)} of ${w.mailbox} (a person lets them, on their Access page)` };
  return null;
}
