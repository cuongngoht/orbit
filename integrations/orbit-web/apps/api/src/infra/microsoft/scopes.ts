// WHAT ORBIT WEB ASKS A PERSON FOR AT MICROSOFT (0.9.0, ADR 0067 F9), each for one thing it does and only when they turn
// that thing on. All are delegated: Orbit Web reads what that person can read, and nothing of anybody else's. Who the
// person is comes with the sign-in itself, so no permission to read their profile is asked.
import { LASTING_SCOPES } from "./platform.js";

const GRAPH = "https://graph.microsoft.com/";

// Reading the chats the person is in: what a Teams account is added for.
export const CHAT_READ = "Chat.Read";
export const TEAMS_ACCOUNT_SCOPES: readonly string[] = [...LASTING_SCOPES, CHAT_READ];

// A scope's own name: Microsoft says one back with its resource's address before it, or without, in either case.
const nameOf = (scope: string): string => (scope.toLowerCase().startsWith(GRAPH) ? scope.slice(GRAPH.length) : scope);

export const isGranted = (granted: readonly string[], scope: string): boolean => granted.some((g) => nameOf(g).toLowerCase() === scope.toLowerCase());

// The scopes an administrator is shown, each with the resource it is of.
export const approvedScopes = (scopes: readonly string[]): string[] => scopes.map((s) => ((LASTING_SCOPES as readonly string[]).includes(s) ? s : `${GRAPH}${s}`));
