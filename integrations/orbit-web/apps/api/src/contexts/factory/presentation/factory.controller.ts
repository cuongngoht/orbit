// SOFTWARE FACTORY HTTP ROUTES (Factory context, presentation; ADR 0065 §6):
// All routes are authenticated under /api and owner-only for mutations.
//   GET   /api/factory/readiness   Live readiness of built-in SOFTWARE_FACTORY & single engineer
//   POST  /api/factory/provision   Owner-only idempotent provisioning for compatible companies
//   POST  /api/factory/engineer    Owner explicit setup of the single permanent engineer
//   PATCH /api/factory/engineer    Owner runtime/model/effort/resource reconfiguration (If-Match)
//   POST  /api/factory/suspend     Owner suspension (stops new work, settles attempt, closes tool door)
//   POST  /api/factory/resume      Owner explicit resumption
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Patch, Post, Req } from "@nestjs/common";
import type { FactoryProvisionResult, FactoryReadinessView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { FactoryProvisioningService } from "../application/factory-provisioning.service.js";

@Controller("factory")
export class FactoryController {
  constructor(@Inject(FactoryProvisioningService) private readonly provisioning: FactoryProvisioningService) {}

  @Get("readiness")
  readiness(): Promise<FactoryReadinessView> {
    return this.provisioning.readiness(ownerActor().command.orbitId);
  }

  @Post("provision")
  @HttpCode(HttpStatus.OK)
  provision(): Promise<FactoryProvisionResult> {
    return this.provisioning.provision(ownerActor());
  }

  @Post("engineer")
  @HttpCode(HttpStatus.CREATED)
  setupEngineer(@Body() body: unknown): Promise<FactoryReadinessView> {
    return this.provisioning.setupEngineer(ownerActor(), body);
  }

  @Patch("engineer")
  updateEngineer(@Body() body: unknown, @Req() req: Request): Promise<FactoryReadinessView> {
    return this.provisioning.updateEngineer(ownerActor(), body, expectedVersion(req));
  }

  @Post("suspend")
  @HttpCode(HttpStatus.OK)
  suspend(@Body() body: unknown): Promise<FactoryReadinessView> {
    return this.provisioning.suspend(ownerActor(), body);
  }

  @Post("resume")
  @HttpCode(HttpStatus.OK)
  resume(@Body() body: unknown): Promise<FactoryReadinessView> {
    return this.provisioning.resume(ownerActor(), body);
  }
}
