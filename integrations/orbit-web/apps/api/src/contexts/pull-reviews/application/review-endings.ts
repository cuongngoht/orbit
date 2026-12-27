// HOW A REVIEW ENDS: its row says as what and why, and the work that goes on for it is stopped with it, as a person's cancel
// stops it, in one transaction. What was written of it stays to be read.
import { Inject, Injectable } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { MissionsService } from "../../work/application/missions.service.js";
import type { Fate } from "../domain/fate.js";
import type { Review, Why } from "../domain/review.js";
import { ReviewRepository } from "../infrastructure/reviews.repository.js";

const MINUTE = 60_000;
// When one that was let go is begun again by itself, if everything lets it: soon, when what was in its way is asked about
// each time anyway; in a while, when nobody knows whether it still is.
export const SOON = 5 * MINUTE;
export const LATER = 60 * MINUTE;

// Orbit Web itself, about one review.
export const reviewActor = (orbitId: string, reviewId: string): Actor => systemActor(orbitId, "pull-reviews", `pull-review:${reviewId}`);

@Injectable()
export class ReviewEndings {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // What was found out about it (domain/fate.ts) is done.
  byFate(orbitId: string, seen: Review, fate: Extract<Fate, { is: "ends" }>): Promise<boolean> {
    return this.end(orbitId, seen, fate.as, fate.why, SOON);
  }

  // `again`: in how long one that is let go may be begun again (null: not again as things are). False: it changed since it
  // was looked at, and is looked at again.
  async end(orbitId: string, seen: Review, as: "outdated" | "stopped" | "let_go", why: Why, again: number | null): Promise<boolean> {
    const actor = reviewActor(orbitId, seen.id);
    return this.db.tx(async () => {
      if (seen.missionId !== null) {
        // As whoever hands its work in, who holds the root of it and comes to the review from there.
        await this.governance.holdChain(actor);
        await this.db.query("SELECT 1 FROM workforce.assignments WHERE account_id = $1 AND mission_id = $2 AND parent_id IS NULL FOR UPDATE", [orbitId, seen.missionId]);
      }
      const r = await this.reviews.hold(orbitId, seen.id);
      if (r === null || r.version !== seen.version) return false;
      const now = this.clock.now().getTime();
      await this.reviews.ended(orbitId, r.id, as, why, as === "let_go" && again !== null ? new Date(now + again).toISOString() : null, new Date(now).toISOString());
      if (r.missionId !== null) await this.missions.stopFor(actor, r.missionId, why.words);
      await this.outbox.touched(orbitId, ["today", "missions"], r.missionId ?? undefined);
      return true;
    });
  }
}
