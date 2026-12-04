// DELIVERIES' ROUTES (0.8.2, the owner's; a mission's deliveries are read with the mission):
//
//   POST /api/deliveries/:id/resolve    { outcome: delivered | resend, reason }: a person's word on a delivery no channel
//                                       could prove
import { Body, Controller, HttpCode, HttpStatus, Inject, Param, Post } from "@nestjs/common";
import type { DeliveryView } from "@orbit-web/contracts";
import { ownerActor } from "../../shared/application/commands.js";
import { DeliveriesService } from "../application/deliveries.service.js";

@Controller("deliveries")
export class DeliveriesController {
  constructor(@Inject(DeliveriesService) private readonly deliveries: DeliveriesService) {}

  @Post(":id/resolve")
  @HttpCode(HttpStatus.OK)
  resolve(@Param("id") id: string, @Body() body: unknown): Promise<DeliveryView> {
    return this.deliveries.resolve(ownerActor(), id, body);
  }
}
