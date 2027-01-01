// HOW AN EMPLOYEE STANDS, LOOKED UP (0.9.1, ADR 0069): who it is, what a person set it to, whether it may look for work and
// begin it at a moment, and its own day. Whoever looks for its work, judges what was found or begins it asks here, so that
// all of them go by one answer; whoever decides about anything of it holds its profile while they do.
import { Inject, Injectable } from "@nestjs/common";
import { usualAutonomySettings, type AutonomySettings, type AutonomyStandingView } from "@orbit-web/contracts";
import { standingOf, type AutonomyProfile } from "../domain/profile.js";
import { dayBegan } from "../domain/working-time.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile } from "../infrastructure/profiles.repository.js";

export interface Stand {
  e: EmployeeOfProfile;
  profile: AutonomyProfile | null;
  settings: AutonomySettings;
  // (null: its autonomy is off.)
  mode: AutonomySettings["mode"] | null;
  state: AutonomyStandingView;
  // Its own day: when it began, and when it is over.
  dayBegan: string;
  dayEnds: number;
}

// A day is never as long as this, and never half of it.
const INTO_THE_NEXT_MS = 30 * 3_600_000;

@Injectable()
export class Standings {
  constructor(@Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository) {}

  // (null: there is nobody of that name.) `hold`: nobody else changes its profile, or decides about work of it, until the
  // transaction ends.
  async of(orbitId: string, employeeId: string, now: number, hold = false): Promise<Stand | null> {
    const profile = await this.profiles.get(orbitId, employeeId, hold);
    const e = await this.profiles.employee(orbitId, employeeId);
    if (e === null) return null;
    const stopped = (await this.profiles.stop(orbitId)).since !== null;
    const settings = profile?.settings ?? usualAutonomySettings(await this.profiles.accountZone(orbitId));
    const began = dayBegan(settings.timezone, now);
    return {
      e, profile, settings, mode: profile?.enabled === true ? settings.mode : null, state: standingOf(profile, e, stopped, now), dayBegan: new Date(began).toISOString(), dayEnds: dayBegan(settings.timezone, began + INTO_THE_NEXT_MS),
    };
  }
}
