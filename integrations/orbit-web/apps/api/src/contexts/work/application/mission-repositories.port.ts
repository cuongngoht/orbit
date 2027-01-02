// THE REPOSITORIES A MISSION BRINGS IN: each one a repository the company registered, held, when the work is given, to
// what the access resolver lets read it (its employee, or the departments the work may be passed to), kept with the
// mission, and read back for its attempts and its page. Bound by the composition (office.module.ts) to the
// employee-access module; with none bound, a mission brings no repository.
import type { MissionRepositoryOffer, MissionRepositoryRequest } from "@orbit-web/contracts";
import type { AttemptRepository } from "../../execution/application/managed-repositories.port.js";

export const MISSION_REPOSITORIES = Symbol("MISSION_REPOSITORIES");

// What an attempt brings in is what its mission names.
export type MissionRepository = AttemptRepository;

// The departments whose access may also let a mission bring a repository in, besides its employee's own: those its
// receiver may pass the work to ("all": the CEO's, any department in office).
export type RepositoryHolders = readonly string[] | "all";

// Why a repository's own connector does not let it be brought in now (it is signed out, it cannot be reached, it does not
// list the repository), by the company's id of the repository. One that is not here has nothing against it.
export type ConnectorRefusals = ReadonlyMap<string, Error>;

export interface MissionRepositories {
  // What the connectors have against the repositories asked, each asked now. That starts GitHub CLI or the Azure CLI, so it
  // is asked BEFORE a transaction opens, and nothing is refused here: what is said is handed to resolve(), which refuses in
  // its own order. One the company has not registered is not asked about.
  refusals(orbitId: string, asked: readonly MissionRepositoryRequest[]): Promise<ConnectorRefusals>;
  // Each repository asked, if the company registered it, its employee -- or one of the departments named -- may read it at
  // that branch and its connector had nothing against it; else refused, saying why. Each attempt is held again to what its
  // own employee may read.
  resolve(orbitId: string, employeeId: string, asked: readonly MissionRepositoryRequest[], via: RepositoryHolders, against: ConnectorRefusals): Promise<MissionRepository[]>;
  // What resolve() would let work given to that employee bring now, each at its default branch: every registered
  // repository its employee -- or one of the departments named -- may read, and whose access lets it.
  offered(orbitId: string, employeeId: string, via?: RepositoryHolders): Promise<MissionRepositoryOffer[]>;
  // What a mission brings, by its names, and which of these employees may read any of it now, at the branch it is brought at.
  readersOf(orbitId: string, missionId: string, employeeIds: readonly string[]): Promise<{ repositories: string[]; readers: ReadonlySet<string> }>;
  keep(orbitId: string, missionId: string, repositories: readonly MissionRepository[], by: string): Promise<void>;
  of(orbitId: string, missionId: string): Promise<MissionRepository[]>;
}
