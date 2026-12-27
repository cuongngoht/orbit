// MICROSOFT TEAMS, TYPED (Graph v1.0; 0.9.0, ADR 0067 F9): each method asks with the sign-in of the handle it is given
// (graph.transport.ts) and returns only the fields Orbit Web uses, each checked. An answer that does not hold what Microsoft
// documents is refused (`invalid_answer`), never half read. People are told apart by their object ids: a name, or an
// address, may pass to somebody else.
//
// A MESSAGE'S WORDS leave here as plain text (message-text.ts): nothing after this sees Teams' HTML. Who wrote it is a
// person, or nobody: what an app wrote, or what Teams itself puts into a conversation, has no `by`.
//
// THE NEXT PAGE of a list is the address Microsoft gives for it, kept and asked for as it is (Microsoft says not to take it
// apart) -- once it is seen to be one of Graph's own.
//
// ONE METHOD WRITES (`say`): a message into a chat, as the person whose sign-in it is. It asks once. An answer that does not
// come leaves it unknown whether the message is there, and whoever asked is told so.
import { Inject, Injectable } from "@nestjs/common";
import { isTeamsId, TODAY_TALK_TYPES, type TodayTalkType } from "@orbit-web/contracts";
import { headerLine } from "../../common/plain-text.js";
import { ProviderError, type ProviderRequest } from "../providers/transport.js";
import { GRAPH, GraphTransport } from "./graph.transport.js";
import { messageText } from "./message-text.js";

const TEAMS = "microsoft_teams" as const;
// As much as Microsoft gives of each at once.
const CHATS_A_PAGE = 50;
// Chats that come with who is in them: fewer at a time, and of each no more than the first 25 people.
const PEOPLED_CHATS_A_PAGE = 25;
export const PEOPLE_LISTED = 25;
// The pages of the people of one chat that are read.
const PEOPLE_PAGES = 20;
const MESSAGES_A_PAGE = 50;
// A thread comes with its replies: fewer of them at a time.
const THREADS_A_PAGE = 20;
const NAME = 200;
const NEXT = 4096;

type Json = Record<string, unknown>;
export type TeamsCall = Pick<ProviderRequest, "signal" | "meter">;

const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const named = (v: unknown): string | null => (typeof v === "string" ? headerLine(v, NAME) || null : null);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A directory's ids are the same in either case; the others are not.
const idOf = (v: unknown): string | null => ((s) => (s === null ? null : GUID.test(s) ? s.toLowerCase() : s))(text(v));
// Microsoft writes "never" as a moment of the year 1.
const instant = (v: unknown): string | null => {
  const at = typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isNaN(at) || at <= 0 ? null : new Date(at).toISOString();
};

const unreadable = (what: string): ProviderError => new ProviderError(TEAMS, `Microsoft Teams' answer about ${what} could not be read`, { problem: "invalid_answer" });

// An id as it goes into a path: one that could leave its place in it is no id.
const at = (id: string): string => {
  if (!isTeamsId(id)) throw new ProviderError(TEAMS, "That is not something Microsoft Teams knows by its id", { problem: "refused" });
  return encodeURIComponent(id);
};

export interface TeamsPage<T> {
  values: T[];
  next: string | null;
}

export interface TeamsPerson {
  id: string;
  name: string | null;
}

export interface TeamsMessage {
  id: string;
  at: string;
  // The person who wrote it (null: an app did, or Teams itself).
  by: TeamsPerson | null;
  // A post's own title (channels).
  subject: string | null;
  text: string;
  // The people it names, by id: a team, a channel or "everyone" is nobody.
  mentions: string[];
  deleted: boolean;
  // Files, cards and forwarded messages it carries. A message it answers with is none: that is in the conversation.
  attachments: number;
}

export interface TeamsChat {
  id: string;
  type: TodayTalkType;
  topic: string | null;
  // How the person whose sign-in it is has it: put away or not, and up to when they read it (null: never). Null: not said.
  viewpoint: { hidden: boolean; readAt: string | null } | null;
  // The last thing in it: when (null: not said), and which person wrote it (null: nobody did, or it was deleted). Null:
  // nothing is, or -- of one chat asked for by itself -- not said.
  last: { at: string | null; by: string | null } | null;
}

