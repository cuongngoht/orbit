// WHAT AN EMPLOYEE HAS TO DO, IN ITS ORDER, AND WHY (0.9.1, ADR 0069): what it has in hand, what it found, and of each what it
// waits for. It is the same rules its turn goes by (turns.ts, domain/precedence.ts), asked of the same rows: nothing is
// decided here, and no order is kept anywhere -- so what a person reads is what would happen now.
//
// First comes what waits for nothing but its turn, in the order it would be begun; then what waits for something of its own
// -- a yes, a time, a limit of its responsibility, an answer of its employee's AI -- which holds nobody else back.
import { Inject, Injectable } from "@nestjs/common";
import { AUTONOMY_OCCURRENCE_STATES, isSettledOccurrence, isWorkforceId, type AutonomyDecisionView, type AutonomyOccurrenceDetail, type AutonomyOccurrenceView, type AutonomyQueueView, type CommitmentView, type QueuedFindingView } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { missing } from "../../shared/domain.js";
import { OF_ITS_EMPLOYEE, type Held } from "../domain/limits.js";
import { isByHand, type Occurrence } from "../domain/occurrence.js";
import { commitmentsOf, goesBefore, goesFirst, inFront, inOrder, otherWorkFirst, placed, type Commitment, type Placed } from "../domain/precedence.js";
import { reasonOf, type Reason } from "../domain/reasons.js";
import type { Responsibility } from "../domain/responsibility.js";
import { AutonomyReader } from "../infrastructure/autonomy.reader.js";
import { InHandReader } from "../infrastructure/in-hand.reader.js";
import { OccurrencesRepository, type DecisionRow } from "../infrastructure/occurrences.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { Chains } from "./chains.js";
import { ResultViews } from "./result-views.js";
import { Room } from "./room.js";
import { Standings, type Stand } from "./standings.js";

// How much is shown of each, and how much of what is open is looked through for the order (twice: what weighs the most, and
// what waited the longest).
const SHOWN = 50;
const A_LOOK = 100;
const OPEN = AUTONOMY_OCCURRENCE_STATES.filter((x) => !isSettledOccurrence(x));

type Waits = NonNullable<QueuedFindingView["waits"]>;
const waitsFor = ({ code, words }: { code: string; words: string }, until: string | null): Waits => ({ code, words, until });
const heldBy = ({ reason, until }: Held): Waits => waitsFor(reason, until === null ? null : new Date(until).toISOString());
// What is written beside it, and until when -- where that is a time it waits for, and not one somebody else has to keep.
const asWritten = (o: Occurrence, now: number): Waits => waitsFor(o.reason as Reason, o.state !== "WAITING_APPROVAL" && o.dueAt !== null && Date.parse(o.dueAt) > now ? o.dueAt : null);

// One thing found as it stands in the line; `own`: it waits for something of its own.
interface InLine {
  p: Placed;
  waits: Waits | null;
  own: boolean;
}
// Everything there is to know of an employee's line.
interface Line {
  s: Stand;
  hand: Commitment[];
  found: InLine[];
}

const commitmentViewOf = (c: Commitment, reviewFirst: boolean): CommitmentView => ({
  step: c.step, assignmentId: c.of.assignmentId, missionId: c.of.missionId, title: c.of.title, state: c.of.state, own: c.of.own, priority: c.of.priority, since: c.since, goesFirst: goesFirst(c, reviewFirst), words: c.words,
});
const findingViewOf = ({ p, waits }: InLine, place: number | null, occurrence: AutonomyOccurrenceView): QueuedFindingView => ({
  place, occurrence, step: p.step, standsAs: p.standsAs, workingDaysWaited: p.workingDaysWaited, points: p.points, why: p.why, waits,
});
const decisionViewOf = ({ seq, at, from, to, decision, reason, by, revision }: DecisionRow): AutonomyDecisionView => ({ seq, at, from, to, decision, reason, by: by.kind, revision });

@Injectable()
export class AutonomyQueues {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(AutonomyReader) private readonly reader: AutonomyReader,
    @Inject(InHandReader) private readonly hands: InHandReader,
    @Inject(Room) private readonly room: Room,
    @Inject(Chains) private readonly chains: Chains,
    @Inject(ResultViews) private readonly results: ResultViews,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  of(orbitId: string, employeeId: string): Promise<AutonomyQueueView> {
    const now = this.clock.now().getTime();
    return this.db.snapshot(async () => {
      const line = isWorkforceId(employeeId) ? await this.line(orbitId, employeeId, now) : null;
      if (line === null) throw missing("Employee");
      const { s, hand, found } = line;
      const views = await this.reader.occurrencesOf(orbitId, found.slice(0, SHOWN).map((x) => x.p.o.id));
      const findings = found.slice(0, SHOWN).flatMap((x, n) => {
        const view = views.get(x.p.o.id);
        return view === undefined ? [] : [findingViewOf(x, n + 1, view)];
      });
      const commitments = hand.slice(0, SHOWN).map((c) => commitmentViewOf(c, s.settings.reviewFirst));
      const more = { commitments: hand.length > SHOWN ? (await this.hands.count(orbitId, s.e.id)) - commitments.length : 0, findings: (await this.occurrences.openOf(orbitId, s.e.id)) - findings.length };
      return { employeeId: s.e.id, reviewFirst: s.settings.reviewFirst, standing: s.state, commitments, findings, more, asOf: new Date(now).toISOString() };
    });
  }

