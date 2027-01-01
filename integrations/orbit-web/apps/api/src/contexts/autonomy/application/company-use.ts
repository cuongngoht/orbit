// WHAT EVERYBODY OF A COMPANY BEGAN BY THEMSELVES, TOGETHER (0.9.1, ADR 0069): on the company's own day, all of them and
// department by department. Who an employee belongs to is where they are now: what they began goes with them.
import { Inject, Injectable } from "@nestjs/common";
import { NO_MINUTES, type OwnWorkUsed } from "../domain/limits.js";
import { dayBegan, dayEnds } from "../domain/working-time.js";
import { OwnUseReader } from "../infrastructure/own-use.reader.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";

const NOTHING: OwnWorkUsed = { startedToday: 0, atWork: 0, minutes: NO_MINUTES };

const sum = (all: readonly OwnWorkUsed[]): OwnWorkUsed =>
  all.reduce((t, u) => ({
    startedToday: t.startedToday + u.startedToday,
    atWork: t.atWork + u.atWork,
    minutes: { worked: t.minutes.worked + u.minutes.worked, running: t.minutes.running + u.minutes.running, waiting: t.minutes.waiting + u.minutes.waiting },
  }), NOTHING);

export interface Together {
  dayBegan: string;
  dayEnds: number;
  all: OwnWorkUsed;
  of(departmentId: string): OwnWorkUsed;
}

@Injectable()
export class CompanyUse {
  constructor(
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(OwnUseReader) private readonly use: OwnUseReader,
  ) {}

  async today(orbitId: string, now: number): Promise<Together> {
    const zone = await this.profiles.accountZone(orbitId);
    const began = new Date(dayBegan(zone, now)).toISOString();
    const used = await this.use.company(orbitId, began, new Date(now).toISOString());
    return { dayBegan: began, dayEnds: dayEnds(zone, now), all: sum(used), of: (departmentId) => sum(used.filter((u) => u.departmentId === departmentId)) };
  }
}
