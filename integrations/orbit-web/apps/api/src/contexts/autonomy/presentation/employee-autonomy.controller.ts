// AN EMPLOYEE'S AUTONOMY (0.9.1, ADR 0069): whether one employee may begin work by itself, how far and when. Every change is
// a signed-in person's, the policy's to allow (`autonomy.configure`), made against the version it was read at, and recorded.
//
//   GET   /api/employees/:id/autonomy                                      what it is set to, how it stands now, what it used
//   PUT   /api/employees/:id/autonomy                 (If-Match)           what it is set to -- never whether it is on
//   POST  /api/employees/:id/autonomy/enable          (If-Match)           on: it, and none of its responsibilities
//   POST  /api/employees/:id/autonomy/disable         (If-Match)           off: nothing new begins, and its settings stay
//   POST  /api/employees/:id/autonomy/pause           (If-Match)           { until, reason }
//   POST  /api/employees/:id/autonomy/resume          (If-Match)
//   GET   /api/employees/:id/autonomy/queue                                what it has to do, in its order, and why
//   GET   /api/employees/:id/autonomy/activity?state=&responsibilityId=&cursor=&limit=    what was found, and what became of it
//   GET   /api/employees/:id/autonomy/history                              who changed it, when, and to what
//   GET   /api/employees/:id/autonomy/effective-access                     what it could do by itself now, and what says so
//
// (`If-Match: "0"` while nothing is kept of an employee: nobody ever set it up, and it is off.)
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Put, Query, Req } from "@nestjs/common";
import type { AutonomyHistory, AutonomyOccurrencePage, AutonomyQueueView, EffectiveAutonomyView, EmployeeAutonomyView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { EmployeeAutonomyService } from "../application/employee-autonomy.service.js";
import { AutonomyQueues } from "../application/queue.js";

@Controller("employees/:id/autonomy")
export class EmployeeAutonomyController {
  constructor(
    @Inject(EmployeeAutonomyService) private readonly autonomy: EmployeeAutonomyService,
    @Inject(AutonomyQueues) private readonly queues: AutonomyQueues,
  ) {}

  @Get()
  view(@Param("id") id: string): Promise<EmployeeAutonomyView> {
    return this.autonomy.view(ownerActor().command.orbitId, id);
  }

  @Put()
  save(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<EmployeeAutonomyView> {
    return this.autonomy.save(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("enable")
  @HttpCode(HttpStatus.OK)
  enable(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<EmployeeAutonomyView> {
    return this.autonomy.enable(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("disable")
  @HttpCode(HttpStatus.OK)
  disable(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<EmployeeAutonomyView> {
    return this.autonomy.disable(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("pause")
  @HttpCode(HttpStatus.OK)
  pause(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<EmployeeAutonomyView> {
    return this.autonomy.pause(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("resume")
  @HttpCode(HttpStatus.OK)
  resume(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<EmployeeAutonomyView> {
    return this.autonomy.resume(ownerActor(), id, body, expectedVersion(req));
  }

  @Get("queue")
  queue(@Param("id") id: string): Promise<AutonomyQueueView> {
    return this.queues.of(ownerActor().command.orbitId, id);
  }

  @Get("activity")
  activity(@Param("id") id: string, @Query() q: Record<string, unknown>): Promise<AutonomyOccurrencePage> {
    return this.autonomy.activity(ownerActor().command.orbitId, id, q);
  }

  @Get("history")
  history(@Param("id") id: string): Promise<AutonomyHistory> {
    return this.autonomy.history(ownerActor().command.orbitId, id);
  }

  @Get("effective-access")
  effective(@Param("id") id: string): Promise<EffectiveAutonomyView> {
    return this.autonomy.effective(ownerActor().command.orbitId, id);
  }
}
