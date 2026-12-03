// EVENT SOURCES' AND EVENTS' ROUTES (0.8.2, the owner's, Automation › Event sources):
//
//   GET   /api/automation/sources                  every event source of the account, retired ones too
//   POST  /api/automation/sources                  { name, description, kind, settings } → { source, secret } (shown once)
//   GET   /api/automation/sources/:id              one source
//   GET   /api/automation/sources/:id/revisions    every revision of what it takes, the newest first
//   PATCH /api/automation/sources/:id              a new name, description, state or settings (If-Match)
//   POST  /api/automation/sources/:id/secret       { keepPreviousHours } → { source, secret }: a new secret, shown once
//   GET   /api/automation/events                   the account's events, newest first (?sourceId &state &cursor &limit)
//   GET   /api/automation/events/:id               one event, with its fields
//
// These are a person's routes, in their own browser: what a source SENDS comes in at its own address, /api/v1/hooks/:id.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { EventSourceRevisionView, EventSourceView, EventSourceWithSecret, IncomingEventPage, IncomingEventView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { EventSourcesService } from "../application/event-sources.service.js";

@Controller("automation")
export class EventSourcesController {
  constructor(@Inject(EventSourcesService) private readonly sources: EventSourcesService) {}

  @Get("sources")
  list(): Promise<EventSourceView[]> {
    return this.sources.list(ownerActor().command.orbitId);
  }

  @Post("sources")
  create(@Body() body: unknown): Promise<EventSourceWithSecret> {
    return this.sources.create(ownerActor(), body);
  }

  @Get("sources/:id")
  get(@Param("id") id: string): Promise<EventSourceView> {
    return this.sources.get(ownerActor().command.orbitId, id);
  }

  @Get("sources/:id/revisions")
  revisions(@Param("id") id: string): Promise<EventSourceRevisionView[]> {
    return this.sources.revisions(ownerActor().command.orbitId, id);
  }

  @Patch("sources/:id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<EventSourceView> {
    return this.sources.update(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("sources/:id/secret")
  @HttpCode(200)
  rotateSecret(@Param("id") id: string, @Body() body: unknown): Promise<EventSourceWithSecret> {
    return this.sources.rotateSecret(ownerActor(), id, body);
  }

  @Get("events")
  events(@Query("sourceId") sourceId?: string, @Query("state") state?: string, @Query("cursor") cursor?: string, @Query("limit") limit?: string): Promise<IncomingEventPage> {
    return this.sources.eventPage(ownerActor().command.orbitId, { sourceId, state, cursor, limit });
  }

  @Get("events/:id")
  event(@Param("id") id: string): Promise<IncomingEventView> {
    return this.sources.event(ownerActor().command.orbitId, id);
  }
}
