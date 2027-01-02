// WHAT OF AN EMPLOYEE'S GOES FIRST (pure; 0.9.1, ADR 0069). Two questions, asked before anything of its own begins and before
// its AI is asked about it:
//
//   1  what does it have in hand that it can go on with NOW? That goes first, if it is of an earlier step (contracts,
//      WORK_STEPS). What only waits -- for a person, for its team, for other work to end -- holds nothing back: a decision
//      nobody makes for a week stops no other work.
//   2  which of what it found is the next? By the step each stands as, then by points, then the one found first.
//
// NOTHING WAITS FOR EVER: every working day something waited moves it on by one step, until only what somebody waits for
// (reviews, what was sent back, what can go on again) still goes before it. What its own employee began by itself before is
// no reason to wait here: how much of that there is at once is a limit of its own (limits.ts).
//
// POINTS are what people and sources said, added up; each has its words, so what came first can always say why:
//
//   10 for each of its priority (a person's word on it, or else its responsibility's: 0-9)
//   15 due today or late · 10 due within three days · 5 due within a week
//   10 its source calls it most urgent (Azure's priority or severity 1) · 5 urgent (2)
//   10 somebody waits for it: a question asked, work that is blocked, a review asked for, a result handed in
//   10 its owner approved it
//    1 for each day it has been so already, at most 5
//
// (Never in it, because nobody measured it: what it is worth in money, whom it suits, how many others wait for it in turn.
// What its employee's AI said of it is advice on what it is, never on when it is done.)
import { isHolding, WORK_STEPS, type AssignmentState, type ResponsibilityDocument, type RunPurpose, type WorkStep } from "@orbit-web/contracts";
import type { Occurrence } from "./occurrence.js";
import { reasonOf, type Reason } from "./reasons.js";
import type { Responsibility } from "./responsibility.js";
import { TIME } from "./time-findings.js";
import { workingDaysSince, type WorkingTime } from "./working-time.js";

const DAY = 86_400_000;
const ms = (v: string): number => Date.parse(v);
const rank = (s: WorkStep): number => WORK_STEPS.indexOf(s);
const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// ---- what it has in hand -------------------------------------------------------------------------------------------------

// One assignment of an employee that is not over, as it stands.
export interface InHand {
  assignmentId: string;
  missionId: string;
  title: string;
  // Somebody's part of a bigger piece of work (false: a whole mission).
  isPart: boolean;
  state: AssignmentState;
  waitingOn: string | null;
  // Its employee began it by itself, or checks what came of something a colleague began so (`checks`).
  own: boolean;
  checks: boolean;
  // It gave its employee free: it is handed in, and waits for its decision.
  letGo: boolean;
  // How often it was sent back.
  sentBack: number;
  priority: number;
  // It may not begin yet: other parts of its mission are not done.
  notYet: boolean;
  // Since when it stands as it does.
  since: string;
  parts: { open: number; toDecide: number; since: string | null };
  questions: { open: number; since: string | null };
  // Its attempt that was asked for, or runs (null: none).
  run: { purpose: RunPurpose; state: "waits" | "cannot_start" | "live" | "unknown" } | null;
  // What its employee's desk did not take in waits for its owner: nothing that would go on from that desk may start.
  deskWaits: boolean;
}

export interface Commitment {
  step: WorkStep;
  of: InHand;
  since: string;
  // Whether it is a reason for what was found to wait.
  goesFirst: boolean;
  words: string;
}

type Stands = Omit<Commitment, "of">;
const stands = (step: WorkStep, since: string, goesFirst: boolean, words: string): Stands => ({ step, since, goesFirst, words });

const WAITS_ON: Record<string, string> = {
  information: "It asked something, and waits for the answer.",
  lead: "It asked its lead something, and waits for the answer.",
};

// What its attempt is for, as a step (an attempt that goes on with what was sent back is that again).
const ofAttempt = (w: InHand): WorkStep => {
  if (w.checks) return "review";
  if (w.sentBack > 0 || w.run?.purpose === "revision") return "revision";
  return w.run?.purpose === "answer" || w.run?.purpose === "information" || w.run?.purpose === "recovery" ? "unblock" : "under_way";
};

