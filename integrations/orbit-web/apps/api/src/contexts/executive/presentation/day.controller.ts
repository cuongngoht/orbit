// THE OWNER'S DAY AND THEIR CEO (0.9.0, ADR 0067 F6), behind the session like every office route, scoped by its account:
//
//   GET   /api/executive/day                              whether the CEO is given what waits for the owner, what is in the way of
//                                                         a plan, the one being prepared, the newest of the day
//   GET   /api/executive/day/settings                     what the owner allows; before a first save, what Orbit suggests
//   PUT   /api/executive/day/settings         (If-Match)  all of it, replaced ("0" before the first save) (today.plan.change; an AI
//                                                         that is newly allowed: executive.today.read)
//   POST  /api/executive/day/prepare                 202  one is prepared now (409 with what is in the way) (executive.plan.prepare)
//   GET   /api/executive/day/plans/:id                    one of them, as it is now
//   POST  /api/executive/day/plans/:id/apply  (If-Match)  the owner takes it: sets these times aside {lines: [{key, version, slot}]},
//                                                         all or none (today.plan.change)
//   POST  /api/executive/day/plans/:id/dismiss (If-Match) or sets the plan aside
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Put, Req } from "@nestjs/common";
import type { CeoDaySettingsView, CeoDayView, CeoPlanView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { DayService } from "../application/day.service.js";
import { DaySettingsService } from "../application/day-settings.service.js";

@Controller("executive/day")
export class ExecutiveDayController {
  constructor(
    @Inject(DayService) private readonly days: DayService,
    @Inject(DaySettingsService) private readonly settings: DaySettingsService,
  ) {}

  @Get()
  day(): Promise<CeoDayView> {
    return this.days.day(ownerActor());
  }

  @Get("settings")
  readSettings(): Promise<CeoDaySettingsView> {
    return this.settings.get(ownerActor());
  }

  @Put("settings")
  saveSettings(@Body() body: unknown, @Req() req: Request): Promise<CeoDaySettingsView> {
    return this.settings.save(ownerActor(), body, expectedVersion(req));
  }

  @Post("prepare")
  @HttpCode(HttpStatus.ACCEPTED)
  prepare(): Promise<CeoDayView> {
    return this.days.prepare(ownerActor());
  }

  @Get("plans/:id")
  plan(@Param("id") id: string): Promise<CeoPlanView> {
    return this.days.plan(ownerActor(), id);
  }

  @Post("plans/:id/apply")
  @HttpCode(HttpStatus.OK)
  apply(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<CeoPlanView> {
    return this.days.apply(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("plans/:id/dismiss")
  @HttpCode(HttpStatus.OK)
  dismiss(@Param("id") id: string, @Req() req: Request): Promise<CeoPlanView> {
    return this.days.dismiss(ownerActor(), id, expectedVersion(req));
  }
}
