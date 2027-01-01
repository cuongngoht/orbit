// WHAT CAME OF SOMEBODY'S OWN DOING OUTSIDE (pure). An employee's work may write at a provider -- open a pull request, set a
// work item's state -- and the provider tells of that like of anything else, without a word of who was behind it. What was
// written is kept before it is written (autonomy.outside_writes), so what is told of it is known for what it is: it came of
// that work, and is one step further from anything a person did than that work was. What came of a responsibility's own work,
// or of its employee's work of the same kind, is no work of it again: nobody repairs what their own repair broke for ever.
//
//   - Of a pull request: whatever is said of it, and of whatever ran on its branch. (Somebody else's fork may have a branch of
//     the same name.)
//   - Of a state: that the thing came to it, just then. Whatever somebody does with it afterwards is theirs.
import { isOwnWork, type Origin, type Whose } from "./evaluation.js";
import type { Found, Item } from "./occurrence.js";
import { roundBegan } from "./already.js";

export interface OutsideWrite {
  repositoryId: string | null;
  branch: string | null;
  number: number | null;
  thing: string | null;
  state: string | null;
  at: string;
  // Of the mission it was written in.
  missionId: string;
  origin: Origin;
  causalDepth: number;
  correlationId: string | null;
}

// How far apart its provider's clock and Orbit Web's may be, and how long a provider may take to say that it was written.
const BEFORE_MS = 60_000;
const AFTER_MS = 5 * 60_000;

function isOfIt(f: Pick<Item, "subject" | "round" | "facts" | "repositories">, w: OutsideWrite): boolean {
  if (w.thing !== null) {
    const at = roundBegan(f.round);
    const wrote = Date.parse(w.at);
    return f.subject === w.thing && f.facts.state === w.state && at !== null && at >= wrote - BEFORE_MS && at <= wrote + AFTER_MS;
  }
  if (w.repositoryId === null || !f.repositories.includes(w.repositoryId)) return false;
  return (f.subject.includes(":pull:") && f.facts.number === w.number) || (f.facts.branch === w.branch && f.facts.fork !== true);
}

// What was found, as what it came of makes it. (`writes`: the newest first.)
export function cameOf<T extends Item & Partial<Pick<Found, "correlationId">>>(f: T, r: Whose, writes: readonly OutsideWrite[]): T {
  const w = writes.find((x) => isOfIt(f, x));
  if (w === undefined) return f;
  return {
    ...f,
    causalDepth: Math.max(f.causalDepth, w.causalDepth + 1),
    facts: { ...f.facts, ...(isOwnWork(r, w.origin) ? { ownWork: true } : {}) },
    ...(f.correlationId === undefined ? {} : { correlationId: w.correlationId ?? `mission:${w.missionId}` }),
  };
}
