// WHO SOMEBODY IS AND WHAT IS WATCHED, by the providers' own ids (pure). Every key here is built from ids a provider never
// gives to anybody else; a name, an address or a title is only ever shown.
//
// An id at Microsoft Teams holds the character the parts of a key are divided by (19:...@thread.v2), so a key of something
// there is read from its front (`teamsOf`), and never by its last part.
import { TEAMS_ID, TODAY_PROVIDER_TEXT, type TodayItemKind, type TodayReason, type TodaySourceKind, type TodayStream } from "@orbit-web/contracts";

export const githubIdentity = (userId: number): string => `github.com:${userId}`;
// A person's profile at Azure DevOps, in the Microsoft Entra tenant they signed in at: the same person signed in at
// another tenant reaches other organizations with other rights, and is another identity here.
export const azureIdentity = (tenant: string, profileId: string): string => `azure_devops:${tenant}:${profileId}`;
// GitHub's number of the person an identity is.
export const githubUserOf = (identityKey: string): number => Number(identityKey.slice("github.com:".length));

// A person of a Microsoft Entra directory (infra/microsoft/platform.ts, microsoftKeyOf): microsoft:<tenant>:<object id>.
const MICROSOFT = /^microsoft:([0-9a-f-]{36}):([0-9a-f-]{36})$/;
export function microsoftUserOf(identityKey: string): { tenant: string; objectId: string } {
  const m = MICROSOFT.exec(identityKey);
  if (m === null) throw new Error("not an identity at Microsoft");
  return { tenant: m[1] as string, objectId: m[2] as string };
}

export const githubRepositoryScope = (id: number): string => `github:repo:${id}`;
export const azureProjectScope = (organizationId: string, projectId: string): string => `azure:project:${organizationId}:${projectId}`;
export const azureRepositoryScope = (organizationId: string, repositoryId: string): string => `azure:repo:${organizationId}:${repositoryId}`;

// The chats of one account; a channel of a team of that account's directory.
export const teamsChatsScope = (tenant: string, objectId: string): string => `teams:chats:${tenant}:${objectId}`;
export const teamsChannelScope = (tenant: string, teamId: string, channelId: string): string => `teams:channel:${tenant}:${teamId}:${channelId}`;

const PREFIX: Record<TodaySourceKind, string> = {
  github_repository: "github:repo:",
  azure_project: "azure:project:",
  azure_repository: "azure:repo:",
  teams_chats: "teams:chats:",
  teams_channel: "teams:channel:",
};

// Whether a scope's key is of the kind it is said to be.
export const isScopeOf = (kind: TodaySourceKind, scopeKey: string): boolean => scopeKey.startsWith(PREFIX[kind]);

// The provider's id of the repository or project a scope is; at Azure DevOps, inside which organization.
export const scopeIdOf = (scopeKey: string): string => scopeKey.split(":").at(-1) as string;
export const organizationIdOf = (scopeKey: string): string => scopeKey.split(":").at(-2) as string;

// ONE OBJECT AT A PROVIDER, whichever source finds it: its own number inside the narrowest scope the provider never gives
// again. An issue and a pull request share GitHub's numbers, and two repositories have the same ones; a work item keeps
// its number when it moves to another project of its organization.
export function objectKeyOf(kind: TodayItemKind, scopeKey: string, number: number): string {
  if (kind === "work_item") return `azure:work_item:${organizationIdOf(scopeKey)}:${number}`;
  if (scopeKey.startsWith("azure:")) return `azure:pull:${organizationIdOf(scopeKey)}:${scopeIdOf(scopeKey)}:${number}`;
  return `github:${kind === "issue" ? "issue" : "pull"}:${scopeIdOf(scopeKey)}:${number}`;
}

export const objectNumberOf = (objectKey: string): number => Number(objectKey.split(":").at(-1));

const STREAM_OF: ReadonlyMap<string | undefined, TodayStream> = new Map([["issue", "issues"], ["pull", "reviews"], ["work_item", "work_items"], ["chat", "messages"], ["thread", "messages"]]);
// What an object is read among, by its key: a provider asked for a pull request as if it were an issue answers for it all
// the same (GitHub does), and says nothing of its branch, its commit or who is asked to review it.
export function streamOfObject(objectKey: string): TodayStream {
  const stream = STREAM_OF.get(objectKey.split(":")[1]);
  if (stream === undefined) throw new Error("not the key of an object at a provider");
  return stream;
}

// ---- at Microsoft Teams ----------------------------------------------------------------------------------------------------

const CHANNEL = new RegExp(`^teams:channel:([0-9a-f-]{36}):([0-9a-f-]{36}):(${TEAMS_ID})$`);
export interface TeamsChannelRef {
  tenant: string;
  teamId: string;
  channelId: string;
}
// The channel a scope is (null: it is none).
export function teamsChannelOf(scopeKey: string): TeamsChannelRef | null {
  const m = CHANNEL.exec(scopeKey);
  return m === null ? null : { tenant: m[1] as string, teamId: m[2] as string, channelId: m[3] as string };
}

