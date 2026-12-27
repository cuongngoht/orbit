// A MESSAGE AN EMPLOYEE PROPOSED TO A TEAMS CHAT (teams.outbound), apart from how it is kept and sent: what an approval of it
// is bound to, who came into the chat since, and how it is known again among what stands there (pure).
import { TEAMS_LIMITS } from "@orbit-web/contracts";

const MINUTE = 60_000;
// A message Microsoft took stands in the chat with a time between these two, seen from when it was handed over: the clocks may
// differ by a little, and no request of Orbit Web's lasts longer.
const EARLIEST_MS = 2 * MINUTE;
const LATEST_MS = 10 * MINUTE;
// When nobody knows whether it was sent, it is looked for a minute after it was handed over -- Microsoft may still be at it
// -- and once more some minutes later. What could not be looked for is tried again for a day.
export const FIRST_LOOK_MS = MINUTE;
const SECOND_LOOK_MS = 4 * MINUTE;
const RETRY_LOOK_MS = 5 * MINUTE;
const LAST_LOOK_MS = 24 * 60 * MINUTE;

export interface ChatPerson {
  id: string;
  name: string | null;
}

// Everybody else in a chat, each once. The first of them are kept by name, for whoever is to approve the message; of the rest
// it is enough to know that they are the same ones.
export function othersIn(people: readonly ChatPerson[], own: string): ChatPerson[] {
  const others = [...new Map(people.filter((p) => p.id !== own).map((p) => [p.id, p])).values()];
  return others.map((p, i) => ({ id: p.id, name: i < TEAMS_LIMITS.peopleNamed ? p.name : null }));
}

// Those who were not among them. Somebody who left is nobody's reason to ask again: fewer read it than were agreed to.
export function newcomers(before: readonly ChatPerson[], now: readonly ChatPerson[]): ChatPerson[] {
  const known = new Set(before.map((p) => p.id));
  return now.filter((p) => !known.has(p.id));
}

// What the digest of a chat's people is made of: who they are, whatever their order and their names.
export const peopleKey = (people: readonly ChatPerson[]): string => JSON.stringify(people.map((p) => p.id).sort());

// WHAT AN APPROVAL BINDS, and the account's policy decides on: this one message, the account it goes out as, the chat, and --
// as digests -- the people in it and its exact text.
export interface SendSubject {
  id: string;
  connectionId: string;
  conversationKey: string;
  peopleDigest: string;
  textDigest: string;
}

export const sendParams = (s: SendSubject): Record<string, string> => ({ outboundId: s.id, connection: s.connectionId, conversation: s.conversationKey, people: s.peopleDigest, textDigest: s.textDigest });

// ---- finding it again ---------------------------------------------------------------------------------------------------------

// A message as it stands in the chat.
export interface Seen {
  id: string;
  at: string;
  by: { id: string } | null;
  deleted: boolean;
  text: string;
}

// Teams keeps a message's words, and not all of its white space.
const words = (s: string): string => s.normalize("NFC").replace(/\s+/gu, " ").trim();

export const seenSince = (handedAt: string): string => new Date(Date.parse(handedAt) - EARLIEST_MS).toISOString();
export const seenUntil = (handedAt: string): string => new Date(Date.parse(handedAt) + LATEST_MS).toISOString();

// The message among what stands there: the account's own, written around when it was handed over, with the same words -- the
// first of them that is known as no other message Orbit Web sent (`taken`). Null: it is not there.
export function foundAmong(seen: readonly Seen[], m: { own: string; handedAt: string; text: string; taken: ReadonlySet<string> }): Seen | null {
  const [since, until] = [Date.parse(seenSince(m.handedAt)), Date.parse(seenUntil(m.handedAt))];
  const then = (at: number): boolean => at >= since && at < until;
  const same = seen.filter((s) => s.by?.id === m.own && !s.deleted && then(Date.parse(s.at)) && !m.taken.has(s.id) && words(s.text) === words(m.text));
  return same.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0] ?? null;
}

// When it is looked for next, once it was looked for and not found (null: a person says).
export const nextLook = (now: number, lookedBefore: boolean): number | null => (lookedBefore ? null : now + SECOND_LOOK_MS);

// The same when nobody could look: again a little later -- not before Microsoft lets it -- and for a day.
export function lookLater(now: number, handedAt: string, pauseMs: number | null): number | null {
  const next = now + Math.max(RETRY_LOOK_MS, pauseMs ?? 0);
  return next > Date.parse(handedAt) + LAST_LOOK_MS ? null : next;
}
