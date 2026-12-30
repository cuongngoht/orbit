// WHAT A RULE ABOUT REVIEWS CAN NAME, AND WHAT IT WOULD DO, shown while it is written: the company's repositories and who may
// read them, and each review that waits now with what would become of it. All of it is read; nothing is kept, and no provider
// is asked.
import { Inject, Injectable } from "@nestjs/common";
import { checkSaveReviewRule, PULL_REVIEW_LIMITS, REVIEW_OUTLOOKS, type RepositoryCatalogEntry, type ReviewDepartmentChoice, type ReviewRuleChoices, type ReviewRulePreview, type ReviewRuleWaiting, type SaveReviewRule } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { registeredAt } from "../../../modules/employee-access/connector-access.js";
import { EffectiveAccessService, readable } from "../../../modules/employee-access/effective-access.service.js";
import { TriggerRulesService } from "../../automation/application/trigger-rules.service.js";
import { limitReached, limitWords } from "../../automation/domain/grant-scope.js";
import { AutomationGrantRepository } from "../../automation/infrastructure/grants.repository.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith } from "../../shared/domain.js";
import { TodayBoardService } from "../../today/application/board.service.js";
import { TodayReceivers } from "../../today/application/delegation-receivers.js";
import { companyPlaceOf, placeTitle } from "../../today/domain/delegation.js";
import { itemKey } from "../../today/domain/entry.js";
import type { ReviewRequest } from "../../today/domain/review-request.js";
import { ReviewRequestReader } from "../../today/infrastructure/review-requests.reader.js";
import { MissionsService } from "../../work/application/missions.service.js";
import { OfficeService } from "../../workforce/application/office.service.js";
import { repositoryOf } from "../domain/asking.js";
import type { Review } from "../domain/review.js";
import { outlookOf, type Outlook } from "../domain/take.js";
import { pullKey, ReviewRepository } from "../infrastructure/reviews.repository.js";
import { ReviewAccess } from "./review-access.js";
import { targetOf } from "./review-rules.service.js";
import { isAboutReviews, plus, ReviewStarts, type ReviewRule } from "./review-starts.js";

const NAMED = 5;
const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
const NOTHING = { lastHour: 0, lastDay: 0, open: 0 };

