// WHERE MICROSOFT GRAPH CALLS (0.9.0, ADR 0067 F9, @Hook):
//
//   POST /api/v1/hooks/microsoft-graph/:address                     something was written at Teams, or a subscription is
//                                                                   to be seen to → 202
//   POST /api/v1/hooks/microsoft-graph/:address?validationToken=…   Microsoft's first call: says the word back → 200
//
// No key and no session: what a call is held to is the service's (application/teams-notifications.service.ts), which reads
// the body itself. Its connection closes after any other answer (guards.ts, hookConnections). An event source's own door is
// beside it, with one word fewer (contexts/automation/presentation/hooks.controller.ts).
import { Controller, HttpStatus, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { Hook } from "../../../modules/auth/decorators.js";
import { hookRequestOf } from "../../automation/infrastructure/hook-body.js";
import { TeamsNotificationsService } from "../application/teams-notifications.service.js";

@Controller("v1/hooks/microsoft-graph")
export class TeamsHookController {
  constructor(@Inject(TeamsNotificationsService) private readonly notifications: TeamsNotificationsService) {}

  @Post(":address")
  @Hook()
  async take(@Param("address") address: string, @Query("validationToken") token: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    const word = await this.notifications.take(address, token, hookRequestOf(req, res));
    res.removeHeader("Connection");
    if (word === null) res.status(HttpStatus.ACCEPTED).end();
    else res.status(HttpStatus.OK).type("text/plain").send(word);
  }
}
