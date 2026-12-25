// THE FOLDERS EMAIL SOURCES WATCH, READ (0.8.2, P4-3): Orbit Web's own sync of each watched folder, every minute -- a
// durable job per connection (`email.sync`, one a minute however often it is asked for) that reads the connection's
// watched folders in turn, as the mailbox's own sign-in and in the mailbox's turns (every employee's read and every sync
// of a mailbox share them).
//
// A folder is read by ONE sync at a time (a lease on its sync state; what a sync writes back is written only while it
// still holds it), from the provider's own place in its changes (its cursor): what arrived since, a page at a time, at
// most SYNC_MESSAGES messages a run -- the next run goes on from there. Each arrived message is read once, as what it
// is and never what it says, and -- while it is still in the folder and not set aside -- handed to automation as an
// event of each source that watches the folder (MAIL_EVENTS), its loop guards arrived-mail.ts's. The cursor is written
// after each page, past what was handed on: a run cut short reads again only what it had not finished, and each mail is
// the same event however often it is read.
//
// A cursor the provider no longer knows (LOST) -- or one Orbit Web does not follow -- is started afresh, and what arrived
// meanwhile is read again a bounded way: the folder's newest messages received since an hour before the last mail taken,
// at most RESYNC_MESSAGES, each the same event if it was taken already. The folder counts it.
//
// A message the provider will not give as it arrived (an answer larger than Orbit Web reads, a refusal) is PASSED OVER
// at once; one it fails to give (a failure on its side) is waited for -- the run ends there, and the next reads it again,
// so nothing after it is taken first -- until it has failed UNREADABLE_RUNS runs; then it is passed over too. A message
// passed over is no event: the folder counts it and says why, and no one message holds up the mail after it for ever.
//
// What the provider answers is the folder's trouble, never the job's: counted on its sync state and said there (its
// sources show it). A provider that asks Orbit Web to wait is waited out -- none of the mailbox's watched folders is
// read before then -- and a sign-in it no longer honours is lost (MailboxReader): the folders wait for a person to sign
// in again. Nothing here starts work: automation's rules do, under the account's grants and its policy.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import { JobQueue, type JobContext, type JobOutcome, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { EmailConnectionRepository } from "../infrastructure/connections.repository.js";
import { OutboundRepository } from "../infrastructure/outbound.repository.js";
import { WatchedFolderRepository, type SyncLease, type WatchedFolder } from "../infrastructure/watched-folders.repository.js";
import { answeredIdsOf, arrivedMailOf, outboundIdOf } from "./arrived-mail.js";
import { EmailProviderError, type EmailProvider, type MailArrival, type MailboxCall } from "./email-provider.port.js";
import { MAIL_EVENTS, type MailEvents } from "./mail-events.port.js";
import { MailboxReader } from "./mailbox-reader.js";

export const SYNC_JOB = "email.sync";
const TICK_MS = 60_000;
const DEADLINE_MS = 5 * 60_000;
// Longer than a run may take: a run given up on still holds its folders until it would have ended.
const LEASE_MS = DEADLINE_MS + 60_000;
// Messages one run reads of one folder, and asks for at a time.
export const SYNC_MESSAGES = 100;
const PAGE = 25;
// After a lost cursor: what is read again, and from how long before the last mail taken.
export const RESYNC_MESSAGES = 100;
export const RESYNC_BEFORE_MS = 60 * 60_000;
// How long a provider that asked Orbit Web to wait, without saying how long, is waited out.
const WAIT_MS = 60_000;
// How many runs a message its provider fails to give is waited for before it is passed over.
export const UNREADABLE_RUNS = 5;
// What the provider answers of one message that is the message's trouble -- it will not give it, or failed to -- and not
// the mailbox's: a wait it asked for, a sign-in it does not honour and a registration it refused stop the round as before.
const MESSAGE_TROUBLE: ReadonlySet<string> = new Set(["refused", "unavailable", "unknown"]);

const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);
const later = (a: string | null, b: string): string => (a === null || Date.parse(b) > Date.parse(a) ? b : a);

// One folder's run: what it was handed, and how far it read.
interface Run {
  orbitId: string;
  connectionId: string;
  mailbox: string;
  folder: WatchedFolder;
  lease: SyncLease;
  holder: string;
  signal: AbortSignal | null;
  // Where to read from next: past every page handed on.
  cursor: string | null;
  lastReceivedAt: string | null;
  read: number;
  through: boolean;
  resynced: boolean;
  // A sync that no longer holds the folder (another took it, or the folder was started afresh) reads no further.
  lost: boolean;
  // The messages ahead of the cursor its provider failed to give, in how many runs; and those passed over since the
  // cursor last moved, with why the last one was.
  unreadable: Record<string, number>;
  passedOver: number;
  lastPassedOver: string | null;
}

type Ended = "read" | "held" | "stop";

