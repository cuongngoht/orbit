// THE RESULTS A PIECE OF WORK BEGAN ABOUT, AND WHAT OF THEM IT IS GIVEN TO READ (pure). Something found of Orbit Web's own work
// names a piece of work: what was handed in of it comes along, as it stood when this began -- the very hand-in that was found,
// where it was a hand-in. And whoever works on something once more is given what they handed in about it before. What nobody
// here has approved, and what its owner keeps to themselves, is not given; what is too much comes as its summary. Each of these
// is said of each by itself: what becomes of one result never takes another away from somebody who is reading it.
import type { Item } from "./occurrence.js";

export interface AskedFor {
  // Its place among them, from 1: what it is called by where it is read.
  n: number;
  // A piece of work, or the one at the root of a mission.
  assignmentId: string | null;
  missionId: string | null;
  // The very hand-in (null: the newest there was).
  revision: number | null;
}

export interface HandedIn {
  n: number;
  // It is what its own employee handed in about the same before.
  before: boolean;
  handoffId: string;
  assignmentId: string;
  revision: number;
  digest: string;
  summary: string;
  title: string;
  employee: string;
  accepted: boolean;
  // Why it is not given (null: it is).
  kept: "confined" | "restricted" | "factory" | null;
  files: { name: string; sha256: string; size: number }[];
}

// So much is laid out for one piece of work: a single result with all its files; of several the first ones with theirs, as far
// as each is small, and the rest as summaries.
const MIB = 1024 * 1024;
export const RESULTS_GIVEN = { before: 3, results: 40, inFull: 10, ofOne: { files: 100, bytes: 48 * MIB }, ofMany: { files: 10, bytes: 3 * MIB } } as const;

const ASSIGNMENT = "orbit:assignment:";
const MISSION = "orbit:mission:";
const HAND_IN = /^hand-in-([1-9][0-9]{0,5})$/;

// Which results what was found is about: each once, in the order it was found.
export function askedFor(items: readonly Pick<Item, "subject" | "round">[]): AskedFor[] {
  const seen = new Map<string, AskedFor>();
  for (const { subject, round } of items) {
    const of = subject.startsWith(ASSIGNMENT) ? { assignmentId: subject.slice(ASSIGNMENT.length), missionId: null } : subject.startsWith(MISSION) ? { assignmentId: null, missionId: subject.slice(MISSION.length) } : null;
    const revision = HAND_IN.exec(round)?.[1];
    if (of !== null && !seen.has(subject)) seen.set(subject, { n: seen.size + 1, ...of, revision: revision === undefined ? null : Number(revision) });
  }
  return [...seen.values()];
}

const KEPT: Record<Exclude<HandedIn["kept"], null>, string> = {
  confined: "it is about something nobody here has approved",
  restricted: "its record is restricted",
  factory: "what the Software Factory builds is read where it delivers it",
};
const what = (h: HandedIn): string => `what ${h.before ? "you handed in about the same before: " : `${h.employee} handed in of `}"${h.title}" (revision ${h.revision}${h.accepted ? ", accepted" : ""})`;

export interface Given {
  // `full`: with its files.
  results: { of: HandedIn; full: boolean; about: string }[];
  withheld: string[];
}
// (`asked`: how many there are of them in all.)
export function given(all: readonly HandedIn[], asked: number): Given {
  const most = asked > 1 ? RESULTS_GIVEN.ofMany : RESULTS_GIVEN.ofOne;
  const fits = (h: HandedIn): boolean => h.n <= RESULTS_GIVEN.inFull && h.files.length <= most.files && h.files.reduce((n, f) => n + f.size, 0) <= most.bytes;
  const results = all.filter((h) => h.kept === null).map((h) => ({ of: h, full: fits(h), about: what(h) }));
  return {
    results,
    withheld: [
      ...all.flatMap((h) => (h.kept === null ? [] : [`${what(h)}: ${KEPT[h.kept]}.`])),
      ...results.filter((r) => !r.full && r.of.files.length > 0).map((r) => `the files of ${r.about}: they are too much to lay out here, and its summary is.`),
      ...(asked > RESULTS_GIVEN.results ? [`${asked - RESULTS_GIVEN.results} more results: they are too many to lay out here.`] : []),
    ],
  };
}
