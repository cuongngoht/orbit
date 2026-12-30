// WHERE THE THINGS OF A PLAN FIT IN THE DAY (Executive, pure; 0.9.0, ADR 0067 F6): the CEO says in which order and how long;
// Orbit finds the times. Each thing after the one before it, from now on or from when the plan begins, in the first free
// stretch long enough -- what the owner set aside already is theirs and never moved -- and none past the end. One that does
// not fit is said to have no room; the ones after it may still have some.
import type { CeoPlanSlot } from "@orbit-web/contracts";
import { localOf } from "../../today/domain/day.js";

const FIVE = 5 * 60_000;
const upToFive = (at: number): number => Math.ceil(at / FIVE) * FIVE;

export interface Stretch {
  start: number;
  end: number;
}

// A time for each of these, in order (null: no room is left for it).
export function laidOut(minutes: readonly number[], busy: readonly Stretch[], day: Stretch): (Stretch | null)[] {
  const taken = [...busy].sort((a, b) => a.start - b.start || a.end - b.end);
  let from = upToFive(day.start);
  return minutes.map((m) => {
    const at = firstFree(from, m * 60_000, taken);
    if (at + m * 60_000 > day.end) return null;
    from = at + m * 60_000;
    return { start: at, end: from };
  });
}

function firstFree(from: number, long: number, taken: readonly Stretch[]): number {
  let at = from;
  for (const t of taken) if (t.start < at + long && t.end > at) at = upToFive(t.end);
  return at;
}

// A stretch in the owner's own time.
export function slotOf(timezone: string, s: Stretch): CeoPlanSlot {
  const [from, until] = [localOf(timezone, s.start), localOf(timezone, s.end)];
  return { day: from.day, from: from.time, until: until.time };
}