@Injectable()
export class MailSync implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("EmailSync");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<number> | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(MailboxReader) private readonly reader: MailboxReader,
    @Inject(EmailConnectionRepository) private readonly connections: EmailConnectionRepository,
    @Inject(WatchedFolderRepository) private readonly watched: WatchedFolderRepository,
    @Inject(OutboundRepository) private readonly outbound: OutboundRepository,
    @Inject(MAIL_EVENTS) private readonly events: MailEvents,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: SYNC_JOB, deadlineMs: DEADLINE_MS, maxAttempts: 2, handle: (job, ctx) => this.syncJob(job, ctx) });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.ticking?.catch(() => undefined);
  }

  // One round: a sync of each connection whose folders sources watch, once this minute. How many were asked for anew.
  async tick(now = new Date()): Promise<number> {
    if (this.ticking !== null) return this.ticking;
    this.ticking = this.round(now).finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private async round(now: Date): Promise<number> {
    try {
      const minute = now.toISOString().slice(0, 16);
      let asked = 0;
      for (const d of await this.watched.due()) {
        if ((await this.jobs.enqueue(d.accountId, SYNC_JOB, `${d.connectionId}:${minute}`, { connectionId: d.connectionId })).created) asked += 1;
      }
      return asked;
    } catch (err) {
      this.logger.error(`the mailboxes' syncs could not be scheduled: ${brief(err)}`);
      return 0;
    }
  }

  private async syncJob(job: JobRecord, ctx: JobContext): Promise<JobOutcome> {
    const id = job.payload.connectionId;
    if (isWorkforceId(id)) await this.syncConnection(job.accountId, id, ctx.signal);
    return undefined;
  }

  // Each folder of a connection that sources watch, read in turn -- until its provider asks Orbit Web to wait, or its
  // sign-in no longer works.
  async syncConnection(orbitId: string, connectionId: string, signal: AbortSignal | null = null): Promise<void> {
    const c = await this.connections.get(orbitId, connectionId);
    if (c === null || c.view.state !== "connected" || !c.view.canRead) return;
    for (const folder of await this.watched.watchedOf(orbitId, connectionId)) {
      if (signal?.aborted === true) return;
      if ((await this.syncFolder(orbitId, connectionId, c.view.mailbox, folder, signal)) === "stop") return;
    }
  }

  private async syncFolder(orbitId: string, connectionId: string, mailbox: string, folder: WatchedFolder, signal: AbortSignal | null): Promise<Ended> {
    const holder = randomUUID();
    const now = Date.now();
    const lease = await this.watched.lease(orbitId, connectionId, folder.folderId, holder, new Date(now).toISOString(), new Date(now + LEASE_MS).toISOString());
    if (lease === null) return "held";
    const run: Run = {
      orbitId,
      connectionId,
      mailbox,
      folder,
      lease,
      holder,
      signal,
      cursor: lease.cursor,
      lastReceivedAt: lease.lastReceivedAt,
      read: 0,
      through: false,
      resynced: false,
      lost: false,
      unreadable: { ...lease.unreadable },
      passedOver: 0,
      lastPassedOver: null,
    };
    try {
      await this.reader.read(orbitId, connectionId, (provider, call) => this.readFolder(provider, call, run));
      if (!run.lost && run.cursor !== null) await this.progressed(run);
      return "read";
    } catch (err) {
      if (!(err instanceof EmailProviderError)) throw err;
      return await this.troubled(run, err);
    } finally {
      await this.watched.release(orbitId, connectionId, folder.folderId, holder);
    }
  }

  // What arrived in the folder since its cursor, page by page, within a run's share.
  private async readFolder(provider: EmailProvider, call: MailboxCall, run: Run): Promise<void> {
    if (run.cursor === null) run.cursor = await provider.syncStart(call, run.folder.folderId, run.lease.startedAt);
    while (!run.lost && run.read < SYNC_MESSAGES && run.signal?.aborted !== true) {
      const page = await provider.changes(call, run.folder.folderId, run.cursor, Math.min(PAGE, SYNC_MESSAGES - run.read));
      if (page.lost) return this.resync(provider, call, run);
      for (const id of page.arrived) await this.take(provider, call, run, id);
      // Past the page: nothing it held is ahead of the cursor any more.
      run.cursor = page.cursor;
      run.unreadable = {};
      run.through = !page.more;
      if (!(await this.progressed(run)) || run.through) return;
    }
  }

  // The provider lost its place: started afresh from now, and what arrived meanwhile read again -- the folder's newest
  // messages received since an hour before the last mail taken, at most RESYNC_MESSAGES, the oldest first.
  private async resync(provider: EmailProvider, call: MailboxCall, run: Run): Promise<void> {
    const since = Date.parse(run.lastReceivedAt ?? run.lease.startedAt) - RESYNC_BEFORE_MS;
    const cursor = await provider.syncStart(call, run.folder.folderId, new Date().toISOString());
    const ids: string[] = [];
    let page: string | null = null;
    let older = false;
    do {
      const listed = await provider.list(call, run.folder.folderId, page, PAGE);
      for (const m of listed.messages) {
        older = m.receivedAt !== null && Date.parse(m.receivedAt) < since;
        if (older || ids.length >= RESYNC_MESSAGES) break;
        ids.push(m.id);
      }
      page = listed.next;
    } while (page !== null && !older && ids.length < RESYNC_MESSAGES);
    for (const id of ids.reverse()) await this.take(provider, call, run, id);
    run.cursor = cursor;
    run.unreadable = {};
    run.resynced = true;
    run.through = ids.length < RESYNC_MESSAGES;
    await this.progressed(run);
  }

  // One arrived message read, and -- while it is still in the folder, and not set aside -- handed on.
  private async take(provider: EmailProvider, call: MailboxCall, run: Run, id: string): Promise<void> {
    run.read += 1;
    const a = await this.arrivalOf(provider, call, run, id);
    if (a === null || a.setAside || !a.folderIds.includes(run.folder.folderId)) return;
    if (a.receivedAt === null) return this.passOver(run, "Reading the mail that arrived: its provider named no time it was received");
    await this.db.tx(() => this.handOn(run, a));
    run.lastReceivedAt = later(run.lastReceivedAt, a.receivedAt);
  }

  // What a message is as it arrived (null: nothing to hand on). One its provider will not give is passed over at once;
  // one it failed to give ends the run, to be read again by the next, until it has failed UNREADABLE_RUNS runs -- then it
  // is passed over, and so it stays until the cursor is past it (a later failure on the same page does not start its
  // count again).
  private async arrivalOf(provider: EmailProvider, call: MailboxCall, run: Run, id: string): Promise<MailArrival | null> {
    try {
      const a = await provider.arrival(call, id);
      delete run.unreadable[id];
      return a;
    } catch (err) {
      if (!(err instanceof EmailProviderError) || !MESSAGE_TROUBLE.has(err.problem)) throw err;
      const runs = err.problem === "refused" ? UNREADABLE_RUNS : Math.min((run.unreadable[id] ?? 0) + 1, UNREADABLE_RUNS);
      run.unreadable[id] = runs;
      if (runs < UNREADABLE_RUNS) throw err;
      this.passOver(run, err.message);
      return null;
    }
  }

  // A message passed over: counted, with why, once the cursor is past it.
  private passOver(run: Run, why: string): void {
    run.passedOver += 1;
    run.lastPassedOver = why.slice(0, 300);
  }

  private async handOn(run: Run, a: MailArrival): Promise<void> {
    const own = outboundIdOf(a.headers);
    const mail = arrivedMailOf(a, {
      connectionId: run.connectionId,
      mailbox: run.mailbox,
      folder: { id: run.folder.folderId, name: run.folder.folderName },
      ownOutbound: own !== null && (await this.outbound.exists(run.orbitId, own)),
      answeredDepth: await this.outbound.answeredDepth(run.orbitId, run.connectionId, answeredIdsOf(a.headers), a.threadId),
    });
    if (mail !== null) await this.events.keep(run.orbitId, run.folder.sourceIds, mail);
  }

  // How far the run read, written while it still holds the folder (false: it no longer does -- it reads no further).
  private async progressed(run: Run): Promise<boolean> {
    const held = await this.watched.progressed(
      run.orbitId,
      run.connectionId,
      run.folder.folderId,
      run.holder,
      { cursor: run.cursor as string, lastReceivedAt: run.lastReceivedAt, through: run.through, resynced: run.resynced, unreadable: run.unreadable, passedOver: run.passedOver, lastPassedOver: run.lastPassedOver },
      new Date().toISOString(),
    );
    run.resynced = false;
    run.passedOver = 0;
    run.lastPassedOver = null;
    if (!held) run.lost = true;
    return held;
  }

  // The provider's answer, as the folder's trouble: counted and said (what was read before it is kept), waited out when
  // it asked Orbit Web to wait. A sign-in that does not work, or a wait, ends the connection's round.
  private async troubled(run: Run, err: EmailProviderError): Promise<Ended> {
    const at = new Date().toISOString();
    // What was passed over on the page it could not finish is counted when a run gets past it.
    run.passedOver = 0;
    run.lastPassedOver = null;
    if (!run.lost && run.cursor !== null && run.cursor !== run.lease.cursor) await this.progressed(run);
    // Its sources say so once it starts (a folder that keeps failing is not news every minute).
    if ((await this.watched.troubled(run.orbitId, run.connectionId, run.folder.folderId, run.holder, err.message, run.unreadable, at)) === 1) await this.outbox.touched(run.orbitId, ["automation"]);
    if (err.problem === "throttled") {
      await this.watched.wait(run.orbitId, run.connectionId, new Date(Date.now() + (err.retryAfterMs ?? WAIT_MS)).toISOString());
      return "stop";
    }
    return err.problem === "auth" || err.problem === "registration" ? "stop" : "read";
  }
}
