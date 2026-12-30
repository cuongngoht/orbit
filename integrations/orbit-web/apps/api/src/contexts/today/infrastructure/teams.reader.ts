// WHAT WAITS FOR A PERSON AT MICROSOFT TEAMS (Orbit Today, F9): in the chats one of their accounts is in, and in one channel
// they chose. What somebody wrote to them is theirs until they answered it, read it or said here that they are done with it
// (domain/conversation.ts).
//
// Teams is not asked again and again whether there is something new: Microsoft allows an app one look a day, and says so
// itself when something was written (application/teams-subscriptions.service.ts). So a list is read once a day, when a
// person asks for it, and when something may have been missed; in between, one conversation at a time by its id.
//
// THE LIST OF CHATS says of each how far its person read it and who wrote last. Only those in which something may wait are
// opened. The first look goes back TODAY_TALK_LIMITS.days: what was left unread before that stays where it is. What is on
// Today already is asked for by its id, however old it is.
//
// OF A CHANNEL nobody is told how far somebody read it, so what names the person there stays until they answered it or
// said that they are done with it.
//
// A CHAT THAT IS NOT TO BE SEEN ANY MORE, while its person's other chats are, is one they are not in any more: it is over for
// them, and nothing was taken from Orbit Web.
import type { TodayStream } from "@orbit-web/contracts";
import type { TeamsApi, TeamsCall, TeamsChat, TeamsPage } from "../../../infra/microsoft/teams.api.js";
import type { KnownObject, ProviderScope, ScopeReader, StreamPage } from "../application/provider.port.js";
import { inParallel } from "../application/provider-refusals.js";
import { whatWaits } from "../domain/conversation.js";
import { factsOf, NO_CONVERSATION, type Observation, type Settled, type Since } from "../domain/observation.js";
import { sourceTitle, teamsChatKey, teamsConversationOf, teamsConversationUrl, teamsThreadKey, type TeamsChannelRef, type TeamsConversationRef } from "../domain/scopes.js";
import { notRead } from "./not-read.js";
import { nothingThere, talkOf, threadOf, type TeamsConversation, type TeamsConversations } from "./teams.conversations.js";

const PARALLEL = 4;
// Pages of a channel's threads one reading goes through.
const THREAD_PAGES = 25;
// Microsoft's word for something that is not there, or is no more.
const NOT_THERE = 404;

export interface TeamsReaderAt {
  api: TeamsApi;
  conversations: TeamsConversations;
  handle: string;
  scope: ProviderScope;
  // The ids of all the person's accounts there.
  mine: ReadonlySet<string>;
  // How far back a list is read.
  from: number;
  ask: TeamsCall;
}

// A conversation as it is brought: what of it is the person's is worked out beside what is known of it (heard).
function saidOf(at: TeamsReaderAt, objectKey: string, ref: TeamsConversationRef, c: TeamsConversation): Observation {
  const facts = factsOf({
    label: "",
    title: c.title ?? "",
    url: teamsConversationUrl(ref),
    place: ref.chat === null ? sourceTitle(at.scope) : "",
    itemType: c.type,
    providerState: "",
    author: null,
    assignee: null,
    dueAt: null,
    dueFrom: null,
    baseRef: null,
    baseSha: null,
    headSha: null,
    isDraft: null,
    isFork: null,
    ...NO_CONVERSATION,
    createdAt: null,
    revision: c.messages.at(-1)?.id ?? "",
    order: null,
  });
  return { objectKey, kind: "conversation", standing: "mine", facts, talk: talkOf(c, at.mine) };
}

abstract class TeamsScopeReader implements ScopeReader {
  constructor(protected readonly at: TeamsReaderAt) {}

  get scope(): ProviderScope {
    return this.at.scope;
  }

  abstract page(stream: TodayStream, at: { cursor: string | null; etag: string | null }): Promise<StreamPage>;
  protected abstract one(ref: TeamsConversationRef): Promise<TeamsConversation>;
  // What a refusal about one of them says of it.
  protected abstract notThere(err: unknown): Promise<ReturnType<typeof notRead>>;

  // When something began to wait is what was written there: it comes with it.
  since(): Promise<Map<string, Since>> {
    return Promise.resolve(new Map());
  }

  settle(_: TodayStream, objects: readonly KnownObject[]): Promise<Settled[]> {
    return inParallel(objects, PARALLEL, async ({ objectKey }) => {
      try {
        const ref = teamsConversationOf(objectKey);
        if (ref === null) return { objectKey, read: null, gone: "closed" as const };
        return { objectKey, read: saidOf(this.at, objectKey, ref, await this.one(ref)), movedTo: null };
      } catch (err) {
        return { objectKey, read: null, ...(await this.notThere(err)) };
      }
    });
  }
}

