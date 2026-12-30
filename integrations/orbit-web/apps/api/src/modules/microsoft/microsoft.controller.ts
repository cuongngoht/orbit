// /api/microsoft/app: the one app this installation uses Microsoft through (Settings › Connections › Microsoft Teams).
//
//   GET    /api/microsoft/app                         where setting it up stands; its ids and certificates only for who may
//                                                     change it: the first account set up here
//   PUT    /api/microsoft/app                         { clientId, tenantId, audience } with If-Match ("0": there is none
//                                                     yet); makes the certificate to put on it
//   POST   /api/microsoft/app/certificates            another certificate, waiting beside the one in use (If-Match)
//   GET    /api/microsoft/app/certificates/:id/file   that certificate, to upload to the app. Its key has no route
//   POST   /api/microsoft/app/check                   Microsoft is asked whether the app has it
//   DELETE /api/microsoft/app                         removed, its certificates and keys with it (If-Match)
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Post, Put, Req, Res } from "@nestjs/common";
import type { MicrosoftAppView } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ownerActor } from "../../contexts/shared/application/commands.js";
import { expectedVersion } from "../../contexts/shared/presentation/http.js";
import { MicrosoftAppService } from "./microsoft-app.service.js";

@Controller("microsoft/app")
export class MicrosoftController {
  constructor(@Inject(MicrosoftAppService) private readonly app: MicrosoftAppService) {}

  @Get()
  read(): Promise<MicrosoftAppView> {
    return this.app.view(ownerActor().command.orbitId);
  }

  @Put()
  save(@Req() req: Request, @Body() body: unknown): Promise<MicrosoftAppView> {
    return this.app.save(ownerActor(), body, expectedVersion(req));
  }

  @Post("certificates")
  @HttpCode(HttpStatus.OK)
  renew(@Req() req: Request): Promise<MicrosoftAppView> {
    return this.app.renew(ownerActor(), expectedVersion(req));
  }

  @Get("certificates/:id/file")
  async file(@Param("id") id: string, @Res() res: Response): Promise<void> {
    const { name, bytes } = await this.app.file(ownerActor(), id);
    res.setHeader("Content-Type", "application/pkix-cert");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.setHeader("Cache-Control", "no-store");
    res.end(bytes);
  }

  @Post("check")
  @HttpCode(HttpStatus.OK)
  check(): Promise<MicrosoftAppView> {
    return this.app.check(ownerActor());
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  remove(@Req() req: Request): Promise<MicrosoftAppView> {
    return this.app.remove(ownerActor(), expectedVersion(req));
  }
}
