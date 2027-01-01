// WHETHER THERE IS ROOM FOR MORE OF AN EMPLOYEE'S OWN WORK, LOOKED UP (0.9.1, ADR 0069): what it has in hand that goes before
// what it found (domain/precedence.ts), and what its profile and a responsibility still let it begin (domain/limits.ts).
// Whoever begins something asks here while its employee's profile is held, and so the answer holds until that is begun;
// whoever only shows what waits, and for what, asks the same.
import { Inject, Injectable } from "@nestjs/common";
import { employeeHeld, responsibilityHeld, type Held } from "../domain/limits.js";
import type { Occurrence } from "../domain/occurrence.js";
import { commitmentsOf, type Commitment } from "../domain/precedence.js";
import { reasonOf } from "../domain/reasons.js";
import type { Responsibility } from "../domain/responsibility.js";
import { AutonomyReader } from "../infrastructure/autonomy.reader.js";
import { InHandReader } from "../infrastructure/in-hand.reader.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import type { Stand } from "./standings.js";

const iso = (ms: number): string => new Date(ms).toISOString();

@Injectable()
export class Room {
  constructor(
    @Inject(AutonomyReader) private readonly reader: AutonomyReader,
    @Inject(InHandReader) private readonly hands: InHandReader,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
  ) {}

  // What it has in hand, where that goes before what it found (nothing, where its employee is not set to it).
  async inHand(orbitId: string, s: Stand): Promise<Commitment[]> {
    return s.settings.reviewFirst ? commitmentsOf(await this.hands.of(orbitId, s.e.id)) : [];
  }

  // Why it may begin nothing at all now (null: it may).
  async ofEmployee(orbitId: string, s: Stand, now: number): Promise<Held | null> {
    const use = (await this.reader.of(orbitId, [{ id: s.e.id, dayBegan: s.dayBegan }], iso(now))).get(s.e.id)?.use;
    return employeeHeld(s.settings.limits, { begunLastHour: await this.reader.begunLastHour(orbitId, s.e.id, iso(now)), startedToday: use?.startedToday ?? 0, minutesToday: use?.minutesToday ?? 0, atWork: use?.atWork ?? 0 }, s.dayEnds, now);
  }

  // Why this one of a responsibility may not (null: it may).
  async ofResponsibility(orbitId: string, s: Stand, r: Responsibility, o: Pick<Occurrence, "approvalId">): Promise<Held | null> {
    const { limits } = r.document;
    const use = (await this.reader.ofResponsibilities(orbitId, [{ id: r.id, dayBegan: s.dayBegan }])).get(r.id)?.use;
    const held = responsibilityHeld(limits, { startedToday: use?.startedToday ?? 0, resultsWaiting: use?.resultsWaiting ?? 0 }, s.dayEnds);
    // (Nobody is asked about more at once than they would get results of: what was approved already asks nobody again.)
    if (held !== null || o.approvalId !== null) return held;
    const asked = await this.occurrences.asked(orbitId, r.id);
    return asked < limits.openResults ? null : { reason: reasonOf("approvals_waiting", `${asked} of it wait for your approval already.`), until: null };
  }
}
