// TRIGGER RULES' ROUTES (0.8.2, the owner's, Automation › Trigger rules):
//
//   GET   /api/automation/rules                  every rule of the account, retired ones too
//   POST  /api/automation/rules                  { name, description, state, document } → the rule
//   POST  /api/automation/rules/simulate         { document, event } → what it would do with that event: nothing is
//                                                written, recorded or decided
//   GET   /api/automation/rules/:id              one rule
//   GET   /api/automation/rules/:id/revisions    every revision of its document, the newest first
//   PATCH /api/automation/rules/:id              a new name, description, state or document (If-Match)
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import type { RuleSimulation, TriggerRuleRevisionView, TriggerRuleView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { TriggerRulesService } from "../application/trigger-rules.service.js";

@Controller("automation")
export class TriggerRulesController {
  constructor(@Inject(TriggerRulesService) private readonly rules: TriggerRulesService) {}

  @Get("rules")
  list(): Promise<TriggerRuleView[]> {
    return this.rules.list(ownerActor().command.orbitId);
  }

  @Post("rules")
  create(@Body() body: unknown): Promise<TriggerRuleView> {
    return this.rules.create(ownerActor(), body);
  }

  @Post("rules/simulate")
  @HttpCode(200)
  simulate(@Body() body: unknown): Promise<RuleSimulation> {
    return this.rules.simulate(ownerActor().command.orbitId, body);
  }

  @Get("rules/:id")
  get(@Param("id") id: string): Promise<TriggerRuleView> {
    return this.rules.get(ownerActor().command.orbitId, id);
  }

  @Get("rules/:id/revisions")
  revisions(@Param("id") id: string): Promise<TriggerRuleRevisionView[]> {
    return this.rules.revisions(ownerActor().command.orbitId, id);
  }

  @Patch("rules/:id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<TriggerRuleView> {
    return this.rules.update(ownerActor(), id, body, expectedVersion(req));
  }
}
