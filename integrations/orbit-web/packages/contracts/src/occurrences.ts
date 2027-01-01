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

// ---- what its employee's AI said of it ------------------------------------------------------------------------------

// What kind of work it is, in one word of a closed list.
export const WORK_CATEGORIES = ["BUG", "INCIDENT", "FEATURE", "TASK", "REVIEW", "QUESTION", "REQUEST", "INFORMATION", "OTHER"] as const;
export type WorkCategory = (typeof WORK_CATEGORIES)[number];

// WHAT AN AI SAYS IT IS: asked only where its responsibility says so, and only once the rules let it pass. It is advice: a
// word of it can keep work from beginning, or have its owner asked first -- and none can let it begin, give a permission,
// or name anybody or anything Orbit Web does not know.
export interface WorkReading {
  category: WorkCategory;
  // Whether there is something in it for this responsibility to do.
  actionable: boolean;
  summary: string;
  // What whoever wrote it wants to come of it, and what of the business it touches.
  requestedOutcome: string | null;
  context: string | null;
  expectedDeliverables: string[];
  acceptanceCriteria: string[];
  missingInformation: string[];
  // Whether somebody has to be asked before anybody could do it.
  requiresClarification: boolean;
  // 0 to 1, by its own word.
  confidence: number;
}

// asked    its AI is being asked, or waits to be
// read     it answered, and the answer could be used
// failed   it could not be asked, or its answer could not be used: nothing is made up in its place
// let_go   it answered, and what it was written from may not be kept any more
export const READING_STATES = ["asked", "read", "failed", "let_go"] as const;
export type ReadingState = (typeof READING_STATES)[number];

export interface AutonomyReadingView {
  state: ReadingState;
  said: WorkReading | null;
  // Of what was found beside it, what it may depend on, and what its word rests on; and of the employees, who may have to be
  // involved. (Each is a record of Orbit Web's: a name the AI was not given is not taken.)
  dependsOn: { occurrenceId: string; title: string }[];
  restsOn: { occurrenceId: string; title: string }[];
  involves: { employeeId: string; name: string }[];
  // What of its answer was not taken, and why.
  notes: string[];
  // Whether it was given the text of it, beyond what is known of it -- and by whose eyes: its employee's own tools.
  withText: boolean;
  model: string | null;
  askedAt: string;
  endedAt: string | null;
  // Why there is no answer.
  failure: string | null;
}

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
  // Whether something newer about the same thing was found since, by the same responsibility -- another commit, another life
  // of an issue: what was made of this is still to be read, and says nothing of that.
  outdated: boolean;
  // What its employee's AI said it is (null: nobody asked it).
  reading: AutonomyReadingView | null;
  // Its place among the others where a person gave it one, 0-9 (null: its responsibility's own).
  priority: number | null;
  // A person put it off: until then, or until they say otherwise (`until` null). Null: nobody did.
  putOff: { until: string | null } | null;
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
  // Orbit Web by its rules, a person, or the employee.
  by: "system" | "person" | "employee";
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
