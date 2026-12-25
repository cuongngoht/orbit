// AUTOMATION GRANTS' ROUTES (0.8.2, the owner's, Automation › Grants):
//
//   GET   /api/automation/grants                  every grant of the account, revoked ones too, with what each started
//   POST  /api/automation/grants                  { name, description, scope, expiresInDays } → the grant
//   GET   /api/automation/grants/:id              one grant
//   GET   /api/automation/grants/:id/revisions    every revision of its scope, the newest first
//   PATCH /api/automation/grants/:id              a new name, description, scope or expiry (If-Match)
//   POST  /api/automation/grants/:id/revoke       { reason } → the grant, revoked for ever
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import type { AutomationGrantRevisionView, AutomationGrantView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { AutomationGrantsService } from "../application/automation-grants.service.js";

@Controller("automation")
export class AutomationGrantsController {
  constructor(@Inject(AutomationGrantsService) private readonly grants: AutomationGrantsService) {}

  @Get("grants")
  list(): Promise<AutomationGrantView[]> {
    return this.grants.list(ownerActor().command.orbitId);
  }

  @Post("grants")
  create(@Body() body: unknown): Promise<AutomationGrantView> {
    return this.grants.create(ownerActor(), body);
  }

  @Get("grants/:id")
  get(@Param("id") id: string): Promise<AutomationGrantView> {
    return this.grants.get(ownerActor().command.orbitId, id);
  }

  @Get("grants/:id/revisions")
  revisions(@Param("id") id: string): Promise<AutomationGrantRevisionView[]> {
    return this.grants.revisions(ownerActor().command.orbitId, id);
  }

  @Patch("grants/:id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<AutomationGrantView> {
    return this.grants.update(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("grants/:id/revoke")
  @HttpCode(200)
  revoke(@Param("id") id: string, @Body() body: unknown): Promise<AutomationGrantView> {
    return this.grants.revoke(ownerActor(), id, body);
  }
}
