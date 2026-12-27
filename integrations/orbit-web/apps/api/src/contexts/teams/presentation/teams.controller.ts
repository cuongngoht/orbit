// THE COMPANY AND A PERSON'S TEAMS CONVERSATIONS (0.9.0, ADR 0067 F9): the owner's routes.
//
//   GET  /api/teams/connections/:id/conversations  ?cursor= → what one of their Teams accounts has: its chats, the one last
//                                                  written in first, and with the first page the channels it reads. What a
//                                                  grant, and an event source, choose from
//   GET  /api/teams/outbound                       ?state=&connectionId=&cursor=&limit= → the messages employees proposed,
//                                                  the last first, and what became of each
//   GET  /api/teams/outbound/:id                   one of them, as an approval's card shows it
//   PUT  /api/teams/outbound/:id/text              { text } (If-Match): other words, while it waits to be approved -- by a
//                                                  new approval, of those words
//   POST /api/teams/outbound/:id/cancel            (If-Match): called off, while Microsoft was not asked for it yet
//   POST /api/teams/outbound/:id/reconcile         { outcome: sent | not_sent | resend } (If-Match): a person's word on one
//                                                  that nobody knows the fate of
//
// Who may read which conversation is said on the Access pages (modules/employee-access), and whether a message goes in
// Governance; the accounts themselves are Orbit Today's (contexts/today).
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Put, Query, Req } from "@nestjs/common";
import type { TeamsChoicesPage, TeamsOutboundPage, TeamsOutboundView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { ConversationDirectory } from "../application/conversation-directory.js";
import { OutboundService, type OutboundQuery } from "../application/outbound.service.js";

@Controller("teams")
export class TeamsController {
  constructor(
    @Inject(ConversationDirectory) private readonly directory: ConversationDirectory,
    @Inject(OutboundService) private readonly messages: OutboundService,
  ) {}

  @Get("connections/:id/conversations")
  conversations(@Param("id") id: string, @Query("cursor") cursor?: string): Promise<TeamsChoicesPage> {
    return this.directory.choices(ownerActor(), id, cursor);
  }

  @Get("outbound")
  outbound(@Query() q: OutboundQuery): Promise<TeamsOutboundPage> {
    return this.messages.page(ownerActor().command.orbitId, q);
  }

  @Get("outbound/:id")
  message(@Param("id") id: string): Promise<TeamsOutboundView> {
    return this.messages.get(ownerActor().command.orbitId, id);
  }

  @Put("outbound/:id/text")
  edit(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<TeamsOutboundView> {
    return this.messages.edit(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("outbound/:id/cancel")
  @HttpCode(HttpStatus.OK)
  cancel(@Param("id") id: string, @Req() req: Request): Promise<TeamsOutboundView> {
    return this.messages.cancel(ownerActor(), id, expectedVersion(req));
  }

  @Post("outbound/:id/reconcile")
  @HttpCode(HttpStatus.OK)
  reconcile(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<TeamsOutboundView> {
    return this.messages.reconcile(ownerActor(), id, body, expectedVersion(req));
  }
}
