// DELIVERY DESTINATIONS' ROUTES (0.8.2, the owner's, Automation › Destinations):
//
//   GET   /api/automation/destinations                  every destination of the account, retired ones too
//   POST  /api/automation/destinations                  { name, description, settings, secret? } → { destination, secret }
//                                                        (a webhook's signing secret Orbit Web made, shown once; null for
//                                                        any other kind, or when a person gave it)
//   GET   /api/automation/destinations/:id              one destination
//   GET   /api/automation/destinations/:id/revisions    every revision of where it delivers to, the newest first
//   PATCH /api/automation/destinations/:id              a new name, description, state or settings (If-Match)
//   POST  /api/automation/destinations/:id/secret       { keepPreviousHours, secret? } → { destination, secret }: a
//                                                        webhook's new signing secret (Orbit Web's shown once; a person's
//                                                        never shown back)
//
// A webhook's address is never answered whole: a destination says where it delivers by the address's origin.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import type { DestinationRevisionView, DestinationView, DestinationWithSecret } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { DestinationsService } from "../application/destinations.service.js";

@Controller("automation")
export class DestinationsController {
  constructor(@Inject(DestinationsService) private readonly destinations: DestinationsService) {}

  @Get("destinations")
  list(): Promise<DestinationView[]> {
    return this.destinations.list(ownerActor().command.orbitId);
  }

  @Post("destinations")
  create(@Body() body: unknown): Promise<DestinationWithSecret> {
    return this.destinations.create(ownerActor(), body);
  }

  @Get("destinations/:id")
  get(@Param("id") id: string): Promise<DestinationView> {
    return this.destinations.get(ownerActor().command.orbitId, id);
  }

  @Get("destinations/:id/revisions")
  revisions(@Param("id") id: string): Promise<DestinationRevisionView[]> {
    return this.destinations.revisions(ownerActor().command.orbitId, id);
  }

  @Patch("destinations/:id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<DestinationView> {
    return this.destinations.update(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("destinations/:id/secret")
  @HttpCode(200)
  rotateSecret(@Param("id") id: string, @Body() body: unknown): Promise<DestinationWithSecret> {
    return this.destinations.rotateSecret(ownerActor(), id, body);
  }
}
