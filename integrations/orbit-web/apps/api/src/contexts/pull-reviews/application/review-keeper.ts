// WHO KEEPS THE REVIEWS: every minute, and whenever a reading of Orbit Today finds something new, it looks at every review as
// things are now. Nothing here waits for an event that may never come -- a review has waited long enough because the clock
// says so -- and nothing depends on what this server remembers: whatever a look does, another server's look does not do
// again.
//
//   1. What no longer holds ends: its pull request moved on or was closed, its rule or its grant does not let it go on, its
//      work came to nothing, its rule's start was refused.
//   2. The first rule that is about a review which has waited long enough, and may start work now, has it begun: the change is
//      fetched, and then the rule is asked (review-snapshots.ts). Its provider is asked first how it is now.
//   3. A draft that is not shown yet, or that stands, is held to the pull request (review-checks.ts).
//   4. The files of reviews that ended a while ago are removed.
//
// No network is waited for here, and what fails for one review is no reason to leave the others.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { RepositoryCatalogEntry } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db, pgCode, UNIQUE_VIOLATION } from "../../../infra/db/db.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { TodayItemLook } from "../../today/application/item-look.js";
import { inParallel } from "../../today/application/provider-refusals.js";
import { TodaySyncRunner } from "../../today/application/sync-runner.js";
import type { ReviewRequest } from "../../today/domain/review-request.js";
import { ReviewRequestReader } from "../../today/infrastructure/review-requests.reader.js";
import { repositoryOf } from "../domain/asking.js";
import { fateOf } from "../domain/fate.js";
import type { Review, Why } from "../domain/review.js";
import { outlookOf } from "../domain/take.js";
import { ReviewFiles } from "../infrastructure/review-files.js";
import { pullKey, ReviewRepository, type Execution, type StandingReview } from "../infrastructure/reviews.repository.js";
import { ReviewAccess } from "./review-access.js";
import { LATER, ReviewEndings, reviewActor } from "./review-endings.js";
import { askCheck, askSnapshot } from "./review-jobs.js";
import { ReviewStarts, type ReviewRule, type Starting } from "./review-starts.js";

const TICK_MS = 60_000;
const HOUR = 60 * TICK_MS;
const DAY = 24 * HOUR;
// Accounts looked at at once.
const AT_ONCE = 4;
// Work is begun on what the provider said this short a while ago.
const FRESH = 5 * TICK_MS;
// How often a draft that stands is held to the branch it is about, and how often at most while nobody can tell: a server that
// does not answer keeps each look waiting, and gets no second one for the same draft meanwhile.
const BASE_EVERY = 30 * TICK_MS;
const BASE_AGAIN = 5 * TICK_MS;
// How long a draft waits to be held to its pull request before it is given as what it is.
const UNKNOWN_FOR = DAY;
// How long the files of a review that ended are kept.
const FILES_KEPT = 14 * DAY;

const iso = (at: number): string => new Date(at).toISOString();
const minuteOf = (at: number): string => iso(at).slice(0, 16);
const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err));

