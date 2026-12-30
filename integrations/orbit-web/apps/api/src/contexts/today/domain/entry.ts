// ONE THING ON A PERSON'S LIST (pure): what was found at a provider, and what waits inside Orbit, said in the same words --
// and, beside what is shown of it, the few facts its place on the list is worked out from (ranking.ts). Whether something
// is a decision, a review or holds up work is what it IS; nothing here reads a title or guesses.
import { NO_TODAY_PLAN, type InboxKind, type TodayItemKind, type TodayItemView, type TodayMission, type TodayNeed, type TodayPrepared, type TodayProvider, type TodayReason, type TodayRoundBasis, type TodayRoundEnding, type TodayTalk, type TodayTalkType } from "@orbit-web/contracts";
import { dueAtProvider, dueInOrbit } from "./due.js";
import type { Mover, OrbitWork } from "./orbit-work.js";
import type { KeptPlan } from "./plan.js";

export interface Entry {
  // All that is shown of it but its place, and what the person has seen of it.
  view: Omit<TodayItemView, "group" | "tier" | "look">;
  // The item it is (null: Orbit's own), and the sources that find it.
  itemId: string | null;
  sources: readonly string[];
  // Which time it is the person's (0: Orbit's own, which is theirs once), and when Orbit first saw it.
  round: number;
  firstSeenAt: string;
  // Since when what finds it is watched (null: Orbit's own): what was written there before is no news.
  watchedSince: string | null;
  // What they planned with it this time (null: nothing). Until plan.ts says otherwise, nothing.
  planned: KeptPlan | null;
  // A decision inside Orbit; a review; a conversation in which something waits for them; and whether nothing goes on until
  // it is settled.
  decides: boolean;
  reviews: boolean;
  talks: boolean;
  blocks: boolean;
}

// An item found at a provider, with the round it is in or was last in.
export interface FoundItem {
  id: string;
  provider: TodayProvider;
  kind: TodayItemKind;
  label: string;
  title: string;
  url: string;
  place: string;
  itemType: string | null;
  providerState: string;
  draft: boolean;
  author: string | null;
  assignee: string | null;
  dueAt: string | null;
  dueFrom: string | null;
  // The last time it was asked for, it could not be read.
  unsure: boolean;
  checkedAt: string;
  firstSeenAt: string;
  watchedSince: string | null;
  // Of a conversation, what waits in it.
  talk: TodayTalk | null;
  round: { number: number; reason: TodayReason; startedAt: string; basis: TodayRoundBasis; ended: { at: string; how: TodayRoundEnding } | null };
  sources: string[];
  mission: TodayMission | null;
  // Of a pull request that waits for their review, how the draft of one stands that Orbit Web prepares (null: none).
  prepared: TodayPrepared | null;
}

export const itemKey = (id: string): string => `item:${id}`;
const ITEM_KEY = /^item:([0-9a-f-]{36})$/;
// The item a key names (null: none).
export const itemIdOf = (key: string): string | null => ITEM_KEY.exec(key)?.[1] ?? null;

// What a provider leaves empty is not shown as something empty.
const orNone = (s: string): string | null => (s === "" ? null : s);

// A conversation that has no name there is called by what it is.
const UNNAMED: Record<TodayTalkType, string> = { oneOnOne: "Chat", group: "Group chat", meeting: "Meeting chat", channel: "Thread" };
const titleOf = ({ title, place, talk }: FoundItem): string => (title !== "" || talk === null ? title : `${UNNAMED[talk.type]}${talk.type === "channel" && place !== "" ? ` in ${place}` : ""}`);

