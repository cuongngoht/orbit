// WHAT A COMPANY LEAVES ITS EMPLOYEES' OWN WORK, AS A PERSON SETS IT (0.9.1, ADR 0069): what is kept of its capacity for the
// people who ask for something, for reviews and for the Software Factory; how many runs an AI connection has before such work
// joins them no more; and what everybody together, or a department, may begin and work in a day.
//
// It switches nobody on, and lets nobody do more than they might: it only ever takes away from what each employee is set to.
// What is at work stays at work; what waits for a place goes by what is set from then on.
//
// What is used of it is read from the work itself (execution's own-work.reader.ts, own-use.reader.ts). Of what it cost only what
// an AI's CLI said is added up, and how many said nothing is said beside it: nothing here is an estimate.
import { Inject, Injectable } from "@nestjs/common";
import { checkCompanyAutonomy, type CompanyAutonomySettings, type CompanyAutonomyView, type OwnWorkAmounts, type OwnWorkUse } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { ResourcesService } from "../../execution/application/resources.service.js";
import { keptFrom, ownShare, together, type OwnHeld } from "../../execution/domain/own-work.js";
import { OwnWorkReader } from "../../execution/infrastructure/own-work.reader.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { stale, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { OwnWorkUsed } from "../domain/limits.js";
import { CompanySettingsRepository } from "../infrastructure/company-settings.repository.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { OwnUseReader } from "../infrastructure/own-use.reader.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { CompanyUse } from "./company-use.js";

const COMMAND = "autonomy.company.save";
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const amountsOf = ({ running: runs, ...amounts }: OwnHeld): OwnWorkAmounts => ({ ...amounts, runs });
const useOf = ({ atWork, startedToday, minutes }: OwnWorkUsed): OwnWorkUse => ({ atWork, startedToday, minutesToday: Math.round(minutes.worked) });
const said = ({ kept, limits, departments }: CompanyAutonomySettings): string =>
  `${keptFrom(kept)}% kept, ${Object.values(limits).some((x) => x !== null) ? "limited together" : "no limit together"}, ${departments.length} department${departments.length === 1 ? "" : "s"} limited`;

@Injectable()
export class CompanyAutonomyService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(CompanySettingsRepository) private readonly company: CompanySettingsRepository,
    @Inject(CompanyUse) private readonly together: CompanyUse,
    @Inject(OwnUseReader) private readonly use: OwnUseReader,
    @Inject(OwnWorkReader) private readonly own: OwnWorkReader,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async view(orbitId: string): Promise<CompanyAutonomyView> {
    const { settings, problems, version, updatedAt, updatedBy } = await this.company.get(orbitId);
    const today = await this.together.today(orbitId, this.clock.now().getTime());
    const [capacity, cost, departments, connections] = await Promise.all([
      this.capacity(orbitId, settings),
      this.use.cost(orbitId, today.dayBegan),
      this.profiles.departments(orbitId),
      this.own.connections([orbitId]),
    ]);
    return {
      settings,
      problems,
      capacity,
      use: useOf(today.all),
      cost,
      departments: departments.map(({ id, name }) => ({ departmentId: id, name, ...useOf(today.of(id)) })),
      connections: (connections.get(orbitId) ?? []).map(({ id, label, running, own, limitedUntil }) => ({
        connectionId: id, label, running, own, limited: limitedUntil === null ? null : { until: limitedUntil, words: "Its provider said there is no more for now: what employees begin by themselves waits until there is." },
      })),
      dayEnds: new Date(today.dayEnds).toISOString(),
      version,
      updatedAt,
      updatedBy,
    };
  }

  async save(actor: Actor, body: unknown, expected: number): Promise<CompanyAutonomyView> {
    const settings = accepted(checkCompanyAutonomy(body));
    assertPerson(actor, "sets what employees' own work may have together");
    const { orbitId } = actor.command;
    await this.governance.command(actor, COMMAND, orbitId, async () => {
      await this.governance.authorize(actor, "autonomy.configure", orbitId, { subject: orbitId });
      const kept = await this.company.get(orbitId, true);
      if (kept.version !== expected) throw stale("What the company leaves its employees' own work was changed since you read it: look at it as it is now.", { version: kept.version });
      if (kept.version > 0 && kept.problems.length === 0 && same(kept.settings, settings)) return;
      await this.areThere(orbitId, settings);
      const at = this.clock.now().toISOString();
      const saved = await this.company.save(orbitId, settings, kept.version, actor.command.actor, at);
      // (What waits to begin is asked about again; what waits for a place is asked about every time places are given out.)
      await this.occurrences.wake(orbitId, {}, ["READY"], at);
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, COMMAND, "office", orbitId, saved.version, said(settings));
    });
    return this.view(orbitId);
  }

  // ---- inside --------------------------------------------------------------------------------------------------------

  private async areThere(orbitId: string, { departments }: CompanyAutonomySettings): Promise<void> {
    const known = new Set((await this.profiles.departments(orbitId)).map((d) => d.id));
    const gone = departments.filter((d) => !known.has(d.departmentId));
    if (gone.length > 0) throw unprocessable("department_unknown", `${gone.length === 1 ? "A department" : `${gone.length} departments`} named here ${gone.length === 1 ? "is" : "are"} not in your company any more: look at the list again.`, { departments: gone.map((d) => d.departmentId) });
  }

  // The most its own work may hold together, and what it holds now.
  private async capacity(orbitId: string, { kept }: CompanyAutonomySettings): Promise<CompanyAutonomyView["capacity"]> {
    const b = await this.resources.budget(orbitId);
    const { usable } = await this.resources.capacity();
    const share = ownShare({ cpuMillis: Math.min(b.cpuMillis, usable.cpuMillis), memoryMiB: Math.min(b.memoryMiB, usable.memoryMiB), storageMiB: b.storageMiB, maxConcurrent: b.maxConcurrent }, keptFrom(kept));
    const held = (await this.own.held()).get(orbitId) ?? together([]);
    return { most: amountsOf(share), held: amountsOf({ ...held, storageMiB: (await this.own.storage([orbitId])).get(orbitId) ?? 0 }) };
  }
}