// A chat with the first PEOPLE_LISTED of those who are in it.
export interface TeamsPeopledChat extends TeamsChat {
  people: TeamsPerson[];
}

export interface TeamsTeam {
  id: string;
  name: string;
}

export interface TeamsChannel extends TeamsTeam {
  archived: boolean;
}

export interface TeamsThread {
  root: TeamsMessage;
  replies: TeamsMessage[];
}

export interface TeamsSubscription {
  id: string;
  resource: string;
  address: string | null;
  expiresAt: string;
}

// ---- what an answer holds -----------------------------------------------------------------------------------------------------

const userIn = (v: unknown): TeamsPerson | null => {
  const id = isRecord(v) && isRecord(v.user) ? idOf(v.user.id) : null;
  return id === null ? null : { id, name: named(((v as Json).user as Json).displayName) };
};

const mentioned = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.flatMap((m) => userIn(isRecord(m) ? m.mentioned : null)?.id ?? []))] : []);

export function parseTeamsMessage(v: unknown): TeamsMessage {
  const [id, written] = isRecord(v) ? [text(v.id), instant(v.createdDateTime)] : [null, null];
  if (!isRecord(v) || id === null || !isTeamsId(id) || written === null) throw unreadable("a message");
  const body = isRecord(v.body) ? v.body : {};
  const carried = Array.isArray(v.attachments) ? v.attachments.filter((a) => isRecord(a) && a.contentType !== "messageReference") : [];
  return {
    id,
    at: written,
    by: v.messageType === "message" ? userIn(v.from) : null,
    subject: named(v.subject),
    text: messageText(body.contentType, body.content),
    mentions: mentioned(v.mentions),
    deleted: instant(v.deletedDateTime) !== null,
    attachments: carried.length,
  };
}

const typeOf = (v: unknown): TodayTalkType => TODAY_TALK_TYPES.find((t) => t === v && t !== "channel") ?? "group";

export function parseTeamsChat(v: unknown): TeamsChat {
  const id = isRecord(v) ? text(v.id) : null;
  if (!isRecord(v) || id === null || !isTeamsId(id)) throw unreadable("a chat");
  const view = isRecord(v.viewpoint) ? v.viewpoint : null;
  const last = isRecord(v.lastMessagePreview) ? v.lastMessagePreview : null;
  return {
    id,
    type: typeOf(v.chatType),
    topic: named(v.topic),
    viewpoint: view === null ? null : { hidden: view.isHidden === true, readAt: instant(view.lastMessageReadDateTime) },
    last: last === null ? null : { at: instant(last.createdDateTime) ?? instant(v.lastUpdatedDateTime), by: last.messageType === "message" && last.isDeleted !== true ? (userIn(last.from)?.id ?? null) : null },
  };
}

// Whoever is in a chat, with who they are where Microsoft says it. Somebody of another service may have no such id: they are
// known by their place in the chat, which is theirs for as long as they are in it.
const memberOf = (v: unknown): TeamsPerson => {
  const place = isRecord(v) ? text(v.id) : null;
  const id = isRecord(v) ? (idOf(v.userId) ?? (place === null ? null : `member:${place}`)) : null;
  if (!isRecord(v) || id === null) throw unreadable("a chat's people");
  return { id, name: named(v.displayName) };
};

const peopledChat = (v: unknown): TeamsPeopledChat => {
  const chat = parseTeamsChat(v);
  const { members } = v as Json;
  if (!Array.isArray(members)) throw unreadable("a chat's people");
  return { ...chat, people: members.map(memberOf) };
};

function teamOf(v: unknown): TeamsTeam {
  const id = isRecord(v) ? idOf(v.id) : null;
  if (!isRecord(v) || id === null || !GUID.test(id)) throw unreadable("a team");
  return { id, name: named(v.displayName) ?? id };
}

function channelOf(v: unknown): TeamsChannel {
  const id = isRecord(v) ? text(v.id) : null;
  if (!isRecord(v) || id === null || !isTeamsId(id)) throw unreadable("a channel");
  return { id, name: named(v.displayName) ?? id, archived: v.isArchived === true };
}