  // One thing found: where it stands, what came of it, and everything that was decided about it.
  occurrence(orbitId: string, id: string): Promise<AutonomyOccurrenceDetail> {
    const now = this.clock.now().getTime();
    return this.db.snapshot(async () => {
      const o = isWorkforceId(id) ? await this.occurrences.get(orbitId, id) : null;
      const view = o === null ? null : await this.reader.occurrence(orbitId, o.id);
      if (o === null || view === null) throw missing("What was found");
      return { occurrence: view, queued: o.settledAt !== null || isByHand(o) ? null : await this.queued(orbitId, o, view, now), chain: await this.chains.of(orbitId, o), verification: o.beganAt === null || o.missionId === null ? null : await this.results.of(orbitId, o.missionId), decisions: (await this.occurrences.decisions(orbitId, o.id)).map(decisionViewOf) };
    });
  }

  // ---- inside --------------------------------------------------------------------------------------------------------

  private async queued(orbitId: string, o: Occurrence, view: AutonomyOccurrenceView, now: number): Promise<QueuedFindingView | null> {
    const line = await this.line(orbitId, o.employeeId, now, o);
    const at = line?.found.findIndex((x) => x.p.o.id === o.id) ?? -1;
    const it = line?.found[at];
    // (With more open than is looked through, its place among all of it is not known.)
    return it === undefined || line === null ? null : findingViewOf(it, (await this.occurrences.openOf(orbitId, o.employeeId)) > line.found.length ? null : at + 1, view);
  }

  // (`also`: this one too, wherever it stands.)
  private async line(orbitId: string, employeeId: string, now: number, also: Occurrence | null = null): Promise<Line | null> {
    const s = await this.standings.of(orbitId, employeeId, now);
    if (s === null) return null;
    const hand = commitmentsOf(await this.hands.of(orbitId, employeeId));
    const its = new Map((await this.responsibilities.ofEmployee(orbitId, employeeId)).map((r) => [r.id, r]));
    const open = await this.occurrences.foremost(orbitId, employeeId, OPEN, null, A_LOOK);
    const all = also === null || open.some((o) => o.id === also.id) ? open : [...open, also];
    const held = s.state.state === "on" ? await this.room.ofEmployee(orbitId, s, now) : null;
    const before = inFront(hand, s.settings.reviewFirst);
    // (Everything of one responsibility has the same room, but for what was approved already.)
    const rooms = new Map<string, Promise<Held | null>>();
    const roomOf = (o: Occurrence): Promise<Held | null> => {
      const key = `${o.responsibilityId}:${o.approvalId === null}`;
      const asked = rooms.get(key) ?? this.room.ofResponsibility(orbitId, s, its.get(o.responsibilityId) as Responsibility, o, now);
      rooms.set(key, asked);
      return asked;
    };
    const found: InLine[] = [];
    for (const p of inOrder(all.flatMap((o) => placed(o, its.get(o.responsibilityId), s.settings, now) ?? []))) found.push({ p, ...(await this.waitsOf({ s, before, held, roomOf }, p, now)) });
    const first = (x: InLine): number => (x.p.o.state === "DISPATCHING" ? 0 : x.own ? 2 : 1);
    return { s, hand, found: [0, 1, 2].flatMap((n) => found.filter((x) => first(x) === n)) };
  }

  // What it waits for (null: for its turn alone), in the order its turn would ask it.
  private async waitsOf({ s, before, held, roomOf }: { s: Stand; before: readonly Commitment[]; held: Held | null; roomOf: (o: Occurrence) => Promise<Held | null> }, { o, standsAs }: Placed, now: number): Promise<Omit<InLine, "p">> {
    if (o.state === "DISPATCHING") return { waits: null, own: false };
    if (o.state === "DISCOVERED" || o.state === "EVALUATING") return { waits: waitsFor(reasonOf("looked_at_next"), null), own: false };
    if (o.state !== "READY") return { waits: asWritten(o, now), own: true };
    if (s.state.state !== "on") return { waits: waitsFor(reasonOf("not_now", s.state.words), s.state.until), own: false };
    if (held !== null) return { waits: heldBy(held), own: false };
    const first = goesBefore(before, standsAs);
    if (first.length > 0) return { waits: waitsFor(otherWorkFirst(first), null), own: false };
    const its = await roomOf(o);
    if (its !== null) return { waits: heldBy(its), own: true };
    // (What is written beside it holds while it waits -- but for what was just asked anew.)
    const waiting = o.reason !== null && o.dueAt !== null && Date.parse(o.dueAt) > now && !OF_ITS_EMPLOYEE.includes(o.reason.code as Reason["code"]);
    return waiting ? { waits: asWritten(o, now), own: true } : { waits: null, own: false };
  }
}
