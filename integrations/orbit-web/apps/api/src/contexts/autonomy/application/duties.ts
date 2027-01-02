// WHAT EMPLOYEES LOOK AFTER, TOLD TO WHOEVER CHOOSES WHO DOES A PART (Work's port, standing-duties.port.ts): the names of what
// is switched on for somebody whose autonomy is on, and the repositories each names. Nothing else of it is anybody's to read.
import { Inject, Injectable } from "@nestjs/common";
import type { StandingDuties, StandingDuty } from "../../work/application/standing-duties.port.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";

@Injectable()
export class Duties implements StandingDuties {
  constructor(
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
  ) {}

  async of(orbitId: string, employeeIds: readonly string[]): Promise<ReadonlyMap<string, StandingDuty[]>> {
    const on = [...(await this.profiles.all(orbitId, employeeIds)).values()].filter((p) => p.enabled).map((p) => p.employeeId);
    const out = new Map<string, StandingDuty[]>();
    for (const r of await this.responsibilities.enabledOf(orbitId, on)) out.set(r.employeeId, [...(out.get(r.employeeId) ?? []), { name: r.document.name, repositories: r.document.resources.repositories }]);
    return out;
  }
}