// Work its employee can go on with, unless its attempt cannot start before somebody does something.
function goesOn(w: InHand, step: WorkStep, since: string, words: string): Stands {
  if (w.run?.state === "cannot_start") return stands(step, since, false, "Its attempt cannot start as things are set up: you have to change something first.");
  if (w.deskWaits && !w.own && w.run?.state !== "live") return stands(step, since, false, "It goes on once you decided on what its employee's desk did not take in.");
  // (A first attempt of what it began by itself is no reason for anything else of its own to wait.)
  if (w.own && step === "under_way") return stands(step, since, false, "It began this by itself: how much of that it has at once is a limit of its own.");
  return stands(step, since, true, words);
}

// What it is at with an attempt of its own.
const AT_IT = (w: InHand): string => (w.checks ? "It checks what a colleague handed in." : w.sentBack > 0 ? "It was sent back, and is done again." : "It is at work on it.");
const DONE = "Its team is done: it puts the results together.";
// (A lead that looks at what its team handed in, and one that has nothing of it left to decide on.)
const reviews = (w: InHand): Stands => (w.parts.open === 0 ? goesOn(w, "under_way", w.since, DONE) : goesOn(w, "review", w.parts.since ?? w.since, "It decides on what its team handed in."));

function ofTeam(w: InHand): Stands {
  const { parts, questions } = w;
  if (parts.toDecide > 0) return goesOn(w, "review", parts.since ?? w.since, `${counted(parts.toDecide, "result of its team waits", "results of its team wait")} for its decision.`);
  if (questions.open > 0) return goesOn(w, "unblock", questions.since ?? w.since, `${counted(questions.open, "question of its team waits", "questions of its team wait")} for its answer.`);
  if (parts.open === 0) return goesOn(w, "under_way", w.since, DONE);
  return stands("under_way", w.since, false, "It waits for its team.");
}

function ofQueued(w: InHand, holder: InHand | undefined): Stands {
  const step = w.sentBack > 0 ? "revision" : w.own ? "under_way" : "given";
  if (w.notYet) return stands(step, w.since, false, "It waits for other parts of its mission.");
  if (!w.own && holder !== undefined) return stands(step, w.since, false, `It begins when "${holder.title.slice(0, 120)}" is over.`);
  return goesOn(w, step, w.since, w.sentBack > 0 ? "It was sent back, and is done again." : "It was given this, and it is the next in its queue.");
}

const BY_STATE: Partial<Record<AssignmentState, (w: InHand, holder: InHand | undefined) => Stands>> = {
  QUEUED: ofQueued,
  ASSIGNED: (w) => goesOn(w, ofAttempt(w), w.since, AT_IT(w)),
  RUNNING: (w) => goesOn(w, ofAttempt(w), w.since, AT_IT(w)),
  REVIEWING: reviews,
  ANSWERING: (w) => goesOn(w, "unblock", w.questions.since ?? w.since, "It answers a question of its team."),
  WAITING_FOR_SUBORDINATES: ofTeam,
  RECOVERING: (w) => (w.run?.purpose === "recovery" && w.run.state !== "unknown" ? goesOn(w, "unblock", w.since, "It goes on from where an attempt was cut off.") : stands("unblock", w.since, false, "How its last attempt ended is still being found out.")),
  AWAITING_ACCEPTANCE: (w) => stands("under_way", w.since, false, w.isPart ? "It is handed in, and waits for the decision of who gave it." : "It is handed in, and waits for your decision."),
  BLOCKED: (w) => stands("unblock", w.since, false, WAITS_ON[w.waitingOn ?? ""] ?? "It cannot go on by itself: you have to look at it."),
  PAUSED: (w) => stands("under_way", w.since, false, "It is paused until somebody resumes it."),
  CANCELLING: (w) => stands("under_way", w.since, false, "It is being stopped."),
};

// Everything an employee has in hand, in the order it goes first -- and with it, whether it is a reason for what was found to
// wait, and why. (One given piece of work holds an employee at a time: what else was given waits for that one, not for its
// employee. What is over is nobody's any more.)
export function commitmentsOf(hand: readonly InHand[]): Commitment[] {
  const holder = hand.find((w) => isHolding(w.state) && !w.letGo && !w.own);
  return hand
    .flatMap((w) => {
      const s = BY_STATE[w.state]?.(w, holder);
      return s === undefined ? [] : [{ ...s, of: w }];
    })
    .sort((a, b) => Number(b.goesFirst) - Number(a.goesFirst) || rank(a.step) - rank(b.step) || b.of.priority - a.of.priority || ms(a.since) - ms(b.since) || (a.of.assignmentId < b.of.assignmentId ? -1 : 1));
}

