// RECURRING WORK's routes (the owner's): schedules and their occurrences (a person's word on a delivery: delivery's
// routes, contexts/delivery/presentation).
//
//   GET   /api/schedules                         every schedule, with its next runs and its last occurrence
//   POST  /api/schedules                         create one
//   POST  /api/schedules/preview                 { rule } → the next runs it would make
//   GET   /api/schedules/:id                     one schedule (and, when its run failed, why and when it is tried again)
//   PATCH /api/schedules/:id                     a new revision (If-Match), pause or resume
//   GET   /api/schedules/:id/occurrences         what each period came to
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import type { OccurrenceView, ScheduleRun, ScheduleView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { SchedulesService } from "../application/schedules.service.js";

@Controller()
export class SchedulesController {
  constructor(@Inject(SchedulesService) private readonly schedules: SchedulesService) {}

  @Get("schedules")
  list(): Promise<ScheduleView[]> {
    return this.schedules.list(ownerActor().command.orbitId);
  }

  @Post("schedules")
  create(@Body() body: unknown): Promise<ScheduleView> {
    return this.schedules.create(ownerActor(), body);
  }

  @Post("schedules/preview")
  @HttpCode(HttpStatus.OK)
  preview(@Body() body: unknown): ScheduleRun[] {
    ownerActor();
    return this.schedules.preview(body);
  }

  @Get("schedules/:id")
  get(@Param("id") id: string): Promise<ScheduleView> {
    return this.schedules.get(ownerActor().command.orbitId, id);
  }

  @Patch("schedules/:id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ScheduleView> {
    return this.schedules.update(ownerActor(), id, body, expectedVersion(req));
  }

  @Get("schedules/:id/occurrences")
  occurrences(@Param("id") id: string): Promise<OccurrenceView[]> {
    return this.schedules.occurrences(ownerActor().command.orbitId, id);
  }
}
