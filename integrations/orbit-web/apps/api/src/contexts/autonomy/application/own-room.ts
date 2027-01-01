// WHAT EMPLOYEES' OWN WORK MAY HAVE, FOR WHOEVER GIVES OUT PLACES (0.9.1, ADR 0069; execution/application/own-work-room.port.ts):
// what each company keeps and limits, and what is left of a day's minutes -- of whoever began the work, whoever of their team
// is at it; of their department's, and of the company's, where those are limited.
//
// Whoever asks gives out places one at a time, by the computer's time: what goes on is counted with all the time it was given,
// and what it gives out now with what it gives. What only waits is not counted here -- it is what is asked about.
import { Inject, Injectable } from "@nestjs/common";
import { usualAutonomySettings, type CompanyAutonomySettings } from "@orbit-web/contracts";
import type { OwnWorkRoom, OwnWorkWaiting } from "../../execution/application/own-work-room.port.js";
import type { MinutesLeft } from "../../execution/domain/own-work.js";
import { NO_MINUTES, type OwnMinutes } from "../domain/limits.js";
import { READING_MINUTES } from "../domain/reading.js";
import { dayBegan } from "../domain/working-time.js";
import { CompanySettingsRepository } from "../infrastructure/company-settings.repository.js";
import { OwnUseReader } from "../infrastructure/own-use.reader.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { CompanyUse } from "./company-use.js";

const budget = (most: number, { worked, running }: OwnMinutes, whose: string): MinutesLeft => ({
  most,
  left: most - worked - running,
  words: `${whose} used its ${most} minutes of today, or is using them: this starts once enough of them are free, or tomorrow.`,
});

@Injectable()
export class OwnRoom implements OwnWorkRoom {
  readonly questionMinutes = READING_MINUTES;

  constructor(
    @Inject(CompanySettingsRepository) private readonly company: CompanySettingsRepository,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(OwnUseReader) private readonly use: OwnUseReader,
    @Inject(CompanyUse) private readonly together: CompanyUse,
  ) {}

  settings(accounts: readonly string[]): Promise<Map<string, CompanyAutonomySettings>> {
    return this.company.of(accounts);
  }

  async minutes(runs: readonly OwnWorkWaiting[], now: number): Promise<{ from: Map<string, string[]>; left: Map<string, MinutesLeft> }> {
    const from = new Map<string, string[]>();
    const left = new Map<string, MinutesLeft>();
    for (const orbitId of new Set(runs.map((r) => r.orbitId))) {
      const of = runs.filter((r) => r.orbitId === orbitId);
      const began = await this.use.beginners(orbitId, of.flatMap((r) => r.missionId ?? []));
      const whose = (r: OwnWorkWaiting): string => (r.missionId === null ? r.employeeId : (began.get(r.missionId) ?? r.employeeId));
      const ids = [...new Set(of.map(whose))];
      await this.ofEmployees(orbitId, ids, now, left);
      const department = await this.ofCompany(orbitId, ids, now, left);
      for (const r of of) from.set(r.runId, [`employee:${whose(r)}`, `department:${department.get(whose(r)) ?? ""}`, `company:${orbitId}`].filter((id) => left.has(id)));
    }
    return { from, left };
  }

  // Each of these employees' own day.
  private async ofEmployees(orbitId: string, ids: readonly string[], now: number, left: Map<string, MinutesLeft>): Promise<void> {
    const zone = await this.profiles.accountZone(orbitId);
    const kept = await this.profiles.all(orbitId, ids);
    const settings = new Map(ids.map((id) => [id, kept.get(id)?.settings ?? usualAutonomySettings(zone)]));
    const minutes = await this.use.minutes(orbitId, [...settings].map(([id, s]) => ({ id, dayBegan: new Date(dayBegan(s.timezone, now)).toISOString() })), new Date(now).toISOString());
    for (const [id, s] of settings) left.set(`employee:${id}`, budget(s.limits.dailyMinutes, minutes.get(id) ?? NO_MINUTES, "What its employee begins by itself"));
  }

  // Their departments' and the company's, where any of these is limited; and which department each of them belongs to.
  private async ofCompany(orbitId: string, ids: readonly string[], now: number, left: Map<string, MinutesLeft>): Promise<Map<string, string | null>> {
    const { limits, departments } = (await this.company.of([orbitId])).get(orbitId) as CompanyAutonomySettings;
    const limited = departments.filter((d) => d.dailyMinutes !== null);
    if (limits.dailyMinutes === null && limited.length === 0) return new Map();
    const today = await this.together.today(orbitId, now);
    for (const d of limited) left.set(`department:${d.departmentId}`, budget(d.dailyMinutes as number, today.of(d.departmentId).minutes, "What its department begins by itself"));
    if (limits.dailyMinutes !== null) left.set(`company:${orbitId}`, budget(limits.dailyMinutes, today.all.minutes, "What your employees begin by themselves"));
    return new Map((await this.profiles.employees(orbitId, ids)).map((e) => [e.id, e.departmentId]));
  }
}
