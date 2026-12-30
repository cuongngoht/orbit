// WHETHER A DRAFT IS ABOUT WHAT THE PULL REQUEST IS NOW (a durable job). A draft that was handed in is shown once two things
// were asked again since: its provider, whether the review still waits and at which commit; and its repository, whether the
// branch it goes into took part of the change in meanwhile. All that lets it be prepared at all is held to it too. A draft
// that stands is held to its branch again from time to time.
//
// While one of the two does not answer, nothing is said of the draft either way: whoever keeps the reviews asks again.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { TodayItemLook } from "../../today/application/item-look.js";
import type { ReviewRequest } from "../../today/domain/review-request.js";
import { ReviewRequestReader } from "../../today/infrastructure/review-requests.reader.js";
import { endingAs } from "../domain/fate.js";
import { BASE_MOVED, type Review, type Why } from "../domain/review.js";
import { ChangeGit } from "../infrastructure/change-git.js";
import { ReviewRepository, type StandingReview } from "../infrastructure/reviews.repository.js";
import { ReviewAccess } from "./review-access.js";
import { ReviewEndings, reviewActor } from "./review-endings.js";
import { CHECK_JOB, GitRoom } from "./review-jobs.js";
import { repositoryFor } from "./review-snapshots.js";
import { ReviewStanding } from "./review-standing.js";

const DEADLINE_MS = 20 * 60_000;
// What was read this short a while before a draft came is what the pull request was then.
const RECENT_MS = 30_000;

@Injectable()
export class ReviewChecks implements OnModuleInit {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(GitRoom) private readonly room: GitRoom,
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
    @Inject(ReviewRequestReader) private readonly requests: ReviewRequestReader,
    @Inject(ReviewStanding) private readonly standing: ReviewStanding,
    @Inject(ReviewAccess) private readonly access: ReviewAccess,
    @Inject(ReviewEndings) private readonly endings: ReviewEndings,
    @Inject(ChangeGit) private readonly git: ChangeGit,
    @Inject(TodayItemLook) private readonly look: TodayItemLook,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    // One that fails is asked for again by the next look.
    this.jobs.register({ kind: CHECK_JOB, deadlineMs: DEADLINE_MS, maxAttempts: 1, handle: (job) => this.room.within(() => this.check(job.accountId, String(job.payload.reviewId))) });
  }

  private async check(orbitId: string, id: string): Promise<void> {
    const s = await this.reviews.one(orbitId, id);
    if (s === null || !["checking", "ready"].includes(s.review.state)) return;
    if (await this.over(orbitId, s)) return;
    const request = await this.requestNow(orbitId, s.review);
    if (request === null || !(await this.sameChange(orbitId, s.review, request))) return;
    if (s.review.state === "checking") await this.publish(orbitId, id);
  }

  private async over(orbitId: string, s: StandingReview): Promise<boolean> {
    const fate = await this.standing.fate(orbitId, s, true);
    if (fate.is === "ends") await this.endings.byFate(orbitId, s.review, fate);
    return fate.is === "ends";
  }

  // The pull request as its provider says it is since the draft came (null: it did not say).
  private async requestNow(orbitId: string, r: Review): Promise<ReviewRequest | null> {
    const read = async (): Promise<ReviewRequest | null> => (await this.requests.of(orbitId, [r.itemId], this.clock.now().getTime())).get(r.itemId) ?? null;
    const known = await read();
    if (known === null) return null;
    const { command } = reviewActor(orbitId, r.id);
    if (r.state === "checking") await this.look.again(orbitId, { id: r.itemId, checkedAt: known.checkedAt }, { reason: "review", by: command.actor, correlationId: command.correlationId });
    const now = await read();
    const since = r.state === "checking" ? Date.parse(r.updatedAt) - RECENT_MS : 0;
    return now !== null && now.standing === "waits" && Date.parse(now.checkedAt) >= since ? now : null;
  }

  // Whether the change is the one the draft is about: the branch it goes into may have taken part of it in, or be another.
  // False: it is not, or nobody could tell.
  private async sameChange(orbitId: string, r: Review, request: ReviewRequest): Promise<boolean> {
    const repository = (await this.access.catalog(orbitId)).find((e) => e.id === r.repositoryId && e.archivedAt === null);
    const baseRef = request.baseRef ?? r.baseRef;
    if (repository === undefined) return false;
    const at = repositoryFor(orbitId, repository);
    const now = (): string => this.clock.now().toISOString();
    const tips = await this.git.tips(at, [baseRef]);
    if (tips.ok && tips.tips.get(baseRef) === r.baseSha && baseRef === r.baseRef) {
      await this.reviews.compared(orbitId, r.id, { baseRef, baseSha: r.baseSha as string }, now());
      return true;
    }
    const compared = tips.ok ? await this.git.compare(at, r.headSha, baseRef) : tips;
    if (!compared.ok) {
      // What stands goes on standing: it is held to its branch the next time.
      if (r.state === "ready" && r.baseSha !== null) await this.reviews.compared(orbitId, r.id, { baseRef: r.baseRef, baseSha: r.baseSha }, now());
      return false;
    }
    if (compared.mergeBase === r.mergeBase) {
      await this.reviews.compared(orbitId, r.id, { baseRef, baseSha: compared.baseSha }, now());
      return true;
    }
    const why: Why = { code: BASE_MOVED, words: baseRef === r.baseRef ? `${baseRef} took part of the change in since: what the pull request shows is not what this is about any more.` : `The pull request goes into ${baseRef} now: what it shows is not what this is about any more.` };
    await this.endings.end(orbitId, r, endingAs(r, BASE_MOVED), why, null);
    return false;
  }

  // Shown from here on. Whatever changed since it was asked is seen here: all of it is read again, in the transaction that
  // shows it.
  private async publish(orbitId: string, id: string): Promise<void> {
    const over = await this.db.tx(async () => {
      const held = await this.reviews.hold(orbitId, id);
      const s = held === null || held.state !== "checking" ? null : await this.reviews.one(orbitId, id);
      if (s === null) return null;
      const fate = await this.standing.fate(orbitId, s, true);
      if (fate.is === "ends") return s;
      if (fate.is !== "stands") return null;
      await this.reviews.published(orbitId, id, this.clock.now().toISOString());
      await this.outbox.touched(orbitId, ["today", "missions"], s.review.missionId ?? undefined);
      return null;
    });
    if (over !== null) await this.over(orbitId, over);
  }
}
