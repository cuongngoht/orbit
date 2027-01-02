// WHAT CAME OF WORK AN EMPLOYEE BEGAN BY ITSELF (0.9.1, ADR 0069): what was looked for to show it, what was found, and what followed.
// Read only: what becomes of a result is said where every result's is (/api/assignments).
//
//   GET   /api/autonomy/missions/:missionId/verification
import { Controller, Get, Inject, Param } from "@nestjs/common";
import type { WorkVerificationView } from "@orbit-web/contracts";
import { ownerActor } from "../../shared/application/commands.js";
import { ResultViews } from "../application/result-views.js";

@Controller("autonomy/missions/:missionId")
export class ResultsController {
  constructor(@Inject(ResultViews) private readonly results: ResultViews) {}

  @Get("verification")
  verification(@Param("missionId") missionId: string): Promise<WorkVerificationView> {
    return this.results.one(ownerActor().command.orbitId, missionId);
  }
}
