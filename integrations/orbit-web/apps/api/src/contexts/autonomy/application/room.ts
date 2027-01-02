// WHETHER THERE IS ROOM FOR MORE OF AN EMPLOYEE'S OWN WORK, LOOKED UP (0.9.1, ADR 0069): what it has in hand that goes before
// what it found (domain/precedence.ts), what its profile and a responsibility still let it begin, and what its department and
// its company let everybody begin together (domain/limits.ts); and whether its AI has anything to give now. Whoever begins
// something asks here while its employee's profile is held, and the account's audit chain -- so that nobody of the company
// begins anything at the same time --, and so the answer holds until that is begun; whoever only shows what waits, and for
// what, asks the same.
import { Inject, Injectable } from "@nestjs/common";
import type { CompanyAutonomySettings } from "@orbit-web/contracts";
import { ConnectionStore } from "../../../infra/connections/stores.js";
import { EmployeeEligibility } from "../../workforce/application/eligibility.js";
import { employeeHeld, leftForAnother, NO_MINUTES, responsibilityHeld, togetherHeld, type Held, type OfADay } from "../domain/limits.js";
import type { Occurrence } from "../domain/occurrence.js";
import { commitmentsOf, inFront, type Commitment } from "../domain/precedence.js";
import { reasonOf } from "../domain/reasons.js";
import type { Responsibility } from "../domain/responsibility.js";
import { AutonomyReader } from "../infrastructure/autonomy.reader.js";
import { CompanySettingsRepository } from "../infrastructure/company-settings.repository.js";
import { InHandReader } from "../infrastructure/in-hand.reader.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { OwnUseReader } from "../infrastructure/own-use.reader.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { CompanyUse } from "./company-use.js";
import type { Stand } from "./standings.js";

const iso = (ms: number): string => new Date(ms).toISOString();
// How long it is waited for at most before what a provider said of its limit is looked up again: it may have been over sooner.
const LIMITED_MS = 60 * 60_000;

@Injectable()
export class Room {
  constructor(
    @Inject(AutonomyReader) private readonly reader: AutonomyReader,
    @Inject(InHandReader) private readonly hands: InHandReader,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(OwnUseReader) private readonly own: OwnUseReader,
    @Inject(CompanySettingsRepository) private readonly company: CompanySettingsRepository,
    @Inject(CompanyUse) private readonly together: CompanyUse,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(ConnectionStore) private readonly connections: ConnectionStore,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
  ) {}

  // What it has in hand that may go before what it found.
  async inHand(orbitId: string, s: Stand): Promise<Commitment[]> {
    return inFront(commitmentsOf(await this.hands.of(orbitId, s.e.id)), s.settings.reviewFirst);
  }

  // Why it may begin nothing at all now (null: it may).
  async ofEmployee(orbitId: string, s: Stand, now: number): Promise<Held | null> {
    const its = (await this.reader.of(orbitId, [{ id: s.e.id, dayBegan: s.dayBegan }], iso(now))).get(s.e.id);
    const held = employeeHeld(s.settings.limits, { begunLastHour: await this.reader.begunLastHour(orbitId, s.e.id, iso(now)), startedToday: its?.use.startedToday ?? 0, atWork: its?.use.atWork ?? 0, minutes: its?.minutes ?? NO_MINUTES }, s.dayEnds, now);
    return held ?? (await this.ofCompany(orbitId, s, now)) ?? (await this.ofConnection(orbitId, s, now));
  }

  // Why this one of a responsibility may not (null: it may).
  async ofResponsibility(orbitId: string, s: Stand, r: Responsibility, o: Pick<Occurrence, "approvalId">, now: number): Promise<Held | null> {
    const { limits } = r.document;
    const use = (await this.reader.ofResponsibilities(orbitId, [{ id: r.id, dayBegan: s.dayBegan }])).get(r.id)?.use;
    const minutes = (await this.own.minutes(orbitId, [{ id: s.e.id, dayBegan: s.dayBegan }], iso(now))).get(s.e.id) ?? NO_MINUTES;
    const held = responsibilityHeld(limits, { startedToday: use?.startedToday ?? 0, resultsWaiting: use?.resultsWaiting ?? 0 }, { most: s.settings.limits.dailyMinutes, minutes }, s.dayEnds);
    // (Nobody is asked about more at once than they would get results of: what was approved already asks nobody again.)
    if (held !== null || o.approvalId !== null) return held;
    const asked = await this.occurrences.asked(orbitId, r.id);
    return asked < limits.openResults ? null : { reason: reasonOf("approvals_waiting", `${asked} of it wait for your approval already.`), until: null };
  }

  // What is left today for one more attempt at something it began already -- of its own minutes, and of those its department and
  // its company have together -- and why that is too little (null: it is enough).
  async forAnother(orbitId: string, s: Stand, perAttempt: number, now: number): Promise<{ left: number; words: string | null }> {
    const its = (await this.own.minutes(orbitId, [{ id: s.e.id, dayBegan: s.dayBegan }], iso(now))).get(s.e.id) ?? NO_MINUTES;
    const { limits, departments } = (await this.company.of([orbitId])).get(orbitId) as CompanyAutonomySettings;
    const department = departments.find((d) => d.departmentId === s.e.departmentId);
    const of: OfADay[] = [{ who: "It has", most: s.settings.limits.dailyMinutes, minutes: its }];
    const ofIts = department?.dailyMinutes ?? null;
    if (ofIts !== null || limits.dailyMinutes !== null) {
      const today = await this.together.today(orbitId, now);
      if (department !== undefined && ofIts !== null) of.push({ who: `The employees of ${await this.nameOf(orbitId, department.departmentId)} have`, most: ofIts, minutes: today.of(department.departmentId).minutes });
      if (limits.dailyMinutes !== null) of.push({ who: "Your employees have", most: limits.dailyMinutes, minutes: today.all.minutes });
    }
    return leftForAnother(of, perAttempt);
  }

  // What its department, and then its company, lets everybody begin together (nothing is looked up where neither says).
  private async ofCompany(orbitId: string, { e }: Stand, now: number): Promise<Held | null> {
    const { limits, departments } = (await this.company.of([orbitId])).get(orbitId) as CompanyAutonomySettings;
    const its = departments.find((d) => d.departmentId === e.departmentId);
    if (its === undefined && limits.concurrentRuns === null && limits.dailyRuns === null && limits.dailyMinutes === null) return null;
    const today = await this.together.today(orbitId, now);
    const department = its === undefined ? null : togetherHeld("limit_department", `The employees of ${await this.nameOf(orbitId, its.departmentId)}`, its, today.of(its.departmentId), today.dayEnds);
    return department ?? togetherHeld("limit_company", "Your employees", limits, today.all, today.dayEnds);
  }

  private async nameOf(orbitId: string, departmentId: string): Promise<string> {
    return (await this.profiles.departments(orbitId)).find((d) => d.id === departmentId)?.name ?? "its department";
  }

  // Whether the provider of its AI said there is no more for now. (By the computer's time, in which that was written down.)
  private async ofConnection(orbitId: string, { e }: Stand, now: number): Promise<Held | null> {
    const limited = await this.connections.limited(orbitId);
    if (limited.length === 0) return null;
    const on = (await this.eligibility.of(orbitId, e.id, false))?.execution.connectionId;
    const it = limited.find((c) => c.id === on);
    if (it === undefined) return null;
    return { reason: reasonOf("connection_limited", `The provider of its AI connection "${it.label}" said there is no more for now: it is asked again once there is.`), until: now + Math.max(1, Math.min(LIMITED_MS, Date.parse(it.until) - Date.now())) };
  }
}
