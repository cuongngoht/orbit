// PENDING REVIEWS ACROSS THE OFFICE (0.8.2): every hand-in that waits for a decision now -- a part's, which its lead
// reviews, and a mission's result, which the person reviews -- with who decides it, the revision handed in, since when
// it waits, and where its review stands. The standing is the first of an ordered set of facts that holds
// (REVIEW_STATUS_CODES, in that order): the person's own review; a lead that cannot work, whose work ended, is paused or
// blocked; a review run that can never start as configured; a lead running its review now, or running something else
// first; a review run that admission holds back (its own words), or has not considered yet; a lead busy elsewhere; or
// no run asked for yet. Beside each, what a person must decide first (the open Needs me items on the part or its lead).
// And the new work that admission holds back so that these reviews can start (`reserved_for_reviews`, said on each
// run): why new work stays queued. Read, never changed, here: every word is the backend's.
import type { InboxKind, RunState } from "./workforce.js";
import type { RunPurpose } from "./scheduling.js";

export const REVIEW_STATUS_CODES = ["owner_review", "lead_unavailable", "lead_ended", "lead_paused", "lead_blocked", "unschedulable", "reviewing", "lead_working", "waiting_for_resources", "requested", "lead_busy", "not_requested"] as const;
export type ReviewStatusCode = (typeof REVIEW_STATUS_CODES)[number];

export const isReviewStatusCode = (v: unknown): v is ReviewStatusCode => (REVIEW_STATUS_CODES as readonly unknown[]).includes(v);

// Who decides on a hand-in: the lead that gave the part (an employee, through its own assignment), or the person.
export type PendingReviewer = { kind: "employee"; employeeId: string; name: string; assignmentId: string } | { kind: "owner" };

export interface PendingReview {
  // The assignment whose hand-in waits for a decision.
  assignmentId: string;
  missionId: string;
  missionTitle: string;
  title: string;
  producer: { employeeId: string; name: string };
  // The latest hand-in (null: none is on record).
  handoff: { id: string; revision: number; submittedAt: string } | null;
  reviewer: PendingReviewer;
  // Since when the decision waits: the hand-in's time.
  waitingSince: string;
  status: { code: ReviewStatusCode; text: string };
  // The lead's run the review rests on, as admission and the worker see it now: the started one unless a stop was asked
  // of it, else the one asked for (null: none; always null for the person's review). `stopping`: a stop was asked of it.
  run: { id: string; state: RunState; purpose: RunPurpose; waitingCode: string | null; waitingReason: string | null; waitingSince: string | null; stopping: boolean } | null;
  // What a person must decide before the review goes on: the open Needs me items on the part, its lead or the lead's run.
  needsPerson: { itemId: string; kind: InboxKind; title: string }[];
}

// New work admission holds back for the reviews above (its run waits with `reserved_for_reviews`), in its own words.
export interface HeldNewWork {
  runId: string;
  assignmentId: string;
  missionId: string;
  missionTitle: string;
  title: string;
  employeeId: string;
  employeeName: string;
  reason: string;
  since: string;
}

export interface PendingReviews {
  // The oldest hand-ins first, at most PENDING_REVIEWS_LIMIT of them.
  reviews: PendingReview[];
  // How many hand-ins wait for a decision in all.
  total: number;
  // Oldest first, at most HELD_NEW_WORK_LIMIT of them.
  heldNewWork: HeldNewWork[];
  heldTotal: number;
  version: number;
  asOf: string;
}

export const PENDING_REVIEWS_LIMIT = 200;
export const HELD_NEW_WORK_LIMIT = 100;