// What of it may go before what its employee finds, as a person set that: everything -- or, where what it finds need not wait
// for what it was given, only what its team handed in. Others stand still until that is decided, so nobody switches that off.
const mayGoFirst = (c: Pick<Commitment, "step">, reviewFirst: boolean): boolean => reviewFirst || c.step === "review";
export const goesFirst = (c: Pick<Commitment, "step" | "goesFirst">, reviewFirst: boolean): boolean => c.goesFirst && mayGoFirst(c, reviewFirst);
export const inFront = (hand: readonly Commitment[], reviewFirst: boolean): Commitment[] => hand.filter((c) => mayGoFirst(c, reviewFirst));

// What of it goes before something found that stands as this.
export const goesBefore = (hand: readonly Commitment[], standsAs: WorkStep): Commitment[] => hand.filter((c) => c.goesFirst && rank(c.step) < rank(standsAs));

const NAMES: Partial<Record<WorkStep, readonly [string, string]>> = {
  review: ["review of what its team handed in", "reviews of what its team handed in"],
  revision: ["piece of work that was sent back", "pieces of work that were sent back"],
  unblock: ["thing somebody waits for", "things somebody waits for"],
  under_way: ["piece of work it is at", "pieces of work it is at"],
  given: ["piece of work it was given", "pieces of work it was given"],
};

const CHECKS: readonly [string, string] = ["check of a colleague's result", "checks of colleagues' results"];
const namesOf = (c: Commitment): readonly [string, string] | undefined => (c.of.checks && c.step === "review" ? CHECKS : NAMES[c.step]);

