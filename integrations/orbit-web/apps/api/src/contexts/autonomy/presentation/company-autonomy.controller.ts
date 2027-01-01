// WHAT A COMPANY LEAVES ITS EMPLOYEES' OWN WORK (0.9.1, ADR 0069). A change is a signed-in person's, the policy's to allow
// (`autonomy.configure`), made against the version it was read at, and recorded; it switches nobody on.
//
//   GET   /api/autonomy/company                       what is kept and limited, what is used of it, and of each AI connection
//   PUT   /api/autonomy/company       (If-Match)      all of it
//
// (`If-Match: "0"` while nobody has said anything: what is usual holds.)
import { Body, Controller, Get, Inject, Put, Req } from "@nestjs/common";
import type { CompanyAutonomyView } from "@orbit-web/contracts";
import type { Request } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { CompanyAutonomyService } from "../application/company-autonomy.service.js";

@Controller("autonomy/company")
export class CompanyAutonomyController {
  constructor(@Inject(CompanyAutonomyService) private readonly company: CompanyAutonomyService) {}

  @Get()
  view(): Promise<CompanyAutonomyView> {
    return this.company.view(ownerActor().command.orbitId);
  }

  @Put()
  save(@Body() body: unknown, @Req() req: Request): Promise<CompanyAutonomyView> {
    return this.company.save(ownerActor(), body, expectedVersion(req));
  }
}
