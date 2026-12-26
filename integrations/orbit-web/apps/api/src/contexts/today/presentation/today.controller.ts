// ORBIT TODAY'S ROUTES (0.9.0, ADR 0067). Everything here is the signed-in person's own: the account is the session's,
// never one a request names, and an id of another account's record answers as one that does not exist.
//
//   GET    /api/today/preferences                 how the account's day runs; before a first save, what Orbit suggests
//   PUT    /api/today/preferences     (If-Match)  all of them, replaced ("0" before the first save) (today.plan.change)
import { Body, Controller, Get, Inject, Put, Req } from "@nestjs/common";
import type { TodayPreferencesView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { TodayPreferencesService } from "../application/preferences.service.js";

@Controller("today")
export class TodayController {
  constructor(@Inject(TodayPreferencesService) private readonly preferences: TodayPreferencesService) {}

  @Get("preferences")
  readPreferences(): Promise<TodayPreferencesView> {
    return this.preferences.get(ownerActor());
  }

  @Put("preferences")
  savePreferences(@Body() body: unknown, @Req() req: Request): Promise<TodayPreferencesView> {
    return this.preferences.save(ownerActor(), body, expectedVersion(req));
  }
}