@Injectable()
export class PullReviewKeeper implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("PullReviews");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  // The last look at each account that is under way, or waits for the one before it.
  private readonly looking = new Map<string, Promise<void>>();
  private cleanedAt = 0;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
    @Inject(ReviewRequestReader) private readonly requests: ReviewRequestReader,
    @Inject(ReviewAccess) private readonly access: ReviewAccess,
    @Inject(ReviewStarts) private readonly starts: ReviewStarts,
    @Inject(ReviewEndings) private readonly endings: ReviewEndings,
    @Inject(ReviewFiles) private readonly files: ReviewFiles,
    @Inject(TodayItemLook) private readonly items: TodayItemLook,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.runner.onChanged((orbitId) => this.look(orbitId));
  }

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.ticking;
  }

  // One round at a time; asked for during one, it is that one's answer.
  tick(): Promise<void> {
    this.ticking ??= this.round()
      .catch((err: unknown) => this.logger.error(`the reviews could not be looked at: ${brief(err)}`))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async round(): Promise<void> {
    const accounts = await this.reviews.accounts();
    await inParallel(accounts, AT_ONCE, (orbitId) => this.tried("an account's reviews could not be looked at", () => this.look(orbitId)));
    const now = this.clock.now().getTime();
    if (now - this.cleanedAt < HOUR) return;
    this.cleanedAt = now;
    await this.files.sweep();
    for (const orbitId of accounts) await this.tried("the files of reviews that ended could not be removed", () => this.clean(orbitId, now));
  }

  // One look at an account at a time in this process; one that is asked for during another follows it.
  look(orbitId: string): Promise<void> {
    const next = (this.looking.get(orbitId) ?? Promise.resolve()).catch(() => undefined).then(() => this.lookNow(orbitId));
    this.looking.set(orbitId, next);
    const over = (): void => {
      if (this.looking.get(orbitId) === next) this.looking.delete(orbitId);
    };
    next.then(over, over);
    return next;
  }

  private async lookNow(orbitId: string): Promise<void> {
    const now = this.clock.now().getTime();
    await this.settle(orbitId, now);
    await this.begin(orbitId, now);
  }

  private async tried(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      this.logger.error(`${what}: ${brief(err)}`);
    }
  }

  // ---- what is under way, and what stands --------------------------------------------------------------------------------------------

  private async settle(orbitId: string, now: number): Promise<void> {
    const all = await this.reviews.standing(orbitId);
    if (all.length === 0) return;
    const requests = await this.requests.of(orbitId, all.map((s) => s.review.itemId), now);
    const decided = await this.reviews.executions(orbitId, all.filter((s) => s.review.state === "asked").map((s) => s.review.id));
    for (const s of all) await this.tried("a review could not be looked at", () => this.one(orbitId, s, requests.get(s.review.itemId) ?? null, decided.get(s.review.id), now));
  }

  private async one(orbitId: string, s: StandingReview, request: ReviewRequest | null, execution: Execution | undefined, now: number): Promise<void> {
    const r = s.review;
    const barred = r.state !== "ready" && s.mission === "open" && s.employeeId !== null ? await this.access.barred(orbitId, s.employeeId, r) : null;
    const fate = fateOf(r, { request, rule: s.rule, mission: s.mission, barred });
    if (fate.is === "ends") return void (await this.endings.byFate(orbitId, r, fate));
    // Asked of the person once more, at the same commit: it is the same work.
    if (request !== null && request.round > r.round) await this.reviews.rounded(orbitId, r.id, request.round);
    if (r.state === "asked") return this.started(orbitId, r, execution);
    if (r.state === "checking") return this.unshown(orbitId, r, now);
    const held = r.baseCheckedAt === null ? 0 : Date.parse(r.baseCheckedAt);
    if (r.state === "ready" && request?.standing === "waits" && (request.baseRef !== r.baseRef || now - held >= BASE_EVERY)) await askCheck(this.jobs, orbitId, r.id, minuteOf(now - (now % BASE_AGAIN)));
  }

  // What became of the start its rule was asked for.
  private async started(orbitId: string, r: Review, x: Execution | undefined): Promise<void> {
    const over = (why: Why, again: number | null): Promise<unknown> => this.endings.end(orbitId, r, "let_go", why, again);
    if (x === undefined) {
      if (r.eventId === null || (await this.reviews.evaluated(orbitId, r.eventId))) await over({ code: "not_taken", words: "Its rule did not take it: it was changed or switched off just then." }, LATER);
      return;
    }
    if (["pending", "awaiting_approval", "started"].includes(x.state)) return;
    // What a person decided about it stays decided.
    await over({ code: x.code ?? x.state, words: x.reason ?? "Its rule started nothing." }, x.state === "rejected" || x.state === "expired" ? null : LATER);
  }

  private async unshown(orbitId: string, r: Review, now: number): Promise<void> {
    if (now - Date.parse(r.updatedAt) < UNKNOWN_FOR) await askCheck(this.jobs, orbitId, r.id, minuteOf(now));
    else await this.endings.end(orbitId, r, "stopped", { code: "not_verified", words: "For a day nothing could say whether the pull request still waits for you, or is as it was." }, null);
  }

  // ---- what is to be begun ------------------------------------------------------------------------------------------------------------

  private async begin(orbitId: string, now: number): Promise<void> {
    const s = await this.starts.starting(orbitId);
    if (s.rules.length === 0) return;
    const open = await this.requests.open(orbitId, now);
    if (open.length === 0) return;
    const catalog = await this.access.catalog(orbitId);
    const at = open.flatMap((request) => {
      const repository = repositoryOf(catalog, request);
      return repository === null ? [] : [{ request, repository }];
    });
    const made = await this.reviews.ofPulls(orbitId, at.map((x) => ({ repositoryId: x.repository.id, number: x.request.number })));
    for (const { request, repository } of at) {
      const before = made.get(pullKey({ repositoryId: repository.id, number: request.number })) ?? [];
      await this.tried("a review that waits could not be begun", () => this.first(orbitId, s, request, repository, before, now));
    }
  }

  // The first rule that is about it and may start work now has it.
  private async first(orbitId: string, s: Starting, request: ReviewRequest, repository: RepositoryCatalogEntry, before: readonly Review[], now: number): Promise<void> {
    for (const rule of s.rules) {
      const o = outlookOf({ id: rule.id, revision: rule.revision, terms: rule.document.review }, request, repository.id, before, now);
      if (o.outlook === "done") return;
      if (o.outlook !== "prepare") continue;
      if (o.draft !== null) return this.revive(orbitId, o.draft, request, rule, now);
      if ((await this.starts.inTheWay(orbitId, s, rule, request, repository, now)) !== null) continue;
      if (now - Date.parse(request.checkedAt) > FRESH) {
        const { command } = reviewActor(orbitId, request.itemId);
        await this.items.ask(orbitId, { id: request.itemId, checkedAt: request.checkedAt }, { reason: "review", by: command.actor, correlationId: command.correlationId });
        return;
      }
      if (await this.take(orbitId, request, repository, rule, now)) s.begun.set(rule.id, (s.begun.get(rule.id) ?? 0) + 1);
      return;
    }
  }

  // False: another server's look took it just now.
  private async take(orbitId: string, r: ReviewRequest, repository: RepositoryCatalogEntry, rule: ReviewRule, now: number): Promise<boolean> {
    const id = randomUUID();
    const tried = await this.db.tx(async () => {
      const review = { id, repositoryId: repository.id, number: r.number, headSha: r.headSha as string, label: r.label, itemId: r.itemId, round: r.round, fork: r.fork, baseRef: r.baseRef as string, ruleId: rule.id, ruleRevision: rule.revision, commands: rule.document.review.commands && !r.fork };
      if (!(await this.reviews.begin(orbitId, review, iso(now)))) return null;
      const before = await this.reviews.retried(orbitId, rule.id, repository.id, r.number);
      await askSnapshot(this.jobs, orbitId, id);
      await this.outbox.touched(orbitId, ["today"]);
      return before;
    });
    for (const old of tried ?? []) await this.files.remove(orbitId, old);
    return tried !== null;
  }

  // Its draft is written: it is held to the pull request once more, like a new one.
  private async revive(orbitId: string, draft: Review, request: ReviewRequest, rule: ReviewRule, now: number): Promise<void> {
    try {
      await this.db.tx(async () => {
        const r = await this.reviews.hold(orbitId, draft.id);
        if (r === null || r.version !== draft.version) return;
        await this.reviews.revived(orbitId, r.id, { itemId: request.itemId, round: request.round, ruleId: rule.id, ruleRevision: rule.revision }, iso(now));
        await askCheck(this.jobs, orbitId, r.id, minuteOf(now));
        await this.outbox.touched(orbitId, ["today"]);
      });
    } catch (err) {
      // Another server's look began one for this pull request just now.
      if (pgCode(err) !== UNIQUE_VIOLATION) throw err;
    }
  }

  // ---- what is not needed any more ------------------------------------------------------------------------------------------------------

  private async clean(orbitId: string, now: number): Promise<void> {
    for (const id of await this.reviews.uncleared(orbitId, iso(now - FILES_KEPT))) {
      await this.files.remove(orbitId, id);
      await this.reviews.cleared(orbitId, id, iso(now));
    }
    const compared = await this.reviews.compares(orbitId);
    for (const id of await this.files.repositories(orbitId)) if (!compared.has(id)) await this.files.removeRepository(orbitId, id);
  }
}
