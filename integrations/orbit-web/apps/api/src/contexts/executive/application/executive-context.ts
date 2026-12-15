// WHAT THE CEO IS GIVEN TO DECIDE ON (Executive, application; 0.8.2). Read for one turn, before it runs -- the turn stays
// tool-less: nothing here is a tool the CEO could call, and nothing it says chooses what is read -- scoped by the turn's
// account alone, from the owners' own read models:
//
//   - the ACCEPTED records the owner's words find (records.repository.ts forCeo: published and internal only -- never a
//     restricted record, never an employee's desk), then the latest;
//   - the missions open, and the last ones that ended (the mission list);
//   - each department in office: what it is responsible for, its people with their titles and duties and what each is
//     doing now (the office), its manager and whether that appointment is suspended, what it may read and write (the
//     access resolver), its open missions and the reviews its leads owe, the last 30 days of its results (performance),
//     its active objectives and how many records it has;
//   - the repositories the company registered, and which departments may read and write each;
//   - the capacity now: the runs, CPU and memory held against the budget, what waits, the reviews owed, the AI
//     connections that can run employees.
//
// domain/context.ts turns these into bounded lines under labels, and the labels into what they name (kept on the turn).
import { Inject, Injectable } from "@nestjs/common";
import type { EmployeeCard, PerformanceMetrics, RepositoryCatalogEntry } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { EffectiveAccessService, readable, writable, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { readsAt } from "../../../modules/employee-access/mission-repositories.js";
import { ResourcesService } from "../../execution/application/resources.service.js";
import { ObjectivesRepository } from "../../objectives/infrastructure/objectives.repository.js";
import { PerformanceService } from "../../performance/application/performance.service.js";
import { RecordsRepository } from "../../records/infrastructure/records.repository.js";
import { MissionQueries } from "../../work/application/mission.queries.js";
import { OfficeService } from "../../workforce/application/office.service.js";
import { ConnectionsReader, employeeUse } from "../../workforce/infrastructure/connections.reader.js";
import { CONTEXT_LIMITS, contextOf, searchWords, tsQueryOf, type CapacityFact, type CeoContext, type ContextFacts, type DepartmentFact, type MissionFact, type RepositoryFact } from "../domain/context.js";
import { employeeState } from "./executive-reports.js";

// What a record line may quote of a record before domain/context.ts cuts it to its own bound.
const RECORD_TEXT = 2_000;
// How many of the missions given are the last ones that ended (the rest are open).
const ENDED_MISSIONS = 5;

const vcpu = (m: number): string => `${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 1)} vCPU`;

const branchesOf = (b: readonly (readonly string[])[]): string[] => [...new Set(b.flat())];

type Department = Awaited<ReturnType<OfficeService["everyone"]>>["departments"][number];

@Injectable()
export class ExecutiveContext {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeService) private readonly office: OfficeService,
    @Inject(MissionQueries) private readonly missions: MissionQueries,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(RecordsRepository) private readonly records: RecordsRepository,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(AccessStore) private readonly store: AccessStore,
    @Inject(PerformanceService) private readonly performance: PerformanceService,
    @Inject(ObjectivesRepository) private readonly objectives: ObjectivesRepository,
    @Inject(ConnectionsReader) private readonly connections: ConnectionsReader,
  ) {}

  // The lines and labels one turn is given, for what the owner asked in it.
  async of(orbitId: string, asked: readonly string[]): Promise<CeoContext> {
    return contextOf(await this.facts(orbitId, asked));
  }

  async facts(orbitId: string, asked: readonly string[]): Promise<ContextFacts> {
    // The budget first: its first read writes its row.
    const budget = await this.resources.budget(orbitId);
    const ops = await this.office.everyone(orbitId);
    // Built-in system departments (e.g. SOFTWARE_FACTORY) are never routable business departments in CEO context:
    // filter them BEFORE truncation and BEFORE computing repository readers/writers (ADR 0065 §5).
    const businessDepartments = ops.departments.filter((d) => d.systemKind === null);
    const departments = businessDepartments.slice(0, CONTEXT_LIMITS.departments);
    const maps = new Map((await this.access.ofBusinessDepartments(orbitId)).map((d) => [d.departmentId, d.map]));
    const catalog = (await this.store.catalog(orbitId)).slice(0, CONTEXT_LIMITS.repositories);
    const reviews = await this.reviewsOwed(orbitId);
    return {
      records: await this.recordFacts(orbitId, asked),
      missions: await this.missionFacts(orbitId),
      departments: await this.departmentFacts(orbitId, departments, ops.employees, maps, reviews),
      repositories: catalog.map((entry) => this.repositoryFact(entry, businessDepartments, maps)),
      capacity: await this.capacityFact(orbitId, budget, [...reviews.values()].reduce((n, x) => n + x, 0)),
    };
  }

  // ---- each kind of fact --------------------------------------------------------------------------------------------

  private async recordFacts(orbitId: string, asked: readonly string[]): Promise<ContextFacts["records"]> {
    const matched = CONTEXT_LIMITS.matched;
    return this.records.forCeo(orbitId, tsQueryOf(searchWords(asked)), { matched, latest: CONTEXT_LIMITS.records - matched, text: RECORD_TEXT });
  }

  private async missionFacts(orbitId: string): Promise<MissionFact[]> {
    const open = (await this.missions.list(orbitId, { state: "open" })).missions;
    const ended = (await this.missions.list(orbitId, { state: "closed" })).missions.slice(0, ENDED_MISSIONS);
    // The open ones first (the latest moved), the last ones that ended keeping their room.
    return [
      ...open.slice(0, CONTEXT_LIMITS.missions - ended.length).map((m): MissionFact => ({ id: m.id, title: m.title, state: "open", stage: m.assignment.state.toLowerCase().replace(/_/g, " "), responsible: m.assignment.employeeName, at: m.updatedAt })),
      ...ended.map((m): MissionFact => ({ id: m.id, title: m.title, state: m.state, stage: null, responsible: null, at: m.updatedAt })),
    ];
  }

  private async departmentFacts(orbitId: string, departments: readonly Department[], cards: readonly EmployeeCard[], maps: Map<string, AccessMap>, reviews: Map<string | null, number>): Promise<DepartmentFact[]> {
    const duties = await this.duties(orbitId);
    const objectives = (await this.objectives.list(orbitId, { state: "active", scope: "department" })).items;
    const records = new Map((await this.records.counts(orbitId)).byDepartment.map((d) => [d.departmentId, d.count]));
    const out: DepartmentFact[] = [];
    for (const d of departments) {
      const managerCard = d.manager === null ? undefined : cards.find((c) => c.id === d.manager?.employeeId);
      const people = cards.filter((c) => c.departmentId === d.id && c.kind !== "assistant" && c.id !== d.manager?.employeeId);
      const map = maps.get(d.id);
      out.push({
        id: d.id,
        name: d.name,
        responsibilities: d.responsibilities,
        manager: d.manager === null ? null : { name: d.manager.name, state: managerCard === undefined ? "not in the roster" : employeeState(managerCard), suspended: d.manager.state === "suspended" },
        members: people.map((c) => ({ name: c.name, title: c.title, duties: duties.get(c.id) ?? "", state: employeeState(c) })),
        access: (map?.repositories ?? []).filter((r) => readable(r.access)).map((r) => ({ repository: r.entry.fullName, mode: writable(r.access) ? ("READ_WRITE" as const) : ("READ_ONLY" as const), branches: branchesOf(r.access.branches) })),
        work: { open: d.counts.openMissions, executing: d.counts.executing, waiting: d.counts.waiting, reviews: reviews.get(d.id) ?? 0 },
        performance: this.performanceOf(await this.performance.measureScope(orbitId, { departmentId: d.id }, "30d")),
        objectives: objectives.filter((o) => o.departmentId === d.id).map((o) => ({ title: o.title, state: o.lastStatus === null ? "not measured yet" : o.lastStatus.replace(/_/g, " ") })),
        records: records.get(d.id) ?? 0,
      });
    }
    return out;
  }

  private performanceOf(m: PerformanceMetrics): DepartmentFact["performance"] {
    return { completionRate: m.completionRate, firstPassAcceptanceRate: m.firstPassAcceptanceRate, onTimeRate: m.onTimeRate, medianTurnaroundMs: m.medianTurnaroundMs, basis: m.basis };
  }

  // A registered repository, and the departments that may read it (at its default branch) and write it.
  private repositoryFact(entry: RepositoryCatalogEntry, departments: readonly Department[], maps: Map<string, AccessMap>): RepositoryFact {
    const reads = (d: Department): boolean => {
      const map = maps.get(d.id);
      return map !== undefined && readsAt(map, entry.id, entry.defaultBranch);
    };
    const writes = (d: Department): boolean => {
      const held = maps.get(d.id)?.repositories.find((r) => r.entry.id === entry.id);
      return held !== undefined && writable(held.access);
    };
    return { id: entry.id, source: entry.source, externalId: entry.externalId, fullName: entry.fullName, defaultBranch: entry.defaultBranch, readers: departments.filter(reads).map((d) => d.name), writers: departments.filter(writes).map((d) => d.name) };
  }

  private async capacityFact(orbitId: string, budget: Awaited<ReturnType<ResourcesService["budget"]>>, reviews: number): Promise<CapacityFact> {
    const reserved = await this.resources.reserved(orbitId);
    const waiting = await this.db.one("SELECT count(*)::int AS n FROM workforce.runs WHERE account_id = $1 AND state IN ('requested', 'waiting_for_resources')", [orbitId]);
    const connections = await this.connections.all(orbitId);
    return {
      running: reserved.running,
      maxConcurrent: budget.maxConcurrent,
      waiting: Number(waiting?.n ?? 0),
      cpu: `${vcpu(reserved.cpuMillis)} of ${vcpu(budget.cpuMillis)}`,
      memory: `${reserved.memoryMiB} of ${budget.memoryMiB} MiB`,
      reviews,
      connections: connections.map((c) => ({ name: c.label, usable: employeeUse(c).ready })),
    };
  }

  // ---- inside -------------------------------------------------------------------------------------------------------

  // What each department's employee's profile says its duties are (its profile in force).
  private async duties(orbitId: string): Promise<Map<string, string>> {
    const rows = await this.db.query(
      `SELECT e.id, p.profile ->> 'duties' AS duties FROM workforce.employees e
         JOIN workforce.employee_profiles p ON p.account_id = e.account_id AND p.employee_id = e.id AND p.revision = e.profile_revision
        WHERE e.account_id = $1 AND e.department_id IS NOT NULL AND e.employment NOT IN ('archived', 'deleted')`,
      [orbitId],
    );
    return new Map(rows.map((r) => [String(r.id), typeof r.duties === "string" ? r.duties : ""]));
  }

  // The parts handed in and waiting for their lead's decision, by the lead's department (null: a lead in none, the CEO).
  private async reviewsOwed(orbitId: string): Promise<Map<string | null, number>> {
    const rows = await this.db.query(
      `SELECT le.department_id, count(*)::int AS n FROM workforce.assignments p
         JOIN workforce.assignments l ON l.account_id = p.account_id AND l.id = p.parent_id
         JOIN workforce.employees le ON le.account_id = l.account_id AND le.id = l.employee_id
        WHERE p.account_id = $1 AND p.state = 'AWAITING_ACCEPTANCE'
        GROUP BY le.department_id`,
      [orbitId],
    );
    return new Map(rows.map((r) => [r.department_id === null ? null : String(r.department_id), Number(r.n)]));
  }
}
