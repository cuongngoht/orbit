// ONE CONVERSATION AT MICROSOFT TEAMS, read for one of the person's accounts there (0.9.0, ADR 0067 F9): a chat they are in,
// or one thread of a channel. What Today concludes of one, and what a person is shown when they open it here, are the same
// reading.
//
// How far one look goes is bounded: the last 50 messages of a chat. Of what waits in it that is "at least so many" -- the
// round it belongs to is known since its first message was seen.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayTalkType } from "@orbit-web/contracts";
import { ProviderError } from "../../../infra/providers/transport.js";
import { TeamsApi, type TeamsCall, type TeamsChat, type TeamsMessage, type TeamsPerson, type TeamsThread } from "../../../infra/microsoft/teams.api.js";
import type { Talk } from "../domain/conversation.js";
import type { TeamsChannelRef, TeamsConversationRef } from "../domain/scopes.js";

// A thread's replies are read whole, up to so many pages of 50.
const REPLY_PAGES = 8;
// A group nobody named is called by the people in it, the first few of them.
const NAMED_PEOPLE = 3;

export interface TeamsConversation {
  type: TodayTalkType;
  // What it is called there (null: nothing it could be called by).
  title: string | null;
  // The first first; and whether there are more before those.
  messages: TeamsMessage[];
  more: boolean;
  // Up to when its person read it (null: never, or it is not said: of a channel it never is), and whether they put it away.
  readAt: string | null;
  hidden: boolean;
}

const inOrder = (messages: readonly TeamsMessage[]): TeamsMessage[] => [...messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1));

// A conversation as what waits in it is worked out from it. `mine`: the ids of all the person's accounts there -- what they
// wrote with any of them is theirs, and what names any of them names them.
export function talkOf(c: TeamsConversation, mine: ReadonlySet<string>): Talk {
  const said = c.messages.flatMap((m) => (m.by === null || m.deleted ? [] : [{ id: m.id, at: m.at, by: m.by.name, mine: mine.has(m.by.id), mention: m.mentions.some((id) => mine.has(id)), text: m.text }]));
  return { said, readAt: c.readAt, hidden: c.hidden, named: c.type === "channel" };
}

// A thread as a channel's list has it.
export const threadOf = (t: TeamsThread): TeamsConversation => ({ type: "channel", title: t.root.subject, messages: inOrder([t.root, ...t.replies]), more: false, readAt: null, hidden: false });

// What the people in it call a chat nobody named: those who are not its person (null: no name of theirs is known).
export function calledBy(people: readonly TeamsPerson[], mine: ReadonlySet<string>): string | null {
  const names = people.flatMap((p) => (p.name === null || mine.has(p.id) ? [] : [p.name]));
  if (names.length === 0) return null;
  return `${names.slice(0, NAMED_PEOPLE).join(", ")}${names.length > NAMED_PEOPLE ? ` +${names.length - NAMED_PEOPLE}` : ""}`;
}

@Injectable()
export class TeamsConversations {
  constructor(@Inject(TeamsApi) private readonly api: TeamsApi) {}

  // `view`: how its person has it, as the list of chats says, for when the chat itself does not.
  async chat(handle: string, chatId: string, mine: ReadonlySet<string>, view: () => Promise<TeamsChat["viewpoint"]>, o: TeamsCall): Promise<TeamsConversation> {
    const chat = await this.api.chat(handle, chatId, o);
    const read = await this.within(handle, { ...chat, viewpoint: chat.viewpoint ?? (await view()) }, o);
    return this.called(handle, chatId, read, mine, o);
  }

  // Any of them, by what it is known by. How its person has a chat, the list of chats says when the chat itself does not.
  async read(handle: string, ref: TeamsConversationRef, mine: ReadonlySet<string>, o: TeamsCall): Promise<TeamsConversation> {
    if (ref.chat === null) return this.thread(handle, ref.channel, ref.root, o);
    const id = ref.chat;
    return this.chat(handle, id, mine, async () => (await this.api.chats(handle, null, o)).values.find((c) => c.id === id)?.viewpoint ?? null, o);
  }

  // What was written in a chat that is known already, called only by what is known without asking further.
  async within(handle: string, chat: TeamsChat, o: TeamsCall): Promise<TeamsConversation> {
    const { values, next } = await this.api.chatMessages(handle, chat.id, o);
    return { type: chat.type, title: chat.topic, messages: inOrder(values), more: next !== null, readAt: chat.viewpoint?.readAt ?? null, hidden: chat.viewpoint?.hidden ?? false };
  }

  // A chat of two is called by the other one, a group without a name by its people. Whoever wrote there is known; the
  // others are asked for.
  async called(handle: string, chatId: string, c: TeamsConversation, mine: ReadonlySet<string>, o: TeamsCall): Promise<TeamsConversation> {
    if (c.title !== null) return c;
    const other = c.type === "oneOnOne" ? (c.messages.flatMap((m) => (m.by === null || mine.has(m.by.id) ? [] : [m.by.name])).at(-1) ?? null) : null;
    return { ...c, title: other ?? calledBy(await this.api.chatMembers(handle, chatId, o), mine) };
  }

  async thread(handle: string, { teamId, channelId }: TeamsChannelRef, rootId: string, o: TeamsCall): Promise<TeamsConversation> {
    const root = await this.api.post(handle, teamId, channelId, rootId, o);
    const replies: TeamsMessage[] = [];
    let next: string | null = null;
    for (let page = 1; page === 1 || (next !== null && page <= REPLY_PAGES); page += 1) {
      const read = await this.api.replies(handle, teamId, channelId, rootId, next, o);
      replies.push(...read.values);
      next = read.next;
    }
    return { ...threadOf({ root, replies }), more: next !== null };
  }
}

// Nothing is there that this account can see (what a refusal of one thing is told as, wherever it is asked for).
export const nothingThere = (): ProviderError => new ProviderError("microsoft_teams", "Microsoft Teams has nothing there that this account can see", { problem: "not_found" });