// Why something found waits for that: how much of what, never what it is called.
export function otherWorkFirst(before: readonly Commitment[]): Reason {
  const names = WORK_STEPS.flatMap((s) => [...(NAMES[s] === undefined ? [] : [NAMES[s]]), ...(s === "review" ? [CHECKS] : [])]);
  const parts = names.flatMap((of) => {
    const n = before.filter((c) => namesOf(c) === of).length;
    return n === 0 ? [] : [counted(n, ...of)];
  });
  const list = parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1] as string}`;
  return reasonOf("other_work_first", `${list} ${before.length === 1 ? "goes" : "go"} first.`);
}

// ---- what it found -------------------------------------------------------------------------------------------------------

// As what it is found: what its responsibility was set to, or how it came.
export const stepOf = (d: Pick<ResponsibilityDocument, "critical" | "kind">, o: Pick<Occurrence, "what">): WorkStep => {
  if (d.critical) return "critical";
  return d.kind === "maintenance" ? "maintenance" : o.what === TIME ? "scheduled" : "found";
};

// The farthest anything is moved on by waiting: then only what somebody waits for goes before it.
const FARTHEST = rank("under_way");
export const MOST_DAYS = rank("maintenance") - FARTHEST;
export const standsAs = (step: WorkStep, workingDays: number): WorkStep => (step === "critical" ? step : (WORK_STEPS[Math.max(rank(step) - workingDays, FARTHEST)] as WorkStep));
// It waited so long that it is asked for like work somebody gave, no longer like what nobody waits for.
export const isOverdue = (s: WorkStep): boolean => s !== "critical" && rank(s) <= rank("given");

// Since when it waits: since it was found -- or since what a person put it off until, when that is over.
export const waitsSince = (o: Pick<Occurrence, "foundAt" | "putOff">, now: number): number => {
  const until = o.putOff?.until ?? null;
  return until !== null && ms(until) <= now ? Math.max(ms(o.foundAt), ms(until)) : ms(o.foundAt);
};
export const isPutOff = (o: Pick<Occurrence, "putOff">, now: number): boolean => o.putOff !== null && (o.putOff.until === null || ms(o.putOff.until) > now);

const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// What of its responsibility says where it comes. (What nobody can read says nothing of that: it comes by how long it waited, and
// whoever looks at it says what is wrong.)
type Says = Pick<ResponsibilityDocument, "critical" | "kind" | "priority" | "trigger">;
const UNREAD: Says = { critical: false, kind: "custom", priority: 0, trigger: { kind: "manual" } };

// Somebody waits for it, by what it is.
const WAITED_FOR = new Set(["orbit.question_asked", "orbit.work_blocked", "orbit.result_submitted", "github.review_requested", "github.changes_requested", "azure.review_requested"]);
const isWaitedFor = (d: Says, o: Occurrence): boolean => WAITED_FOR.has(o.what) || (o.what === "condition" && d.trigger.kind === "condition" && d.trigger.condition.kind === "review_waiting");

// How urgent its source calls it: 1 is the most there. (Orbit Web's own work has another scale, and its priority is its
// mission's: that is no source's word on what was found.)
function urgency(o: Occurrence): { points: number; words: string } | null {
  if (o.subject.startsWith("orbit:")) return null;
  const { severity } = o.facts;
  const most = Math.min(number(o.facts.priority) ?? 9, typeof severity === "string" && /^[1-9]\b/.test(severity) ? Number(severity[0]) : 9);
  return most === 1 ? { points: 10, words: "its source calls it most urgent" } : most === 2 ? { points: 5, words: "its source calls it urgent" } : null;
}

// When it is due, as it stands today: what was read of it was true when it was last looked at.
function due(o: Occurrence, now: number): { points: number; words: string } | null {
  const said = number(o.facts.dueInDays);
  if (said === null) return null;
  const left = said - Math.max(0, Math.floor((now - ms(o.updatedAt)) / DAY));
  const words = left < 0 ? `${counted(-left, "day", "days")} late` : left === 0 ? "due today" : `due in ${counted(left, "day", "days")}`;
  return left <= 0 ? { points: 15, words } : left <= 3 ? { points: 10, words } : left <= 7 ? { points: 5, words } : null;
}

function standing(o: Occurrence, now: number): { points: number; words: string } | null {
  const hours = number(o.facts.hours);
  const days = hours === null ? 0 : Math.floor((hours * 3_600_000 + Math.max(0, now - ms(o.updatedAt))) / DAY);
  return days < 1 ? null : { points: Math.min(days, 5), words: `so for ${counted(days, "day", "days")}` };
}

export interface Placed {
  o: Occurrence;
  step: WorkStep;
  standsAs: WorkStep;
  workingDaysWaited: number;
  points: number;
  why: string[];
}

// One thing found, and where it stands (null: it is of no responsibility any more).
export function placed(o: Occurrence, r: Pick<Responsibility, "document" | "problems"> | undefined, works: WorkingTime, now: number): Placed | null {
  if (r === undefined) return null;
  const d: Says = r.problems.length > 0 ? UNREAD : r.document;
  const step = stepOf(d, o);
  const workingDaysWaited = workingDaysSince(works, waitsSince(o, now), now, MOST_DAYS);
  const priority = o.priority ?? d.priority;
  const factors = [
    { points: priority * 10, words: o.priority === null ? `priority ${priority}` : `priority ${priority}, as you said` },
    due(o, now),
    urgency(o),
    isWaitedFor(d, o) ? { points: 10, words: "somebody waits for it" } : null,
    o.approvalId !== null && o.state !== "WAITING_APPROVAL" ? { points: 10, words: "you approved it" } : null,
    standing(o, now),
  ].filter((f) => f !== null);
  return { o, step, standsAs: standsAs(step, workingDaysWaited), workingDaysWaited, points: factors.reduce((n, f) => n + f.points, 0), why: factors.map((f) => `${f.words} (${f.points})`) };
}

// The first first. The same things are always in the same order.
export const inOrder = (them: readonly Placed[]): Placed[] =>
  [...them].sort((a, b) => rank(a.standsAs) - rank(b.standsAs) || b.points - a.points || ms(a.o.foundAt) - ms(b.o.foundAt) || (a.o.id < b.o.id ? -1 : 1));

// Why this one began, and not another: nothing its employee has in hand goes before it, and of what it found this came first
// -- before `after` others; and `passed` more would have, but wait for something themselves.
export function cameFirst(p: Placed, after: number, passed: number): string {
  const waited = p.standsAs === p.step ? "" : ` It had waited for ${counted(p.workingDaysWaited, "working day", "working days")}.`;
  const first = after === 0 ? "Nothing else its employee has to do goes before it." : `It goes before ${counted(after, "other thing", "other things")} its employee found: ${p.why.join(", ")}.`;
  return `${first}${waited}${passed === 0 ? "" : ` ${counted(passed, "thing that would come first waits", "things that would come first wait")} for something else.`}`;
}
