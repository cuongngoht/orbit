// WHAT AN EMAIL SOURCE WATCHES (0.8.2, Automation › Event sources): one folder (Microsoft) or label (Gmail) of a mailbox
// the account connected, chosen when the source is made and fixed for ever -- never its junk or its trash, which no
// employee is ever let read either. Its mail is read by Orbit Web's own sync, as the mailbox's own sign-in: what is
// received there from the moment its sync was asked to start, and nothing before. That moment is taken just before the
// provider is asked where the folder's changes stand, and the source is made as of it: a mail received while the source
// is being made is the source's. Graph's changes of the folder are read from that moment (less a margin, and filtered
// on the time each mail was received); Gmail's history starts where Gmail answered, a moment after it -- a mail received
// in between is not read. A second source on a folder another source already watches shares that folder's sync: it
// takes what the sync reads after the source was made.
//
// What a rule of an email source may start is held to what the employee its work goes to may read: the access resolver
// lets it read that folder (through its own grant or its department's), or nothing is started (`standing`, asked when a
// rule is written, when it starts work and when an approval of it is carried out).
import { Inject, Injectable } from "@nestjs/common";
import { EMAIL_LIMITS, isWorkforceId, UNGRANTED_FOLDER_KINDS, type SourceMailboxRequest, type SourceMailboxView } from "@orbit-web/contracts";
import type { EmailSources, MailboxStanding, PreparedWatch } from "../../automation/application/email-sources.port.js";
import { conflictWith, missing, unprocessable } from "../../shared/domain.js";
import { EmailConnectionRepository } from "../infrastructure/connections.repository.js";
import { WatchedFolderRepository } from "../infrastructure/watched-folders.repository.js";
import { notConnected, readRefusal } from "./email-access.js";
import { MailboxReader } from "./mailbox-reader.js";
import { ReadableMailboxes } from "./readable-mailboxes.js";

const CONNECTION = "Mailbox connection";

@Injectable()
export class SourceFolders implements EmailSources {
  constructor(
    @Inject(EmailConnectionRepository) private readonly connections: EmailConnectionRepository,
    @Inject(MailboxReader) private readonly reader: MailboxReader,
    @Inject(WatchedFolderRepository) private readonly watched: WatchedFolderRepository,
    @Inject(ReadableMailboxes) private readonly mailboxes: ReadableMailboxes,
  ) {}

  async prepare(orbitId: string, m: SourceMailboxRequest): Promise<PreparedWatch> {
    const c = isWorkforceId(m.connectionId) ? await this.connections.get(orbitId, m.connectionId) : null;
    if (c === null) throw missing(CONNECTION);
    if (c.view.state !== "connected" || !c.view.canRead) throw conflictWith("connection_not_connected", `${notConnected(c.view).message} Until then no source watches ${c.view.mailbox}.`);
    try {
      return await this.reader.read(orbitId, c.view.id, async (provider, call) => {
        const listed = await provider.folders(call);
        const f = listed.folders.find((x) => x.id === m.folderId);
        if (f === undefined) {
          const more = listed.truncated ? " (it holds more folders than Orbit Web lists: choose among those listed)" : "";
          throw unprocessable("folder_unknown", `${JSON.stringify(m.folderId.slice(0, 80))} is not a folder ${c.view.mailbox} has now${more}: choose again from its folders.`);
        }
        if (UNGRANTED_FOLDER_KINDS.includes(f.kind)) throw unprocessable("folder_not_watchable", `${JSON.stringify(f.name)} is ${c.view.mailbox}'s ${f.kind}: no source watches it, as no employee is ever let read it.`);
        const from = new Date().toISOString();
        const cursor = await provider.syncStart(call, f.id, from);
        return { connectionId: c.view.id, folderId: f.id, folderName: f.name.slice(0, EMAIL_LIMITS.folderNameLength), cursor, from };
      });
    } catch (err) {
      throw readRefusal(err);
    }
  }

  async watch(orbitId: string, sourceId: string, p: PreparedWatch, at: string): Promise<void> {
    // Read again under a lock: a disconnect or a lost sign-in since the source was prepared refuses it, and a disconnect
    // that waited for it finds the source made (which then watches a mailbox that takes nothing).
    const c = await this.connections.get(orbitId, p.connectionId, "share");
    if (c === null) throw missing(CONNECTION);
    if (c.view.state !== "connected" || !c.view.canRead) throw conflictWith("connection_not_connected", `${c.view.mailbox} stopped working while the source was made: ${notConnected(c.view).message}`);
    await this.watched.insert(orbitId, sourceId, p, at);
    await this.watched.start(orbitId, sourceId, p, p.cursor, at);
  }

  describe(orbitId: string, sourceIds: readonly string[]): Promise<Map<string, SourceMailboxView>> {
    return this.watched.describe(orbitId, sourceIds);
  }

  // What the employee holds is what lets it read the folder; whether the mailbox's sign-in works now is the reading's to
  // say (a grant gives nothing while it does not, and gives again once a person signs in again -- a disconnect revokes it).
  async standing(orbitId: string, sourceId: string, employeeId: string): Promise<MailboxStanding | null> {
    const w = await this.watched.standing(orbitId, sourceId);
    if (w === null) return null;
    return { mailbox: w.mailbox, folderName: w.folderName, granted: await this.mailboxes.mayRead(orbitId, employeeId, w.connectionId, w.folderId) };
  }
}
