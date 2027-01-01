// WHAT ONE PIECE OF WORK IS GIVEN TO DO, where it comes by the hour (pure): what its responsibility's sources say there is --
// of its kinds of work, as its conditions say, and none of it come of its own work -- each thing once. News comes first,
// oldest first, and is handed over once: what there was no room for waits for the next time, and is never dropped. What is
// simply there is there again the next time anyway. Nobody is given more than one piece of work takes; how much more there
// was is said with it.
import type { ResponsibilityDocument } from "@orbit-web/contracts";
import { isItsBusiness, isTooDeep } from "./evaluation.js";
import { factsWithin, sizeOf } from "./facts.js";
import type { Gathering, Item } from "./occurrence.js";

// One thing there is to do about. News says when it was written down; what simply is there does not.
export interface ToDo {
  item: Item;
  newsAt: string | null;
}
// What one source says, and up to when that is (as it writes things down).
export interface Said {
  source: string;
  found: readonly ToDo[];
  until: string;
}

// How many things one piece of work is about at most, and how much may be said of them together (bytes).
export const AT_ONCE = 100;
const ROOM = 45_000;

const keyOf = (i: Item): string => `${i.subject}\n${i.round}`;
const earliest = (at: readonly string[]): string => at.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));

// As much of what is known of it as there is room for, the first of its facts first.
const within = (i: Item, room: number): Item => ({ ...i, facts: factsWithin(i.facts, room - sizeOf({ ...i, facts: {} })) });

// `had`: what was handed over the times before; `until`: when it is read. (Where there was more than was read, or than there is
// room for, that source is read on from there.)
export function gatheringOf(d: Pick<ResponsibilityDocument, "workTypes" | "conditions">, said: readonly Said[], had: readonly Item[], until: string): Gathering {
  const before = new Set(had.map(keyOf));
  const seen = new Set<string>();
  const fits = said.flatMap((s) => s.found).filter(({ item, newsAt }) => {
    const key = keyOf(item);
    if (seen.has(key) || (newsAt !== null && before.has(key)) || item.facts.ownWork === true || isTooDeep(item) || !isItsBusiness(d, item)) return false;
    seen.add(key);
    return true;
  });
  const news = fits.filter((t) => t.newsAt !== null).sort((a, b) => Date.parse(a.newsAt as string) - Date.parse(b.newsAt as string));
  const all = [...news, ...fits.filter((t) => t.newsAt === null)];
  const share = Math.floor(ROOM / Math.max(1, Math.min(all.length, AT_ONCE)));
  const items: Item[] = [];
  let room = ROOM;
  for (const { item } of all) {
    const given = within(item, share);
    room -= sizeOf(given);
    if (items.length === AT_ONCE || room < 0) break;
    items.push(given);
  }
  const waits = all.slice(items.length);
  const next = said.map((s) => [s.source, earliest([s.until, ...waits.flatMap((t) => (t.newsAt === null || t.item.source !== s.source ? [] : [t.newsAt]))])] as const);
  return { items, leftOut: all.length - items.length, until, next: Object.fromEntries(next) };
}
