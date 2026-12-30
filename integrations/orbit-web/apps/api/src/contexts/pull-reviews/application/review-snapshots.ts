// A CHANGE, FETCHED AND LAID OUT for whoever will review it (one durable job for each review that is begun). First the change is
// here, whole and at one version; only then is the review's rule asked to start the work. So nothing is started that has
// nothing to look at, and what is looked at is what the review says it is about, whatever happens at the provider meanwhile.
//
// The change is fetched with the sign-in the company's work uses, and that is recorded. Nothing is held while git works: all
// that the review stands on is asked again in the transaction that hands it on.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { REVIEW_EVENT_TYPE, type RepositoryCatalogEntry } from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { EventKeeper } from "../../automation/application/event-keeper.js";
import { evaluateConditions } from "../../automation/domain/conditions.js";
import { projectPayload } from "../../automation/domain/projection.js";
import { TriggerRuleRepository } from "../../automation/infrastructure/rules.repository.js";
import { EventSourceRepository } from "../../automation/infrastructure/sources.repository.js";
import { OfficeGovernance } from "../../shared/application/commands.js";
import { JobQueue, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { ReviewRequestReader } from "../../today/infrastructure/review-requests.reader.js";
import { factsOf, type Known } from "../domain/asking.js";
import { fateOf } from "../domain/fate.js";
import { handoverOf } from "../domain/handover.js";
import { CONDITIONS, type Review, type Why } from "../domain/review.js";
import { ChangeGit, type ChangeRepository, type NotTaken } from "../infrastructure/change-git.js";
import { ReviewFiles, type KeptFile } from "../infrastructure/review-files.js";
import { ReviewRepository, type StandingReview } from "../infrastructure/reviews.repository.js";
import { LATER, ReviewEndings, reviewActor, SOON } from "./review-endings.js";
import { askCheck, GitRoom, PREPARE_JOB } from "./review-jobs.js";
import { ReviewAccess } from "./review-access.js";

// A large repository is fetched in a few steps, and each may take its time.
const DEADLINE_MS = 30 * 60_000;
const NOT_REGISTERED: Why = { code: "repository_unknown", words: "Its repository is not among the company's any more." };

// What came of the look at everything once more, in the transaction that hands a review on.
type Handed = { is: "asked" | "over" } | { is: "let_go"; review: Review; why: Why; again: number | null };

export const repositoryFor = (orbitId: string, e: RepositoryCatalogEntry): ChangeRepository => ({ orbitId, id: e.id, source: e.source, externalId: e.externalId });

@Injectable()
export class ReviewSnapshots implements OnModuleInit {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(GitRoom) private readonly room: GitRoom,
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
    @Inject(ReviewRequestReader) private readonly requests: ReviewRequestReader,
    @Inject(ReviewAccess) private readonly access: ReviewAccess,
    @Inject(ReviewEndings) private readonly endings: ReviewEndings,
    @Inject(ChangeGit) private readonly git: ChangeGit,
    @Inject(ReviewFiles) private readonly files: ReviewFiles,
    @Inject(TriggerRuleRepository) private readonly rules: TriggerRuleRepository,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(EventKeeper) private readonly events: EventKeeper,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: PREPARE_JOB, deadlineMs: DEADLINE_MS, maxAttempts: 3, handle: (job) => this.room.within(() => this.prepare(job.accountId, String(job.payload.reviewId))), dead: (job, why) => this.died(job, why) });
  }

  private async prepare(orbitId: string, id: string): Promise<void> {
    const s = await this.reviews.one(orbitId, id);
    if (s === null || s.review.state !== "preparing") return;
    const { review } = s;
    const repository = (await this.access.catalog(orbitId)).find((e) => e.id === review.repositoryId && e.archivedAt === null);
    if (repository === undefined) return this.letGo(orbitId, review, NOT_REGISTERED, SOON);
    const at = repositoryFor(orbitId, repository);
    const compared = await this.git.compare(at, review.headSha, review.baseRef);
    if (!compared.ok) return this.notTaken(orbitId, review, compared);
    const { baseSha, mergeBase, count, commits } = compared;
    const written = await this.reviews.draftOf(orbitId, { ...review, mergeBase });
    if (written !== null) return this.again(orbitId, s, written);
    const taken = await this.git.take(at, { mergeBase, headSha: review.headSha }, review.commands);
    if (!taken.ok) return this.notTaken(orbitId, review, taken);
    const laid = handoverOf(taken, { repository: repository.fullName, label: review.label, baseRef: review.baseRef, mergeBase, headSha: review.headSha, commands: review.commands, count, commits });
    const kept = await this.files.write(orbitId, review.id, laid);
    const { files, additions, deletions } = taken.change;
    const known: Known = { baseSha, mergeBase, change: { files: files.length, additions, deletions, commits: count } };
    const handed = await this.db.tx(() => this.hand(orbitId, s, repository, known, kept));
    if (handed.is === "let_go") await this.letGo(orbitId, handed.review, handed.why, handed.again);
  }

  // Everything once more, as it is now: then its rule's event is kept, and the review waits for what becomes of that.
  private async hand(orbitId: string, seen: StandingReview, repository: RepositoryCatalogEntry, known: Known, files: readonly KeptFile[]): Promise<Handed> {
    const { id } = seen.review;
    const actor = reviewActor(orbitId, id);
    // An event belongs to Automation, whose clock is the machine's.
    const received = new Date().toISOString();
    const sources = await this.sources.internal(orbitId, REVIEW_EVENT_TYPE, received);
    await this.governance.holdChain(actor);
    const review = await this.reviews.hold(orbitId, id);
    const s = review === null ? null : await this.reviews.one(orbitId, id);
    if (review === null || s === null || review.state !== "preparing") return { is: "over" };
    const now = this.clock.now().getTime();
    const request = (await this.requests.of(orbitId, [review.itemId], now)).get(review.itemId) ?? null;
    const fate = fateOf(review, { request, rule: s.rule, mission: null, barred: null });
    if (fate.is !== "stands" || request === null) return { is: "let_go", review, why: fate.is === "stands" ? { code: "not_verified", words: "Orbit Today keeps nothing of it any more." } : fate.why, again: SOON };
    const rule = await this.rules.get(orbitId, review.ruleId);
    const source = sources.find((x) => x.id === rule?.document.sourceId);
    if (rule === null || source === undefined) return { is: "let_go", review, why: { code: "source_not_taking", words: "The event source of its rule does not take reviews that wait." }, again: SOON };
    const facts = factsOf({ rule: rule.id, review: id }, repository, review, request, known, now);
    const projection = projectPayload(facts) ?? {};
    if (!evaluateConditions(rule.document.conditions, projection).holds) return { is: "let_go", review, why: { code: CONDITIONS, words: `The conditions of "${rule.name}" do not hold for it.` }, again: null };
    const body = JSON.stringify(facts);
    const eventId = randomUUID();
    await this.governance.recorded(actor, "pull_review.fetch", "pull_review", id, review.version + 1, `${repository.fullName}${review.label}: ${known.mergeBase.slice(0, 12)}..${review.headSha.slice(0, 12)}, ${known.change.files} file(s)`);
    await this.events.keep({ id: eventId, accountId: orbitId, sourceId: source.id, sourceRevision: source.revision, externalEventId: `review:${id}`, eventType: REVIEW_EVENT_TYPE, occurredAt: received, receivedAt: received, payloadDigest: createHash("sha256").update(body).digest("hex"), payloadBytes: Buffer.byteLength(body), bodyKey: null, projection, correlationId: actor.command.correlationId, causalDepth: 0, state: "received", ignoredReason: null });
    await this.reviews.asked(orbitId, id, { ...known, eventId, files }, new Date(now).toISOString());
    await this.outbox.touched(orbitId, ["automation", "today"]);
    return { is: "asked" };
  }

  // This very version has its draft already, from before its branch or its last commit was another for a while.
  private async again(orbitId: string, s: StandingReview, written: Review): Promise<void> {
    await this.db.tx(async () => {
      const [mine, draft] = [await this.reviews.hold(orbitId, s.review.id), await this.reviews.hold(orbitId, written.id)];
      if (mine === null || mine.state !== "preparing" || draft === null) return;
      await this.reviews.dropped(orbitId, mine.id);
      const at = this.clock.now().toISOString();
      await this.reviews.revived(orbitId, draft.id, { itemId: mine.itemId, round: mine.round, ruleId: mine.ruleId, ruleRevision: mine.ruleRevision }, at);
      await askCheck(this.jobs, orbitId, draft.id, mine.id);
      await this.outbox.touched(orbitId, ["today"]);
    });
  }

  private notTaken(orbitId: string, review: Review, n: NotTaken): Promise<void> {
    return this.letGo(orbitId, review, n.why, n.passes ? LATER : null);
  }

  private async letGo(orbitId: string, review: Review, why: Why, again: number | null): Promise<void> {
    await this.endings.end(orbitId, review, "let_go", why, again);
    await this.files.remove(orbitId, review.id);
  }

  // Its last try failed, or the server that tried it stopped.
  private async died(job: JobRecord, why: string): Promise<void> {
    const s = await this.reviews.one(job.accountId, String(job.payload.reviewId));
    if (s === null || s.review.state !== "preparing") return;
    await this.endings.end(job.accountId, s.review, "let_go", { code: "not_fetched", words: `Its change could not be laid out: ${why}`.slice(0, 1000) }, LATER);
  }
}
