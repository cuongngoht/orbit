// WHERE A PENDING REVIEW STANDS (Work, pure, 0.8.2): one hand-in waiting for a decision, read from the facts that decide
// whether its review can go on -- who reviews it, its lead's employment and state, the lead's run the review rests on
// (its state, what it is for, what admission said of it, whether a stop was asked of it) and whether the lead's employee
// runs something else now. The first row that holds says it (REVIEW_STATUS_CODES is the same order), in words a person
// can act on; nothing here is a guess about a state the facts do not show, and the run's own reason is admission's
// words, never rephrased.
import type { AssignmentState, Employment, ReviewStatusCode, RunPurpose, RunState } from "@orbit-web/contracts";

export interface ReviewFacts {
  // Who decides: the person (a mission's result) or the lead that gave the part.
  reviewer: "owner" | "lead";
  // The lead (null for the person's review, or when its row is gone).
  lead: { name: string; employment: Employment; expired: boolean; state: AssignmentState; reason: string | null } | null;
  // The lead's run the review rests on (leadRunOf): requested, waiting, unschedulable, starting, running or unknown --
  // and whether a stop was asked of it (a stopping run does nothing more for this review).
  run: { state: RunState; purpose: RunPurpose; waitingReason: string | null; stopping: boolean } | null;
  // The lead's employee runs other work now (another assignment's attempt, or a conversation).
  leadBusyElsewhere: boolean;
}

const WORKING: readonly Employment[] = ["probation", "active"];
const ENDED: readonly AssignmentState[] = ["COMPLETED", "CANCELLED", "FAILED_FINAL", "CANCELLING"];
const LIVE: readonly RunState[] = ["starting", "running", "unknown"];
const REVIEWS: readonly RunPurpose[] = ["review", "integration"];

// What a lead's live run that is not its review is doing first.
const DOING: Record<RunPurpose, string> = {
  work: "working on its own part of the mission",
  review: "reviewing its team's work",
  integration: "integrating its team's work",
  answer: "answering its team's questions",
  revision: "revising its work",
  information: "going on with the information it asked for",
  resume: "resuming its work",
  retry: "retrying its work",
  recovery: "recovering an attempt that was interrupted",
};

// One run of a lead as it is read, with what the review needs of it.
export interface LeadRun {
  id: string;
  state: RunState;
  purpose: RunPurpose;
  waitingCode: string | null;
  waitingReason: string | null;
  waitingSince: string | null;
  stopping: boolean;
}

// The lead's run a review's place rests on, of the (at most) two it holds at once -- one started, and one asked for while
// that one ends (one_started_run, one_pending_run): what it does now, unless a stop was asked of it; else what it waits
// with; else the one being stopped. Null: it holds none.
export function leadRunOf(runs: readonly LeadRun[]): LeadRun | null {
  const started = runs.find((r) => LIVE.includes(r.state));
  const pending = runs.find((r) => !LIVE.includes(r.state));
  if (started !== undefined && !started.stopping) return started;
  return pending ?? started ?? null;
}

const leadOf = (f: ReviewFacts) => f.lead as NonNullable<ReviewFacts["lead"]>;
// A started run of the lead that goes on (none is asked to stop).
const goesOn = (f: ReviewFacts): boolean => f.run !== null && LIVE.includes(f.run.state) && !f.run.stopping;
// A reason quoted into a sentence: its own words, without the full stop the sentence puts after it.
const said = (reason: string | null, before: string): string => {
  const words = (reason ?? "").trim().replace(/[.\s]+$/, "");
  return words === "" ? "" : `${before}${words}`;
};

type Row = [ReviewStatusCode, (f: ReviewFacts) => boolean, (f: ReviewFacts) => string];

const ROWS: readonly Row[] = [
  ["owner_review", (f) => f.reviewer === "owner", () => "Waits for your review: accept it, or ask for a revision (Needs me)."],
  ["lead_unavailable", (f) => f.lead !== null && (!WORKING.includes(f.lead.employment) || f.lead.expired), (f) => `${leadOf(f).name} cannot work now (${leadOf(f).expired ? "its engagement ended" : leadOf(f).employment}): nothing reviews this hand-in until a person brings ${leadOf(f).name} back or moves the work.`],
  ["lead_ended", (f) => f.lead === null || ENDED.includes(f.lead.state), (f) => (f.lead === null ? "Its lead is no longer on record: nothing reviews this hand-in." : `${f.lead.name}'s own work ${f.lead.state === "CANCELLING" ? "is being cancelled" : `ended (${f.lead.state.toLowerCase().replace(/_/g, " ")})`}: nothing reviews this hand-in.`)],
  ["lead_paused", (f) => leadOf(f).state === "PAUSED", (f) => `${leadOf(f).name}'s work is paused${said(leadOf(f).reason, ": ")}. Its review starts once a person resumes it.`],
  ["lead_blocked", (f) => leadOf(f).state === "BLOCKED", (f) => `${leadOf(f).name} is blocked${said(leadOf(f).reason, ": ")}. Its review starts once that is settled.`],
  ["unschedulable", (f) => f.run?.state === "unschedulable", (f) => `${leadOf(f).name}'s review can never start as configured${said(f.run?.waitingReason ?? null, ": ")}. Needs me says what would let it.`],
  ["reviewing", (f) => goesOn(f) && REVIEWS.includes((f.run as NonNullable<ReviewFacts["run"]>).purpose), (f) => `${leadOf(f).name} is reviewing it now.`],
  ["lead_working", goesOn, (f) => `${leadOf(f).name} is ${DOING[(f.run as NonNullable<ReviewFacts["run"]>).purpose]} first: the review follows once that attempt ends.`],
  ["waiting_for_resources", (f) => f.run?.state === "waiting_for_resources", (f) => `Its review waits for resources${said(f.run?.waitingReason ?? null, ": ")}.`],
  ["requested", (f) => f.run?.state === "requested", () => "Its review is asked for: admission considers it at its next pass."],
  ["lead_busy", (f) => f.leadBusyElsewhere, (f) => `${leadOf(f).name} is finishing other work: the review goes first in what that frees.`],
  ["not_requested", () => true, (f) => `No review run is asked for yet: ${leadOf(f).name} is woken for it (a sweep asks again if a wake was lost).`],
];

export function reviewStatusOf(f: ReviewFacts): { code: ReviewStatusCode; text: string } {
  const row = ROWS.find(([, holds]) => holds(f)) as Row;
  return { code: row[0], text: row[2](f) };
}

// The codes in the order they are tried (held equal to the contract's order by the spec).
export const REVIEW_STATUS_ORDER: readonly ReviewStatusCode[] = ROWS.map(([code]) => code);
