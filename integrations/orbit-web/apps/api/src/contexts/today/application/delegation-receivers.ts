// WHO COULD TAKE AN ITEM ON (Orbit Today, F5): the company's departments, each with what speaks for it, the mission templates
// there are, and whether the Software Factory could be handed a requirement. Read from whoever knows it -- the office, the
// access of its people, the reviews its leads owe -- and put in order by domain/delegation.ts. Nothing is asked of a model.
import { Inject, Injectable } from "@nestjs/common";
import { FACTORY_SYSTEM_KIND, type MissionTarget, type RepositoryCatalogEntry, type TodayDelegationChoices, type TodayDepartmentChoice, type TodayTemplateChoice } from "@orbit-web/contracts";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { readOf, registeredAt } from "../../../modules/employee-access/connector-access.js";
import { EffectiveAccessService, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { conflictWith } from "../../shared/domain.js";
import { MissionTemplatesService } from "../../work/application/mission-templates.service.js";
import { PendingReviewsQueries } from "../../work/application/pending-reviews.queries.js";
import { resolveMissionTarget } from "../../work/domain/target.js";
import { OrgReader } from "../../work/infrastructure/org.reader.js";
import { OfficeService } from "../../workforce/application/office.service.js";
import { localOf } from "../domain/day.js";
import { companyPlaceOf, placeTitle, ranked, type CompanyPlace } from "../domain/delegation.js";
import { itemKey } from "../domain/entry.js";
import type { ShownItem } from "./board.service.js";

type Office = Awaited<ReturnType<OfficeService["everyone"]>>;
type Department = Office["departments"][number];

// Where an item is, as the company names places: as the source that finds it does (null: a conversation).
export function placeOfItem({ record, sources }: ShownItem): CompanyPlace | null {
  const source = sources.find((s) => record.found.sources.includes(s.view.id));
  return source === undefined ? null : companyPlaceOf(source.view);
}

export const isRegistered = (catalog: readonly RepositoryCatalogEntry[], place: CompanyPlace): boolean => registeredAt(catalog, place.connector, place).length > 0;
export const mayRead = (map: AccessMap, place: CompanyPlace): boolean => readOf(map, place.connector, place).refusal === null;

@Injectable()
export class TodayReceivers {
  constructor(
    @Inject(OfficeService) private readonly office: OfficeService,
    @Inject(OrgReader) private readonly org: OrgReader,
    @Inject(PendingReviewsQueries) private readonly reviews: PendingReviewsQueries,
    @Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(AccessStore) private readonly store: AccessStore,
  ) {}

  async choices(orbitId: string, item: ShownItem, now: number): Promise<TodayDelegationChoices> {
    const office = await this.office.everyone(orbitId);
    if (office.office === null) throw conflictWith("office_not_set_up", "There is no company yet to give it to: activate it first.");
    const place = placeOfItem(item);
    const { timezone } = item.preferences;
    return {
      key: itemKey(item.record.found.id),
      day: localOf(timezone, now).day,
      timezone,
      place: place === null ? null : placeTitle(place),
      registered: place !== null && isRegistered(await this.store.catalog(orbitId), place),
      departments: await this.departmentsOf(orbitId, office, item, place),
      templates: (await this.templates.list(orbitId)).filter((t) => t.state === "active").map((t) => templateChoice(t, office)),
      factory: await this.factoryOf(orbitId, office, place),
      asOf: new Date(now).toISOString(),
    };
  }

  // The departments, the one that suits the item best first. The Software Factory is none of them: it takes requirements.
  async departments(orbitId: string, item: ShownItem): Promise<TodayDepartmentChoice[]> {
    return this.departmentsOf(orbitId, await this.office.everyone(orbitId), item, placeOfItem(item));
  }

  private async departmentsOf(orbitId: string, office: Office, { record: { found } }: ShownItem, place: CompanyPlace | null): Promise<TodayDepartmentChoice[]> {
    const maps = new Map((await this.access.ofBusinessDepartments(orbitId)).map((d) => [d.departmentId, d.map]));
    const owed = await this.reviews.owedByDepartment(orbitId);
    const departments = [];
    for (const d of office.departments.filter((x) => x.systemKind === null)) {
      const map = maps.get(d.id);
      departments.push({
        id: d.id,
        name: d.name,
        responsibilities: d.responsibilities,
        ...(await this.receiving(orbitId, d)),
        fit: {
          reads: place === null ? null : map !== undefined && mayRead(map, place),
          open: d.counts.openMissions,
          executing: d.counts.executing,
          waiting: d.counts.waiting,
          reviews: owed.get(d.id) ?? 0,
        },
      });
    }
    return ranked([found.title, found.itemType ?? "", found.place], departments);
  }

  // Who receives a department's work now, or why nobody does: as giving it finds out.
  private async receiving(orbitId: string, d: Department): Promise<Pick<TodayDepartmentChoice, "manager" | "closed">> {
    const target: MissionTarget = { kind: "department", departmentId: d.id };
    const slot = await this.org.slot(orbitId, target, false);
    const to = resolveMissionTarget(target, slot);
    return { manager: slot.incumbent === null ? null : { employeeId: slot.incumbent.employeeId, name: slot.incumbent.employeeName }, closed: "code" in to ? to : null };
  }

  private async factoryOf(orbitId: string, office: Office, place: CompanyPlace | null): Promise<TodayDelegationChoices["factory"]> {
    const d = office.departments.find((x) => x.systemKind === FACTORY_SYSTEM_KIND);
    if (d === undefined) return { ready: false, reads: false };
    const map = await this.access.ofDepartment(orbitId, d.id);
    return { ready: (await this.receiving(orbitId, d)).closed === null, reads: place !== null && map !== null && mayRead(map, place) };
  }
}

function templateChoice(t: Awaited<ReturnType<MissionTemplatesService["list"]>>[number], office: Office): TodayTemplateChoice {
  const { target, title, goal, inputSchema } = t.document;
  const name = target.kind === "department" ? office.departments.find((d) => d.id === target.departmentId)?.name : target.kind === "employee" ? office.employees.find((e) => e.id === target.employeeId)?.name : office.ceo?.name;
  return { id: t.id, name: t.name, revision: t.revision, title, goal, target: { kind: target.kind, name: name ?? null }, inputSchema };
}
