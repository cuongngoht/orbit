// WHICH PULL REQUESTS A PERSON'S RULES ARE GOING TO HAVE REVIEWED (0.9.1, ADR 0069): asked for whoever would review one without
// being asked to. What a rule does is for it alone to do (review-keeper.ts): nothing here begins a review, and nobody else's
// keeps a rule from beginning its own. So whoever else would is told what a rule is about to have prepared, and leaves it that
// one: a version gets one draft.
//
// A rule takes what it is about once that has waited for as long as it says. That it may start no more for now is no reason
// why it would not; that it may not start at all is, and then nobody waits for it. Read only, and no provider is asked.
import { Inject, Injectable } from "@nestjs/common";
import type { RepositoryCatalogEntry } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { registeredAt } from "../../../modules/employee-access/connector-access.js";
import type { ReviewRequest } from "../../today/domain/review-request.js";
import { ReviewRequestReader } from "../../today/infrastructure/review-requests.reader.js";
import { repositoryOf } from "../domain/asking.js";
import type { Review } from "../domain/review.js";
import { outlookOf } from "../domain/take.js";
import { pullKey, ReviewRepository } from "../infrastructure/reviews.repository.js";
import { ReviewAccess } from "./review-access.js";
import { ReviewStarts, type ReviewRule, type Starting } from "./review-starts.js";

export interface PullVersion {
  // The company's repository it is in, by its id there.
  repositoryId: string;
  number: number;
  commit: string;
  // When it was told of (null: it is no news).
  foundAt: string | null;
}

// How soon Orbit Today has read what happened at a provider, where that is read at all.
const READ_WITHIN = 5 * 60_000;

@Injectable()
export class ReviewsToCome {
  constructor(
    @Inject(ReviewStarts) private readonly starts: ReviewStarts,
    @Inject(ReviewRequestReader) private readonly requests: ReviewRequestReader,
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
    @Inject(ReviewAccess) private readonly access: ReviewAccess,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Of these versions, those a rule has prepared next, by `pullKey`: since when each has waited for a review.
  async of(orbitId: string, versions: readonly PullVersion[]): Promise<Map<string, string>> {
    const s = versions.length === 0 ? null : await this.starts.starting(orbitId);
    if (s === null || s.rules.length === 0) return new Map();
    const now = this.clock.now().getTime();
    const asked = new Map(versions.map((v) => [pullKey(v), v]));
    const catalog = await this.access.catalog(orbitId);
    const waiting = (await this.requests.open(orbitId, now)).flatMap((request) => {
      const repository = repositoryOf(catalog, request);
      const version = repository === null ? undefined : asked.get(pullKey({ repositoryId: repository.id, number: request.number }));
      return repository === null || version === undefined ? [] : [{ request, repository, version }];
    });
    const made = await this.reviews.ofPulls(orbitId, waiting.map(({ version }) => version));
    const come = new Map<string, string>();
    for (const { request, repository, version } of waiting) {
      const key = pullKey(version);
      for (const rule of s.rules) {
        if (come.has(key) || !isToCome(rule, request, version, made.get(key) ?? [], now)) continue;
        if ((await this.starts.barred(orbitId, s, rule, request, repository, now)) === null) come.set(key, request.since.at);
      }
    }
    for (const v of await this.unread(orbitId, s, versions.filter((x) => !waiting.some((w) => w.version === x)), catalog, now)) come.set(pullKey(v), v.foundAt as string);
    return come;
  }

  // Of these, those a rule may be about: told of just now, where Orbit Today has not read yet whether it is its owner's to
  // review. It has in a moment, and then it is known.
  private async unread(orbitId: string, s: Starting, versions: readonly PullVersion[], catalog: readonly RepositoryCatalogEntry[], now: number): Promise<PullVersion[]> {
    const news = versions.filter((v) => v.foundAt !== null && now - Date.parse(v.foundAt) < READ_WITHIN && s.rules.some((r) => r.document.review.repositoryIds.includes(v.repositoryId)));
    if (news.length === 0) return [];
    const read = (await this.requests.read(orbitId)).flatMap(({ place, at }) => registeredAt(catalog, place.connector, place).map((e) => ({ repositoryId: e.id, at })));
    return news.filter((v) => read.some((x) => x.repositoryId === v.repositoryId && (x.at === null || Date.parse(x.at) < Date.parse(v.foundAt as string))));
  }
}

// (What was prepared of the version Orbit Today knows is no answer for one that was pushed since: that is the rule's next.)
function isToCome(rule: ReviewRule, request: ReviewRequest, version: PullVersion, before: readonly Review[], now: number): boolean {
  const { outlook } = outlookOf({ id: rule.id, revision: rule.revision, terms: rule.document.review }, request, version.repositoryId, before, now);
  return outlook === "prepare" || outlook === "later" || (outlook === "done" && request.headSha !== version.commit);
}
