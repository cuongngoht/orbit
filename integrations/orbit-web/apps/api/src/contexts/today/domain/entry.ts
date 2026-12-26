// ONE THING ON A PERSON'S LIST (pure): what was found at a provider, and what waits inside Orbit, said in the same words --
// and, beside what is shown of it, the few facts its place on the list is worked out from (ranking.ts). Whether something
// is a decision, a review or holds up work is what it IS; nothing here reads a title or guesses.
import { NO_TODAY_PLAN, type InboxKind, type TodayItemKind, type TodayItemView, type TodayMission, type TodayNeed, type TodayProvider, type TodayReason, type TodayRoundBasis, type TodayRoundEnding } from "@orbit-web/contracts";
import { dueAtProvider, dueInOrbit } from "./due.js";
import type { EmployeeNamed, OrbitWork } from "./orbit-work.js";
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
  // What they planned with it this time (null: nothing). Until plan.ts says otherwise, nothing.
  planned: KeptPlan | null;
  // A decision inside Orbit; a review; and whether nothing goes on until it is settled.
  decides: boolean;
  reviews: boolean;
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
  round: { number: number; reason: TodayReason; startedAt: string; basis: TodayRoundBasis; ended: { at: string; how: TodayRoundEnding } | null };
  sources: string[];
  mission: TodayMission | null;
}

export const itemKey = (id: string): string => `item:${id}`;
const ITEM_KEY = /^item:([0-9a-f-]{36})$/;
// The item a key names (null: none).
export const itemIdOf = (key: string): string | null => ITEM_KEY.exec(key)?.[1] ?? null;

export function ofItem(i: FoundItem, timezone: string): Entry {
  const reviews = i.round.reason === "review_requested";
  const { ended } = i.round;
  return {
    view: {
      key: itemKey(i.id),
      origin: i.provider,
      kind: i.kind,
      type: i.itemType,
      label: i.label,
      title: i.title,
      place: i.place,
      url: i.url,
      state: i.providerState,
      draft: i.draft,
      reason: i.round.reason,
      said: null,
      author: i.author,
      assignee: i.assignee,
      turn: null,
      // Whose change waits for a review is known; that somebody waits for an issue is not.
      waiting: reviews && ended === null && i.author !== null ? { name: i.author, employeeId: null } : null,
      needs: [],
      due: dueAtProvider(i.provider, i.dueAt, i.dueFrom, timezone),
      since: { at: i.round.startedAt, basis: i.round.basis },
      checkedAt: i.checkedAt,
      unsure: i.unsure,
      mission: i.mission,
      notice: false,
      plan: NO_TODAY_PLAN,
      done: ended === null ? null : { ...ended, said: null },
    },
    itemId: i.id,
    sources: i.sources,
    round: i.round.number,
    firstSeenAt: i.firstSeenAt,
    planned: null,
    decides: false,
    reviews,
    blocks: false,
  };
}

// The decisions nothing goes on without: work waits for the answer, or cannot start, or nobody knows what it did.
const HOLDS_UP: readonly InboxKind[] = ["information", "external_action", "reconciliation", "unschedulable", "blocked"];
const holdsUp = (w: OrbitWork): boolean => w.kind === "approval" || (w.kind === "decision" && (HOLDS_UP as readonly string[]).includes(w.type));

const person = (e: EmployeeNamed | null): TodayItemView["turn"] => (e === null ? null : { name: e.name, employeeId: e.id });

// Orbit's own, all of it at once: a review names the decisions it needs, each listed by itself.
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
      checkedAt: null,
      unsure: false,
      mission: w.mission === null ? null : { ...w.mission, purpose: null },
      notice: w.notice,
      plan: NO_TODAY_PLAN,
      done: settled === null ? null : { at: settled.at, how: "settled", said: settled.how },
    },
    itemId: null,
    sources: [],
    round: 0,
    firstSeenAt: w.since,
    planned: null,
    decides: w.turn === null && !w.notice,
    reviews: w.kind === "review" || w.type === "acceptance",
    blocks: holdsUp(w),
  };
}