@Injectable()
export class ReviewOutlookService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(OfficeService) private readonly office: OfficeService,
    @Inject(TodayReceivers) private readonly receivers: TodayReceivers,
    @Inject(EffectiveAccessService) private readonly effective: EffectiveAccessService,
    @Inject(ReviewAccess) private readonly access: ReviewAccess,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(ReviewRequestReader) private readonly requests: ReviewRequestReader,
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
    @Inject(ReviewStarts) private readonly starts: ReviewStarts,
    @Inject(TriggerRulesService) private readonly rules: TriggerRulesService,
    @Inject(AutomationGrantRepository) private readonly grants: AutomationGrantRepository,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async choices(actor: Actor): Promise<ReviewRuleChoices> {
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => ({
      repositories: await this.repositories(orbitId),
      departments: await this.departments(orbitId),
      asOf: this.clock.now().toISOString(),
    }));
  }

  // `ruleId`: the rule that is being changed (absent: a new one).
  async preview(actor: Actor, body: unknown, ruleId: unknown): Promise<ReviewRulePreview> {
    const req = accepted(checkSaveReviewRule(body));
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const now = this.clock.now().getTime();
      const rule = ruleId === undefined ? null : await this.rules.get(orbitId, String(ruleId));
      if (rule !== null && !isAboutReviews(rule)) throw conflictWith("trigger_rule_not_about_reviews", "This trigger rule is not about reviews.");
      const waiting = await this.waiting(orbitId, req, rule, now);
      return { problems: await this.problems(orbitId, req, rule), waiting: waiting.slice(0, PULL_REVIEW_LIMITS.outlook), more: Math.max(0, waiting.length - PULL_REVIEW_LIMITS.outlook), asOf: new Date(now).toISOString() };
    });
  }

  private async reading(actor: Actor): Promise<string> {
    assertPerson(actor, "writes a rule about their reviews");
    await this.governance.authorizeRead(actor, "today.read", "today:items");
    return actor.command.orbitId;
  }

  // ---- what there is to name ------------------------------------------------------------------------------------------------------

  private async repositories(orbitId: string): Promise<ReviewRuleChoices["repositories"]> {
    const catalog = (await this.access.catalog(orbitId)).filter((e) => e.archivedAt === null);
    const watched = await this.watched(orbitId, catalog);
    return catalog.map((e) => ({ id: e.id, fullName: e.fullName, watched: watched.has(e.id) }));
  }

  // Those whose pull requests Orbit Today reads for the person: also one that it has not come to yet.
  private async watched(orbitId: string, catalog: readonly RepositoryCatalogEntry[]): Promise<Set<string>> {
    const places = (await this.board.watching(orbitId)).filter((s) => s.view.state === "active" && s.standing !== "signed_out").flatMap((s) => companyPlaceOf(s.view) ?? []);
    return new Set(places.filter((p) => p.name !== undefined).flatMap((p) => registeredAt(catalog, p.connector, p).map((e) => e.id)));
  }

  private async departments(orbitId: string): Promise<ReviewDepartmentChoice[]> {
    const office = await this.office.everyone(orbitId);
    if (office.office === null) return [];
    const maps = new Map((await this.effective.ofBusinessDepartments(orbitId)).map((d) => [d.departmentId, d.map]));
    const out: ReviewDepartmentChoice[] = [];
    for (const d of office.departments.filter((x) => x.systemKind === null)) {
      const { manager, closed } = await this.receivers.receiving(orbitId, d.id);
      out.push({
        id: d.id,
        name: d.name,
        manager: manager?.name ?? null,
        closed: closed === null ? null : { code: closed.code, message: closed.message },
        people: office.employees.filter((e) => e.departmentId === d.id && e.kind === "permanent").map((e) => ({ id: e.id, name: e.name, title: e.title })),
        reads: (maps.get(d.id)?.repositories ?? []).filter((r) => readable(r.access)).map((r) => r.entry.id),
      });
    }
    return out;
  }

  // ---- what stands in its way whatever waits ----------------------------------------------------------------------------------------

  private async problems(orbitId: string, req: SaveReviewRule, rule: ReviewRule | null): Promise<string[]> {
    const target = targetOf(req);
    const gap = await this.access.gap(orbitId, req.review, target);
    const to = await this.missions.preview(orbitId, target);
    const execute = await this.rules.policyNow(orbitId, rule?.document.grantId ?? randomUUID(), req.departmentId, "automation.execute");
    const prepare = await this.rules.policyNow(orbitId, rule?.document.grantId ?? randomUUID(), req.departmentId, "review.prepare");
    const catalog = await this.access.catalog(orbitId);
    const watched = await this.watched(orbitId, catalog);
    const unread = catalog.filter((e) => req.review.repositoryIds.includes(e.id) && !watched.has(e.id)).map((e) => e.fullName);
    return [
      ...(gap === null ? [] : [sentence(gap.words)]),
      ...(to.responsible === null ? [to.reason ?? "Nobody can receive its work now."] : []),
      ...(execute?.verdict === "deny" ? ["The account's policy lets automation start no work there (automation.execute)."] : []),
      ...(execute?.verdict === "require_approval" ? ["The account's policy asks for your approval of each start (automation.execute)."] : []),
      ...(prepare !== null && prepare.verdict !== "allow" ? ["The account's policy lets no draft of a review be prepared by itself (review.prepare)."] : []),
      ...(unread.length === 0 ? [] : [`Orbit Today does not read which reviews are asked of you in ${unread.slice(0, NAMED).join(", ")}${unread.length > NAMED ? ` and ${unread.length - NAMED} more` : ""}: choose what it reads under Connections.`]),
    ];
  }

  // ---- what would become of each that waits ------------------------------------------------------------------------------------------

  private async waiting(orbitId: string, req: SaveReviewRule, rule: ReviewRule | null, now: number): Promise<ReviewRuleWaiting[]> {
    const open = (await this.requests.open(orbitId, now)).filter((r) => r.standing === "waits");
    const catalog = await this.access.catalog(orbitId);
    const at = open.map((request) => ({ request, repository: repositoryOf(catalog, request) }));
    const made = await this.reviews.ofPulls(orbitId, at.flatMap(({ request, repository }) => (repository === null ? [] : [{ repositoryId: repository.id, number: request.number }])));
    const { rules, begun } = await this.starts.starting(orbitId);
    const first = rules.filter((r) => rule === null || (r.id !== rule.id && r.createdAt < rule.createdAt));
    const usage = rule === null ? NOTHING : plus((await this.grants.get(orbitId, rule.document.grantId, new Date().toISOString()))?.usage ?? NOTHING, begun.get(rule.id) ?? 0);
    let more = 0;
    const list = at.map(({ request, repository }) => {
      const before = repository === null ? [] : (made.get(pullKey({ repositoryId: repository.id, number: request.number })) ?? []);
      const o = this.outlook(req, rule, first, request, repository?.id ?? null, before, now);
      if (o.outlook !== "prepare") return waitingOf(request, o);
      const limit = limitReached(req.limits, plus(usage, more));
      if (limit !== null) return waitingOf(request, { outlook: "later", why: limitWords(limit, req.limits) });
      more += 1;
      return waitingOf(request, o);
    });
    return list.sort((a, b) => REVIEW_OUTLOOKS.indexOf(a.outlook) - REVIEW_OUTLOOKS.indexOf(b.outlook));
  }

  // The rules made before it are asked first.
  private outlook(req: SaveReviewRule, rule: ReviewRule | null, first: readonly ReviewRule[], request: ReviewRequest, repositoryId: string | null, before: readonly Review[], now: number): Outlook {
    const o = outlookOf({ id: rule?.id ?? "", revision: rule?.revision ?? 0, terms: req.review }, request, repositoryId, before, now);
    if (o.outlook !== "prepare") return o;
    const earlier = first.find((r) => outlookOf({ id: r.id, revision: r.revision, terms: r.document.review }, request, repositoryId, before, now).outlook === "prepare");
    return earlier === undefined ? o : { outlook: "later", why: `the rule "${earlier.name}" was made before and takes it first` };
  }
}

const waitingOf = (r: ReviewRequest, o: Outlook): ReviewRuleWaiting => ({ key: itemKey(r.itemId), label: r.label, title: r.title, place: r.place === null ? null : placeTitle(r.place), since: r.since, outlook: o.outlook, why: o.why });
