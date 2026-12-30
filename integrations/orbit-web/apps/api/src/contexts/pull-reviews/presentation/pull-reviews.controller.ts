// REVIEWS PREPARED FOR A PERSON (0.9.0, ADR 0067 F7), behind the session like every office route, scoped by its account:
//
//   GET   /api/pull-reviews?item=<key> | ?mission=<id>    the drafts of one pull request on Orbit Today, or of one mission: the
//                                                         newest version first
//   GET   /api/pull-reviews/:id                           one of them
//   PUT   /api/pull-reviews/:id/text          (If-Match)  the person's own text of it {text}; null: as it was handed in
//                                                         (today.plan.change)
//   GET   /api/pull-reviews/choices                       what a rule about reviews can name
//   POST  /api/pull-reviews/preview[?rule=<id>]           what such a rule would do as it is written, with what waits now
//   POST  /api/pull-reviews/rules                    201  one, disabled, with all it stands on (automation.configure)
//   GET   /api/pull-reviews/rules/:id                     one, read as the one thing it was written as
//   PUT   /api/pull-reviews/rules/:id         (If-Match)  all it says, replaced (automation.configure)
//
// Enabling such a rule, switching it off and retiring it, and revoking its grant, are Automation's own routes, as for every
// rule. No route says anything at a provider.
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Put, Query, Req } from "@nestjs/common";
import type { PullReviewsView, PullReviewView, ReviewRuleChoices, ReviewRulePreview, ReviewRuleView, TriggerRuleView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { PullReviewsService } from "../application/pull-reviews.service.js";
import { ReviewOutlookService } from "../application/review-outlook.service.js";
import { ReviewRulesService } from "../application/review-rules.service.js";

@Controller("pull-reviews")
export class PullReviewsController {
  constructor(
    @Inject(PullReviewsService) private readonly reviews: PullReviewsService,
    @Inject(ReviewOutlookService) private readonly outlook: ReviewOutlookService,
    @Inject(ReviewRulesService) private readonly rules: ReviewRulesService,
  ) {}

  @Get()
  list(@Query("item") item: unknown, @Query("mission") mission: unknown): Promise<PullReviewsView> {
    return this.reviews.list(ownerActor(), { item, mission });
  }

  @Get("choices")
  choices(): Promise<ReviewRuleChoices> {
    return this.outlook.choices(ownerActor());
  }

  @Post("preview")
  @HttpCode(HttpStatus.OK)
  preview(@Body() body: unknown, @Query("rule") rule: unknown): Promise<ReviewRulePreview> {
    return this.outlook.preview(ownerActor(), body, rule);
  }

  @Post("rules")
  create(@Body() body: unknown): Promise<TriggerRuleView> {
    return this.rules.create(ownerActor(), body);
  }

  @Get("rules/:id")
  rule(@Param("id") id: string): Promise<ReviewRuleView> {
    return this.rules.one(ownerActor(), id);
  }

  @Put("rules/:id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<TriggerRuleView> {
    return this.rules.update(ownerActor(), id, body, expectedVersion(req));
  }

  @Get(":id")
  one(@Param("id") id: string): Promise<PullReviewView> {
    return this.reviews.one(ownerActor(), id);
  }

  @Put(":id/text")
  saveText(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<PullReviewView> {
    return this.reviews.saveText(ownerActor(), id, body, expectedVersion(req));
  }
}
