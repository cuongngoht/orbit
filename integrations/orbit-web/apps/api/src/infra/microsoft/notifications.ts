// WHAT MICROSOFT GRAPH SENDS WHEN SOMETHING WAS WRITTEN IN TEAMS (0.9.0, ADR 0067 F9; pure): a few entries, each with the
// subscription it is of, the secret that one was made with, and where it happened -- a chat, or a thread of a channel. It
// was never asked for what was written, and an entry that says more is read for no more than this.
//
// Some entries are about the subscription itself: it is to be renewed soon, it is gone, or something was not told.
import { isTeamsId } from "@orbit-web/contracts";

// Microsoft sends a few at a time; a body that names more than this is not one of its own.
const ENTRIES = 1000;

export type TeamsPlace = { chatId: string } | { chatId: null; teamId: string; channelId: string; rootId: string };

export interface TeamsNotification {
  // What the subscription was made with (null: it says none).
  secret: string | null;
  // About the subscription (null: something was written, or taken back).
  about: "renew" | "gone" | "missed" | null;
  // Where (null: it does not say, or not in a way that is known here).
  place: TeamsPlace | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const ABOUT: Record<string, TeamsNotification["about"]> = { reauthorizationRequired: "renew", subscriptionRemoved: "gone", missed: "missed" };

// chats('19:...')/messages('...') · teams('...')/channels('...')/messages('...')[/replies('...')] -- and the same with
// slashes, as Graph writes its own addresses.
const PART = /(?:^|\/)(chats|teams|channels|messages)(?:\('([^']+)'\)|\/([^/']+))/g;
const TEAM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOT = /^\d{1,20}$/;

function unescaped(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return "";
  }
}

export function placeIn(resource: unknown): TeamsPlace | null {
  if (typeof resource !== "string" || resource.length > 2000) return null;
  const parts = new Map([...resource.matchAll(PART)].map((m) => [m[1] as string, m[2] ?? unescaped(m[3] as string)]));
  const [chat, team, channel, root] = ["chats", "teams", "channels", "messages"].map((k) => parts.get(k) ?? "") as [string, string, string, string];
  if (isTeamsId(chat)) return { chatId: chat };
  return TEAM.test(team) && isTeamsId(channel) && ROOT.test(root) ? { chatId: null, teamId: team.toLowerCase(), channelId: channel, rootId: root } : null;
}

const readOne = (v: Record<string, unknown>): TeamsNotification => ({
  secret: typeof v.clientState === "string" ? v.clientState : null,
  // A word about the subscription that Microsoft adds later: something may have been missed.
  about: typeof v.lifecycleEvent === "string" ? (ABOUT[v.lifecycleEvent] ?? "missed") : null,
  place: placeIn(v.resource),
});

// Null: it is not what Microsoft Graph sends.
export function readNotifications(body: unknown): TeamsNotification[] | null {
  const value = isRecord(body) ? body.value : null;
  return Array.isArray(value) && value.length > 0 && value.length <= ENTRIES && value.every(isRecord) ? value.map(readOne) : null;
}
