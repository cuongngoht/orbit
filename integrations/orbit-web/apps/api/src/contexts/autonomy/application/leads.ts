// WHO AN EMPLOYEE COULD GIVE PARTS OF ITS OWN WORK TO (0.9.1, ADR 0069), department by department: by the one rule of who gives
// work to whom (Work: domain/authority.ts), as things are now. Nothing is decided here. When it gives a part, the same is asked
// again, and the account's policy and a person's yes with it.
import { Inject, Injectable } from "@nestjs/common";
import { EffectiveAccessService, readable } from "../../../modules/employee-access/effective-access.service.js";
import { delegationScope, scopeIsEmpty, type AuthorityFacts } from "../../work/domain/authority.js";
import { OrgReader } from "../../work/infrastructure/org.reader.js";
import type { LedDepartment } from "../domain/fitness.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";

@Injectable()
export class Leads {
  constructor(
    @Inject(OrgReader) private readonly org: OrgReader,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
  ) {}

  // Whether there is anybody it gives work to.
  async any(orbitId: string, employeeId: string): Promise<boolean> {
    return !scopeIsEmpty(delegationScope(await this.facts(orbitId, employeeId)));
  }

  // Each of these departments, in their order (one that is not there any more is left out), and which of these repositories
  // nobody there could read.
  async of(orbitId: string, employeeId: string, ids: readonly string[], repositories: readonly string[] = []): Promise<LedDepartment[]> {
    if (ids.length === 0) return [];
    const [facts, there] = await Promise.all([this.facts(orbitId, employeeId), this.profiles.departmentsNamed(orbitId, ids)]);
    const found = there.map((d) => ({ d, ...inDepartment(facts, d.id) }));
    const reads = repositories.length === 0 ? new Map<string, Reads>() : await this.reads(orbitId, [...new Set(found.flatMap((x) => x.reach))], repositories);
    return ids.flatMap((id) => found.filter((x) => x.d.id === id)).map(({ d, theirs, through, direct, reach }) => ({
      id: d.id, name: d.name, factory: d.factory, theirs, through, people: direct.length,
      unread: reach.length === 0 ? [] : [...reads.values()].filter((r) => !reach.some((e) => r.by.has(e))).map((r) => r.name),
    }));
  }

  private facts(orbitId: string, employeeId: string): Promise<AuthorityFacts> {
    return this.org.authority(orbitId, employeeId, [], null);
  }

  // Each of these repositories the company still has, and who of these people may read it.
  private async reads(orbitId: string, people: readonly string[], repositories: readonly string[]): Promise<Map<string, Reads>> {
    const out = new Map<string, Reads>();
    for (const [id, { map }] of await this.access.ofEmployees(orbitId, people)) {
      for (const r of map.repositories.filter((x) => repositories.includes(x.entry.id))) {
        const read = out.get(r.entry.id) ?? { name: r.entry.fullName, by: new Set<string>() };
        if (readable(r.access)) read.by.add(id);
        out.set(r.entry.id, read);
      }
    }
    return out;
  }
}

interface Reads {
  name: string;
  by: Set<string>;
}

// What of one department is its to give work to: who is given it (`direct`), and everybody it could come to in the end
// (`reach`: whoever manages a department gives it on to the people in it).
function inDepartment(f: AuthorityFacts, id: string): { theirs: boolean; through: boolean; direct: string[]; reach: string[] } {
  const scope = delegationScope(f);
  const members = f.working.filter((w) => w.departmentId === id && w.employeeId !== f.self).map((w) => w.employeeId);
  const named = scope.employees.filter((e) => members.includes(e.id)).map((e) => e.id);
  const led = scope.departments.find((d) => d.id === id);
  const manager = led?.manager?.employeeId ?? null;
  const manages = f.appointment?.role === "manager" && f.appointment.departmentId === id;
  const through = !manages && (led !== undefined || (f.appointment?.role === "ceo" && named.length === 0));
  return {
    theirs: manages || f.appointment?.role === "ceo" || led !== undefined || named.length > 0,
    through,
    direct: [...new Set([...named, ...(manager === null ? [] : [manager])])],
    reach: [...new Set([...named, ...(manager === null ? [] : [manager, ...members])])],
  };
}
