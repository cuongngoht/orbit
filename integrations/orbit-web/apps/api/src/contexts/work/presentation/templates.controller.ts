// MISSION TEMPLATES' ROUTES (0.8.2, the owner's): what automation makes missions from.
//
//   GET   /api/automation/templates                   every template, each with its current revision
//   POST  /api/automation/templates                   { name, document } → a template at revision 1
//   GET   /api/automation/templates/:id               one template
//   GET   /api/automation/templates/:id/revisions     every revision of its document, the newest first
//   PATCH /api/automation/templates/:id               a new name, a new revision of its document, retired or active
//                                                     again (If-Match)
import { Body, Controller, Get, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import type { MissionTemplateRevisionView, MissionTemplateView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { MissionTemplatesService } from "../application/mission-templates.service.js";

@Controller("automation/templates")
export class TemplatesController {
  constructor(@Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService) {}

  @Get()
  list(): Promise<MissionTemplateView[]> {
    return this.templates.list(ownerActor().command.orbitId);
  }

  @Post()
  create(@Body() body: unknown): Promise<MissionTemplateView> {
    return this.templates.create(ownerActor(), body);
  }

  @Get(":id")
  get(@Param("id") id: string): Promise<MissionTemplateView> {
    return this.templates.get(ownerActor().command.orbitId, id);
  }

  @Get(":id/revisions")
  revisions(@Param("id") id: string): Promise<MissionTemplateRevisionView[]> {
    return this.templates.revisions(ownerActor().command.orbitId, id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<MissionTemplateView> {
    return this.templates.update(ownerActor(), id, body, expectedVersion(req));
  }
}
