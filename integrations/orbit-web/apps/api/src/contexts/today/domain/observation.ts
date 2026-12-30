// WHAT A PROVIDER SAID OF ONE OBJECT, AND WHAT TODAY CONCLUDES OF IT (pure).
//
// A provider answers a question about an object at a moment: what it is (`Facts`), and whether it is the person's
// (`Standing`). Nothing else is evidence. An object missing from a list is not closed: it is asked for by its id, and what
// THAT answer says is concluded. An answer that could not be had concludes nothing.
//
// Three rules hold everywhere:
//   - AN OLDER ANSWER NEVER REPLACES A NEWER ONE. The provider's own revision orders two answers; when it gives none, or
//     the same one twice, the time each was asked does.
//   - EACH TIME IT BECOMES THE PERSON'S IS A ROUND. Reopened, assigned again, asked for a review again: the round before
//     stays ended as it ended, and a new one begins. What was done for one round is not done for the next. A provider that
//     says when it became theirs also shows a round that ended and began again between two readings.
//   - WHEN A ROUND BEGAN is said with who says so: the provider; or Orbit, which saw it between two readings; or nobody --
//     it was so already at the first reading.
//
// A CONVERSATION is held to the same three. What is the person's in it is what waits for them there (conversation.ts), which
// depends on what they said here too: that they are done with it up to a time, or that they keep it on their list whatever
// becomes of it. So the provider's answer is brought as it was given, and is concluded beside what is known.
import type { TodayEventType, TodayItemKind, TodayItemStatus, TodayReason, TodayRoundBasis, TodayRoundEnding, TodayTrouble } from "@orbit-web/contracts";
import { answeredIn, endedAs, whatWaits, type Said, type Talk, type Waits } from "./conversation.js";

// The object as an answer had it.
export interface Facts {
  // What the provider calls it (#12, !34), and where it is.
  label: string;
  title: string;
  url: string;
  place: string;
  itemType: string | null;
  // The provider's own word for its state.
  providerState: string;
  author: string | null;
  // Who it is with: its assignees, or whose review is asked for.
  assignee: string | null;
  dueAt: string | null;
  dueFrom: string | null;
  baseRef: string | null;
  baseSha: string | null;
  headSha: string | null;
  isDraft: boolean | null;
  isFork: boolean | null;
  // Of a conversation, what waits in it: how many messages, when the last was written, whether one names the person, and
  // the beginning of the one that says why (all null: it is no conversation).
  messages: number | null;
  lastMessageAt: string | null;
  mention: boolean | null;
  excerpt: string | null;
  createdAt: string | null;
  revision: string;
  // The number two answers are ordered by (null: the provider gives none, and the time each was asked orders them).
  order: number | null;
}

// What every other thing says of being a conversation.
export const NO_CONVERSATION = { messages: null, lastMessageAt: null, mention: null, excerpt: null } as const;

// How much of each text is kept (the CHECKs of today.items).
export const FACT_LENGTHS = { label: 40, title: 500, url: 1000, place: 400, itemType: 80, providerState: 80, author: 200, assignee: 200, dueFrom: 200, baseRef: 255, excerpt: 200, revision: 200 } as const;

