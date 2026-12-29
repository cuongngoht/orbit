// WHAT ORBIT WEB DOES BY ITSELF (0.9.0, ADR 0067): the owner's to look at. Two reads, and nothing else: what is on it is
// switched, settled and put right where it belongs, and what Orbit Web gave up on is asked for again at
// POST /api/office/dead-letters/requeue.
//
//   GET /api/activity        each thing that goes on by itself, what stands in its way, what waits, what is used of what an AI
//                            may be set to
//   GET /api/activity/log    ?feature=&result=&cursor=&limit= → what ran, the newest first
import { Controller, Get, Inject, Query } from "@nestjs/common";
import type { ActivityLogPage, ActivityView } from "@orbit-web/contracts";
import { ownerActor } from "../../shared/application/commands.js";
import { ActivityService, type LogAsked } from "../application/activity.service.js";

@Controller("activity")
export class ActivityController {
  constructor(@Inject(ActivityService) private readonly activity: ActivityService) {}

  @Get()
  standing(): Promise<ActivityView> {
    return this.activity.standing(ownerActor());
  }

  @Get("log")
  log(@Query() q: LogAsked): Promise<ActivityLogPage> {
    return this.activity.log(ownerActor(), q);
  }
}
