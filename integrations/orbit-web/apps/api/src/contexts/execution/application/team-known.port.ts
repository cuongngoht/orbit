// WHAT A LEAD IS TOLD OF THOSE IT MAY GIVE A PART TO (0.9.1): one line of each person and department it can name, from the
// office's own records, asked once as its attempt starts -- with what it starts with, never at each of its tools. Work
// answers it (work/application/team-facts.service.ts). With none bound a lead is told their names and titles, as before.
import type { AttemptRepository } from "./managed-repositories.port.js";

export const TEAM_KNOWN = Symbol("TEAM_KNOWN");

export interface TeamKnown {
  // By the id of each (one that nothing is said of is not in it). `repositories`: those its work brings along.
  // `mayKnow`: of these departments, those whose results the lead may be told of -- the policy in effect says.
  of(orbitId: string, assignmentId: string, repositories: readonly AttemptRepository[], mayKnow: (departmentIds: string[]) => Promise<string[]>): Promise<ReadonlyMap<string, string>>;
}
