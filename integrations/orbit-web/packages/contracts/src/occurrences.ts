// WHAT A RESPONSIBILITY FOUND, AND WHAT BECAME OF IT (Orbit Web 0.9.1, ADR 0069). An OCCURRENCE is one time a
// responsibility had something to look at: one subject (an issue, a pull request's commit, a mission, a day) in one round
// of it. Whoever looks, and however often, it is the same occurrence: the database keeps one.
//
// It ends when nothing is to be done about it, or when there is a mission for it. From then on the mission says how the
// work goes: an occurrence has no second word for it.
import type { ResponsibilityEvent, WorkType } from "./responsibilities.js";

// DISCOVERED        found, and nothing thought about it yet
// EVALUATING        being looked at now, by the rules (and by an AI, where its responsibility asks for one)
// NO_ACTION         nothing is to be done about it, and why
// DEFERRED          not now: until a time, and why
// WAITING_APPROVAL  a person has to say yes before it begins
// READY             it may begin, in its turn
// DISPATCHING       its work is being made now
// LINKED            there is a mission for it: one it began, or one that was there
// BLOCKED           it cannot go on until something outside it changes, and what
// SUPERSEDED        something newer stands in its place
// CANCELLED         a person, or its employee's end, took it back
export const AUTONOMY_OCCURRENCE_STATES = ["DISCOVERED", "EVALUATING", "NO_ACTION", "DEFERRED", "WAITING_APPROVAL", "READY", "DISPATCHING", "LINKED", "BLOCKED", "SUPERSEDED", "CANCELLED"] as const;
export type AutonomyOccurrenceState = (typeof AUTONOMY_OCCURRENCE_STATES)[number];
// Those nothing follows.
export const SETTLED_AUTONOMY_OCCURRENCES: readonly AutonomyOccurrenceState[] = ["NO_ACTION", "LINKED", "SUPERSEDED", "CANCELLED"];
export const isSettledOccurrence = (s: AutonomyOccurrenceState): boolean => SETTLED_AUTONOMY_OCCURRENCES.includes(s);

// What was decided about a finding, in one word of a closed list (each is counted, and shown in words).
export const WORK_DECISIONS = ["CREATE_NEW_WORK", "LINK_EXISTING_WORK", "JOIN_EXISTING_WORK", "REQUEST_REVIEW", "DEFER", "IGNORE_DUPLICATE", "ESCALATE_CONFLICT", "NO_ACTION"] as const;
export type WorkDecision = (typeof WORK_DECISIONS)[number];

// What kind of failure stopped something, and so what can lift it:
//   TRANSIENT          it passes by itself: tried again, later and later
//   PERMANENT          it will fail again as it is: a person changes something
//   AUTHORIZATION      something may not be used any more: a person lets it again
//   RESOURCE           nothing is free, or a limit is reached: it waits
//   STALE_INPUT        what it was about has moved on: looked at again
//   HUMAN_DECISION     a person has to say something
//   EXTERNAL_UNKNOWN   something was sent outside, and whether it arrived is not known: read back first, never sent again
//   VERIFICATION       its result did not meet what was asked
export const FAILURE_CLASSES = ["TRANSIENT", "PERMANENT", "AUTHORIZATION", "RESOURCE", "STALE_INPUT", "HUMAN_DECISION", "EXTERNAL_UNKNOWN", "VERIFICATION"] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export interface AutonomyReason {
  // Of OCCURRENCE_REASONS (the API's own list; the page shows the words).
  code: string;
  words: string;
}

export interface AutonomyOccurrenceView {
  id: string;
  responsibilityId: string;
  responsibilityName: string;
  employeeId: string;
  employeeName: string;
  // The revision it is looked at by.
  revision: number;
  state: AutonomyOccurrenceState;
  decision: WorkDecision | null;
  reason: AutonomyReason | null;
  failure: FailureClass | null;
  // What it is about: its one name, its round, and how people know it.
  subject: string;
  round: string;
  what: ResponsibilityEvent | "time" | "condition" | "manual";
  workType: WorkType | null;
  title: string;
  url: string | null;
  // When it is taken up again (DEFERRED, or BLOCKED and tried again).
  notBefore: string | null;
  approvalId: string | null;
  missionId: string | null;
  // Whether that mission was begun for it (false: it was there).
  began: boolean;
  foundAt: string;
  settledAt: string | null;
  updatedAt: string;
  version: number;
}

// One thing that was decided about it, never changed afterwards.
export interface AutonomyDecisionView {
  seq: number;
  at: string;
  from: AutonomyOccurrenceState | null;
  to: AutonomyOccurrenceState;
  decision: WorkDecision | null;
  reason: AutonomyReason | null;
  by: { kind: "system" | "person" | "employee"; name: string | null };
  revision: number;
}

// What a list of them can be narrowed to, besides one state: what is still to be settled (`open`).
export const AUTONOMY_ACTIVITY_FILTERS = [...AUTONOMY_OCCURRENCE_STATES, "open"] as const;
export type AutonomyActivityFilter = (typeof AUTONOMY_ACTIVITY_FILTERS)[number];

export interface AutonomyOccurrencePage {
  items: AutonomyOccurrenceView[];
  nextCursor: string | null;
  asOf: string;
}