function threadOf(v: unknown): TeamsThread {
  const replies = isRecord(v) && Array.isArray(v.replies) ? v.replies : [];
  return { root: parseTeamsMessage(v), replies: replies.map(parseTeamsMessage) };
}

function subscriptionOf(v: unknown): TeamsSubscription {
  const [id, resource, expiresAt] = isRecord(v) ? [text(v.id), text(v.resource), instant(v.expirationDateTime)] : [null, null, null];
  if (id === null || resource === null || expiresAt === null || !isTeamsId(id)) throw unreadable("a subscription");
  return { id, resource, address: text((v as Json).notificationUrl), expiresAt };
}

// A page of a list, and the address of the next one: Graph's own, and no longer than one that is kept.
export function pageOf<T>(body: unknown, what: string, parse: (v: unknown) => T): TeamsPage<T> {
  const next = isRecord(body) ? (body["@odata.nextLink"] ?? null) : null;
  if (!isRecord(body) || !Array.isArray(body.value) || (next !== null && (typeof next !== "string" || !next.startsWith(GRAPH) || next.length > NEXT))) throw unreadable(what);
  return { values: body.value.map(parse), next: next === null ? null : next.slice(GRAPH.length) };
}

@Injectable()
export class TeamsApi {
  constructor(@Inject(GraphTransport) private readonly graph: GraphTransport) {}

  private async read(handle: string, target: string, o: TeamsCall): Promise<unknown> {
    return (await this.graph.send(handle, { ...o, target })).body;
  }

  // ---- chats ------------------------------------------------------------------------------------------------------------------

  // The chats the person is in, the one with the latest message first. `next`: a page this list named.
  async chats(handle: string, next: string | null, o: TeamsCall = {}): Promise<TeamsPage<TeamsChat>> {
    const first = `me/chats?$expand=lastMessagePreview&$orderby=${encodeURIComponent("lastMessagePreview/createdDateTime desc")}&$top=${CHATS_A_PAGE}`;
    return pageOf(await this.read(handle, next ?? first, o), "the chats", parseTeamsChat);
  }

  // The same, each with who is in it.
  async peopledChats(handle: string, next: string | null, o: TeamsCall = {}): Promise<TeamsPage<TeamsPeopledChat>> {
    const first = `me/chats?$expand=${encodeURIComponent("members,lastMessagePreview")}&$orderby=${encodeURIComponent("lastMessagePreview/createdDateTime desc")}&$top=${PEOPLED_CHATS_A_PAGE}`;
    return pageOf(await this.read(handle, next ?? first, o), "the chats", peopledChat);
  }

  async chat(handle: string, chatId: string, o: TeamsCall = {}): Promise<TeamsChat> {
    return parseTeamsChat(await this.read(handle, `chats/${at(chatId)}`, o));
  }

  async peopledChat(handle: string, chatId: string, o: TeamsCall = {}): Promise<TeamsPeopledChat> {
    return peopledChat(await this.read(handle, `chats/${at(chatId)}?$expand=members`, o));
  }

  // The last messages of a chat, the newest first; `next`: there are older ones. `before`: the last of those that were
  // written before then.
  async chatMessages(handle: string, chatId: string, o: TeamsCall = {}, before: string | null = null): Promise<TeamsPage<TeamsMessage>> {
    const older = before === null ? "" : `&$filter=${encodeURIComponent(`createdDateTime lt ${before}`)}`;
    return pageOf(await this.read(handle, `chats/${at(chatId)}/messages?$top=${MESSAGES_A_PAGE}&$orderby=${encodeURIComponent("createdDateTime desc")}${older}`, o), "a chat's messages", parseTeamsMessage);
  }

  // Everybody who is in a chat, their own person too.
  async chatMembers(handle: string, chatId: string, o: TeamsCall = {}): Promise<TeamsPerson[]> {
    const people: TeamsPerson[] = [];
    let next: string | null = `chats/${at(chatId)}/members`;
    for (let page = 1; next !== null; page += 1) {
      if (page > PEOPLE_PAGES) throw unreadable("a chat's people");
      const read: TeamsPage<TeamsPerson> = pageOf(await this.read(handle, next, o), "a chat's people", memberOf);
      people.push(...read.values);
      next = read.next;
    }
    return people;
  }

