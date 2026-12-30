// AN EVENT SOURCE'S WEBHOOK (0.8.2, @Hook):
//
//   POST /api/v1/hooks/:sourceId     an outside system's event, signed with the source's secret
//                                    → 202 { eventId, state, duplicate: false }  the event is kept (and its evaluation
//                                                                                queued, when it was received)
//                                    → 200 { eventId, state, duplicate: true }   the same event again: taken nowhere
//
// Its connection closes after any other answer (guards.ts, hookConnections): only a taken event's request was read to
// its end, and only its connection may carry the sender's next request.
//
// No key and no session: what the request is held to -- its source, its headers, its body's size, its signature, its
// rates -- is the intake's (application/hook-intake.service.ts), which reads the body here as it arrives, byte for byte
// (the JSON parser leaves it, bootstrap.ts). Not in the Enterprise API's OpenAPI document: a source's kind says how it is
// called (Automation › Event sources).
import { Controller, HttpStatus, Inject, Param, Post, Req, Res } from "@nestjs/common";
import type { HookAnswer } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { Hook } from "../../../modules/auth/decorators.js";
import { HookIntakeService } from "../application/hook-intake.service.js";
import { hookRequestOf } from "../infrastructure/hook-body.js";

@Controller("v1/hooks")
export class HooksController {
  constructor(@Inject(HookIntakeService) private readonly intake: HookIntakeService) {}

  @Post(":sourceId")
  @Hook()
  async take(@Param("sourceId") sourceId: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const taken = await this.intake.take(sourceId, hookRequestOf(req, res));
    const answer: HookAnswer = { eventId: taken.eventId, state: taken.state, duplicate: taken.duplicate };
    // Its body read to its end: its connection may carry the next.
    res.removeHeader("Connection");
    res.status(taken.created ? HttpStatus.ACCEPTED : HttpStatus.OK).json(answer);
  }
}
