// ONE TURN OF A CONVERSATION, AS AN EVENT (pure): what others wrote there since it was last heard. People write as they talk,
// a thought in three messages, so what comes one right after another is one thing that happened: it is waited for a minute
// after the last of it, and never longer than five after the first.
//
// Only what somebody else wrote counts. What the person wrote themselves, with any of their accounts, is no event -- and so
// neither is what Orbit Web sent for them, which is written with one. An app's messages, and what Teams itself puts between
// two, are left out before they come here.
//
// WHAT AN EVENT SAYS is who wrote, where, when and how much, and never a word of it: what was written is read with the
// conversation, by whoever is let read it. Names are their owners' to choose, and two people may have the same one: a rule
// that is about somebody goes by their id.
//
// No event of a conversation is a step deeper in automation than what it answers: whatever a rule's work would write there
// waits for a person every time, so nothing goes back and forth without one.
import { teamsConversationKind, type TeamsConversation } from "@orbit-web/contracts";
import { teamsConversationUrl, type TeamsConversationRef } from "../../today/domain/scopes.js";

export const QUIET_MS = 60_000;
export const LONGEST_MS = 5 * 60_000;
// The people an event names: whoever wrote last is always among them.
const PEOPLE = 20;

export interface Written {
  id: string;
  at: string;
  by: { id: string; name: string | null };
  // Its person wrote it, or it names them.
  mine: boolean;
  namesThem: boolean;
}

export interface Turn {
  // The first first; there is always one.
  messages: readonly Written[];
  // Its person has written there since the last of them.
  answered: boolean;
}

const time = (at: string): number => Date.parse(at);

// What others wrote after `from` (null: nothing). `written`: in the order it was.
export function turnIn(written: readonly Written[], from: string): Turn | null {
  const since = written.filter((m) => time(m.at) > time(from));
  const messages = since.filter((m) => !m.mine);
  const last = messages.at(-1);
  return last === undefined ? null : { messages, answered: since.some((m) => m.mine && time(m.at) > time(last.at)) };
}

export interface TurnEvent {
  // Its own id: the last message's, and in a channel its thread's before it.
  externalEventId: string;
  at: string;
  fields: Record<string, unknown>;
}

// `more`: there may be messages of it that were not read.
export function eventOf(where: { conversation: TeamsConversation; account: string; ref: TeamsConversationRef }, turn: Turn, more: boolean): TurnEvent {
  const [first, last] = [turn.messages[0] as Written, turn.messages.at(-1) as Written];
  const thread = where.ref.chat === null ? where.ref.root : null;
  const { key, type, name } = where.conversation;
  return {
    externalEventId: thread === null ? last.id : `${thread}:${last.id}`,
    at: last.at,
    fields: {
      conversation: { key, kind: teamsConversationKind(key), type, name },
      thread,
      account: where.account,
      from: last.by,
      people: [...new Set([...turn.messages].reverse().flatMap((m) => m.by.name ?? []))].slice(0, PEOPLE),
      messages: turn.messages.length,
      more,
      namesYou: turn.messages.some((m) => m.namesThem),
      answered: turn.answered,
      firstAt: first.at,
      lastAt: last.at,
      message: last.id,
      url: teamsConversationUrl(where.ref),
    },
  };
}
