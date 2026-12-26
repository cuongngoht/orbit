// MAILBOX CONNECTIONS' ROUTES (0.8.2, the owner's, Settings › Connectors):
//
//   GET   /api/email/setup                          which providers a mailbox can be connected at here, and the address
//                                                   they send a person back to (what the installation registers there)
//   GET   /api/email/connections                    the account's connections, disconnected ones too
//   GET   /api/email/connections/:id                one connection
//   GET   /api/email/connections/:id/folders        its folders (Microsoft) or labels (Gmail) as the provider lists them
//                                                   now: what a grant of an employee's chooses from
//   POST  /api/email/sign-ins                       { provider, send, connectionId } → { authorizationUrl, expiresAt }
//   POST  /api/email/sign-ins/finish                { state, code } or { state, error } → the connection it made, or
//                                                   signed in to again
//   POST  /api/email/connections/:id/check          whether its sign-in works now → the connection
//   POST  /api/email/connections/:id/disconnect     (If-Match) → the connection, disconnected; its unsent mail cancelled
//   GET   /api/email/outbound                       ?state=&connectionId=&cursor=&limit= → the mail employees proposed,
//                                                   newest first
//   GET   /api/email/outbound/:id                   one of them
//   POST  /api/email/outbound/:id/cancel            (If-Match) → it, cancelled (a draft, one awaiting approval, or one
//                                                   not yet handed over)
//   POST  /api/email/outbound/:id/reconcile         (If-Match) { outcome: sent | not_sent | resend } → a person's word on
//                                                   a mail whose sending is not known
//
// A person's routes, in their own browser session: a sign-in is finished only by the session that started it. The
// provider sends the person back to a page of Orbit Web's own (EMAIL_CALLBACK_PATH), which hands its answer to this app.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from "@nestjs/common";
import type { EmailConnectionView, EmailOutboundPage, EmailOutboundView, EmailSetupView, MailboxFoldersView, StartedEmailSignIn } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { EmailConnectionsService } from "../application/email-connections.service.js";
import { MailboxGrantsService } from "../application/mailbox-grants.service.js";
import { OutboundService } from "../application/outbound.service.js";

@Controller("email")
export class EmailController {
  constructor(
    @Inject(EmailConnectionsService) private readonly email: EmailConnectionsService,
    @Inject(MailboxGrantsService) private readonly grants: MailboxGrantsService,
    @Inject(OutboundService) private readonly outbound: OutboundService,
  ) {}

  @Get("setup")
  setup(): Promise<EmailSetupView> {
    ownerActor();
    return this.email.setup();
  }

  @Get("connections")
  list(): Promise<EmailConnectionView[]> {
    return this.email.list(ownerActor().command.orbitId);
  }

  @Get("connections/:id")
  get(@Param("id") id: string): Promise<EmailConnectionView> {
    return this.email.get(ownerActor().command.orbitId, id);
  }

  @Get("connections/:id/folders")
  folders(@Param("id") id: string): Promise<MailboxFoldersView> {
    return this.grants.folders(ownerActor(), id);
  }

  @Post("sign-ins")
  start(@Body() body: unknown): Promise<StartedEmailSignIn> {
    return this.email.startSignIn(ownerActor(), body);
  }

  @Post("sign-ins/finish")
  @HttpCode(200)
  finish(@Body() body: unknown): Promise<EmailConnectionView> {
    return this.email.finishSignIn(ownerActor(), body);
  }

  @Post("connections/:id/check")
  @HttpCode(200)
  check(@Param("id") id: string): Promise<EmailConnectionView> {
    return this.email.check(ownerActor(), id);
  }

  @Post("connections/:id/disconnect")
  @HttpCode(200)
  disconnect(@Param("id") id: string, @Req() req: Request): Promise<EmailConnectionView> {
    return this.email.disconnect(ownerActor(), id, expectedVersion(req));
  }

  @Get("outbound")
  outboundPage(@Query("state") state?: string, @Query("connectionId") connectionId?: string, @Query("cursor") cursor?: string, @Query("limit") limit?: string): Promise<EmailOutboundPage> {
    return this.outbound.page(ownerActor().command.orbitId, { state, connectionId, cursor, limit });
  }

  @Get("outbound/:id")
  outboundOne(@Param("id") id: string): Promise<EmailOutboundView> {
    return this.outbound.get(ownerActor().command.orbitId, id);
  }

  @Post("outbound/:id/cancel")
  @HttpCode(200)
  cancel(@Param("id") id: string, @Req() req: Request): Promise<EmailOutboundView> {
    return this.outbound.cancel(ownerActor(), id, expectedVersion(req));
  }

  @Post("outbound/:id/reconcile")
  @HttpCode(200)
  reconcile(@Param("id") id: string, @Req() req: Request, @Body() body: unknown): Promise<EmailOutboundView> {
    return this.outbound.reconcile(ownerActor(), id, expectedVersion(req), body);
  }
}
