// WHAT IS KNOWN OF SOMETHING FOUND, KEPT WITHIN BOUNDS (pure): the first of it first, and of a list as many of its first as
// there is room for. Nothing that was left out is said to be known.
import type { OccurrenceFacts } from "./occurrence.js";

const utf8 = new TextEncoder();
export const sizeOf = (v: unknown): number => utf8.encode(JSON.stringify(v)).length;

// What is kept of everything known of one thing (bytes).
export const FACTS_ROOM = 12_000;

export function factsWithin(facts: OccurrenceFacts, room = FACTS_ROOM): OccurrenceFacts {
  const out: OccurrenceFacts = {};
  let left = room;
  for (const [name, value] of Object.entries(facts)) {
    let kept = value;
    while (Array.isArray(kept) && kept.length > 0 && sizeOf([name, kept]) > left) kept = kept.slice(0, Math.floor(kept.length / 2));
    const size = sizeOf([name, kept]);
    if (size > left || (Array.isArray(kept) && kept.length === 0 && Array.isArray(value) && value.length > 0)) continue;
    left -= size;
    out[name] = kept;
  }
  return out;
}
