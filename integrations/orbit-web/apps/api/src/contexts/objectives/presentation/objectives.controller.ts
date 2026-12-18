// OBJECTIVES ROUTES (0.8.2, P8):
//
//   GET    /api/objectives?state=&scope=&departmentId=                   list objectives + state counts
//   POST   /api/objectives                                               create objective (objective.manage)
//   GET    /api/objectives/:id                                           objective detail + KRs + evaluations + proposals + missions
//   PATCH  /api/objectives/:id                              (If-Match)   update objective (objective.manage)
//   POST   /api/objectives/:id/key-results                               add key result (objective.manage)
//   PATCH  /api/objectives/:id/key-results/:krId            (If-Match)   update key result (objective.manage)
//   DELETE /api/objectives/:id/key-results/:krId                         remove key result (objective.manage)
//   POST   /api/objectives/:id/key-results/:krId/measure                 record manual KR value (objective.manage)
//   POST   /api/objectives/:id/evaluate                                  run manual evaluation (objective.evaluate)
//   POST   /api/objectives/:id/proposals                                 propose mission toward objective (objective.propose)
//   POST   /api/objectives/:id/proposals/:proposalId/decide (If-Match)   accept/reject/withdraw proposal (objective.manage)
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { ObjectiveDetail, ObjectiveEvaluationView, ObjectiveListResponse } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { ObjectivesService } from "../application/objectives.service.js";

@Controller("objectives")
export class ObjectivesController {
  constructor(@Inject(ObjectivesService) private readonly objectives: ObjectivesService) {}

  @Get()
  list(@Query() q: Record<string, unknown>): Promise<ObjectiveListResponse> {
    return this.objectives.list(ownerActor().command.orbitId, q);
  }

  @Post()
  create(@Body() body: unknown): Promise<ObjectiveDetail> {
    return this.objectives.create(ownerActor(), body);
  }

  @Get(":id")
  detail(@Param("id") id: string): Promise<ObjectiveDetail> {
    return this.objectives.detail(ownerActor().command.orbitId, id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ObjectiveDetail> {
    return this.objectives.update(ownerActor(), id, body, expectedVersion(req));
  }

  @Post(":id/key-results")
  addKeyResult(@Param("id") id: string, @Body() body: unknown): Promise<ObjectiveDetail> {
    return this.objectives.addKeyResult(ownerActor(), id, body);
  }

  @Patch(":id/key-results/:krId")
  updateKeyResult(@Param("id") id: string, @Param("krId") krId: string, @Body() body: unknown, @Req() req: Request): Promise<ObjectiveDetail> {
    return this.objectives.updateKeyResult(ownerActor(), id, krId, body, expectedVersion(req));
  }

  @Delete(":id/key-results/:krId")
  deleteKeyResult(@Param("id") id: string, @Param("krId") krId: string): Promise<ObjectiveDetail> {
    return this.objectives.deleteKeyResult(ownerActor(), id, krId);
  }

  @Post(":id/key-results/:krId/measure")
  @HttpCode(HttpStatus.OK)
  measureKeyResult(@Param("id") id: string, @Param("krId") krId: string, @Body() body: unknown): Promise<ObjectiveDetail> {
    return this.objectives.measureKeyResult(ownerActor(), id, krId, body);
  }

  @Post(":id/evaluate")
  @HttpCode(HttpStatus.OK)
  evaluate(@Param("id") id: string): Promise<{ evaluation: ObjectiveEvaluationView; detail: ObjectiveDetail }> {
    return this.objectives.evaluateNow(ownerActor(), id);
  }

  @Post(":id/proposals")
  propose(@Param("id") id: string, @Body() body: unknown): Promise<ObjectiveDetail> {
    return this.objectives.propose(ownerActor(), id, body);
  }

  @Post(":id/proposals/:proposalId/decide")
  @HttpCode(HttpStatus.OK)
  decideProposal(@Param("id") id: string, @Param("proposalId") proposalId: string, @Body() body: unknown, @Req() req: Request): Promise<ObjectiveDetail> {
    return this.objectives.decideProposal(ownerActor(), id, proposalId, body, expectedVersion(req));
  }
}
