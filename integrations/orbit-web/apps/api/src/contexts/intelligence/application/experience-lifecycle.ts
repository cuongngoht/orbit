// EXPERIENCE LIFECYCLE AND SWEEP (Employee intelligence, 0.8.2, P6-4): keeps an employee's notes aligned with
// reality without waiting for recall time or a 15-minute defer:
//   - SandboxReady             wakes deferred experience.publish / experience.unpublish jobs for that employee at once;
//   - EmployeeEmploymentChanged (archived | deleted) & SandboxDeleted: retires open notes (accepted, published, active)
//                              and schedules desk file removal;
//   - AccessHooks              whenever connector, knowledge, mailbox or share grants change, sweeps open notes with
//                              dependencies and quarantines any resting on revoked or expired grants;
//   - Periodic sweep           catches time-based grant expirations (which fire no hook), departed/deleted employees
//                              and ready desks holding deferred jobs.
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type IntegrationEvent } from "@orbit-web/contracts";
import { AccessHooks } from "../../../modules/governance/access-hooks.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import {
  departureReason,
  DESK_DELETED_BEFORE_KEPT,
  DESK_DELETED_RETIRED,
  EMPLOYEE_LEFT_BEFORE_KEPT,
  EMPLOYEE_LEFT_RETIRED,
  EXPERIENCE_OPEN_STATES,
} from "../domain/lifecycle.js";
import { restsOnRevoked } from "../domain/publication.js";
import { ExperienceRepository } from "../infrastructure/experiences.repository.js";
import { ExperienceGrants } from "./experience-grants.js";
import { ExperiencePublisher } from "./experience-publisher.js";

const SWEEP_INTERVAL_MS = 5 * 60_000;
const LEFT = new Set(["archived", "deleted"]);

export interface ExperienceSweepResult {
  quarantined: number;
  retired: number;
  woken: number;
}

@Injectable()
export class ExperienceLifecycle implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("ExperienceLifecycle");
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    @Inject(ExperienceRepository) private readonly experiences: ExperienceRepository,
    @Inject(ExperienceGrants) private readonly grants: ExperienceGrants,
    @Inject(ExperiencePublisher) private readonly publisher: ExperiencePublisher,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(AccessHooks) private readonly accessHooks: AccessHooks,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  onModuleInit(): void {
    this.dispatcher.register({
      id: "intelligence.lifecycle",
      types: ["SandboxReady", "SandboxDeleted", "EmployeeEmploymentChanged"],
      handle: (e) => this.onEvent(e),
    });
    this.accessHooks.on(async (accountId, change) => {
      await this.checkGrants(accountId, change.employeeId ?? null);
    });
    this.timer = setInterval(() => void this.periodic(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.running?.catch(() => undefined);
  }

  // Sweep one account (or every account with open notes / deferred jobs): revocations & expirations, departed
  // employees / deleted desks, and ready desks with deferred jobs.
  async sweep(orbitId?: string): Promise<ExperienceSweepResult> {
    const accounts = orbitId !== undefined ? [orbitId] : await this.experiences.accountsToSweep();
    let quarantined = 0;
    let retired = 0;
    let woken = 0;
    for (const id of accounts) {
      quarantined += await this.checkGrants(id, null);
      retired += await this.checkDepartures(id);
      woken += await this.wakeReadyDesks(id);
    }
    return { quarantined, retired, woken };
  }

  // Quarantine open notes resting on grants that are no longer held by their employee.
  async checkGrants(orbitId: string, employeeId: string | null): Promise<number> {
    const notes = await this.experiences.withDependencies(orbitId, employeeId);
    if (notes.length === 0) return 0;
    const byEmployee = new Map<string, typeof notes>();
    for (const n of notes) {
      const list = byEmployee.get(n.employeeId) ?? [];
      list.push(n);
      byEmployee.set(n.employeeId, list);
    }
    let count = 0;
    for (const [empId, list] of byEmployee) {
      const allScopes = [...new Set(list.flatMap((n) => n.dependencies))];
      const revoked = new Set(await this.grants.ungranted(orbitId, empId, allScopes));
      if (revoked.size === 0) continue;
      for (const n of list) {
        const gone = n.dependencies.filter((d) => revoked.has(d));
        if (gone.length === 0) continue;
        if (await this.publisher.quarantine(orbitId, n.id, restsOnRevoked(gone), EXPERIENCE_OPEN_STATES)) count += 1;
      }
    }
    if (count > 0) {
      await this.outbox.touched(orbitId, ["intelligence"]);
      this.logger.log(`Quarantined ${count} experience note(s) after grant change in account ${orbitId}.`);
    }
    return count;
  }

  // Retire open notes whose employee left or whose desk was frozen or deleted.
  async checkDepartures(orbitId: string): Promise<number> {
    const stale = await this.experiences.ofDepartedOrDeleted(orbitId);
    let count = 0;
    for (const n of stale) {
      const reason = departureReason(n.employment, n.sandbox, n.state);
      if (reason === null) continue;
      if (await this.publisher.retireSystem(orbitId, n.id, reason, EXPERIENCE_OPEN_STATES)) count += 1;
    }
    if (count > 0) await this.outbox.touched(orbitId, ["intelligence"]);
    return count;
  }

  // Wake deferred publish/unpublish jobs whose employee's desk is now READY.
  async wakeReadyDesks(orbitId: string): Promise<number> {
    const employees = await this.experiences.readyDeskEmployeeIds(orbitId);
    let total = 0;
    for (const employeeId of employees) total += await this.publisher.wakeEmployee(orbitId, employeeId);
    return total;
  }

  private async onEvent(e: IntegrationEvent): Promise<void> {
    if (e.type === "SandboxReady") {
      const employeeId = typeof e.payload.employeeId === "string" && isWorkforceId(e.payload.employeeId) ? e.payload.employeeId : null;
      if (employeeId !== null) await this.publisher.wakeEmployee(e.accountId, employeeId);
      return;
    }
    if (e.type === "SandboxDeleted") {
      const employeeId = typeof e.payload.employeeId === "string" && isWorkforceId(e.payload.employeeId) ? e.payload.employeeId : null;
      if (employeeId !== null) await this.retireAllOf(e.accountId, employeeId, DESK_DELETED_BEFORE_KEPT, DESK_DELETED_RETIRED);
      return;
    }
    if (e.type === "EmployeeEmploymentChanged") {
      const employment = typeof e.payload.employment === "string" ? e.payload.employment : "";
      if (LEFT.has(employment) && isWorkforceId(e.aggregateId)) await this.retireAllOf(e.accountId, e.aggregateId, EMPLOYEE_LEFT_BEFORE_KEPT, EMPLOYEE_LEFT_RETIRED);
    }
  }

  private async retireAllOf(orbitId: string, employeeId: string, unkeptReason: string, keptReason: string): Promise<void> {
    const open = await this.experiences.openOfEmployee(orbitId, employeeId);
    let moved = 0;
    for (const n of open) {
      const reason = n.state === "accepted" ? unkeptReason : keptReason;
      if (await this.publisher.retireSystem(orbitId, n.id, reason, EXPERIENCE_OPEN_STATES)) moved += 1;
    }
    if (moved > 0) await this.outbox.touched(orbitId, ["intelligence"]);
  }

  private async periodic(): Promise<void> {
    if (this.running !== null) return;
    this.running = this.sweep()
      .then(() => undefined)
      .catch((err: unknown) => this.logger.warn(`Experience lifecycle sweep failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.running = null;
      });
    await this.running;
  }
}
