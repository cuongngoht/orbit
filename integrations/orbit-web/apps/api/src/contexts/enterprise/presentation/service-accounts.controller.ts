// SERVICE ACCOUNTS' ROUTES (0.8.2, the owner's, Settings › API access):
//
//   GET   /api/enterprise/service-accounts                          every service account, with its grant and keys
//   POST  /api/enterprise/service-accounts                          { name, description, grant } → one, at grant revision 1
//   GET   /api/enterprise/service-accounts/:id                      one service account
//   GET   /api/enterprise/service-accounts/:id/grants               every revision of its grant, the newest first
//   PATCH /api/enterprise/service-accounts/:id                      a new name, description, state or grant (If-Match)
//   POST  /api/enterprise/service-accounts/:id/keys                 { expiresInDays } → a new key, its secret shown once
//   POST  /api/enterprise/service-accounts/:id/keys/:keyId/revoke   { reason } → the key, revoked
//
// These are a person's routes, in their own browser: a key is never taken here (the Enterprise API is /api/v1).
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import type { ApiKeyView, IssuedApiKey, ServiceAccountGrantView, ServiceAccountView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { ServiceAccountsService } from "../application/service-accounts.service.js";

@Controller("enterprise/service-accounts")
export class ServiceAccountsController {
  constructor(@Inject(ServiceAccountsService) private readonly accounts: ServiceAccountsService) {}

  @Get()
  list(): Promise<ServiceAccountView[]> {
    return this.accounts.list(ownerActor().command.orbitId);
  }

  @Post()
  create(@Body() body: unknown): Promise<ServiceAccountView> {
    return this.accounts.create(ownerActor(), body);
  }

  @Get(":id")
  get(@Param("id") id: string): Promise<ServiceAccountView> {
    return this.accounts.get(ownerActor().command.orbitId, id);
  }

  @Get(":id/grants")
  grants(@Param("id") id: string): Promise<ServiceAccountGrantView[]> {
    return this.accounts.grants(ownerActor().command.orbitId, id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ServiceAccountView> {
    return this.accounts.update(ownerActor(), id, body, expectedVersion(req));
  }

  @Post(":id/keys")
  issueKey(@Param("id") id: string, @Body() body: unknown): Promise<IssuedApiKey> {
    return this.accounts.issueKey(ownerActor(), id, body);
  }

  @Post(":id/keys/:keyId/revoke")
  @HttpCode(200)
  revokeKey(@Param("id") id: string, @Param("keyId") keyId: string, @Body() body: unknown): Promise<ApiKeyView> {
    return this.accounts.revokeKey(ownerActor(), id, keyId, body);
  }
}
