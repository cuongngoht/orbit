// WHO LEAVES BEGINS NOTHING ANY MORE (0.9.1, ADR 0069): an employee who is archived, or whose desk was deleted, is switched
// off for good -- by what happened, recorded as Orbit Web's own act, with what it was set to kept -- and so is everything it
// looks after: what was found for it is put aside, every yes to it ends, and what it says stays, for a person to hand over
// to somebody who works here. Nobody comes back as they were: whoever is employed again is off until a person switches them
// on.
//
// (A suspended employee keeps its switch. How it stands says it does not work now, and nobody begins anything for whoever
// does not work: domain/profile.ts.)
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type IntegrationEvent } from "@orbit-web/contracts";
import { OfficeGovernance, systemActor } from "../../shared/application/commands.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { OpenFindings, type Since } from "./open-findings.js";

const LEFT: readonly unknown[] = ["archived", "deleted"];
const WHY = "It no longer works here.";
const COMMAND = "autonomy.left";

@Injectable()
export class AutonomyEmployment implements OnModuleInit {
  constructor(
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OpenFindings) private readonly findings: OpenFindings,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.dispatcher.register({ id: "autonomy.employment", types: ["EmployeeEmploymentChanged"], handle: (e) => this.changed(e) });
  }

  private async changed(event: IntegrationEvent): Promise<void> {
    const { accountId: orbitId, aggregateId: employeeId } = event;
    if (!LEFT.includes(event.payload.employment) || !isWorkforceId(employeeId)) return;
    const actor = systemActor(orbitId, "autonomy", event.correlationId, event.id);
    await this.governance.command(actor, COMMAND, employeeId, async () => {
      await this.governance.holdChain(actor);
      const kept = await this.profiles.get(orbitId, employeeId, true);
      const since: Since = { orbitId, by: { kind: "system", id: actor.command.actor }, at: this.clock.now().toISOString() };
      const off = await this.letGo(since, employeeId);
      const was = kept?.enabled === true;
      if (!was && off === 0) return;
      const version = was ? (await this.profiles.save(orbitId, { employeeId, enabled: false, settings: kept.settings, pause: null, version: kept.version }, { act: "left", reason: WHY, by: since.by.id, at: since.at })).version : (kept?.version ?? 0);
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, COMMAND, "employee", employeeId, version, `off, and ${off} of what it looked after with it`);
    });
  }

  // What it looks after, switched off. Returns how much of it was on, or had something open.
  private async letGo(s: Since, employeeId: string): Promise<number> {
    let n = 0;
    for (const r of await this.responsibilities.ofEmployee(s.orbitId, employeeId, { hold: true })) {
      const open = await this.findings.end(s, r.id, "SUPERSEDED", "employee_left");
      const on = r.state === "enabled" || r.state === "paused";
      if (on) {
        await this.responsibilities.endAuthorization(s.orbitId, r.id, s.by.id, WHY, s.at);
        await this.responsibilities.save(s.orbitId, { ...r, state: "disabled", pause: null, nextLookAt: null, updatedBy: s.by.id, updatedAt: s.at });
      }
      if (on || open > 0) n += 1;
    }
    return n;
  }
}
