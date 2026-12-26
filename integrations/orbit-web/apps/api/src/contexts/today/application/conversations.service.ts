// A PERSON AND THE CONVERSATIONS THAT WAIT FOR THEM (Orbit Today, F9). What they open here is read from Microsoft as they open
// it, with their own sign-in, and kept nowhere. Where they are done with one, that is said here: Microsoft is asked for no
// right to write, not even that something was read.
//
// AND WHEN THEY COME BACK, what is on their list is looked at again: Microsoft says that something was written, and
// nowhere that somebody read it. Each conversation is asked for by itself, and one that was looked at a moment ago is not.
import { Inject, Injectable } from "@nestjs/common";
import { checkHandleTodayConversation, TODAY_TALK_LIMITS, type HandledTodayConversation, type TodayConversationView, type TodayMessageView, type TodaySyncReason, type TodayVisited } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { cutText } from "../../../common/plain-text.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import type { TeamsMessage } from "../../../infra/microsoft/teams.api.js";
import type { SaidMessage } from "../domain/delegation.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { sawAll, whatWaits } from "../domain/conversation.js";
import { itemIdOf } from "../domain/entry.js";
import { TodayBoardReader } from "../infrastructure/board.reader.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayItemRepository, type KeptConversation } from "../infrastructure/items.repository.js";
import { TodayPreferencesRepository } from "../infrastructure/preferences.repository.js";
import { TodayReminderRepository } from "../infrastructure/reminders.repository.js";
import { TeamsTodayAdapter } from "../infrastructure/teams.adapter.js";
import { talkOf } from "../infrastructure/teams.conversations.js";
import { TodayBoardService } from "./board.service.js";
import { ConnectionAccess } from "./connection-access.js";
import { asRequestError } from "./provider-refusals.js";
import { TodaySyncRunner } from "./sync-runner.js";

const ITEM = "The conversation";
const MINUTE = 60_000;
// One that was looked at this lately is not looked at again because its person came; nor more than so many at once.
const LOOKED = 2 * MINUTE;
const AT_ONCE = 50;
// How far a message's time may be ahead of this server's clock.
const AHEAD = 5 * MINUTE;

const iso = (at: number): string => new Date(at).toISOString();

