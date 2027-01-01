// WHAT MAKES SOMEBODY LOOK (0.9.1, ADR 0069): an event that came to a source, or something that happened in the office. It says
// only THAT something happened: whoever listens to it is looked at a few seconds later, and reads what it was from where it
// is kept -- so a hundred events at once are one look, an event that comes twice is nothing new, and one nobody listens to
// wakes nobody. (Waking is one statement: whose employee is switched off is not woken.)
//
// And what may have room again: an employee whose own work moved on may begin the next of it, and what waited for a desk, a
// container or a connection is tried again when one is there.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type FailureClass, type IntegrationEvent, type IntegrationEventType } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { EventListeners } from "../../automation/application/event-listeners.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { HEARD_TYPES, heardAs } from "../domain/orbit-findings.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";

// How long what comes is waited for, so that what comes together is looked at together.
const TOGETHER_MS = 3_000;
// Work that moved, so that whoever began it by itself may have room again.
const MOVED: readonly IntegrationEventType[] = [
  "HandoffSubmitted", "AssignmentDelegated", "AssignmentAccepted", "AssignmentCancelled", "AssignmentFailed", "AssignmentPaused", "AssignmentBlocked", "AssignmentHandedOver", "MissionCompleted",
];
// An employee that could not go on for want of something may have it now -- one of them, or (a connection) any.
const READY_AGAIN: readonly IntegrationEventType[] = ["SandboxReady", "EmployeeActivated", "SecurityHoldLifted", "ConnectionChanged"];
const MAY_GO_ON: readonly FailureClass[] = ["RESOURCE", "TRANSIENT", "HUMAN_DECISION"];

@Injectable()
export class AutonomyWakes implements OnModuleInit {
  constructor(
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(EventListeners) private readonly events: EventListeners,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.events.on(async ({ orbitId, sourceId }) => {
      await this.responsibilities.stir(orbitId, [`event_source:${sourceId}`], this.at(TOGETHER_MS));
    });
    // (Two, each with a transaction of its own: one holds what is listened with, the other what waits.)
    this.dispatcher.register({ id: "autonomy.heard", types: HEARD_TYPES, handle: (e) => this.heard(e) });
    this.dispatcher.register({ id: "autonomy.room", types: [...MOVED, ...READY_AGAIN], handle: (e) => this.room(e) });
  }

  private async heard({ accountId: orbitId, type }: IntegrationEvent): Promise<void> {
    await this.responsibilities.stir(orbitId, heardAs(type), this.at(TOGETHER_MS));
  }

  private async room(e: IntegrationEvent): Promise<void> {
    const { accountId: orbitId, type } = e;
    if (MOVED.includes(type)) return this.occurrences.wakeAfter(orbitId, e.id, this.at(0));
    const whose = type === "ConnectionChanged" ? null : employeeOf(e);
    if (type === "ConnectionChanged" || whose !== null) await this.occurrences.wake(orbitId, { employeeId: whose ?? undefined, failures: MAY_GO_ON }, ["BLOCKED"], this.at(0), true);
  }

  private at(later: number): string {
    return new Date(this.clock.now().getTime() + later).toISOString();
  }
}

// Whom it is about, where it says so.
function employeeOf(e: IntegrationEvent): string | null {
  const named = e.aggregateType === "employee" ? e.aggregateId : e.payload.employeeId;
  return isWorkforceId(named) ? named : null;
}
