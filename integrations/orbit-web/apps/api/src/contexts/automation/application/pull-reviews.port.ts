// A REVIEW A RULE HAS PREPARED (0.9.0): what automation asks of the pull-reviews context. Automation keeps the rule, its grant,
// its limits and what its events started; which version of which pull request an event is about, whether that is still to be
// prepared, and who may read the change is the reviews' to say. Bound by the composition (office.module.ts); automation never
// reads a pull request itself.
import type { Confinement, MissionTarget, ReviewTerms } from "@orbit-web/contracts";

export const PULL_REVIEWS = Symbol("PULL_REVIEWS");

// Why something may not be, said as a clause: for an answer to the owner, an execution's reason and a simulation's
// blockers alike.
export interface ReviewRefusal {
  code: string;
  words: string;
}

// The work on one review: what its mission is called, what it may not have, and what the account's policy is asked about it
// (review.prepare).
export interface ReviewWork {
  reviewId: string;
  title: string;
  confined: Confinement;
  resource: string;
  params: { repository: string; pullRequest: number; headSha: string };
}

export interface PullReviews {
  // Why the reviews a rule is about may not be prepared where its template revision sends them (null: they may): to a
  // department or one of its people, who may read each of the repositories -- the work is about them. Asked of all of them
  // when a rule is written.
  gap(orbitId: string, terms: ReviewTerms, target: MissionTarget): Promise<ReviewRefusal | null>;
  // The work an event asks for; or why nothing is to be made of it any more, whoever would do it not being let read that
  // very repository among it. `held`: to the end of the caller's transaction, so the review it is about is the one its
  // mission is made for.
  asked(orbitId: string, eventId: string, held: boolean): Promise<ReviewWork | ReviewRefusal>;
  // In the transaction that made its mission.
  began(orbitId: string, reviewId: string, missionId: string): Promise<void>;
}
