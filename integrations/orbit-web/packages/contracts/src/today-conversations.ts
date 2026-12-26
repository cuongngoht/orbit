// WHAT SOMEBODY WROTE TO A PERSON (Orbit Web 0.9.0, ADR 0067, F9): the conversations of their Microsoft Teams accounts in
// which something waits for them. A conversation is a chat they are in, or one thread of a channel in which they were
// named. It is ONE thing to do however many messages it holds; it is over once they answered it, read it, or said here
// that they are done with it.
//
// The words are not Orbit Web's to keep. Beside who wrote, where and when, and what the conversation is called there, it
// keeps the beginning of one message for as long as that waits, and nothing of what was written is in an event, a log, a
// job or a stream. The conversation itself is read from Microsoft, with the person's own sign-in, each time they open it.
import type { Checked } from "./validate.js";

// How the people in it are together, in the words of whoever keeps it: two people, a group, a meeting's chat, a thread of
// a channel.
export const TODAY_TALK_TYPES = ["oneOnOne", "group", "meeting", "channel"] as const;
export type TodayTalkType = (typeof TODAY_TALK_TYPES)[number];

export const TODAY_TALK_LIMITS = {
  // The beginning of a message that is kept while it waits, in characters.
  excerpt: 200,
  // How far back a first look goes: what was written before that, and never read, is said to be there and not listed.
  days: 14,
  // Messages counted as waiting in one conversation: past it, "at least so many".
  counted: 50,
  // What one look at a conversation shows, and how much of one message.
  shown: 30,
  text: 8000,
} as const;

export interface TodayTalk {
  type: TodayTalkType;
  // Which of the person's accounts it was written to (null: they have one).
  account: string | null;
  // How many messages wait there (0: none, and they keep it on the list themselves); when the last of them was written,
  // and the beginning of the one that says why it waits: the last that names them, else the last.
  messages: number;
  lastAt: string | null;
  excerpt: string | null;
  // Whether one of them names the person.
  mention: boolean;
}

// ---- one of them, as it is at Microsoft now ------------------------------------------------------------------------------

export interface TodayMessageView {
  id: string;
  at: string;
  // Who wrote it (null: Microsoft names nobody).
  by: string | null;
  // The person wrote it themselves, with whichever of their accounts.
  mine: boolean;
  mention: boolean;
  // It is one of those that wait for them.
  waits: boolean;
  // Plain text: no formatting, no picture, no link behind other words. Null: it was deleted.
  text: string | null;
  // There is more of it than is shown.
  cut: boolean;
  // Files, cards and pictures it has, which are only in Teams.
  attachments: number;
}

export interface TodayConversationView {
  key: string;
  // The last of them, the oldest first; and whether there are more before those, in Teams.
  messages: TodayMessageView[];
  more: boolean;
  // When the last of them was written: what "Done" says back. Null: there is none.
  upTo: string | null;
  asOf: string;
}

// ---- done with it ----------------------------------------------------------------------------------------------------------

export interface HandleTodayConversation {
  // When the last message the person was shown there was written (null: none waited). If something more was written since,
  // it is not put away unseen.
  upTo: string | null;
}

export interface HandledTodayConversation {
  key: string;
  // Up to when they are done with it (null: nothing had been written there that waited).
  upTo: string | null;
}

// The person came to look: how many of their conversations are looked at again for it.
export interface TodayVisited {
  looking: number;
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/;

export function checkHandleTodayConversation(body: unknown): Checked<HandleTodayConversation> {
  const b = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const known = b !== null && Object.keys(b).every((k) => k === "upTo") && "upTo" in b;
  const upTo = known ? b.upTo : undefined;
  if (upTo === null) return { ok: true, value: { upTo: null } };
  if (typeof upTo !== "string" || !INSTANT.test(upTo) || Number.isNaN(Date.parse(upTo))) return { ok: false, errors: ["the body must be {upTo}: when the last message that was shown was written, or null"] };
  return { ok: true, value: { upTo: new Date(upTo).toISOString() } };
}
