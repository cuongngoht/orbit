// WHETHER A CEO'S MISSION PLAN CAN BE GIVEN NOW (Executive, application; 0.8.2): the facts domain/plan.ts judges, read as
// the company stands -- each department the plan names (still in office, its manager's appointment and whether it is
// suspended, which of the mission's repositories it may read at the branch asked, as the access resolver says), each
// repository the mission brings (one the company registered?), and the missions still open (the same work given twice).
// Read when the CEO's answer is kept (the owner sees what stands in the way) and again when the owner gives the mission
// (what changed since is refused then). Availability is never read here: admission decides when work starts.
import { Inject, Injectable } from "@nestjs/common";
import { isMissionIntent, type ExecutiveIntent, type MissionRepositoryRequest, type PlanProblem } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { EffectiveAccessService } from "../../../modules/employee-access/effective-access.service.js";
import { readsAt } from "../../../modules/employee-access/mission-repositories.js";
import { planProblems, repositoryKey, type PlanFacts } from "../domain/plan.js";

// How many open missions a plan is compared with (the latest moved).
const OPEN_COMPARED = 500;

export interface PlannedMission {
  title: string;
  goal: string;
  repositories: readonly MissionRepositoryRequest[];
}

@Injectable()
export class ExecutivePlans {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AccessStore) private readonly store: AccessStore,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
  ) {}

  // What stands in the way of giving the mission of this plan now (none for an answer that plans no mission).
  async problems(orbitId: string, intent: ExecutiveIntent, mission: PlannedMission): Promise<PlanProblem[]> {
    if (!isMissionIntent(intent.kind)) return [];
    return planProblems(intent.kind, mission, await this.facts(orbitId, intent, mission.repositories));
  }

  private async facts(orbitId: string, intent: ExecutiveIntent, asked: readonly MissionRepositoryRequest[]): Promise<PlanFacts> {
    const entries = await Promise.all(asked.map(async (r) => ({ request: r, entry: await this.store.entryOf(orbitId, r.source, r.id) })));
    const registered = entries.filter((x) => x.entry !== null && x.entry.archivedAt === null);
    const rows = await this.db.query(
      `SELECT d.id, d.name, d.archived_at IS NULL AS live, d.system_kind,
              (SELECT a.state FROM workforce.appointments a WHERE a.account_id = d.account_id AND a.department_id = d.id AND a.role = 'manager' AND a.state IN ('active', 'suspended') LIMIT 1) AS manager
         FROM workforce.departments d WHERE d.account_id = $1 AND d.id = ANY($2::uuid[])`,
      [orbitId, intent.departments.map((d) => d.id)],
    );
    const departments: PlanFacts["departments"] = [];
    for (const planned of intent.departments) {
      const row = rows.find((r) => String(r.id) === planned.id);
      const live = row !== undefined && row.live === true;
      const systemKind = row?.system_kind === null || row?.system_kind === undefined ? null : String(row.system_kind);
      const map = live && systemKind === null ? await this.access.ofDepartment(orbitId, planned.id) : null;
      const reads = map === null ? [] : registered.filter((x) => x.entry !== null && readsAt(map, x.entry.id, x.request.branch ?? x.entry.defaultBranch)).map((x) => repositoryKey(x.request));
      const manager = row?.manager === "active" || row?.manager === "suspended" ? (row.manager as "active" | "suspended") : null;
      departments.push({ id: planned.id, name: row === undefined ? planned.name : String(row.name), live, systemKind, manager, reads });
    }
    const open = await this.db.query("SELECT id, title, goal FROM workforce.missions WHERE account_id = $1 AND state = 'open' AND origin_kind IS DISTINCT FROM 'check' ORDER BY updated_at DESC LIMIT $2", [orbitId, OPEN_COMPARED]);
    return {
      departments,
      repositories: entries.map((x) => ({ request: x.request, fullName: x.entry === null || x.entry.archivedAt !== null ? null : x.entry.fullName })),
      open: open.map((r) => ({ id: String(r.id), title: String(r.title), goal: String(r.goal) })),
    };
  }
}
