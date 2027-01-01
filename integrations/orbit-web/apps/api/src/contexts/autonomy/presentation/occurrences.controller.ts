// ONE THING AN EMPLOYEE FOUND (0.9.1, ADR 0069): what it is, where it stands and everything that was decided about it -- and
// what a person says becomes of it. Every change is a signed-in person's, the policy's to allow (`autonomy.configure`), made
// against the version it was read at (If-Match), and recorded; each answers how it stands afterwards.
//
//   GET   /api/autonomy/occurrences/:id
//   POST  /api/autonomy/occurrences/:id/priority     { priority }: 0-9, or null for its responsibility's own
//   POST  /api/autonomy/occurrences/:id/put-off      { until }: a time, or null until they say otherwise
//   POST  /api/autonomy/occurrences/:id/resume       it is looked at now
//   POST  /api/autonomy/occurrences/:id/cancel       nothing is begun for it
//   POST  /api/autonomy/occurrences/:id/reassign     { employeeId }: somebody else does it, as a mission of theirs
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Req } from "@nestjs/common";
import type { AutonomyOccurrenceDetail } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { FindingMoves } from "../application/finding-moves.js";
import { AutonomyQueues } from "../application/queue.js";

@Controller("autonomy/occurrences/:id")
export class OccurrencesController {
  constructor(
    @Inject(AutonomyQueues) private readonly queues: AutonomyQueues,
    @Inject(FindingMoves) private readonly moves: FindingMoves,
  ) {}

  @Get()
  one(@Param("id") id: string): Promise<AutonomyOccurrenceDetail> {
    return this.queues.occurrence(ownerActor().command.orbitId, id);
  }

  @Post("priority")
  @HttpCode(HttpStatus.OK)
  prioritize(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<AutonomyOccurrenceDetail> {
    return this.moves.prioritize(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("put-off")
  @HttpCode(HttpStatus.OK)
  putOff(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<AutonomyOccurrenceDetail> {
    return this.moves.putOff(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("resume")
  @HttpCode(HttpStatus.OK)
  takeUp(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<AutonomyOccurrenceDetail> {
    return this.moves.takeUp(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("cancel")
  @HttpCode(HttpStatus.OK)
  callOff(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<AutonomyOccurrenceDetail> {
    return this.moves.callOff(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("reassign")
  @HttpCode(HttpStatus.OK)
  reassign(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<AutonomyOccurrenceDetail> {
    return this.moves.reassign(ownerActor(), id, body, expectedVersion(req));
  }
}
