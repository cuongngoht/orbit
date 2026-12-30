// WHO LISTENS TO THE CONVERSATIONS OF TEAMS SOURCES (0.9.0, ADR 0067 F9). Microsoft says that something was written, and where;
// Orbit Today is told, and tells here (company-conversations.ts). What was, is read with the account's own sign-in: a while
// after the last message of a turn (domain/turns.ts), by a durable job, so a server that stops loses nothing. Once a day, and
// whenever something may have been missed, a conversation is looked through whether or not anything was said: Microsoft
// allows an app no more than that.
//
// ONE LOOK reads with nothing held; then, in one transaction, what others wrote since the conversation was last heard is made
// an event of the source, and how far it was heard goes on with it. So a message is of one event or of none, however often it
// is looked at and by however many servers.
//
// What Microsoft says of the account's sign-in is the account's trouble, and is waited out there: nothing is looked at until
// it works again, and then all that was. What it says of the conversation is said on its source. One the account is not in
// any more is asked for once a day.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { TODAY_TALK_LIMITS } from "@orbit-web/contracts";
import { createHash } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { TeamsApi, type TeamsMessage } from "../../../infra/microsoft/teams.api.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { DomainError } from "../../shared/domain.js";
import { JobQueue, type JobContext, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { isAccessLost, ofTheSignIn, troubleOf } from "../../today/application/provider-refusals.js";
import { afterFailure } from "../../today/domain/pace.js";
import { teamsConversationOf, teamsThreadKey, type TeamsChannelRef, type TeamsConversationRef } from "../../today/domain/scopes.js";
import { TeamsConversations, threadOf } from "../../today/infrastructure/teams.conversations.js";
import { placeOf } from "../domain/conversations.js";
import { eventOf, QUIET_MS, turnIn, type Written } from "../domain/turns.js";
import { WatchRepository, type Heard, type Watch } from "../infrastructure/watches.repository.js";
import { CONVERSATION_EVENTS, type ConversationEvents } from "./conversation-events.port.js";
import { TeamsAccounts, type TeamsUse } from "./teams-accounts.js";

export const LISTEN_JOB = "teams.listen";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const TICK_MS = MINUTE;
const DEADLINE_MS = 2 * MINUTE;
// The looks one round asks for at most: the rest are asked for a minute later.
const A_ROUND = 200;
// Pages of a channel's threads one look goes through.
const THREAD_PAGES = 25;
// What was written longer ago than that starts nothing any more.
const OLD_MS = TODAY_TALK_LIMITS.days * DAY;
// The longest wait between two tries of what Microsoft could not answer.
const RETRY_MINUTES = 60;
const NOT_THERE = 404;

const iso = (at: number): string => new Date(at).toISOString();
const later = (a: string, b: string): string => (Date.parse(a) > Date.parse(b) ? a : b);
const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);
const NEVER: Heard = { readTo: null, asks: 0, dueAt: null };

// One conversation as a look found it.
interface Found {
  objectKey: string;
  ref: TeamsConversationRef;
  messages: readonly TeamsMessage[];
  // There are more than these.
  more: boolean;
}

