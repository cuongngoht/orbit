// WHAT MAKES SOMEBODY LOOK (0.9.1, ADR 0069): an event that came to a source, or something that happened in the office. It says
// only THAT something happened: whoever listens to it is looked at a few seconds later, and reads what it was from where it
// is kept -- so a hundred events at once are one look, an event that comes twice is nothing new, and one nobody listens to
// wakes nobody. (Waking is one statement: whose employee is switched off is not woken.)
//
// And what may have room again: an employee whose own work moved on may begin the next of it, and so may one whom nothing
// somebody gave waits for any more; what waited for a desk, a container or a connection is tried again when one is there,
// what its employee might not do when it may, and what its owner put off on their own list when they plan it otherwise. A result
// that is looked at is looked at again when anything becomes of it, or of a colleague's check of it.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type FailureClass, type IntegrationEvent, type IntegrationEventType } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { AccessHooks, type AccessChange } from "../../../modules/governance/access-hooks.js";
import { EventListeners } from "../../automation/application/event-listeners.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { TodayPlanService } from "../../today/application/plan.service.js";
import { TodaySyncRunner } from "../../today/application/sync-runner.js";
import { HEARD_TYPES, heardAs } from "../domain/orbit-findings.js";
import { TODAY } from "../domain/today-findings.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { VerificationsRepository } from "../infrastructure/verifications.repository.js";

// How long what comes is waited for, so that what comes together is looked at together.
const TOGETHER_MS = 3_000;
// Work that moved, or an attempt at it that is over or cannot start: whoever is at it may have room again.
const MOVED: readonly IntegrationEventType[] = [
  "HandoffSubmitted", "AssignmentDelegated", "AssignmentAccepted", "AssignmentCancelled", "AssignmentFailed", "AssignmentPaused", "AssignmentBlocked", "AssignmentHandedOver", "MissionCompleted", "ResourcesReleased", "RunUnschedulable",
];
// What becomes of a result beside that: it waits for its decision again, or somebody decided.
const DECIDED: readonly IntegrationEventType[] = ["AssignmentResumed", "RevisionRequested"];
// An employee that could not go on for want of something may have it now: one of them (it works with another AI, say) -- or
// any, where it is the account's.
const ANYBODYS: readonly IntegrationEventType[] = ["ConnectionChanged", "BudgetChanged"];
const READY_AGAIN: readonly IntegrationEventType[] = ["SandboxReady", "EmployeeActivated", "EmployeeProfileRevised", "SecurityHoldLifted", ...ANYBODYS];
const MAY_GO_ON: readonly FailureClass[] = ["RESOURCE", "TRANSIENT", "HUMAN_DECISION"];
// Whom somebody leads, and whom they may give work to, is what some of their work needs.
const ROLES: readonly IntegrationEventType[] = ["AppointmentChanged", "DelegationGrantChanged"];

@Injectable()
export class AutonomyWakes implements OnModuleInit {
  constructor(
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(EventListeners) private readonly events: EventListeners,
    @Inject(TodaySyncRunner) private readonly today: TodaySyncRunner,
    @Inject(TodayPlanService) private readonly plans: TodayPlanService,
    @Inject(AccessHooks) private readonly access: AccessHooks,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(VerificationsRepository) private readonly verifications: VerificationsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.events.on(async ({ orbitId, sourceId }) => {
      await this.responsibilities.stir(orbitId, [`event_source:${sourceId}`], this.at(TOGETHER_MS));
    });
    this.today.onChanged(async (orbitId) => {
      await this.responsibilities.stir(orbitId, [TODAY], this.at(TOGETHER_MS));
    });
    this.plans.onChanged((orbitId, itemId) => this.planned(orbitId, { source: TODAY, entry: itemId }));
    this.access.on((orbitId, change) => this.allowed(orbitId, change));
    // (Two, each with a transaction of its own: one holds what is listened with, the other what waits.)
    this.dispatcher.register({ id: "autonomy.heard", types: HEARD_TYPES, handle: (e) => this.heard(e) });
    this.dispatcher.register({ id: "autonomy.room", types: [...MOVED, ...DECIDED, ...READY_AGAIN, ...ROLES], handle: (e) => this.room(e) });
  }

  private async heard({ accountId: orbitId, type }: IntegrationEvent): Promise<void> {
    await this.responsibilities.stir(orbitId, heardAs(type), this.at(TOGETHER_MS));
  }

  private async room(e: IntegrationEvent): Promise<void> {
    const { accountId: orbitId, type } = e;
    if (MOVED.includes(type)) await this.occurrences.wakeAfter(orbitId, e.id, this.at(0));
    if (MOVED.includes(type) || DECIDED.includes(type)) return this.verifications.wakeAfter(orbitId, e.id, this.at(0));
    const whose = ANYBODYS.includes(type) ? null : employeeOf(e);
    if (ROLES.includes(type)) return whose === null ? undefined : this.allowed(orbitId, { employeeId: whose });
    if (ANYBODYS.includes(type) || whose !== null) await this.occurrences.wake(orbitId, { employeeId: whose ?? undefined, failures: MAY_GO_ON }, ["BLOCKED"], this.at(0), true);
  }

  // What is taken away needs nobody woken: it is asked for again before anything is read, and before anything begins.
  private async allowed(orbitId: string, { employeeId, departmentId }: AccessChange): Promise<void> {
    await this.responsibilities.stirBehind(orbitId, { employeeId, departmentId }, this.at(TOGETHER_MS));
    await this.occurrences.wake(orbitId, { employeeId, departmentId, failures: ["AUTHORIZATION"] }, ["BLOCKED"], this.at(0), true);
  }

  private async planned(orbitId: string, found: { source: string; entry: string }): Promise<void> {
    for (const employeeId of await this.occurrences.whoseIs(orbitId, found)) await this.occurrences.wake(orbitId, { employeeId, found }, ["DEFERRED"], this.at(0));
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