  // Writes a message into a chat, as plain text. Returns it as it is there now.
  async say(handle: string, chatId: string, content: string, o: TeamsCall = {}): Promise<TeamsMessage> {
    return parseTeamsMessage((await this.graph.send(handle, { ...o, method: "POST", target: `chats/${at(chatId)}/messages`, body: { body: { contentType: "text", content } } })).body);
  }

  // ---- channels ---------------------------------------------------------------------------------------------------------------

  async teams(handle: string, o: TeamsCall = {}): Promise<TeamsTeam[]> {
    return pageOf(await this.read(handle, "me/joinedTeams?$select=id,displayName", o), "the teams", teamOf).values;
  }

  async team(handle: string, teamId: string, o: TeamsCall = {}): Promise<TeamsTeam> {
    return teamOf(await this.read(handle, `teams/${at(teamId)}?$select=id,displayName`, o));
  }

  async channels(handle: string, teamId: string, o: TeamsCall = {}): Promise<TeamsChannel[]> {
    return pageOf(await this.read(handle, `teams/${at(teamId)}/channels`, o), "a team's channels", channelOf).values;
  }

  async channel(handle: string, teamId: string, channelId: string, o: TeamsCall = {}): Promise<TeamsChannel> {
    return channelOf(await this.read(handle, `teams/${at(teamId)}/channels/${at(channelId)}`, o));
  }

  // The threads of a channel, each with its replies.
  async threads(handle: string, teamId: string, channelId: string, next: string | null, o: TeamsCall = {}): Promise<TeamsPage<TeamsThread>> {
    return pageOf(await this.read(handle, next ?? `teams/${at(teamId)}/channels/${at(channelId)}/messages?$top=${THREADS_A_PAGE}&$expand=replies`, o), "a channel's messages", threadOf);
  }

  async post(handle: string, teamId: string, channelId: string, messageId: string, o: TeamsCall = {}): Promise<TeamsMessage> {
    return parseTeamsMessage(await this.read(handle, `teams/${at(teamId)}/channels/${at(channelId)}/messages/${at(messageId)}`, o));
  }

  async replies(handle: string, teamId: string, channelId: string, messageId: string, next: string | null, o: TeamsCall = {}): Promise<TeamsPage<TeamsMessage>> {
    return pageOf(await this.read(handle, next ?? `teams/${at(teamId)}/channels/${at(channelId)}/messages/${at(messageId)}/replies?$top=${MESSAGES_A_PAGE}`, o), "a thread's replies", parseTeamsMessage);
  }

  // ---- being told as it happens (teams-subscriptions.service.ts) ----------------------------------------------------------------

  // Asks Microsoft to say when something is written there, or taken back: where, and never what. It calls `address` first,
  // to see that somebody is there who knows of it.
  async subscribe(handle: string, s: { resource: string; address: string; secret: string; expiresAt: string }, o: TeamsCall = {}): Promise<TeamsSubscription> {
    const body = { changeType: "created,deleted", resource: s.resource, notificationUrl: s.address, lifecycleNotificationUrl: s.address, expirationDateTime: s.expiresAt, clientState: s.secret, includeResourceData: false };
    return subscriptionOf((await this.graph.send(handle, { ...o, method: "POST", target: "subscriptions", body })).body);
  }

  async prolong(handle: string, id: string, expiresAt: string, o: TeamsCall = {}): Promise<TeamsSubscription> {
    return subscriptionOf((await this.graph.send(handle, { ...o, method: "PATCH", target: `subscriptions/${at(id)}`, body: { expirationDateTime: expiresAt } })).body);
  }

  async unsubscribe(handle: string, id: string, o: TeamsCall = {}): Promise<void> {
    await this.graph.send(handle, { ...o, method: "DELETE", target: `subscriptions/${at(id)}` });
  }

  // Those this person's sign-in has through the app.
  async subscriptions(handle: string, o: TeamsCall = {}): Promise<TeamsSubscription[]> {
    return pageOf(await this.read(handle, "subscriptions", o), "the subscriptions", subscriptionOf).values;
  }
}
