// WHAT IS THERE FOR A RESPONSIBILITY, LOOKED UP (0.9.1, ADR 0069): what its document names, as it is now and as its employee
// holds it -- by the company's one resolver of access, the sources' own rows, the policy in effect -- and what that makes of
// it (domain/fitness.ts). Nothing is decided and nothing is written: whatever then happens is decided when it happens.
import { Inject, Injectable } from "@nestjs/common";
import { usualAutonomySettings, type AutonomyMode, type ResponsibilityDocument, type ResponsibilityProblem } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { EffectiveAccessService, readable, writable, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { ReadingRights } from "../../automation/application/reading-rights.js";
import { EventSourceRepository } from "../../automation/infrastructure/sources.repository.js";
import { ResourcesService } from "../../execution/application/resources.service.js";
import { unprocessable, type DomainError } from "../../shared/domain.js";
import { EmployeeEligibility } from "../../workforce/application/eligibility.js";
import { EmployeeRepository } from "../../workforce/infrastructure/repositories.js";
import { fitnessOf, type Fitness, type Held, type Surroundings } from "../domain/fitness.js";
import { cannotHave } from "../domain/profile.js";
import { CompanySettingsRepository } from "../infrastructure/company-settings.repository.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { EmployeePolicy, NOTHING_HELD } from "./employee-policy.js";
import { Leads } from "./leads.js";

type Access = AccessMap["repositories"][number]["access"];
const held = (id: string, name: string, access: Access): Held => ({ id, name, reads: readable(access), writes: writable(access) });

const heldOf = (m: AccessMap): Surroundings["held"] => ({
  repositories: m.repositories.map((r) => ({ ...held(r.entry.id, r.entry.fullName, r.access), source: r.entry.source })),
  mcpServers: m.mcpServers.map((x) => held(x.server.id, x.server.name, x.access)),
  databases: (m.databases ?? []).map((x) => held(x.database.id, x.database.name, x.access)),
  mailboxes: m.mailboxes.map((x) => held(x.connection.id, x.connection.mailbox, x.access)),
  teamsAccounts: m.teams.map((x) => held(x.connection.id, x.connection.account, x.access)),
});

export type TakenAs = { mode: AutonomyMode; backgroundAllowed: boolean } | null;

@Injectable()
export class ResponsibilityFitness {
  constructor(
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(ReadingRights) private readonly rights: ReadingRights,
    @Inject(EmployeePolicy) private readonly policy: EmployeePolicy,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(CompanySettingsRepository) private readonly company: CompanySettingsRepository,
    @Inject(Leads) private readonly leads: Leads,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // `started`: how many pieces of work it has begun, ever. (`set`: how its employee is taken to be set, where that is not how
  // they are.)
  async of(orbitId: string, e: EmployeeOfProfile, d: ResponsibilityDocument, started: number, set: TakenAs = null): Promise<Fitness> {
    const s = await this.surroundings(orbitId, e, d, started);
    return fitnessOf(d, { ...s, settings: { ...s.settings, ...set } });
  }

  // The refusal of what it cannot be `what` for: every reason `of` counts, and the first of them in words (null: none).
  async refusal(orbitId: string, e: EmployeeOfProfile, d: ResponsibilityDocument, started: number, what: "switched on" | "run", of: (p: ResponsibilityProblem) => boolean = () => true): Promise<DomainError | null> {
    const problems = (await this.of(orbitId, e, d, started)).problems.filter(of);
    const [first] = problems;
    return first === undefined ? null : unprocessable("responsibility_not_ready", `It cannot be ${what} as it is. ${first.words}${problems.length > 1 ? ` (And ${problems.length - 1} more.)` : ""}`, { problems });
  }

  private async surroundings(orbitId: string, e: EmployeeOfProfile, d: ResponsibilityDocument, started: number): Promise<Surroundings> {
    const { reviewerId } = d.verification;
    const { departments, repositories } = d.resources;
    const [profile, zone, access, above, sources, led, reviewer, begins, neverStarts, says] = await Promise.all([
      this.profiles.get(orbitId, e.id),
      this.profiles.accountZone(orbitId),
      this.access.ofEmployee(orbitId, e.id),
      this.profiles.above(orbitId, e),
      this.sources.named(orbitId, d.sources.flatMap((s) => (s.kind === "event_source" ? [s.sourceId] : []))),
      this.leads.of(orbitId, e.id, departments, d.actions.includes("repository.read") ? repositories : []),
      reviewerId === null ? null : this.profiles.employee(orbitId, reviewerId),
      this.policy.begins(orbitId, e),
      this.neverStarts(orbitId, e.id),
      Promise.all(d.actions.map(async (a) => [a, (await this.policy.atWork(orbitId, e, a, e.id, null)).policy] as const)),
    ]);
    return {
      employee: { id: e.id, name: e.name, role: e.role },
      above,
      on: profile?.enabled === true,
      settings: profile?.settings ?? usualAutonomySettings(zone),
      held: heldOf(access?.map ?? NOTHING_HELD),
      sources: await Promise.all(sources.map(async (s) => ({ ...s, unread: await this.rights.unread(orbitId, s, e) }))),
      departments: led,
      reviewer: reviewer === null ? null : { id: reviewer.id, name: reviewer.name, cannot: cannotHave(reviewer), works: reviewer.employment === "active" || reviewer.employment === "probation" },
      policy: { begins: begins.policy, actions: new Map(says) },
      neverStarts,
      started,
      now: this.clock.now().getTime(),
    };
  }

  // Said before anything is begun that would only wait for good.
  private async neverStarts(orbitId: string, employeeId: string): Promise<string | null> {
    const el = await this.eligibility.of(orbitId, employeeId, false);
    const profile = el === null ? null : await this.employees.resources(orbitId, employeeId, el.resourceRevision);
    if (el === null || profile === null) return null;
    const { kept } = (await this.company.get(orbitId)).settings;
    return (await this.resources.neverStartsByItself(orbitId, profile, el.execution.runtime, kept))?.reason ?? null;
  }
}
