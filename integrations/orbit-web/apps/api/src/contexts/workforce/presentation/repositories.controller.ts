// GOVERNANCE → AN EMPLOYEE'S MANAGED REPOSITORIES (0.8.2, P13): the copies of the company's repositories an employee keeps
// across its missions, looked at, synced and removed (ManagedRepositoriesService). The owner's routes (the session's
// account; a sync and a removal carry the session's CSRF token).
//
//   GET     /api/employees/:id/repositories                  each line: state, branch, revisions, ahead/behind, storage,
//                                                            authorization, provenance, promoted versions, last error
//   POST    /api/employees/:id/repositories/:repoId/sync     every line of it synced with its upstream now
//   DELETE  /api/employees/:id/repositories/:repoId          the copy removed from the employee's volume, verified, and its
//                                                            rows with it (a person's only)
import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Post } from "@nestjs/common";
import type { EmployeeRepositories } from "@orbit-web/contracts";
import { ownerActor } from "../../shared/application/commands.js";
import { ManagedRepositoriesService } from "../application/managed-repositories.service.js";

@Controller()
export class RepositoriesController {
  constructor(@Inject(ManagedRepositoriesService) private readonly repositories: ManagedRepositoriesService) {}

  @Get("employees/:id/repositories")
  list(@Param("id") id: string): Promise<EmployeeRepositories> {
    return this.repositories.list(ownerActor(), id);
  }

  @Post("employees/:id/repositories/:repoId/sync")
  @HttpCode(HttpStatus.OK)
  sync(@Param("id") id: string, @Param("repoId") repoId: string): Promise<EmployeeRepositories> {
    return this.repositories.syncNow(ownerActor(), id, repoId);
  }

  @Delete("employees/:id/repositories/:repoId")
  remove(@Param("id") id: string, @Param("repoId") repoId: string): Promise<EmployeeRepositories> {
    return this.repositories.remove(ownerActor(), id, repoId);
  }
}