const CHATS = /^teams:chats:[0-9a-f-]{36}:([0-9a-f-]{36})$/;
// What Microsoft Graph calls everything that is written in such a place, all chats of a person or one channel.
export function teamsResourceOf(scopeKey: string): string {
  const channel = teamsChannelOf(scopeKey);
  if (channel !== null) return `/teams/${channel.teamId}/channels/${channel.channelId}/messages`;
  const m = CHATS.exec(scopeKey);
  if (m === null) throw new Error("not a place at Microsoft Teams");
  return `/users/${m[1] as string}/chats/getAllMessages`;
}

// A conversation: a chat, with the directory of the account it is read with (Teams opens it as that account, whichever
// directory it was begun in); or one thread of a channel, by the message that began it.
export const teamsChatKey = (tenant: string, chatId: string): string => `teams:chat:${tenant}:${chatId}`;
export const teamsThreadKey = (c: TeamsChannelRef, rootId: string): string => `teams:thread:${c.tenant}:${c.teamId}:${c.channelId}:${rootId}`;

export type TeamsConversationRef = { chat: string; tenant: string } | { chat: null; channel: TeamsChannelRef; root: string };
const CHAT = new RegExp(`^teams:chat:([0-9a-f-]{36}):(${TEAMS_ID})$`);
const THREAD = new RegExp(`^teams:thread:([0-9a-f-]{36}):([0-9a-f-]{36}):(${TEAMS_ID}):(\\d{1,20})$`);
export function teamsConversationOf(objectKey: string): TeamsConversationRef | null {
  const c = CHAT.exec(objectKey);
  if (c !== null) return { chat: c[2] as string, tenant: c[1] as string };
  const t = THREAD.exec(objectKey);
  return t === null ? null : { chat: null, channel: { tenant: t[1] as string, teamId: t[2] as string, channelId: t[3] as string }, root: t[4] as string };
}

// Where a person opens it in Teams: built from those ids, never an address an answer gave.
export function teamsConversationUrl(r: TeamsConversationRef): string {
  if (r.chat !== null) return `https://teams.microsoft.com/l/chat/${encodeURIComponent(r.chat)}/0?tenantId=${r.tenant}`;
  const { tenant, teamId, channelId } = r.channel;
  return `https://teams.microsoft.com/l/message/${encodeURIComponent(channelId)}/${r.root}?tenantId=${tenant}&groupId=${teamId}&parentMessageId=${r.root}`;
}

// The same for one message of a chat.
export const teamsMessageUrl = (chat: { chat: string; tenant: string }, messageId: string): string =>
  `https://teams.microsoft.com/l/message/${encodeURIComponent(chat.chat)}/${encodeURIComponent(messageId)}?tenantId=${chat.tenant}&context=${encodeURIComponent('{"contextType":"chat"}')}`;

// ---- why an object is the person's -------------------------------------------------------------------------------------------

const REASON: Record<TodayStream, TodayReason> = { issues: "assigned", work_items: "assigned", reviews: "review_requested", messages: "messaged" };
// By what is read of which kind of source: whoever writes in a chat writes to those in it; in a channel, to whom they name.
export const reasonOf = (kind: TodaySourceKind, stream: TodayStream): TodayReason => (kind === "teams_channel" ? "mentioned" : REASON[stream]);

// ---- how a source is called ----------------------------------------------------------------------------------------------------

export interface ScopeNames {
  kind: TodaySourceKind;
  organization: string;
  project: string | null;
  name: string;
  scopeKey: string;
}

const path = (...parts: string[]): string => parts.map(encodeURIComponent).join("/");

// Its page at the provider, built from its names or its ids (never an address a provider's answer gave).
export function sourceUrl(s: ScopeNames): string {
  if (s.kind === "github_repository") return `https://github.com/${path(s.organization, s.name)}`;
  if (s.kind === "azure_project") return `https://dev.azure.com/${path(s.organization, s.name)}`;
  if (s.kind === "azure_repository") return `https://dev.azure.com/${path(s.organization, s.project ?? "")}/_git/${path(s.name)}`;
  const channel = teamsChannelOf(s.scopeKey);
  return channel === null ? "https://teams.microsoft.com/" : `https://teams.microsoft.com/l/channel/${path(channel.channelId, s.name)}?groupId=${channel.teamId}&tenantId=${channel.tenant}`;
}

// What a person calls it: owner/name, organization/project, organization/project/repository, team/channel, and the chats
// of an account by the account.
export function sourceTitle(s: Omit<ScopeNames, "scopeKey">): string {
  if (s.kind === "teams_chats") return `${s.name} · ${s.organization}`;
  return [s.organization, ...(s.kind === "azure_repository" && s.project !== null ? [s.project] : []), s.name].join("/");
}

export const PROVIDER_LABELS = TODAY_PROVIDER_TEXT;
