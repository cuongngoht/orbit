// THE YES AN EMPLOYEE'S OWN WORK RUNS UNDER, FOR WHOEVER DECIDES WHAT IT MAY DO (0.9.1, ADR 0069): what a mission began
// under (governance's port, own-work.port.ts, and the databases' own, databases-given.port.ts), and what that lets now. It is
// read from the rows at every question, so what a person takes back, or narrows, reaches what is at work already with the
// next thing it asks for. What is asked about is known by the company's own list of repositories and servers, and a colleague by
// the department they are in now: a place that is on none is nowhere anybody said yes to.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import type { DatabasesGiven } from "../../../modules/db-intelligence/databases-given.port.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { registeredAt } from "../../../modules/employee-access/connector-access.js";
import { OwnWorkSlot, type OwnWorkAnswer, type OwnWorkAsk, type OwnWorkGiven, type OwnWorkRights } from "../../../modules/governance/own-work.port.js";
import { McpRegistry } from "../../../modules/mcp-servers/mcp-registry.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import { asksTheMode, databasesLet, hasPlace, inForce, onlyReads, placeOf, says, stillNamed, type Asked, type Located, type Place, type Under } from "../domain/authority.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository, type Authorization } from "../infrastructure/responsibilities.repository.js";

@Injectable()
export class OwnWork implements DatabasesGiven, OwnWorkRights, OnModuleInit {
  constructor(
    @Inject(OwnWorkSlot) private readonly slot: OwnWorkSlot,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(AccessStore) private readonly catalog: AccessStore,
    @Inject(McpRegistry) private readonly servers: McpRegistry,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.slot.fill(this);
  }

  async behind(orbitId: string, missionId: string): Promise<OwnWorkGiven | null> {
    const held = await this.responsibilities.heldTo(orbitId, missionId);
    if (held === null) return null;
    const { yes, checking } = held;
    if (yes === null) return { authorizationId: null, responsibilityId: null, responsibilityRevision: null, actions: [], departments: [] };
    const under = { began: yes, standing: (await this.responsibilities.thenAndNow(orbitId, yes.id)).standing, stopped: false };
    const now = this.clock.now().getTime();
    const named = stillNamed(under, now, (y) => y.actions);
    // (A check is offered a look at what the work it is about could write to.)
    const actions = !checking ? named : [...new Set([...onlyReads(named), ...(named.includes("connector.write") ? (["tool.connector"] as const) : [])])];
    return {
      authorizationId: yes.id, responsibilityId: yes.responsibilityId, responsibilityRevision: yes.revision, actions,
      departments: actions.includes("work.delegate") ? stillNamed(under, now, (y) => y.scope.resources.departments) : [],
    };
  }

  async says(orbitId: string, authorizationId: string, ask: OwnWorkAsk): Promise<OwnWorkAnswer> {
    const now = this.clock.now().getTime();
    const [under, checking] = await Promise.all([this.under(orbitId, authorizationId), ask.missionId === null ? false : this.responsibilities.isCheck(orbitId, ask.missionId)]);
    const a: Asked = { action: ask.action, resource: ask.resource, params: ask.params, answering: ask.runKind === "executive", checking };
    const mode = asksTheMode(a.action) && under.began !== null ? await this.modeOf(orbitId, under.began.employeeId, now) : { set: null, on: false };
    const yes = says(under, a, hasPlace(a.action) ? await this.located(orbitId, placeOf(a)) : null, mode, now);
    // (The record names the yes that was asked: another than it began under, where one was given since.)
    const f = inForce(under, now);
    const asked = "why" in f ? under.began : (f.by.at(-1) ?? null);
    return { yes, authorizationId: asked?.id ?? authorizationId, responsibilityId: asked?.responsibilityId ?? null, responsibilityRevision: asked?.revision ?? null };
  }

  // What keeps a piece of own work from doing anything more (null: nothing): the company's emergency stop, or that the yes it
  // began under does not hold any more.
  async heldUp(orbitId: string, missionId: string): Promise<"stopped" | "ended" | null> {
    const yes = (await this.responsibilities.heldTo(orbitId, missionId))?.yes ?? null;
    if (yes === null) return "ended";
    const under = await this.under(orbitId, yes.id);
    return under.stopped ? "stopped" : "why" in inForce(under, this.clock.now().getTime()) ? "ended" : null;
  }

  async databasesOf(orbitId: string, { missionId }: Pick<RunToolScope, "missionId">): Promise<readonly string[]> {
    const yes = (await this.responsibilities.heldTo(orbitId, missionId))?.yes ?? null;
    return yes === null ? [] : databasesLet(await this.under(orbitId, yes.id), this.clock.now().getTime());
  }

  // ---- inside ------------------------------------------------------------------------------------------------------

  private async under(orbitId: string, authorizationId: string) {
    const [yes, stop] = await Promise.all([this.responsibilities.thenAndNow(orbitId, authorizationId), this.profiles.stop(orbitId)]);
    return { ...yes, stopped: stop.since !== null } satisfies Under<Authorization>;
  }

  // How far its employee's own work may go outside (what cannot be read goes nowhere), and whether any of it is switched on.
  private async modeOf(orbitId: string, employeeId: string, now: number): Promise<Parameters<typeof says>[3]> {
    const p = await this.profiles.get(orbitId, employeeId);
    if (p === null || p.problems.length > 0) return { set: null, on: false };
    const { mode, expiresAt } = p.settings;
    return { set: mode, on: p.enabled && (expiresAt === null || Date.parse(expiresAt) > now) };
  }

  private async located(orbitId: string, p: Place | null): Promise<Located | null> {
    if (p === null) return null;
    if (p.of === "mailbox") return { in: "mailboxes", ids: [p.id], to: p.to };
    if (p.of === "teams_account") return { in: "teamsAccounts", ids: [p.id], to: p.to };
    if (p.of === "department") return { in: "departments", ids: [p.id], to: [] };
    if (p.of === "colleague") {
      const department = (await this.profiles.employee(orbitId, p.id))?.departmentId ?? null;
      return { in: "departments", ids: department === null ? [] : [department], to: [] };
    }
    if (p.of === "mcp_server") return { in: "mcpServers", ids: (await this.servers.servers(orbitId)).filter((s) => s.slug === p.slug).map((s) => s.id), to: [] };
    const { owner, project, name } = p;
    return { in: "repositories", ids: registeredAt(await this.catalog.catalog(orbitId), p.connector, { owner, project, ...(name === null ? {} : { name }) }).map((e) => e.id), to: [] };
  }
}
