// WHAT ORBIT WEB ASKS A PERSON FOR AT MICROSOFT (0.9.0, ADR 0067 F9), each for one thing it does and only when they turn
// that thing on. All are delegated: Orbit Web reads what that person can read and writes as that person, and nothing of
// anybody else's. Who the
// person is comes with the sign-in itself, so no permission to read their profile is asked.
import { LASTING_SCOPES } from "./platform.js";

const GRAPH = "https://graph.microsoft.com/";

// Reading the chats the person is in: what a Teams account is added for.
export const CHAT_READ = "Chat.Read";
export const TEAMS_ACCOUNT_SCOPES: readonly string[] = [...LASTING_SCOPES, CHAT_READ];

// Reading a channel the person chose: the teams they are in, those teams' channels, and what is written there. Every
// organization leaves the last to its administrator, so it is asked for by itself, once somebody wants it.
export const CHANNEL_SCOPES: readonly string[] = ["Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All"];

// Writing in the chats the person is in, as them: what they approved, once they let an account send (contexts/teams). It
// lets nothing be written in a channel.
export const CHAT_SEND = "ChatMessage.Send";

// A scope's own name: Microsoft says one back with its resource's address before it, or without, in either case.
const nameOf = (scope: string): string => (scope.toLowerCase().startsWith(GRAPH) ? scope.slice(GRAPH.length) : scope);

export const isGranted = (granted: readonly string[], scope: string): boolean => granted.some((g) => nameOf(g).toLowerCase() === scope.toLowerCase());
export const mayReadChannels = (granted: readonly string[]): boolean => CHANNEL_SCOPES.every((s) => isGranted(granted, s));
export const maySend = (granted: readonly string[]): boolean => isGranted(granted, CHAT_SEND);

// The scopes an administrator is shown, each with the resource it is of.
export const approvedScopes = (scopes: readonly string[]): string[] => scopes.map((s) => ((LASTING_SCOPES as readonly string[]).includes(s) ? s : `${GRAPH}${s}`));
