// The company's and its departments' access settings (0.8.2), read and changed by a signed-in person of the account:
//   GET  /api/company/access                  the resources, the company's rules, the catalog
//   PUT  /api/company/access                  its rules (defaults, ceilings, mandatory restrictions, protected branches)
//   GET  /api/company/repositories            the repositories the company registered (archived ones too)
//   POST /api/company/repositories            register one, as its connector lists it now (grants nobody anything)
//   DELETE /api/company/repositories/:id      archive one (nobody holds it; its rules go)
//   GET  /api/departments/:id/access          a department's rules, what its employees hold through it, its mailboxes
//   PUT  /api/departments/:id/access          change them
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Post, Put } from "@nestjs/common";
import type { CompanyAccess, DepartmentAccess, RepositoryCatalogEntry } from "@orbit-web/contracts";
import { assertPerson, ownerActor } from "../../contexts/shared/application/commands.js";
import { AccessSettingsService } from "./access-settings.service.js";

@Controller()
export class AccessSettingsController {
  constructor(@Inject(AccessSettingsService) private readonly settings: AccessSettingsService) {}

  @Get("company/access")
  company(): Promise<CompanyAccess> {
    return this.settings.company(ownerActor().command.orbitId);
  }

  @Put("company/access")
  setCompany(@Body() body: unknown): Promise<CompanyAccess> {
    const actor = ownerActor();
    assertPerson(actor, "sets what the company's employees may use");
    return this.settings.setCompany(actor, body);
  }

  @Get("company/repositories")
  async repositories(): Promise<{ repositories: RepositoryCatalogEntry[] }> {
    return { repositories: await this.settings.repositories(ownerActor().command.orbitId) };
  }

  @Post("company/repositories")
  @HttpCode(HttpStatus.CREATED)
  register(@Body() body: unknown): Promise<RepositoryCatalogEntry> {
    const actor = ownerActor();
    assertPerson(actor, "registers the company's repositories");
    return this.settings.register(actor, body);
  }

  @Delete("company/repositories/:id")
  archive(@Param("id") id: string): Promise<RepositoryCatalogEntry> {
    const actor = ownerActor();
    assertPerson(actor, "archives the company's repositories");
    return this.settings.archive(actor, id);
  }

  @Get("departments/:id/access")
  department(@Param("id") id: string): Promise<DepartmentAccess> {
    return this.settings.department(ownerActor().command.orbitId, id);
  }

  @Put("departments/:id/access")
  setDepartment(@Param("id") id: string, @Body() body: unknown): Promise<DepartmentAccess> {
    const actor = ownerActor();
    assertPerson(actor, "sets what a department's employees may use");
    return this.settings.setDepartment(actor, id, body);
  }
}
