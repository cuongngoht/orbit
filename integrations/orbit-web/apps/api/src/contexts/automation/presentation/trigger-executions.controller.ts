// TRIGGER EXECUTIONS' ROUTES (0.8.2, the owner's, Automation › Execution history):
//
//   GET  /api/automation/executions             what each rule matching each event came to, newest first
//                                               (?ruleId &eventId &state &cursor &limit)
//   GET  /api/automation/executions/:id         one execution
//   POST /api/automation/executions/:id/retry   one Orbit Web gave up on carrying out, tried again (a person's act)
import { Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import type { TriggerExecutionPage, TriggerExecutionView } from "@orbit-web/contracts";
import { ownerActor } from "../../shared/application/commands.js";
import { TriggerExecutionsService } from "../application/trigger-executions.service.js";

@Controller("automation")
export class TriggerExecutionsController {
  constructor(@Inject(TriggerExecutionsService) private readonly executions: TriggerExecutionsService) {}

  @Get("executions")
  page(@Query("ruleId") ruleId?: string, @Query("eventId") eventId?: string, @Query("state") state?: string, @Query("cursor") cursor?: string, @Query("limit") limit?: string): Promise<TriggerExecutionPage> {
    return this.executions.page(ownerActor().command.orbitId, { ruleId, eventId, state, cursor, limit });
  }

  @Get("executions/:id")
  get(@Param("id") id: string): Promise<TriggerExecutionView> {
    return this.executions.get(ownerActor().command.orbitId, id);
  }

  @Post("executions/:id/retry")
  @HttpCode(200)
  retry(@Param("id") id: string): Promise<TriggerExecutionView> {
    return this.executions.retry(ownerActor(), id);
  }
}
