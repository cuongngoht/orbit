// A CONVERSATION THE COMPANY MAY BE LET INTO, by the key it is kept by: one chat, as one of the person's accounts there is in
// it, or one channel of a team. The key is Microsoft's own id of it with the directory of the account it is read with, so
// what is asked of Microsoft is built from what a person chose, and never from what somebody wrote.
import type { TodayTalkType } from "@orbit-web/contracts";
import { teamsChannelOf, teamsConversationOf, type TeamsChannelRef } from "../../today/domain/scopes.js";

export type ConversationPlace = { kind: "chat"; tenant: string; chatId: string } | { kind: "channel"; tenant: string; channel: TeamsChannelRef };

export function placeOf(key: string): ConversationPlace {
  const channel = teamsChannelOf(key);
  if (channel !== null) return { kind: "channel", tenant: channel.tenant, channel };
  const ref = teamsConversationOf(key);
  if (ref === null || ref.chat === null) throw new Error("not the key of a conversation");
  return { kind: "chat", tenant: ref.tenant, chatId: ref.chat };
}

// What one is, in words.
export const TYPE_WORDS: Record<TodayTalkType, string> = { oneOnOne: "chat of two", group: "group chat", meeting: "meeting's chat", channel: "channel" };

// What it is called when nobody named it, and no name of anybody in it is known.
export const NAMELESS: Record<TodayTalkType, string> = { oneOnOne: "A chat of two", group: "A group chat", meeting: "A meeting's chat", channel: "A channel" };
