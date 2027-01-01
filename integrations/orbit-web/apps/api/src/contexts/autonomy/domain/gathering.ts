// WHAT ONE PIECE OF WORK IS GIVEN TO DO, where it comes by the hour (pure): what its responsibility's sources say there is --
// of its kinds of work, as its conditions say, and none of it come of its own work -- each thing once. News comes first,
// oldest first, and is handed over once: what there was no room for waits for the next time, and is never dropped. What is
// simply there is there again the next time anyway. Nobody is given more than one piece of work takes; how much more there
// was is said with it.
//
// Where its work does something with each thing, what somebody is at already is not among them, nor what was done with one
// thing alone and is as it was then. Somebody at work on a thing as it was before its last news does not know that news: it
// waits until they are done with it, unless something newer is said of the same thing first. And what its employee was given
// among others before, and is still there, is given to them again -- with how often, for nobody can say what came of it.
import type { ResponsibilityDocument } from "@orbit-web/contracts";
import { givenBefore, leftOutOf, type Work } from "./already.js";
import { isItsBusiness, isTooDeep } from "./evaluation.js";
import { factsWithin, sizeOf } from "./facts.js";
import type { Gathering, Item } from "./occurrence.js";
import { doesEach } from "./purpose.js";

// One thing there is to do about. News says when it was written down; what simply is there does not.
export interface ToDo {
  item: Item;
  newsAt: string | null;
}
// What one source says, and up to when that is (as it writes things down). `stays`: whatever it says now it says the next
// time too, for as long as it is so.
export interface Said {
  source: string;
  found: readonly ToDo[];
  until: string;
  stays: boolean;
}
// What was handed over the times before, and what of it had to wait.
export interface Before {
  had: readonly Item[];
  waited: Gathering["waits"];
}
export type AtIt = ReadonlyMap<string, readonly Work[]>;

// How many things one piece of work is about at most, and how much may be said of them together (bytes).
export const AT_ONCE = 100;
const ROOM = 45_000;
// How much is kept of what those somebody else is at are called, and of what waits for them.
const NAMES = 4_000;
const KEPT = 8_000;
const KEPT_OF_ONE = 1_500;

const keyOf = (i: Item): string => `${i.subject}\n${i.round}`;
const earliest = (at: readonly string[]): string => at.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
const isNews = (t: ToDo): t is Gathering["waits"][number] => t.newsAt !== null;
const oldestFirst = (a: { newsAt: string }, b: { newsAt: string }): number => Date.parse(a.newsAt) - Date.parse(b.newsAt);

// As much of what is known of it as there is room for, the first of its facts first.
const within = (i: Item, room: number): Item => ({ ...i, facts: factsWithin(i.facts, room - sizeOf({ ...i, facts: {} })) });

// The first of them that there is room for together.
function roomFor<T>(all: readonly T[], most: number, room: number, as: (t: T) => T): T[] {
  const out: T[] = [];
  let left = room;
  for (const t of all) {
    const given = as(t);
    left -= sizeOf(given);
    if (out.length === most || left < 0) break;
    out.push(given);
  }
  return out;
}

// `until`: when it is read. (Where there was more than was read, or than there is room for, that source is read on from there.)
export function gatheringOf(d: Pick<ResponsibilityDocument, "kind" | "workTypes" | "conditions">, said: readonly Said[], { had, waited }: Before, atIt: AtIt, until: string): Gathering {
  const handed = new Set(had.map(keyOf));
  const there = said.flatMap((s) => s.found);
  const named = new Set(there.map((t) => t.item.subject));
  const seen = new Set<string>();
  const fits = [...there, ...waited.filter((t) => !named.has(t.item.subject))].filter((t) => {
    const key = keyOf(t.item);
    if (seen.has(key) || (isNews(t) && handed.has(key)) || t.item.facts.ownWork === true || isTooDeep(t.item) || !isItsBusiness(d, t.item)) return false;
    seen.add(key);
    return true;
  });
  const works = (i: Item): readonly Work[] => (doesEach(d.kind) ? (atIt.get(i.subject) ?? []) : []);
  const taken = fits.flatMap((t) => {
    const out = leftOutOf(t.item.round, works(t.item));
    return out === null ? [] : [{ ...t, out }];
  });
  const theirs = new Set(taken.map((t) => keyOf(t.item)));
  const free = fits.filter((t) => !theirs.has(keyOf(t.item))).map((t) => {
    const before = givenBefore(t.item.round, works(t.item));
    return before === 0 ? t : { ...t, item: { ...t.item, before } };
  });
  const all: ToDo[] = [...free.filter(isNews).sort(oldestFirst), ...free.filter((t) => t.newsAt === null)];
  const share = Math.floor(ROOM / Math.max(1, Math.min(all.length, AT_ONCE)));
  const items = roomFor(all.map((t) => t.item), AT_ONCE, ROOM, (i) => within(i, share));
  const stays = new Set(said.filter((s) => s.stays).map((s) => s.source));
  const later = taken.filter((t) => t.out === "waits" && !stays.has(t.item.source)).map(({ item, newsAt }) => ({ item, newsAt })).filter(isNews).sort(oldestFirst);
  const waits = roomFor(later, AT_ONCE, KEPT, ({ item, newsAt }) => ({ item: within(item, KEPT_OF_ONE), newsAt }));
  const again = [...all.slice(items.length), ...later.slice(waits.length)].filter(isNews);
  const next = said.map((s) => [s.source, earliest([s.until, ...again.flatMap((t) => (t.item.source === s.source ? [t.newsAt] : []))])] as const);
  return { items, leftOut: all.length - items.length, until, next: Object.fromEntries(next), taken: roomFor(taken.map((t) => t.item.reference), AT_ONCE, NAMES, (r) => r), waits };
}