@Injectable()
export class TodayConversationsService {
  constructor(
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayBoardReader) private readonly kept: TodayBoardReader,
    @Inject(TodayItemRepository) private readonly items: TodayItemRepository,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(TodayReminderRepository) private readonly reminders: TodayReminderRepository,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(TeamsTodayAdapter) private readonly teams: TeamsTodayAdapter,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // One of them as it is at Microsoft now.
  async messages(actor: Actor, key: string): Promise<TodayConversationView> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", "today:items");
    const { orbitId } = actor.command;
    const now = this.clock.now().getTime();
    const c = await this.shown(orbitId, key, now);
    const { read, mine } = await this.read(orbitId, c);
    const waiting = new Set(whatWaits(talkOf(read, mine), c.handledAt).messages.map((m) => m.id));
    // What Teams itself puts between two messages says nothing here.
    const said = read.messages.filter((m) => m.deleted || m.by !== null || m.text !== "" || m.attachments > 0);
    const shown = said.slice(-TODAY_TALK_LIMITS.shown);
    return { key, messages: shown.map((m) => messageView(m, mine, waiting)), more: read.more || said.length > shown.length, upTo: read.messages.at(-1)?.at ?? null, asOf: iso(now) };
  }

  // These of its messages, whole, the first first: a person chose them to go with work. One that is not there any more cannot
  // go with anything.
  async chosen(orbitId: string, key: string, ids: readonly string[]): Promise<SaidMessage[]> {
    if (ids.length === 0) return [];
    const { read } = await this.read(orbitId, await this.shown(orbitId, key, this.clock.now().getTime()));
    const said = read.messages.filter((m) => ids.includes(m.id) && !m.deleted && m.text !== "");
    if (said.length < ids.length) throw unprocessable("message_gone", "Not every message you chose is still there to read: look at the conversation again and choose anew.");
    return said.map((m) => ({ at: m.at, by: m.by?.name ?? null, text: m.text }));
  }

  // As it is at Microsoft now, read with the sign-in of the account it was written to.
  private async read(orbitId: string, c: KeptConversation): Promise<Awaited<ReturnType<TeamsTodayAdapter["conversation"]>>> {
    const connection = (await this.connections.get(orbitId, c.connectionId)) as TodayConnection;
    return this.access.use(connection, (use) => this.teams.conversation(use.profile, c.objectKey, use.ask)).catch((err: unknown) => {
      throw asRequestError(err);
    });
  }

  // They are done with it, as far as they were shown it. If more was written since, it is not put away unseen.
  async handled(actor: Actor, key: string, body: unknown): Promise<HandledTodayConversation> {
    assertPerson(actor, "is done with a conversation");
    const { upTo } = accepted(checkHandleTodayConversation(body));
    const { orbitId } = actor.command;
    const now = this.clock.now().getTime();
    if (upTo !== null && Date.parse(upTo) > now + AHEAD) throw invalid("invalid_request", "upTo is when a message was written: it cannot be later than now");
    return this.governance.command(actor, "today.conversation.done", key, async () => {
      await this.governance.holdChain(actor);
      await this.governance.authorizeRead(actor, "today.read", "today:items");
      await this.governance.authorize(actor, "today.plan.change", key, { subject: key });
      await this.items.hold(orbitId);
      const c = await this.shown(orbitId, key, now);
      if (!c.open) return { key, upTo: c.handledAt };
      if (!sawAll(c.lastAt, upTo)) throw conflictWith("more_was_written", "Something more was written there since you read it: look at it first.", { lastAt: c.lastAt });
      await this.items.handled(orbitId, c, upTo, iso(now));
      await this.reminders.readOf(orbitId, key, iso(now));
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.conversation.done", "today_item", c.id, c.version + 1, "done with a conversation");
      return { key, upTo: upTo ?? c.handledAt };
    });
  }

  // Their page was opened, or is looked at again.
  async visit(actor: Actor): Promise<TodayVisited> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.sync", "today:connections");
    const { orbitId, actor: by, correlationId } = actor.command;
    if (!(await this.preferences.inEffect(orbitId)).discoveryOn) return { looking: 0 };
    const ids = await this.kept.conversationsSeenBefore(orbitId, iso(this.clock.now().getTime() - LOOKED), AT_ONCE);
    return { looking: await this.lookAgain(orbitId, ids, { reason: "visit", by, correlationId }) };
  }

  // These are asked for again, each by itself. Returns how many can be.
  async lookAgain(orbitId: string, itemIds: readonly string[], o: { reason: TodaySyncReason; by: string; correlationId: string }): Promise<number> {
    const places = (await this.kept.places(orbitId, itemIds)).filter((p) => p.talk);
    const by = new Map<string, { connectionId: string; objectKeys: string[] }>();
    for (const p of places) by.set(p.sourceId, { connectionId: p.connectionId, objectKeys: [...(by.get(p.sourceId)?.objectKeys ?? []), p.objectKey] });
    for (const [sourceId, asked] of by) await this.runner.wake({ orbitId, sourceId, ...asked, ...o });
    return new Set(places.map((p) => p.itemId)).size;
  }

  // The conversation a key names, while it may be shown.
  private async shown(orbitId: string, key: string, now: number): Promise<KeptConversation> {
    const itemId = itemIdOf(key);
    const found = itemId === null ? null : await this.board.showable(orbitId, itemId, now);
    if (itemId === null || found === null) throw missing(ITEM);
    const c = await this.items.conversation(orbitId, itemId);
    if (c === null) throw unprocessable("not_a_conversation", "This is not a conversation: what is at a provider is read, and ends, there.");
    return c;
  }
}

function messageView(m: TeamsMessage, mine: ReadonlySet<string>, waiting: ReadonlySet<string>): TodayMessageView {
  return {
    id: m.id,
    at: m.at,
    by: m.by?.name ?? null,
    mine: m.by !== null && mine.has(m.by.id),
    mention: m.mentions.some((id) => mine.has(id)),
    waits: waiting.has(m.id),
    text: m.deleted ? null : cutText(m.text, TODAY_TALK_LIMITS.text),
    cut: !m.deleted && m.text.length > TODAY_TALK_LIMITS.text,
    attachments: m.deleted ? 0 : m.attachments,
  };
}
