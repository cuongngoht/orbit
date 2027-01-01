// WHETHER AN EMPLOYEE'S AI IS ASKED WHAT SOMETHING IS, AND WHAT IT SAID (0.9.1, ADR 0069). It is asked in its employee's turn,
// once nothing else is in the way: what may not begin anyhow costs nobody an answer. What was asked before is not asked
// again -- the same thing, as it stood then, for the same responsibility -- however often it is found, and by whichever
// server. Of each employee's things one is asked about at a time; what needs no AI goes on meanwhile.
//
// Whoever calls holds the employee's profile, the responsibility and the thing found.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import { WorkerSignals } from "../../execution/application/worker-signals.js";
import { ConversationRunRepository } from "../../execution/infrastructure/conversation-runs.repository.js";
import { stale } from "../../shared/domain.js";
import { EmployeeEligibility } from "../../workforce/application/eligibility.js";
import type { Held } from "../domain/limits.js";
import type { Occurrence } from "../domain/occurrence.js";
import { isAsked } from "../domain/reading.js";
import { reasonOf } from "../domain/reasons.js";
import { priorityOf } from "../domain/work.js";
import { OccurrencesRepository, type StepNote } from "../infrastructure/occurrences.repository.js";
import { ReadingsRepository, type Reading } from "../infrastructure/readings.repository.js";
import { readingKeyOf } from "./digest.js";
import type { Case } from "./judging.js";

const iso = (ms: number): string => new Date(ms).toISOString();
const BY_ITSELF: StepNote = { by: { kind: "system", id: null } };
// When it is looked at again although nobody said that its AI has answered (its answer wakes it).
const LATER_MS = 15 * 60_000;

@Injectable()
export class Asking {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ReadingsRepository) private readonly readings: ReadingsRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(WorkerSignals) private readonly signals: WorkerSignals,
  ) {}

  // Why an employee's AI is asked about nothing else now (null: it may be).
  async held(orbitId: string, employeeId: string, now: number): Promise<Held | null> {
    const way = await this.readings.inTheWay(orbitId, employeeId, iso(now));
    if (way === null) return null;
    if ("asked" in way && way.over) {
      // (Whoever asked it was cut off before it could say what came of it: what waits for that is held first, like everywhere.)
      await this.occurrences.waitingFor(orbitId, way.asked.id, true);
      await this.readings.letGo(orbitId, way.asked.runId, iso(now));
      return this.held(orbitId, employeeId, now);
    }
    return "asked" in way ? { reason: reasonOf("being_read"), until: null } : { reason: reasonOf("not_read", "Its employee's AI could not be asked a moment ago: this waits until it is asked again."), until: Date.parse(way.until) };
  }

  // Of these, what its AI has answered about.
  async answered(orbitId: string, ready: readonly Occurrence[]): Promise<(o: Occurrence) => boolean> {
    const ids = await this.readings.answeredOf(orbitId, ready.flatMap((o) => (o.readingId === null ? [] : [o.readingId])));
    return (o) => o.readingId !== null && ids.has(o.readingId);
  }

  // What its AI says of it (null: nobody asks it about this) -- or it waits until it has: asked now, or after what is asked
  // already.
  async about(c: Case): Promise<{ reading: Reading | null } | { waits: Occurrence }> {
    const { orbitId, o, r, now } = c;
    if (!isAsked(r.document, o)) return { reading: null };
    const key = readingKeyOf(r.document, o);
    const kept = await this.readings.ofKey(orbitId, o.employeeId, key);
    if (kept?.state === "read") return { reading: kept };
    const held = await this.held(orbitId, o.employeeId, now);
    return { waits: held === null ? await this.ask(c, key) : await this.waits(c, kept?.state === "asked" ? kept.id : o.readingId, held) };
  }

  private async ask(c: Case, key: string): Promise<Occurrence> {
    const { orbitId, o, r, now } = c;
    const el = await this.eligibility.of(orbitId, o.employeeId, false);
    if (el === null || !el.eligible) return this.occurrences.step(orbitId, o, "BLOCKED", "sweep", { reason: reasonOf("not_ready", el?.reason ?? undefined), failure: "RESOURCE" }, iso(now), BY_ITSELF);
    const run = await this.runs.request({ orbitId, employeeId: o.employeeId, requested: { ...el.execution, appointmentId: null, appointmentRevision: null }, purpose: "triage", priority: priorityOf(r.document, o), critical: r.document.critical });
    const reading = await this.readings.ask(orbitId, { employeeId: o.employeeId, responsibilityId: r.id, key, runId: run.id, model: el.execution.model }, iso(now));
    if (reading === null) throw stale("What its employee's AI was asked has moved on meanwhile.", { id: o.id });
    this.db.afterCommit(() => this.signals.kick());
    return this.waits(c, reading.id, { reason: reasonOf("being_read"), until: null });
  }

  // (Nothing was decided about it: it stays ready, and says what it waits for.)
  private waits({ orbitId, o, now }: Case, readingId: string | null, { reason, until }: Held): Promise<Occurrence> {
    return this.occurrences.step(orbitId, { ...o, readingId }, "READY", "sweep", { decision: "CREATE_NEW_WORK", reason, dueAt: iso(until ?? now + LATER_MS) }, iso(now), { ...BY_ITSELF, again: true });
  }
}
