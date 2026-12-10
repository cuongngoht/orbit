// WORK → PENDING REVIEWS (0.8.2): every hand-in waiting for a decision in the owner's account, across its missions --
// who decides it, the revision handed in, since when it waits, where its review stands and why, what a person must
// decide first -- and the new work admission holds back so that these reviews can start. Read only; the owner's.
//
//   GET  /api/reviews/pending      PendingReviews (contracts/reviews.ts)
import { Controller, Get, Inject } from "@nestjs/common";
import type { PendingReviews } from "@orbit-web/contracts";
import { ownerActor } from "../../shared/application/commands.js";
import { PendingReviewsQueries } from "../application/pending-reviews.queries.js";

@Controller()
export class ReviewsController {
  constructor(@Inject(PendingReviewsQueries) private readonly reviews: PendingReviewsQueries) {}

  @Get("reviews/pending")
  pending(): Promise<PendingReviews> {
    return this.reviews.pending(ownerActor().command.orbitId);
  }
}
