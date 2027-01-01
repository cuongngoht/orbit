// WHAT WORK THAT BEGAN BY ITSELF WAS GIVEN (0.9.1, ADR 0069), for whoever decides what one of its attempts may use: what its
// responsibility says by name, as it stood when the work began. It adds nothing its employee does not hold -- that is asked
// where it is used -- and work of any other origin was given nothing here.
import { Inject, Injectable } from "@nestjs/common";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import type { DatabasesGiven } from "../../../modules/db-intelligence/databases-given.port.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";

@Injectable()
export class OwnWork implements DatabasesGiven {
  constructor(@Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository) {}

  async databasesOf(orbitId: string, { missionId }: Pick<RunToolScope, "missionId">): Promise<readonly string[]> {
    return (await this.responsibilities.behind(orbitId, missionId))?.document.resources.databases ?? [];
  }
}