@Injectable()
export class ConversationListener implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("TeamsListener");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(WatchRepository) private readonly watches: WatchRepository,
    @Inject(TeamsAccounts) private readonly accounts: TeamsAccounts,
    @Inject(TeamsApi) private readonly api: TeamsApi,
    @Inject(TeamsConversations) private readonly conversations: TeamsConversations,
    @Inject(CONVERSATION_EVENTS) private readonly events: ConversationEvents,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: LISTEN_JOB, deadlineMs: DEADLINE_MS, maxAttempts: 3, handle: (job, ctx) => this.look(job, ctx) });
  }

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.ticking;
  }

  private now(): number {
    return this.clock.now().getTime();
  }

  // One round at a time; asked for during one, it is that one's answer.
  tick(): Promise<void> {
    this.ticking ??= this.round()
      .catch((err: unknown) => this.logger.error(`the conversations Teams sources listen to could not be looked at: ${brief(err)}`))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  // Each is asked for once a minute, whichever server does it.
  private async round(): Promise<void> {
    const now = iso(this.now());
    for (const { orbitId, sourceId, objectKey } of await this.watches.due(now, A_ROUND)) {
      const what = objectKey === null ? "all" : createHash("sha256").update(objectKey).digest("hex").slice(0, 32);
      await this.jobs.enqueue(orbitId, LISTEN_JOB, `${sourceId}:${what}:${now.slice(0, 16)}`, { sourceId, objectKey });
    }
  }

  private async look({ accountId, payload }: JobRecord, { signal }: JobContext): Promise<void> {
    const objectKey = typeof payload.objectKey === "string" ? payload.objectKey : null;
    const now = this.now();
    const w = await this.watches.listening(accountId, String(payload.sourceId), iso(now));
    if (w === null) return;
    const heard = await this.watches.heard(accountId, w.sourceId);
    const due = objectKey === null ? w.wholeAt : (heard.get(objectKey)?.dueAt ?? null);
    if (due === null || Date.parse(due) > now) return;
    try {
      const c = await this.accounts.account(accountId, w.connectionId);
      const found = await this.accounts.use(c, (use) => this.read(w, objectKey, use), { signal });
      await this.keep(w, objectKey === null, found, heard, now);
    } catch (err) {
      await this.troubled(w, objectKey, err);
    }
  }

  // ---- reading ----------------------------------------------------------------------------------------------------------------

  private async read(w: Watch, objectKey: string | null, { handle, ask }: TeamsUse): Promise<Found[]> {
    const place = placeOf(w.conversation.key);
    if (place.kind === "chat") {
      const { values, next } = await this.api.chatMessages(handle, place.chatId, ask);
      return [{ objectKey: w.conversation.key, ref: { chat: place.chatId, tenant: place.tenant }, messages: values, more: next !== null }];
    }
    if (objectKey === null) return this.threads(place.channel, this.from(w, NEVER), { handle, ask });
    const ref = teamsConversationOf(objectKey);
    if (ref === null || ref.chat !== null) return [];
    const { messages, more } = await this.conversations.thread(handle, place.channel, ref.root, ask);
    return [{ objectKey, ref, messages, more }];
  }

  // Every thread of a channel in which something was written since then, as far as one look goes.
  private async threads(channel: TeamsChannelRef, from: string, { handle, ask }: TeamsUse): Promise<Found[]> {
    const found: Found[] = [];
    let next: string | null = null;
    for (let page = 1; page <= THREAD_PAGES; page += 1) {
      const read = await this.api.threads(handle, channel.teamId, channel.channelId, next, ask);
      const recent = read.values.filter((t) => [t.root, ...t.replies].some((m) => Date.parse(m.at) > Date.parse(from)));
      found.push(...recent.map((t): Found => ({ objectKey: teamsThreadKey(channel, t.root.id), ref: { chat: null, channel, root: t.root.id }, messages: threadOf(t).messages, more: false })));
      next = read.next;
      if (next === null || recent.length === 0) break;
    }
    return found;
  }

  // From when on something written there is new.
  private from(w: Watch, { readTo }: Heard): string {
    return later(readTo ?? w.beganAt, iso(this.now() - OLD_MS));
  }

  // ---- keeping ----------------------------------------------------------------------------------------------------------------

  private async keep(w: Watch, whole: boolean, found: readonly Found[], before: ReadonlyMap<string, Heard>, began: number): Promise<void> {
    const mine = await this.accounts.mine(w.orbitId);
    await this.db.tx(async () => {
      // The source first, then the account: whoever changes either waits for this, or this for them.
      if (!(await this.events.takes(w.orbitId, w.sourceId))) return;
      if ((await this.accounts.account(w.orbitId, w.connectionId, "share")).view.state !== "connected") return;
      const heard = await this.watches.heard(w.orbitId, w.sourceId, true);
      const now = this.now();
      for (const f of [...found].sort((a, b) => (a.objectKey < b.objectKey ? -1 : 1))) {
        const known = heard.get(f.objectKey) ?? NEVER;
        await this.take(w, f, this.from(w, known), mine);
        const readTo = f.messages.reduce((at, m) => later(at, m.at), known.readTo ?? w.beganAt);
        await this.watches.heardTo(w.orbitId, w.sourceId, f.objectKey, { readTo, asks: before.get(f.objectKey)?.asks ?? 0, began: iso(began), soon: iso(now + QUIET_MS), now: iso(now) });
      }
      if (await this.watches.looked(w, iso(now), whole ? iso(now + DAY) : null)) await this.outbox.touched(w.orbitId, ["automation"]);
    });
  }

  private async take(w: Watch, f: Found, from: string, mine: ReadonlySet<string>): Promise<void> {
    const written = f.messages
      .flatMap((m): Written[] => (m.by === null || m.deleted ? [] : [{ id: m.id, at: m.at, by: m.by, mine: mine.has(m.by.id), namesThem: m.mentions.some((id) => mine.has(id)) }]))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1));
    const turn = turnIn(written, from);
    if (turn === null) return;
    // Those that were not read may be of it too, when all that were are.
    const more = f.more && f.messages.every((m) => Date.parse(m.at) > Date.parse(from));
    await this.events.keep(w.orbitId, w.sourceId, eventOf({ conversation: w.conversation, account: w.account, ref: f.ref }, turn, more));
  }

  // ---- what could not be read -------------------------------------------------------------------------------------------------

  private async troubled(w: Watch, objectKey: string | null, err: unknown): Promise<void> {
    // The account was removed, or waits, or its sign-in ended: it stays due.
    if (err instanceof DomainError || ofTheSignIn(err)) return;
    if (!(err instanceof ProviderError)) throw err;
    const now = this.now();
    const why = troubleOf(err);
    const lost = isAccessLost(why);
    // One thread that is not there was deleted: that is nobody's trouble.
    if (lost && objectKey !== null && objectKey !== w.conversation.key && err.status === NOT_THERE) return this.watches.settled(w.orbitId, w.sourceId, objectKey, iso(now));
    await this.db.tx(async () => {
      if (lost && objectKey !== null) await this.watches.settled(w.orbitId, w.sourceId, objectKey, iso(now));
      await this.watches.troubled(w, objectKey, why.message, lost ? iso(now + DAY) : afterFailure(now, RETRY_MINUTES, w.failures + 1, err.retryAfterMs), iso(now));
      if (w.failures === 0) await this.outbox.touched(w.orbitId, ["automation"]);
    });
  }
}
