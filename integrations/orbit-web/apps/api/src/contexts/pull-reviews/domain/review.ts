// A REVIEW PREPARED FOR A PERSON (pure): one try at the draft of one version of a pull request. A version is its last commit
// and where that left the branch it goes into: what the change shows is the difference of those two, and nothing else.
import type { PullReviewState } from "@orbit-web/contracts";

export interface ReviewVersion {
  // The company's repository, and the pull request's number there.
  repositoryId: string;
  number: number;
  headSha: string;
}

export interface Review extends ReviewVersion {
  id: string;
  label: string;
  // The thing on Today that says it is asked of the person, and which time it was asked.
  itemId: string;
  round: number;
  fork: boolean;
  // The branch it goes into, where that was when the two were last compared and when, and where the change left it.
  baseRef: string;
  baseSha: string | null;
  baseCheckedAt: string | null;
  mergeBase: string | null;
  // The rule that has it prepared, as it then was, and the event it was asked with.
  ruleId: string;
  ruleRevision: number;
  eventId: string | null;
  // Whether its work may run commands.
  commands: boolean;
  state: PullReviewState;
  code: string | null;
  reason: string | null;
  // Let go: when it may be tried again by itself.
  againAt: string | null;
  missionId: string | null;
  handoffId: string | null;
  draftedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

// Why a review stands as it does: a code, and what a person is told.
export interface Why {
  code: string;
  words: string;
}

// Its work ended, and no draft came of it.
export const WORK_ENDED = "work_ended";
// What the change shows is not what the draft is about any more, though its last commit is the same.
export const BASE_MOVED = "base_moved";
export const HEAD_MOVED = "head_moved";
// What the rule asks of a review beside its terms does not hold.
export const CONDITIONS = "conditions_not_met";
