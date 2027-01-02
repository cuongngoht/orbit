// WHAT A RULE ABOUT REVIEWS MAY START NOW. Its rules, its grant and their limits are Automation's, and Automation decides on
// each start when it comes to it. This asks the same first, so no change is fetched for a review whose rule could not have it
// prepared anyway: what stands in the way of it (a rule's simulation says so), who would receive the work, and how much more
// the grant lets it start -- the reviews that were begun and have started nothing yet counted among it.
import { Inject, Injectable } from "@nestjs/common";
import { isBranchName, REVIEW_EVENT_TYPE, type AutomationGrantView, type RepositoryCatalogEntry, type ReviewTerms, type TriggerRuleView } from "@orbit-web/contracts";
import { TriggerRulesService } from "../../automation/application/trigger-rules.service.js";
import { limitReached, limitWords, type GrantUsageNow } from "../../automation/domain/grant-scope.js";
import { AutomationGrantRepository } from "../../automation/infrastructure/grants.repository.js";
import type { ReviewRequest } from "../../today/domain/review-request.js";
import { MissionsService } from "../../work/application/missions.service.js";
import { factsBefore } from "../domain/asking.js";
import { ReviewRepository } from "../infrastructure/reviews.repository.js";

export type ReviewRule = TriggerRuleView & { document: { review: ReviewTerms } };

export const isAboutReviews = (r: TriggerRuleView): r is ReviewRule => r.document.review !== null;

const GONE = "its automation grant is gone";

export const plus = (u: GrantUsageNow, n: number): GrantUsageNow => ({ lastHour: u.lastHour + n, lastDay: u.lastDay + n, open: u.open + n });

// The rules of one account, and what they began, for one look.
export interface Starting {
  rules: ReviewRule[];
  grants: ReadonlyMap<string, AutomationGrantView>;
  // Begun and not started yet, by rule.
  begun: Map<string, number>;
}

@Injectable()
export class ReviewStarts {
  constructor(
    @Inject(TriggerRulesService) private readonly rules: TriggerRulesService,
    @Inject(AutomationGrantRepository) private readonly grants: AutomationGrantRepository,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
  ) {}

  // Those that are enabled, in the order they were made: the first that may takes a review.
  async starting(orbitId: string): Promise<Starting> {
    const rules = (await this.rules.list(orbitId)).filter(isAboutReviews).filter((r) => r.state === "enabled");
    rules.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    if (rules.length === 0) return { rules, grants: new Map(), begun: new Map() };
    const grants = new Map((await this.grants.list(orbitId, new Date().toISOString())).map((g) => [g.id, g]));
    return { rules, grants, begun: await this.reviews.pending(orbitId) };
  }

  // Why the rule cannot have this one prepared now (null: it can), in words that go on a sentence.
  async inTheWay(orbitId: string, s: Starting, rule: ReviewRule, r: ReviewRequest, repository: RepositoryCatalogEntry, now: number): Promise<string | null> {
    const d = rule.document;
    const grant = s.grants.get(d.grantId);
    if (grant === undefined) return GONE;
    if (d.cooldownSeconds > 0 && ((s.begun.get(rule.id) ?? 0) > 0 || (rule.lastStartedAt !== null && Date.now() - Date.parse(rule.lastStartedAt) < d.cooldownSeconds * 1000))) return "the rule started work a moment ago";
    const begun = s.rules.reduce((n, x) => n + (x.document.grantId === grant.id ? (s.begun.get(x.id) ?? 0) : 0), 0);
    const limit = limitReached(grant.scope.limits, plus(grant.usage, begun));
    return limit !== null ? limitWords(limit, grant.scope.limits) : this.barred(orbitId, s, rule, r, repository, now);
  }

  // Why it cannot, and will not by itself (null: it can, sooner or later -- also where its grant lets it start no more for now).
  async barred(orbitId: string, s: Starting, rule: ReviewRule, r: ReviewRequest, repository: RepositoryCatalogEntry, now: number): Promise<string | null> {
    const d = rule.document;
    const grant = s.grants.get(d.grantId);
    if (grant === undefined) return GONE;
    // The rule as it is about this one alone: a repository it may not have read is no reason to leave the others.
    const review: ReviewTerms = { ...d.review, repositoryIds: [repository.id], baseBranches: r.baseRef !== null && isBranchName(r.baseRef) ? [r.baseRef] : [] };
    const told = await this.rules.simulate(orbitId, { document: { ...d, review }, event: { type: REVIEW_EVENT_TYPE, payload: factsBefore({ rule: rule.id, review: rule.id }, repository, r, now) } });
    const full = limitReached(grant.scope.limits, grant.usage);
    const blockers = told.blockers.filter((words) => full === null || words !== limitWords(full, grant.scope.limits));
    if (blockers.length > 0 || told.mission === null) return blockers[0] ?? "its mission template is gone";
    const to = await this.missions.preview(orbitId, told.mission.target);
    return to.responsible === null ? (to.reason ?? "nobody can receive its work now") : null;
  }
}
