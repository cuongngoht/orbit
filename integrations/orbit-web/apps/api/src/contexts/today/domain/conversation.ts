// WHAT WAITS FOR A PERSON IN A CONVERSATION (pure): of what people wrote there, all that came after the person had last
// caught up. They caught up when they wrote there themselves, when they read it -- as far as the provider says so -- or
// when they said here that they are done with it, whichever was last.
//
// Only people's messages count. What the provider itself puts into a conversation (somebody joined, a call ended), what an
// app wrote, and what was deleted are not somebody waiting for an answer: whoever reads a provider's answer leaves them out
// (infrastructure/teams.api.ts). In a channel, which is everybody's, only a message that names the person is theirs.
//
// A conversation is one thing to do, and a ROUND of it begins with the first message that waits. So many messages in a row
// are one round; one that comes after the person had caught up begins the next. That the round before ended is known from
// the time they caught up, whether or not Orbit Web looked in between.
import type { TodayRoundEnding } from "@orbit-web/contracts";

export interface Said {
  id: string;
  at: string;
  // Who wrote it (null: the provider names nobody), and whether that was the person themselves, with any of their accounts.
  by: string | null;
  mine: boolean;
  // It names the person, and not only a team or a channel they are in.
  mention: boolean;
  text: string;
}

export interface Talk {
  // What people wrote, the first first, as far back as was read.
  said: readonly Said[];
  // Up to when the person read it (null: never, or the provider does not say).
  readAt: string | null;
  // They put it away at the provider: nothing in it waits until somebody writes there again.
  hidden: boolean;
  // Only what names them is theirs.
  named: boolean;
}

// How the person last caught up with a conversation, and when.
export interface CaughtUp {
  at: string;
  how: Extract<TodayRoundEnding, "answered" | "read" | "handled">;
}

export interface Waits {
  // The first first.
  messages: readonly Said[];
  // The one that says why: the last that names them, else the last (null: nothing waits).
  says: Said | null;
  caughtUp: CaughtUp | null;
  // When they last wrote there themselves (null: never, as far back as was read).
  answeredAt: string | null;
}

const time = (at: string): number => Date.parse(at);

// Of two at the same moment the first of these counts: an answer marks what it answers as read too.
function caughtUpIn(answeredAt: string | null, handledAt: string | null, readAt: string | null): CaughtUp | null {
  const marks: [string | null, CaughtUp["how"]][] = [[answeredAt, "answered"], [handledAt, "handled"], [readAt, "read"]];
  let last: CaughtUp | null = null;
  for (const [at, how] of marks) if (at !== null && (last === null || time(at) > time(last.at))) last = { at, how };
  return last;
}

export function whatWaits(t: Talk, handledAt: string | null): Waits {
  const answeredAt = t.said.filter((s) => s.mine).at(-1)?.at ?? null;
  const caughtUp = caughtUpIn(answeredAt, handledAt, t.readAt);
  const from = caughtUp === null ? Number.NEGATIVE_INFINITY : time(caughtUp.at);
  const messages = t.hidden ? [] : t.said.filter((s) => !s.mine && (s.mention || !t.named) && time(s.at) > from);
  return { messages, says: messages.filter((s) => s.mention).at(-1) ?? messages.at(-1) ?? null, caughtUp, answeredAt };
}

// Whether they answered in the round that began then: that is so whatever they read afterwards (null: there was none).
export const answeredIn = (w: Waits, startedAt: string | null): boolean => startedAt !== null && w.answeredAt !== null && time(w.answeredAt) >= time(startedAt);

// Whether they may be done with it: they saw everything Orbit Web knows was written there. `upTo`: when the last message
// they were shown was written (null: they were shown none).
export const sawAll = (lastAt: string | null, upTo: string | null): boolean => lastAt === null || (upTo !== null && time(upTo) >= time(lastAt));

// How a round that began at `startedAt` ended, now that nothing waits: as the person last caught up -- unless that was
// before it began, and what they were written was taken back (null: it had no round under way).
export function endedAs(w: Waits, hidden: boolean, startedAt: string | null): CaughtUp["how"] | "request_withdrawn" {
  if (answeredIn(w, startedAt)) return "answered";
  if (w.caughtUp !== null && (startedAt === null || time(w.caughtUp.at) >= time(startedAt))) return w.caughtUp.how;
  return hidden ? "read" : "request_withdrawn";
}
