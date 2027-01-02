// WHAT OF AN EMPLOYEE'S GOES FIRST (Orbit Web 0.9.1, ADR 0069). Before it begins anything by itself, an employee looks at
// what it has in hand already: what it can go on with NOW goes first, and what only waits for somebody holds nothing back.
// One order of steps, the same for a CEO, a manager and everybody else; what it found by itself is the last of it.
import type { AutonomyChainView } from "./autonomy-chain.js";
import type { AutonomyStandingView } from "./autonomy.js";
import type { AutonomyDecisionView, AutonomyOccurrenceView } from "./occurrences.js";
import { todayInstant } from "./today.js";
import type { Checked } from "./validate.js";
import type { WorkVerificationView } from "./verification.js";
import { isWorkforceId, type AssignmentState } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };

// First to last:
//   critical      what it found, where a person set its responsibility to come before everything that does not run yet
//   review        what its team handed in and waits for its decision
//   revision      work of its that was sent back to it
//   unblock       what can go on again, or what somebody else waits for: a question to answer, an answer that came
//   under_way     work it is at
//   given         work somebody gave it, which is next in its queue
//   scheduled     what it looks after by the clock
//   found         what it found by itself: something happened, or a condition became true
//   maintenance   what can be done another day as well
export const WORK_STEPS = ["critical", "review", "revision", "unblock", "under_way", "given", "scheduled", "found", "maintenance"] as const;
export type WorkStep = (typeof WORK_STEPS)[number];
export const WORK_STEP_TEXT: Record<WorkStep, string> = {
  critical: "Critical",
  review: "Reviews",
  revision: "Revisions",
  unblock: "What others wait for",
  under_way: "Under way",
  given: "Given",
  scheduled: "By the clock",
  found: "Found",
  maintenance: "Maintenance",
};

// One piece of work an employee has in hand, or was given.
export interface CommitmentView {
  step: WorkStep;
  assignmentId: string;
  missionId: string;
  title: string;
  state: AssignmentState;
  // Its employee began it by itself.
  own: boolean;
  priority: number;
  since: string;
  // Whether what its employee found waits for it now, and why it does -- or why it does not.
  goesFirst: boolean;
  words: string;
}

// One thing it found that is not settled: where it stands, and why.
export interface QueuedFindingView {
  // 1 is the next: first what waits for its turn alone, then what waits for something of its own (null: more goes before it
  // than is looked through).
  place: number | null;
  occurrence: AutonomyOccurrenceView;
  // What it is, and as what it stands now: every working day it waited moves it on by a step.
  step: WorkStep;
  standsAs: WorkStep;
  workingDaysWaited: number;
  // What orders it among those that stand as the same, and what makes it up.
  points: number;
  why: string[];
  // What it waits for (null: it begins when its turn comes).
  waits: { code: string; words: string; until: string | null } | null;
}

export interface AutonomyQueueView {
  employeeId: string;
  // Whether what it has in hand goes before what it finds (what its team handed in does either way: `goesFirst` says of each).
  reviewFirst: boolean;
  standing: AutonomyStandingView;
  commitments: CommitmentView[];
  findings: QueuedFindingView[];
  // How many more there are than are shown.
  more: { commitments: number; findings: number };
  asOf: string;
}

// One thing it found, and everything that was decided about it: newest last.
export interface AutonomyOccurrenceDetail {
  occurrence: AutonomyOccurrenceView;
  // Where it stands among what its employee has to do (null: it is settled, or a person had it run).
  queued: QueuedFindingView | null;
  // What came of it, and how far that is.
  chain: AutonomyChainView;
  // Whether what its work came to is what was asked for (null: it began none that is checked).
  verification: WorkVerificationView | null;
  decisions: AutonomyDecisionView[];
}

// ---- what a person does with one thing an employee found -------------------------------------------------------------

export const PUT_OFF_DAYS_MAX = 365;

// Its place among the others: 0-9 as a mission's, null for its responsibility's own again.
export interface PrioritizeOccurrenceRequest {
  priority: number | null;
}
// Not now: until a time, or null until they say otherwise.
export interface PutOffOccurrenceRequest {
  until: string | null;
}
// Somebody else does it: a mission the person gives them about the same thing.
export interface ReassignOccurrenceRequest {
  employeeId: string;
}
// The place of work somebody gave, in its employee's queue and among all that waits to run.
export interface PrioritizeAssignmentRequest {
  priority: number;
}

const isPriority = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 9;

export function checkPrioritizeOccurrence(body: unknown): Checked<PrioritizeOccurrenceRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["priority"]);
  if (body.priority !== null && !isPriority(body.priority)) errors.push("priority must be a whole number from 0 to 9, or null for its responsibility's own");
  return checked(errors, () => ({ priority: body.priority as number | null }));
}

// `now`: it is put off until later than that, and within PUT_OFF_DAYS_MAX.
export function checkPutOffOccurrence(body: unknown, now: number): Checked<PutOffOccurrenceRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["until"]);
  const until = todayInstant(body.until);
  if (body.until !== null && until === null) errors.push("until must be an ISO time, or null until you say otherwise");
  else if (until !== null && (Date.parse(until) <= now || Date.parse(until) > now + PUT_OFF_DAYS_MAX * 86_400_000)) errors.push(`until must be a time to come, at most ${PUT_OFF_DAYS_MAX} days from now`);
  return checked(errors, () => ({ until }));
}

export function checkReassignOccurrence(body: unknown): Checked<ReassignOccurrenceRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["employeeId"]);
  if (!isWorkforceId(body.employeeId)) errors.push("employeeId must be an employee's id");
  return checked(errors, () => ({ employeeId: body.employeeId as string }));
}

export function checkPrioritizeAssignment(body: unknown): Checked<PrioritizeAssignmentRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["priority"]);
  if (!isPriority(body.priority)) errors.push("priority must be a whole number from 0 to 9");
  return checked(errors, () => ({ priority: body.priority as number }));
}