export function ofItem(i: FoundItem, timezone: string): Entry {
  const reviews = i.round.reason === "review_requested";
  const { ended } = i.round;
  const talks = i.talk !== null && i.talk.messages > 0;
  return {
    view: {
      key: itemKey(i.id),
      origin: i.provider,
      kind: i.kind,
      // How the people of a conversation are together is said with what waits in it.
      type: i.talk === null ? i.itemType : null,
      label: orNone(i.label),
      title: titleOf(i),
      place: orNone(i.place),
      url: i.url,
      state: orNone(i.providerState),
      draft: i.draft,
      reason: i.round.reason,
      said: null,
      author: i.author,
      assignee: i.assignee,
      turn: null,
      // Whose change waits for a review is known, and who wrote to them; that somebody waits for an issue is not.
      waiting: (reviews || talks) && ended === null && i.author !== null ? { name: i.author, employeeId: null } : null,
      needs: [],
      due: dueAtProvider(i.provider, i.dueAt, i.dueFrom, timezone),
      since: { at: i.round.startedAt, basis: i.round.basis },
      talk: i.talk,
      checkedAt: i.checkedAt,
      unsure: i.unsure,
      mission: i.mission,
      prepared: i.prepared,
      notice: false,
      plan: NO_TODAY_PLAN,
      done: ended === null ? null : { ...ended, said: null },
    },
    itemId: i.id,
    sources: i.sources,
    round: i.round.number,
    firstSeenAt: i.firstSeenAt,
    watchedSince: i.watchedSince,
    planned: null,
    decides: false,
    reviews,
    talks,
    blocks: false,
  };
}

// Whether a mission of Orbit's works on an item now.
export const isGivenAway = (e: Entry): boolean => e.itemId !== null && e.view.mission?.state === "open";

// Whether a list that goes back to `since` still says of it that it ended -- longer, while the person has yet to say whether
// the work they gave of it goes on. A person reads and answers many conversations a day: only one they answered, or said they
// are done with, since `talksSince` was something they did -- one they only read is over, and no more is said.
export function isListed({ view: { done, talk, mission } }: Entry, since: number, talksSince: number): boolean {
  if (done === null) return true;
  if (talk !== null) return (done.how === "answered" || done.how === "handled") && Date.parse(done.at) >= talksSince;
  return Date.parse(done.at) >= since || mission?.asks === true;
}

// The decisions nothing goes on without: work waits for the answer, or cannot start, or nobody knows what it did.
const HOLDS_UP: readonly InboxKind[] = ["information", "external_action", "reconciliation", "unschedulable", "blocked"];
const holdsUp = (w: OrbitWork): boolean => w.kind === "approval" || (w.kind === "decision" && (HOLDS_UP as readonly string[]).includes(w.type));

const person = (e: Mover | null): TodayItemView["turn"] => (e === null ? null : { name: e.name, employeeId: e.id });

// Orbit's own, all of it at once: what cannot be decided on before something else names that, each listed by itself.
export function ofOrbitWork(list: readonly OrbitWork[], timezone: string): Entry[] {
  const named = new Map<string, TodayNeed>(list.map((w) => [w.key, { key: w.key, type: w.type, title: w.title }]));
  return list.map((w) => entryOf(w, w.needs.flatMap((k) => named.get(k) ?? []), timezone));
}

function entryOf(w: OrbitWork, needs: TodayNeed[], timezone: string): Entry {
  const { settled } = w;
  return {
    view: {
      key: w.key,
      origin: "orbit",
      kind: w.kind,
      type: w.type,
      label: null,
      title: w.title,
      place: null,
      url: null,
      state: null,
      draft: false,
      reason: null,
      said: w.reason,
      author: null,
      assignee: null,
      turn: person(w.turn),
      waiting: person(w.waiting),
      needs,
      due: dueInOrbit(w.dueAt, timezone),
      since: { at: w.since, basis: "provider" },
      talk: null,
      checkedAt: null,
      unsure: false,
      mission: w.mission === null ? null : { ...w.mission, purpose: null, asks: false },
      prepared: null,
      notice: w.notice,
      plan: NO_TODAY_PLAN,
      done: settled === null ? null : { at: settled.at, how: "settled", said: settled.how },
    },
    itemId: null,
    sources: [],
    round: 0,
    firstSeenAt: w.since,
    watchedSince: null,
    planned: null,
    decides: w.turn === null && !w.notice,
    reviews: w.kind === "review" || w.type === "acceptance",
    talks: false,
    blocks: holdsUp(w),
  };
}
