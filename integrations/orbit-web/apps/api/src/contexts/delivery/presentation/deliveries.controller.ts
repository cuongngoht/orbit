// DELIVERIES' ROUTES (0.8.2, the owner's; a mission's deliveries are also read with the mission):
//
//   GET  /api/deliveries?destinationId=&state=&cursor=&limit=   the account's deliveries, newest first, a page at a time
//   GET  /api/deliveries/:id                                     one delivery, its tries and exactly what it sends
//   POST /api/deliveries/:id/resolve                             { outcome: delivered | resend | cancel, reason } (If-Match):
//                                                                a person's word on a delivery, recorded with its reason
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Query, Req } from "@nestjs/common";
import type { DeliveryDetail, DeliveryPage, DeliveryView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { DeliveriesService } from "../application/deliveries.service.js";

@Controller("deliveries")
export class DeliveriesController {
  constructor(@Inject(DeliveriesService) private readonly deliveries: DeliveriesService) {}

  @Get()
  page(@Query() q: Record<string, unknown>): Promise<DeliveryPage> {
    return this.deliveries.page(ownerActor().command.orbitId, q);
  }

  @Get(":id")
  detail(@Param("id") id: string): Promise<DeliveryDetail> {
    return this.deliveries.detail(ownerActor().command.orbitId, id);
  }

  @Post(":id/resolve")
  @HttpCode(HttpStatus.OK)
  resolve(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<DeliveryView> {
    return this.deliveries.resolve(ownerActor(), id, body, expectedVersion(req));
  }
}