export class TeamsChatsReader extends TeamsScopeReader {
  // Every chat a list named in this reading, and the first page of it once it was read.
  private readonly listed = new Map<string, TeamsChat>();
  private first: Promise<TeamsPage<TeamsChat>> | null = null;

  constructor(
    at: TeamsReaderAt,
    private readonly tenant: string,
  ) {
    super(at);
  }

  async page(_: TodayStream, { cursor }: { cursor: string | null }): Promise<StreamPage> {
    const { values, next } = await this.list(cursor);
    const old = (c: TeamsChat): boolean => c.last !== null && c.last.at !== null && Date.parse(c.last.at) < this.at.from;
    const found = await inParallel(values.filter((c) => !old(c) && this.mayWait(c)), PARALLEL, (c) => this.waiting(c));
    // The list goes back in time: once one is too old, so is every one after it.
    return { found: found.flat(), next: values.some(old) ? null : next, etag: null };
  }

  private list(cursor: string | null): Promise<TeamsPage<TeamsChat>> {
    if (cursor === null && this.first !== null) return this.first;
    const read = this.at.api.chats(this.at.handle, cursor, this.at.ask).then((page) => {
      for (const c of page.values) this.listed.set(c.id, c);
      return page;
    });
    if (cursor === null) this.first = read;
    return read;
  }

  // Nothing does in one that is empty, or that its person put away, wrote last in, or read to its end.
  private mayWait({ viewpoint, last }: TeamsChat): boolean {
    if (last === null || viewpoint?.hidden === true || (last.by !== null && this.at.mine.has(last.by))) return false;
    const readAt = viewpoint?.readAt ?? null;
    return readAt === null || last.at === null || Date.parse(last.at) > Date.parse(readAt);
  }

  // One in which nothing waits after all -- somebody joined, an app wrote -- is not listed: what Today has of it is asked
  // for by its id.
  private async waiting(chat: TeamsChat): Promise<Observation[]> {
    const { conversations, handle, mine, ask } = this.at;
    const read = await conversations.within(handle, chat, ask);
    if (whatWaits(talkOf(read, mine), null).says === null) return [];
    return [saidOf(this.at, teamsChatKey(this.tenant, chat.id), { chat: chat.id, tenant: this.tenant }, await conversations.called(handle, chat.id, read, mine, ask))];
  }

  protected async one(ref: TeamsConversationRef): Promise<TeamsConversation> {
    if (ref.chat === null) throw nothingThere();
    const { conversations, handle, mine, ask } = this.at;
    const id = ref.chat;
    return conversations.chat(handle, id, mine, async () => (this.listed.get(id) ?? (await this.list(null)).values.find((c) => c.id === id))?.viewpoint ?? null, ask);
  }

  protected async notThere(err: unknown): Promise<ReturnType<typeof notRead>> {
    const why = notRead(err);
    if (why.gone !== "access_lost") return why;
    await this.list(null);
    return { gone: "closed" };
  }
}

export class TeamsChannelReader extends TeamsScopeReader {
  private pages = 0;

  constructor(
    at: TeamsReaderAt,
    private readonly channel: TeamsChannelRef,
  ) {
    super(at);
  }

  async page(_: TodayStream, { cursor }: { cursor: string | null }): Promise<StreamPage> {
    const { api, handle, ask, mine, from } = this.at;
    const { teamId, channelId } = this.channel;
    const { values, next } = await api.threads(handle, teamId, channelId, cursor, ask);
    this.pages += 1;
    const threads = values.map((t) => ({ rootId: t.root.id, read: threadOf(t) }));
    const naming = threads.filter(({ read }) => talkOf(read, mine).said.some((s) => s.mention && !s.mine && Date.parse(s.at) >= from));
    const recent = threads.some(({ read }) => Date.parse(read.messages.at(-1)?.at ?? "") >= from);
    return { found: naming.map(({ rootId, read }) => this.saidIn(rootId, read)), next: recent && this.pages < THREAD_PAGES ? next : null, etag: null };
  }

  private saidIn(rootId: string, read: TeamsConversation): Observation {
    return saidOf(this.at, teamsThreadKey(this.channel, rootId), { chat: null, channel: this.channel, root: rootId }, read);
  }

  protected async one(ref: TeamsConversationRef): Promise<TeamsConversation> {
    if (ref.chat !== null) throw nothingThere();
    return this.at.conversations.thread(this.at.handle, this.channel, ref.root, this.at.ask);
  }

  // A thread that is not there was deleted. A refusal is the whole channel's: nobody lets one thread of it be seen, and
  // another not.
  protected notThere(err: unknown): Promise<ReturnType<typeof notRead>> {
    const why = notRead(err);
    if (why.gone !== "access_lost") return Promise.resolve(why);
    if ((err as { status?: number | null }).status !== NOT_THERE) throw err;
    return Promise.resolve({ gone: "closed" });
  }
}
