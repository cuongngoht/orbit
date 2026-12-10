// EMPLOYEE EXPERIENCE ROUTES (0.8.2, P6-4 -- owner only):
//
//   GET  /api/employees/:employeeId/experiences?state=&kind=&q=&cursor=&limit=  paginated list + state counts
//   GET  /api/experiences/:id                                                    note detail, evidence, live grant status, history
//   POST /api/experiences/:id/quarantine  { reason } (If-Match)                  set an active/publishing note aside
//   POST /api/experiences/:id/retire      { reason } (If-Match)                  permanently retire a note
//   POST /api/experiences/:id/restore     { reason } (If-Match)                  restore a quarantined note for re-publication
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Query, Req } from "@nestjs/common";
import type { ExperienceDetail, ExperiencePage } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { ExperiencesService } from "../application/experiences.service.js";

@Controller()
export class ExperiencesController {
  constructor(@Inject(ExperiencesService) private readonly experiences: ExperiencesService) {}

  @Get("employees/:employeeId/experiences")
  page(@Param("employeeId") employeeId: string, @Query() q: Record<string, unknown>): Promise<ExperiencePage> {
    return this.experiences.page(ownerActor().command.orbitId, employeeId, q);
  }

  @Get("experiences/:id")
  detail(@Param("id") id: string): Promise<ExperienceDetail> {
    return this.experiences.detail(ownerActor().command.orbitId, id);
  }

  @Post("experiences/:id/quarantine")
  @HttpCode(HttpStatus.OK)
  quarantine(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ExperienceDetail> {
    return this.experiences.quarantine(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("experiences/:id/retire")
  @HttpCode(HttpStatus.OK)
  retire(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ExperienceDetail> {
    return this.experiences.retire(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("experiences/:id/restore")
  @HttpCode(HttpStatus.OK)
  restore(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ExperienceDetail> {
    return this.experiences.restore(ownerActor(), id, body, expectedVersion(req));
  }
}
