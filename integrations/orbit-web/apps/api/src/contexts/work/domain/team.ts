// A LEAD'S TEAM (Work, pure): what makes a plan givable, and what a lead does next when its attempt can be woken -- review
// what its parts handed in (and integrate once they all ended), answer what they asked, or wait.
import type { AssignmentState } from "@orbit-web/contracts";

export const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const DONE: readonly AssignmentState[] = ["COMPLETED", "CANCELLED", "FAILED_FINAL"];

export interface PlanPart {
  key: string;
  employeeId: string;
  goal: string;
  dependsOn: string[];
  receives?: { from: string }[];
}

// Whether a lead waiting for its team has something to review now: a part's result waits for its decision -- whatever
// its other parts are doing -- or every part ended (it integrates). REVIEW FIRST (0.8.2): a hand-in is reviewed as soon as
// it arrives, never only once unrelated parts still being worked on have ended -- a decision is what its part, and every
// part that waits for it, waits on. A lead that reviewed while others still run ends its attempt and is woken again when
// the next one hands in (TeamService.review, reviewEnded).
export function readyToReview(units: readonly { key: string; state: AssignmentState; dependsOn: string[] }[]): boolean {
  if (units.length === 0) return false;
  return units.some((u) => u.state === "AWAITING_ACCEPTANCE") || units.every((u) => DONE.includes(u.state));
}

// What a lead is woken for, when it is woken at all: its parts' results first (a review carries the questions pending
// with it), then its team's questions; else it waits.
export type LeadNext = "review" | "answer" | "wait";
export function leadNext(units: readonly { key: string; state: AssignmentState; dependsOn: string[] }[], openQuestions: number): LeadNext {
  if (readyToReview(units)) return "review";
  return openQuestions > 0 ? "answer" : "wait";
}

// Whether every part of a lead ended (its own hand-in waits for that).
export const allEnded = (units: readonly { state: AssignmentState }[]): boolean => units.every((u) => DONE.includes(u.state));

// OF WORK SOMEBODY BEGAN BY THEMSELVES (0.9.1) nobody looks at a plan before its parts are given, and nobody asked for what it
// comes to: it is held to more. It is given in so many parts and no more, whoever of its leads gives them; and no two people
// are asked for the same.
export interface GivenAlready {
  // Every part of its mission there is, whoever gave it and whatever became of it.
  parts: number;
  // What this lead asked of others that has not ended.
  going: readonly { key: string; asked: string }[];
}
const said = (text: string): string => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
export function ownPlanProblems(units: readonly { key: string; title: string; goal: string }[], there: GivenAlready, most: number): string[] {
  const problems: string[] = [];
  const left = most - there.parts;
  if (left <= 0) problems.push(`Work somebody began by themselves is given in ${most} parts at most, and this was: do the rest yourself, or say in your hand-in what is left.`);
  else if (units.length > left) problems.push(`Work somebody began by themselves is given in ${most} parts at most, and this was given in ${there.parts}: give ${left} more at most.`);
  const asked = new Map(there.going.map((p) => [said(p.asked), p.key]));
  for (const u of units) {
    const words = said(`${u.title} ${u.goal}`);
    const other = asked.get(words);
    if (other === undefined) asked.set(words, u.key);
    else problems.push(`"${u.key}" asks for the same as "${other}": give it once, or say what is different.`);
  }
  return problems;
}

// The waits of a plan, ordered (Kahn); null when they make a cycle.
export function orderOf(units: readonly { key: string; dependsOn: string[] }[]): string[] | null {
  const waits = new Map(units.map((u) => [u.key, new Set(u.dependsOn)]));
  const out: string[] = [];
  const ready = units.filter((u) => u.dependsOn.length === 0).map((u) => u.key);
  while (ready.length > 0) {
    const k = ready.shift() as string;
    out.push(k);
    for (const [other, deps] of waits) {
      if (deps.delete(k) && deps.size === 0 && !out.includes(other) && !ready.includes(other)) ready.push(other);
    }
  }
  return out.length === units.length ? out : null;
}

// What is wrong with a plan, as the lead is told (empty: it can be given). Who each part may go to was settled before
// (its authority); this holds the plan's own shape: keys, waits, what a part receives.
export function planProblems(units: readonly PlanPart[], leadEmployeeId: string, taken: ReadonlySet<string> = new Set()): string[] {
  const problems: string[] = [];
  if (units.length === 0) problems.push("A plan gives at least one part.");
  if (units.length > 8) problems.push("A plan gives at most 8 parts at a time.");
  const keys = new Set<string>();
  for (const u of units) {
    if (!KEY.test(u.key)) problems.push(`"${u.key}" is not a part's key (lower-case letters, digits and dashes).`);
    if (keys.has(u.key)) problems.push(`The key "${u.key}" is given twice.`);
    if (taken.has(u.key)) problems.push(`A part "${u.key}" was already given: name the new one differently.`);
    keys.add(u.key);
    if (u.employeeId === leadEmployeeId) problems.push(`"${u.key}" is given to yourself: give it to someone else, or do it yourself.`);
    if (u.goal.trim().length === 0) problems.push(`"${u.key}" has no goal.`);
  }
  for (const u of units) for (const d of u.dependsOn) if (!keys.has(d)) problems.push(`"${u.key}" waits for "${d}", which is not in the plan.`);
  for (const u of units) for (const r of u.receives ?? []) if (!u.dependsOn.includes(r.from)) problems.push(`"${u.key}" receives the hand-in of "${r.from}", which it does not wait for: a part receives only what it waits for.`);
  if (problems.length === 0 && orderOf(units) === null) problems.push("The parts wait for each other in a circle: nothing could start.");
  return problems;
}
