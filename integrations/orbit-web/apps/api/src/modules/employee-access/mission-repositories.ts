// A MISSION'S REPOSITORIES (0.8.2): each one a repository the company REGISTERED (its catalog), held when the work is given
// to what the access resolver lets read it -- the employee the work is given to, or, for work its receiver passes on, the
// departments it may pass it to (a department's work: that department; an appointed manager's: the department it
// manages; the CEO's: any department in office) -- at the branch asked (else the repository's default), kept in
// workforce.mission_repositories, and read back. What is kept names a repository, never a grant: each attempt is held
// again, at its start, to what ITS employee may read then (its managed copies: managed-repositories.service.ts), and the access watch stops an attempt
// whose repository is no longer its employee's to read.
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { ACCESS_CONNECTOR_LABELS, branchAllowed, type MissionRepositoryOffer, type MissionRepositoryRequest, type RepositoryCatalogEntry } from "@orbit-web/contracts";
import { ApiError } from "../../common/errors.js";
import type { ConnectorRefusals, MissionRepositories, MissionRepository, RepositoryHolders } from "../../contexts/work/application/mission-repositories.port.js";
import { SourcesService } from "../sources/sources.module.js";
import { AccessStore } from "./access.store.js";
import { EffectiveAccessService, readable, type AccessMap } from "./effective-access.service.js";

const repositoryOf = (entry: RepositoryCatalogEntry, branch: string | null): MissionRepository => ({ repositoryId: entry.id, source: entry.source, id: entry.externalId, fullName: entry.fullName, owner: entry.owner, project: entry.project, name: entry.name, branch });

// Whether one holder's map lets the repository be read at that branch (null: the default branch, which must then be known
// where the holder may read only some branches).
export function readsAt(map: AccessMap, entryId: string, branch: string | null): boolean {
  const held = map.repositories.find((r) => r.entry.id === entryId);
  if (held === undefined || !readable(held.access)) return false;
  return branch === null ? held.access.branches.length === 0 : branchAllowed(held.access, branch);
}

@Injectable()
export class MissionRepositoryGrants implements MissionRepositories {
  constructor(
    @Inject(AccessStore) private readonly store: AccessStore,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(SourcesService) private readonly sources: SourcesService,
  ) {}

  // The connector must still list each of them: an attempt clones it through the connector's sign-in.
  async refusals(orbitId: string, asked: readonly MissionRepositoryRequest[]): Promise<ConnectorRefusals> {
    const against = new Map<string, Error>();
    for (const r of asked) {
      const entry = await this.store.entryOf(orbitId, r.source, r.id);
      if (entry === null || entry.archivedAt !== null) continue;
      await this.sources.authorized(entry.source, entry.externalId).catch((err: unknown) => against.set(entry.id, err instanceof Error ? err : new Error(String(err))));
    }
    return against;
  }

  async resolve(orbitId: string, employeeId: string, asked: readonly MissionRepositoryRequest[], via: RepositoryHolders, against: ConnectorRefusals): Promise<MissionRepository[]> {
    if (asked.length === 0) return [];
    const maps = await this.holders(orbitId, employeeId, via);
    const out: MissionRepository[] = [];
    for (const r of asked) {
      const label = ACCESS_CONNECTOR_LABELS[r.source];
      const entry = await this.store.entryOf(orbitId, r.source, r.id);
      if (entry === null || entry.archivedAt !== null) throw new ApiError(HttpStatus.FORBIDDEN, "repository_not_registered", `${r.id} is not a repository the company registered on ${label}: a person registers it (Office → Company settings → Repositories) and lets its departments use it first.`);
      const branch = r.branch ?? entry.defaultBranch;
      if (!maps.some((m) => readsAt(m, entry.id, branch))) {
        const who = via === "all" ? "Neither this employee nor any department may" : via.length > 0 ? "Neither this employee nor the department it passes the work to may" : "This employee may not";
        throw new ApiError(HttpStatus.FORBIDDEN, "repository_not_granted", `${who} read ${entry.fullName}${branch === null ? "" : ` at ${branch}`}: change that in its department's access (or the employee's own Access page) first.`);
      }
      const refusal = against.get(entry.id);
      if (refusal !== undefined) throw refusal;
      out.push(repositoryOf(entry, r.branch));
    }
    return out;
  }

  async offered(orbitId: string, employeeId: string, via: RepositoryHolders = []): Promise<MissionRepositoryOffer[]> {
    const catalog = await this.store.catalog(orbitId);
    if (catalog.length === 0) return [];
    const [own, ...departments] = await this.holderMaps(orbitId, employeeId, via);
    const out: MissionRepositoryOffer[] = [];
    for (const entry of catalog) {
      const readableBy = own !== null && readsAt(own, entry.id, entry.defaultBranch) ? "employee" : departments.some((m) => m !== null && readsAt(m, entry.id, entry.defaultBranch)) ? "department" : null;
      if (readableBy !== null) out.push({ source: entry.source, id: entry.externalId, fullName: entry.fullName, defaultBranch: entry.defaultBranch, readableBy });
    }
    return out;
  }

  async readersOf(orbitId: string, missionId: string, employeeIds: readonly string[]): Promise<{ repositories: string[]; readers: ReadonlySet<string> }> {
    const brought = await this.store.missionRepositories(orbitId, missionId);
    const maps = brought.length === 0 ? new Map<string, { map: AccessMap }>() : await this.access.ofEmployees(orbitId, employeeIds);
    const reads = (map: AccessMap): boolean => brought.some((r) => readsAt(map, r.entry.id, r.branch ?? r.entry.defaultBranch));
    return { repositories: brought.map((r) => r.entry.fullName), readers: new Set([...maps].flatMap(([id, { map }]) => (reads(map) ? [id] : []))) };
  }

  async keep(orbitId: string, missionId: string, repositories: readonly MissionRepository[], by: string): Promise<void> {
    await this.store.keepMissionRepositories(orbitId, missionId, repositories.map((r) => ({ repositoryId: r.repositoryId, branch: r.branch })), by);
  }

  async of(orbitId: string, missionId: string): Promise<MissionRepository[]> {
    return (await this.store.missionRepositories(orbitId, missionId)).map((r) => repositoryOf(r.entry, r.branch));
  }

  // Whose access the repositories are held to: the employee's own, and the departments' the work may be passed to.
  private async holders(orbitId: string, employeeId: string, via: RepositoryHolders): Promise<AccessMap[]> {
    return (await this.holderMaps(orbitId, employeeId, via)).filter((m): m is AccessMap => m !== null);
  }

  // The employee's own map first (null: it holds nothing now), then each department's.
  // When `via === "all"` (CEO routing), built-in system departments (SOFTWARE_FACTORY) are excluded so Factory-only
  // repository grants never make an ordinary CEO mission admissible (ADR 0065 §5).
  private async holderMaps(orbitId: string, employeeId: string, via: RepositoryHolders): Promise<(AccessMap | null)[]> {
    const own = (await this.access.ofEmployee(orbitId, employeeId))?.map ?? null;
    const departments = via === "all" ? (await this.access.ofBusinessDepartments(orbitId)).map((d) => d.map) : await Promise.all(via.map((id) => this.access.ofDepartment(orbitId, id)));
    return [own, ...departments];
  }
}