// Anybody writes a title: it is one line, holds no character a database or a page would trip over, and has an end.
// eslint-disable-next-line no-control-regex -- finding control characters is the point
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
// Half of a character that is written in two.
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const line = (s: string, max: number): string => {
  const clean = s.replace(HALF, "\ufffd").replace(UNSHOWABLE, " ").replace(/ {2,}/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).replace(/[\ud800-\udbff]$/, "")}…`;
};

// The facts as they are kept, so that what was kept and what is read again are compared as the same thing.
export function factsOf(f: Facts): Facts {
  const kept = Object.entries(FACT_LENGTHS).map(([k, max]) => [k, typeof f[k as keyof Facts] === "string" ? line(f[k as keyof Facts] as string, max) : f[k as keyof Facts]]);
  return { ...f, ...(Object.fromEntries(kept) as Partial<Facts>) };
}

// Whether it is the person's, by the one answer: theirs, or why it is not.
export type Standing = "mine" | Exclude<TodayRoundEnding, "connection_ended">;

export interface Observation {
  objectKey: string;
  kind: TodayItemKind;
  standing: Standing;
  facts: Facts;
  // Of a conversation, what was said there: `standing` and what the facts say of it are worked out from this (`heard`).
  talk?: Talk;
}

// What asking for one object by its id came to.
export type Settled =
  // Read. `movedTo`: the scope the SAME object is in now, when it left the one it was asked for in and that is known.
  | { objectKey: string; read: Observation; movedTo: string | null }
  // The provider says it is no more, or no longer lets this identity see it.
  | { objectKey: string; read: null; gone: "closed" | "access_lost" }
  // It could not be read: nothing is concluded.
  | { objectKey: string; read: null; gone: null; why: TodayTrouble };

// The object as it was kept after the last answer.
export interface KnownItem {
  id: string;
  objectKey: string;
  kind: TodayItemKind;
  facts: Facts & { order: number };
  askedAt: string;
  status: TodayItemStatus;
  // Its last round, and whether that is still under way.
  round: { number: number; open: boolean; startedAt: string };
  // Its text was let go of (nobody watched its place): the next answer is not compared with it.
  emptied: boolean;
  // A conversation the person said they are done with, up to then; and whether it stays on their list for what they planned
  // with it this time: pinned, or waiting for somebody with it, until they are done with it; put off, with a time set for
  // it, or with work made of it, until they answered it -- that they read it is no reason not to come back to it.
  handledAt: string | null;
  kept: "until_done" | "until_answered" | null;
  // Up to when what was written there was given away with work that goes on (null: none was).
  givenUpTo: string | null;
}

export interface ItemEvent {
  type: TodayEventType;
  detail: Record<string, string | number | boolean | null>;
}

export interface NewRound {
  number: number;
  startedAt: string;
  basis: TodayRoundBasis;
  requestedBy: string | null;
}

// What is written of one answer.
export interface Conclusion {
  // Null: what is kept of it stays (the answer brought none).
  facts: (Facts & { order: number }) | null;
  status: TodayItemStatus;
  // The round under way ends so; a new one begins.
  ends: TodayRoundEnding | null;
  begins: NewRound | null;
  events: ItemEvent[];
}

// When the provider says an object became the person's, by whom, and how the time before that one ended, with when (null
// there: the provider gives an order of the two, and no more). Null: it was never theirs before.
export interface Since {
  at: string;
  by: string | null;
  after: { how: Exclude<TodayRoundEnding, "connection_ended">; at: string | null } | null;
}

export interface Asked {
  // When the question was put.
  askedAt: string;
  // Null: the provider does not say.
  since: Since | null;
  // Whether this source had been read whole before: what is new at the first reading was there before it.
  readBefore: boolean;
  reason: TodayReason;
  // Whether something else that is read still finds it the person's (another source, another reason).
  elsewhere: boolean;
  // Of a conversation, what waits there (`heard`; null: it is none).
  waits: Waits | null;
}

const orderOf = (f: Facts, askedAt: string): number => f.order ?? Date.parse(askedAt);

// Whether an answer is older than what is kept.
export function isStale(known: KnownItem, f: Facts, askedAt: string): boolean {
  const order = orderOf(f, askedAt);
  return order < known.facts.order || (order === known.facts.order && Date.parse(askedAt) < Date.parse(known.askedAt));
}

const short = (v: string | boolean | null): string | boolean | null => (typeof v === "string" ? line(v, 200) : v);

// What of an object is said when it changes, and by which word.
const TOLD: readonly [TodayEventType, keyof Facts][] = [
  ["state", "providerState"],
  ["assignee", "assignee"],
  ["due", "dueAt"],
  ["title", "title"],
  ["head", "headSha"],
  ["base", "baseRef"],
  ["draft", "isDraft"],
];

// What changed of it between two answers, in the order a person is told.
export function changesOf(before: Facts, now: Facts): ItemEvent[] {
  return TOLD.filter(([, k]) => before[k] !== now[k]).map(([type, k]) => ({ type, detail: { from: short(before[k] as string | boolean | null), to: short(now[k] as string | boolean | null) } }));
}

function begun(number: number, a: Asked, known: boolean): NewRound {
  if (a.since !== null) return { number, startedAt: a.since.at, basis: "provider", requestedBy: a.since.by };
  // One that was here before and was not theirs then became so since; so did a new one, once the source had been read.
  return { number, startedAt: a.askedAt, basis: known || a.readBefore ? "observed" : "found", requestedBy: null };
}

// What a round's beginning is told with. Of a conversation: who wrote what says why it waits, when, whether it names the
// person, and when they had last been there -- which is what tells a word in the middle of a talk from one that begins it.
const roundTold = (r: NewRound, { reason, waits }: Asked): ItemEvent["detail"] => ({
  reason,
  at: r.startedAt,
  basis: r.basis,
  by: short(r.requestedBy),
  ...(waits === null || waits.says === null ? {} : { ...saidTold(waits.says), thereAt: waits.caughtUp?.at ?? null }),
});

const saidTold = (s: Said): ItemEvent["detail"] => ({ by: short(s.by), wroteAt: s.at, mention: s.mention });

// ---- a conversation -------------------------------------------------------------------------------------------------------

// A conversation's answer as what it says of the person: what waits there, given what they said here of it. Everything else
// is as it was brought.
export function heard(o: Observation, known: KnownItem | undefined): { observation: Observation; waits: Waits | null; since: Since | null } {
  if (o.talk === undefined) return { observation: o, waits: null, since: null };
  const waits = whatWaits(o.talk, known?.handledAt ?? null);
  const { messages, says, caughtUp } = waits;
  const first = messages[0];
  const startedAt = known?.round.startedAt ?? null;
  const facts = factsOf({
    ...o.facts,
    author: says?.by ?? null,
    messages: messages.length,
    lastMessageAt: messages.at(-1)?.at ?? null,
    mention: messages.some((m) => m.mention),
    excerpt: says === null || says.text === "" ? null : says.text,
  });
  const standing: Standing = first === undefined ? overAs(o.talk, waits, known) : "mine";
  const after = caughtUp !== null && answeredIn(waits, startedAt) ? { ...caughtUp, how: "answered" as const } : caughtUp;
  return { observation: { ...o, facts, standing }, waits, since: first === undefined ? null : { at: first.at, by: first.by, after } };
}

// One that is over stays over as it ended, whatever its person reads there since.
function overAs(t: Talk, waits: Waits, known: KnownItem | undefined): Exclude<Standing, "mine"> {
  const { status, round } = known ?? { status: "open" as const, round: null };
  if (round?.open === false && status !== "open" && status !== "access_lost" && status !== "unknown") return status;
  return endedAs(waits, t.hidden, round?.startedAt ?? null);
}

// What is news in a round that goes on: a message after the person had caught up with one they keep, the first after they
// gave away what was written until then, and one that names them. The others only make what waits more.
function moreSaid(known: KnownItem, w: Waits): ItemEvent[] {
  const before = known.facts.lastMessageAt;
  const later = w.messages.filter((m) => before === null || Date.parse(m.at) > Date.parse(before));
  const dealtWith = known.facts.messages === 0 || (before !== null && known.givenUpTo !== null && Date.parse(before) <= Date.parse(known.givenUpTo));
  const news = later.filter((m) => m.mention).at(-1) ?? (dealtWith ? later.at(0) : undefined);
  return news === undefined ? [] : [{ type: "message", detail: { ...saidTold(news), thereAt: w.caughtUp?.at ?? null } }];
}

// ---- what is concluded -----------------------------------------------------------------------------------------------------

// An object seen for the first time, which is the person's.
export function firstSight(o: Observation, a: Asked): Conclusion {
  const begins = begun(1, a, false);
  return { facts: { ...o.facts, order: orderOf(o.facts, a.askedAt) }, status: "open", ends: null, begins, events: [{ type: "found", detail: roundTold(begins, a) }] };
}

// An answer about an object that is known (and not older than what is known).
export function read(known: KnownItem, o: Observation, a: Asked): Conclusion {
  const facts = { ...o.facts, order: orderOf(o.facts, a.askedAt) };
  const talk = a.waits;
  // A conversation's name is its people's or its topic: that it changed is no news of it.
  const events = known.emptied || talk !== null ? [] : changesOf(known.facts, facts);
  if (known.status === "access_lost") events.push({ type: "access_back", detail: {} });
  // What the person keeps on their list stays there: the round they planned it in goes on, whatever became of it since.
  if (talk !== null && staysWith(known, talk)) return { facts, status: "open", ends: null, begins: null, events: [...events, ...moreSaid(known, talk)] };
  if (o.standing === "mine" || a.elsewhere) {
    const c = continued(known, a, events);
    return { facts, status: "open", ...c, events: talk !== null && c.begins === null ? [...c.events, ...moreSaid(known, talk)] : c.events };
  }
  const ends = known.round.open ? o.standing : null;
  if (ends !== null) events.push({ type: "round_ended", detail: { reason: ends } });
  return { facts, status: o.standing, ends, begins: null, events };
}

const staysWith = ({ kept, round }: KnownItem, w: Waits): boolean => round.open && (kept === "until_done" || (kept === "until_answered" && !answeredIn(w, round.startedAt)));

// It is the person's: the round under way goes on, or the next begins -- the last one ended before this answer, or, by the
// provider's word, ended and began again since the answer before.
function continued(known: KnownItem, a: Asked, events: ItemEvent[]): Pick<Conclusion, "ends" | "begins" | "events"> {
  const ends = known.round.open ? endedUnseen(known, a.since) : null;
  if (known.round.open && ends === null) return { ends, begins: null, events };
  const begins = begun(known.round.number + 1, a, true);
  const ended: ItemEvent[] = ends === null ? [] : [{ type: "round_ended", detail: { reason: ends } }];
  return { ends, begins, events: [...events, ...ended, { type: "round_started", detail: roundTold(begins, a) }] };
}

function endedUnseen(known: KnownItem, since: Since | null): TodayRoundEnding | null {
  const started = Date.parse(known.round.startedAt);
  if (since === null || since.after === null || Date.parse(since.at) <= started) return null;
  // What ended before the round began did not end it.
  return since.after.at === null || Date.parse(since.after.at) >= started ? since.after.how : null;
}

// The provider says it is no more, or no longer shows it. No longer shown is not ended: the round stays as it is, for the
// day it is shown again.
export function gone(known: KnownItem, how: "closed" | "access_lost", elsewhere: boolean): Conclusion {
  const same = { facts: null, status: known.status, ends: null, begins: null, events: [] };
  if (elsewhere || known.status === how) return same;
  if (how === "access_lost") return { ...same, status: how, events: [{ type: "access_lost", detail: {} }] };
  const ends = known.round.open ? how : null;
  return { ...same, status: how, ends, events: ends === null ? [] : [{ type: "round_ended", detail: { reason: ends } }] };
}

// It could not be read: neither open nor closed is claimed.
export const unread = (known: KnownItem): Conclusion => ({ facts: null, status: known.status === "open" ? "unknown" : known.status, ends: null, begins: null, events: [] });

// Whether an answer said of an object only what was known: nothing is written of it but that it was seen again.
export const saysNothingNew = (known: KnownItem, c: Conclusion): boolean =>
  !known.emptied && c.status === known.status && c.ends === null && c.begins === null && c.events.length === 0 && (c.facts === null || sameFacts(known.facts, c.facts));

const sameFacts = (a: Facts, b: Facts): boolean => (Object.keys(a) as (keyof Facts)[]).every((k) => k === "order" || a[k] === b[k]);
