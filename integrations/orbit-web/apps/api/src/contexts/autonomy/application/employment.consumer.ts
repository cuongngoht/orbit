// WHO LEAVES BEGINS NOTHING ANY MORE (0.9.1, ADR 0069): an employee who is archived, or whose desk was deleted, is switched
// off for good -- by what happened, recorded as Orbit Web's own act, with what it was set to kept. Nobody comes back as
// they were: whoever is employed again is off until a person switches them on.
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

const LEFT: readonly unknown[] = ["archived", "deleted"];

@Injectable()
export class AutonomyEmployment implements OnModuleInit {
  constructor(
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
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
    await this.governance.command(actor, "autonomy.left", employeeId, async () => {
      await this.governance.holdChain(actor);
      const kept = await this.profiles.get(orbitId, employeeId, true);
      if (kept?.enabled !== true) return;
      const saved = await this.profiles.save(orbitId, { employeeId, enabled: false, settings: kept.settings, pause: null, version: kept.version }, { act: "left", reason: "It no longer works here.", by: actor.command.actor, at: this.clock.now().toISOString() });
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, "autonomy.left", "employee", employeeId, saved.version, "off");
    });
  }
}
