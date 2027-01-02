// WHAT A LEAD IS TOLD OF THOSE IT MAY GIVE A PART TO (Work; 0.9.1), when its attempt starts: of each person one line, and of
// each department one, from what the office records anyway -- profiles, what people look after by themselves, the access
// resolver, accepted work, the roster, results. It decides nothing and widens nothing: who is in its scope is the domain's
// (authority.ts), and whether a part is taken is settled when it is given (team.service.ts). How people's results went is
// told of those a lead is over, as far as the policy in effect lets it read that, and of nobody else.
import { Inject, Injectable, Optional } from "@nestjs/common";
import { EffectiveAccessService, readable, writable, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import type { AttemptRepository } from "../../execution/application/managed-repositories.port.js";
import type { TeamKnown } from "../../execution/application/team-known.port.js";
import { OfficeService } from "../../workforce/application/office.service.js";
import type { AuthorityFacts, DelegationScope } from "../domain/authority.js";
import { KNOWN_PEOPLE, knownOf, knownOfDepartment, RESULT_DAYS, type KnownRepository, type KnownResults } from "../domain/team-facts.js";
import { AssignmentRepository } from "../infrastructure/repositories.js";
import { TeamFactsReader } from "../infrastructure/team-facts.reader.js";
import { STANDING_DUTIES, type StandingDuties, type StandingDuty } from "./standing-duties.port.js";
import { TeamService } from "./team.service.js";

// Everybody it is about: who it may give a part to by name, and who works where it may give one.
interface Whom {
  scope: DelegationScope;
  people: string[];
  members: Map<string, string[]>;
  everybody: string[];
}

@Injectable()
export class TeamFacts implements TeamKnown {
  constructor(
    @Inject(AssignmentRepository) private readonly assignments: AssignmentRepository,
    @Inject(TeamService) private readonly team: TeamService,
    @Inject(OfficeService) private readonly office: OfficeService,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(TeamFactsReader) private readonly reader: TeamFactsReader,
    @Optional() @Inject(STANDING_DUTIES) private readonly duties: StandingDuties | null = null,
  ) {}

  async of(orbitId: string, assignmentId: string, repositories: readonly AttemptRepository[], mayKnow: (departmentIds: string[]) => Promise<string[]>): Promise<ReadonlyMap<string, string>> {
    const a = await this.assignments.get(orbitId, assignmentId);
    if (a === null) return new Map();
    const { scope, facts } = await this.team.standing(orbitId, a);
    const whom = whomOf(scope, facts);
    if (whom.everybody.length === 0) return new Map();
    const told = new Set(await mayKnow(ledBy(scope, facts)));
    const x = await this.records(orbitId, whom, repositories);
    const departmentOf = new Map(facts.working.map((w) => [w.employeeId, w.departmentId]));
    const load = (id: string | undefined): { holds: number; waiting: number } => {
      const card = x.cards.get(id ?? "");
      return { holds: (card?.holding ?? null) === null ? 0 : 1, waiting: card?.queued ?? 0 };
    };
    return new Map([
      ...whom.people.map((id): [string, string] => [
        id,
        knownOf({
          away: x.cards.get(id)?.notReadyReason ?? null, skills: x.skills.get(id) ?? [], ...load(id),
          looksAfter: (x.duties.get(id) ?? []).map((d) => ({ name: d.name, repositories: d.repositories.flatMap((r) => x.named.get(r) ?? []) })),
          repositories: repositories.map((r) => x.inRepository(id, r)),
          results: told.has(departmentOf.get(id) ?? "") ? (x.results.get(id) ?? null) : null,
        }),
      ]),
      ...scope.departments.map((d): [string, string] => {
        const members = whom.members.get(d.id) ?? [];
        return [d.id, knownOfDepartment({
          does: x.does.get(d.id) ?? "", people: members.length, skills: commonest(members.flatMap((m) => x.skills.get(m) ?? [])), ...load(d.manager?.employeeId),
          repositories: repositories.map((r) => ({ name: r.fullName, readers: members.filter((m) => x.inRepository(m, r).access !== "none").length })),
          results: told.has(d.id) ? sum(members.flatMap((m) => x.results.get(m) ?? [])) : null,
        })];
      }),
    ]);
  }

  private async records(orbitId: string, { scope, people, everybody }: Whom, repositories: readonly AttemptRepository[]) {
    const ids = repositories.map((r) => r.repositoryId);
    const [cards, skills, does, there, results, duties] = await Promise.all([
      this.office.cards(orbitId), this.reader.skills(orbitId, everybody), this.reader.departments(orbitId, scope.departments.map((d) => d.id)),
      this.reader.inRepositories(orbitId, people, ids), this.reader.results(orbitId, everybody, RESULT_DAYS, new Date()),
      this.duties?.of(orbitId, people) ?? Promise.resolve(new Map<string, StandingDuty[]>()),
    ]);
    const maps = ids.length === 0 && duties.size === 0 ? new Map<string, { map: AccessMap }>() : await this.access.ofEmployees(orbitId, everybody);
    const named = new Map([...maps.values()].flatMap(({ map }) => map.repositories.map((r): [string, string] => [r.entry.id, r.entry.fullName])));
    const inRepository = (employeeId: string, r: AttemptRepository): KnownRepository => {
      const held = maps.get(employeeId)?.map.repositories.find((h) => h.entry.id === r.repositoryId)?.access;
      const done = there.find((t) => t.employeeId === employeeId && t.repositoryId === r.repositoryId);
      return { name: r.fullName, access: held === undefined || !readable(held) ? "none" : writable(held) ? "writes" : "reads", accepted: done?.accepted ?? 0, last: done?.last ?? null, inHand: done?.inHand ?? 0 };
    };
    return { cards: new Map(cards.map((c) => [c.id, c])), skills, does, results, duties, named, inRepository };
  }
}

// (What goes to a department goes to its manager: of a manager the CEO could name, the department's line says it.)
function whomOf(scope: DelegationScope, facts: AuthorityFacts): Whom {
  const people = scope.employees.filter((e) => e.via !== "ceo").slice(0, KNOWN_PEOPLE).map((e) => e.id);
  const members = new Map(scope.departments.map((d) => [d.id, facts.working.filter((w) => w.departmentId === d.id).map((w) => w.employeeId)]));
  return { scope, people, members, everybody: [...new Set([...people, ...[...members.values()].flat()])] };
}

// The departments this lead is over: its own, and the CEO's every one. (A person's grant lets it give work, no more.)
function ledBy(scope: DelegationScope, { appointment }: AuthorityFacts): string[] {
  if (appointment?.role === "manager") return appointment.departmentId === null ? [] : [appointment.departmentId];
  return scope.departments.filter((d) => d.via === "ceo").map((d) => d.id);
}

const sum = (of: readonly KnownResults[]): KnownResults | null =>
  of.length === 0 ? null : of.reduce((t, r) => ({ resolved: t.resolved + r.resolved, accepted: t.accepted + r.accepted, atOnce: t.atOnce + r.atOnce }));

// What most of them can do first.
function commonest(skills: readonly string[]): string[] {
  const seen = new Map<string, { name: string; n: number }>();
  for (const name of skills) seen.set(name.toLowerCase(), { name: seen.get(name.toLowerCase())?.name ?? name, n: (seen.get(name.toLowerCase())?.n ?? 0) + 1 });
  return [...seen.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).map((s) => s.name);
}
