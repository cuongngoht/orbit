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
import { routedPath } from "../../../infra/security/guards.js";
import { Hook } from "../../../modules/auth/decorators.js";
import { HookIntakeService } from "../application/hook-intake.service.js";
import type { HookRequest } from "../infrastructure/hook-body.js";

const lengthOf = (v: string | undefined): number | null => (v === undefined || !/^\d+$/.test(v) ? null : Number(v));

// The request as the intake reads it: its body as it arrives, never all at once -- and a way to stop reading it that
// still lets an answer be sent ("close": the connection ends after the answer) or sends none ("drop").
function hookRequestOf(req: Request, res: Response): HookRequest {
  return {
    headers: req.headers,
    contentLength: lengthOf(req.headers["content-length"]),
    // Not destroyed when the intake stops reading early: the answer still goes out on its connection.
    body: req.iterator({ destroyOnReturn: false }),
    address: req.socket.remoteAddress ?? "unknown",
    route: `${req.method} ${routedPath(req.path)}`.slice(0, 200),
    stop(how) {
      if (how === "close") res.setHeader("Connection", "close");
      else req.socket.destroy();
    },
  };
}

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
