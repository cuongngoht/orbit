// WHETHER SOMEBODY IS AT IT ALREADY (pure): what work there is about a thing for one purpose -- an employee's own, a
// colleague's, or what a person or a rule gave somebody -- and what that makes of the same thing found again.
//
//   it is at work, on this round       nothing else is begun: that work stands for it (LINK, or JOIN where it is its own)
//   it was handed in, on this round    so it is, and a person's look at it is what is missing (REQUEST_REVIEW)
//   it was done, in this round         it is not done again (IGNORE_DUPLICATE)
//   it is at work, on an earlier one   it waits until that is over, and is asked about again (DEFER): an issue that was
//                                      reopened meanwhile, another commit, are work of their own
//   it waits to begin                  whoever asked first goes first (DEFER)
//
// A ROUND IS COVERED by work that is about that round, or that began when the thing was in it already. Nothing here lets
// anybody into the work it names: that somebody is at the same thing is no reason to see what they do.
import type { AssignmentState, MissionState, WorkDecision } from "@orbit-web/contracts";
import type { Verdict } from "./evaluation.js";
import type { Occurrence } from "./occurrence.js";
import { reasonOf, type ReasonCode } from "./reasons.js";

export interface Work {
  // (null: it has not begun.)
  missionId: string | null;
  whose: "own" | "colleague" | "given";
  stands: "about_to" | "at_work" | "handed_in" | "done";
  // Which round of the thing it is about (null: nobody can say).
  round: string | null;
  began: string;
  // Whether that thing is all it is about, and what it is for is known: of anything else nobody can say what was done with it
  // once it is over.
  exact: boolean;
}

// How long it waits for what is at work, or about to be, before it looks again by itself. (What is at work wakes it when it moves.)
const AGAIN_MS = 15 * 60_000;

// How a mission stands, by its own state and that of the work it hangs on (null: it was let go of, and stands for nothing).
export function standsOf(mission: MissionState, root: AssignmentState): "at_work" | "handed_in" | "done" | null {
  if (mission === "completed") return "done";
  return mission !== "open" ? null : root === "AWAITING_ACCEPTANCE" ? "handed_in" : "at_work";
}

// The first round of a thing, by every name it has: what was ever done about the thing was done in it, or after it.
const FIRST = ["opened", "1", "completed"];
const MOMENT = /(?:^|-)(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z)$/;
// When a round began, by its name (null: it does not say -- a commit, a hand-in, a day something is due).
export function roundBegan(round: string): number | null {
  if (FIRST.includes(round)) return -Infinity;
  const at = round.startsWith("due-") ? undefined : MOMENT.exec(round)?.[1];
  return at === undefined ? null : Date.parse(at);
}

// (`since`: when it was found, where its round does not say when it began. null: nobody can say, and only the same is the same.)
const covers = (w: Work, round: string, since: string | null): boolean => w.round === round || Date.parse(w.began) >= (roundBegan(round) ?? (since === null ? Infinity : Date.parse(since)));

const WHOSE: readonly Work["whose"][] = ["own", "colleague", "given"];
const inOrder = (a: Work, b: Work): number => WHOSE.indexOf(a.whose) - WHOSE.indexOf(b.whose) || Number(b.exact) - Number(a.exact) || a.began.localeCompare(b.began);

const stands = (w: Work & { missionId: string }, decision: WorkDecision, why: ReasonCode): Verdict => ({ to: "LINKED", decision, reason: reasonOf(why), missionId: w.missionId });
const waits = (w: Work, why: ReasonCode, now: number): Verdict => ({ to: "DEFERRED", reason: reasonOf(why), until: now + AGAIN_MS, ...(w.missionId === null ? {} : { missionId: w.missionId }) });
const begun = (w: Work): w is Work & { missionId: string } => w.missionId !== null;

// What becomes of something found, by the work there is about it (null: nobody is at it, and nobody was).
export function alreadyOf(o: Pick<Occurrence, "round" | "foundAt">, works: readonly Work[], now: number): Verdict | null {
  const all = [...works].sort(inOrder);
  const same = all.filter((w) => covers(w, o.round, o.foundAt));
  const [at] = same.filter(begun).filter((w) => w.stands === "at_work");
  if (at !== undefined) return at.whose === "own" ? stands(at, "JOIN_EXISTING_WORK", "joined") : stands(at, "LINK_EXISTING_WORK", "linked");
  const [handedIn] = same.filter(begun).filter((w) => w.stands === "handed_in");
  if (handedIn !== undefined) return stands(handedIn, "REQUEST_REVIEW", "handed_in");
  // (Of what was given with other things, or for nobody knows what, only what began after this was found was about it.)
  const [done] = same.filter(begun).filter((w) => w.stands === "done" && (w.exact || Date.parse(w.began) >= Date.parse(o.foundAt)));
  if (done !== undefined) return { to: "NO_ACTION", decision: "IGNORE_DUPLICATE", reason: reasonOf("done_already"), missionId: done.missionId };
  const earlier = all.find((w) => w.stands === "at_work");
  if (earlier !== undefined) return waits(earlier, "earlier_at_work", now);
  const before = same.find((w) => w.stands === "about_to");
  return before === undefined ? null : waits(before, "asked_already", now);
}

// The same of one of several things there are to do about: whether it is left out of what somebody is given -- for good, for
// it is being done or was; or for now, and it comes again when it is news (null: it is theirs to do).
export function leftOutOf(round: string, works: readonly Work[]): "done" | "waits" | null {
  const same = works.filter((w) => covers(w, round, null));
  if (same.some((w) => w.stands === "at_work" || w.stands === "handed_in" || (w.stands === "done" && w.exact))) return "done";
  return works.some((w) => w.stands === "at_work" || w.stands === "about_to") ? "waits" : null;
}

// How often its employee was given one of several things before, just as it is, by work that is over.
export const givenBefore = (round: string, works: readonly Work[]): number => works.filter((w) => w.whose === "own" && w.stands === "done" && !w.exact && covers(w, round, null)).length;
