// ORBIT WEB ITSELF, AS SOMETHING A RESPONSIBILITY WATCHES (0.9.1, ADR 0069). What happened is read from the office's own
// journal, which keeps everything, in the order it was written; what is so is read from the work itself. Both only as far as
// the responsibility reaches -- and that is worked out again each time, from who its employee is now: whoever manages
// nobody any more is told nothing about anybody.
import { Inject, Injectable } from "@nestjs/common";
import { STANDING_FROM, type OrbitReach, type ResponsibilitySource, type StandingCondition, type WorkType } from "@orbit-web/contracts";
import type { Now } from "../domain/evaluation.js";
import type { ToDo } from "../domain/gathering.js";
import type { Found, Occurrence } from "../domain/occurrence.js";
import {
  approvalsToDo, happened, isBlocked, objectivesToDo, onlyOf, ORBIT_TYPES, overNumber, questionsToDo, requirementsToDo, standingWork, standsSo, TOLD_BY, waitsForAcceptance, workToDo,
  type For, type Happening, type Known, type WorkFact,
} from "../domain/orbit-findings.js";
import { OrbitFactsReader, within, type Within } from "../infrastructure/orbit-facts.reader.js";
import { readTo, whoseOf, type Between, type Read, type Watch, type WorkSource } from "./work-sources.js";

type Orbit = Extract<ResponsibilitySource, { kind: "orbit" }>;

// What one look takes at most: lines of the journal, and things there are.
const LINES = 100;
const THINGS = 300;

const byId = <T extends { id: string }>(rows: readonly T[]): Map<string, T> => new Map(rows.map((r) => [r.id, r]));
const idOf = (subject: string): string => subject.slice(subject.lastIndexOf(":") + 1);

// Who may be told what: everybody of themselves, a manager of its team and its department, the CEO of its managers and the
// whole company. (A responsibility that reaches further is not switched on; one whose employee has lost the role is told
// nothing.)
export function reaches({ e }: Pick<Watch, "e">, reach: OrbitReach): Within | null {
  const may = reach === "own" || (reach === "company" ? e.role === "ceo" : reach === "department" ? e.role === "manager" : e.role !== null);
  return may ? within(e, reach) : null;
}
const TOO_FAR = "What it watches is not its employee's to know any more.";

@Injectable()
export class OrbitSource implements WorkSource<Orbit> {
  readonly kind = "orbit";
  // (What was accepted or completed since the last time is told once.)
  readonly stays = false;

  constructor(@Inject(OrbitFactsReader) private readonly facts: OrbitFactsReader) {}

  async happened(w: Watch, s: Orbit, b: Between): Promise<Read<Found>> {
    const whose = reaches(w, s.reach);
    if (whose === null) return { failing: TOO_FAR };
    const { trigger } = w.r.document;
    const types = trigger.kind === "event" ? [...new Set(trigger.events.flatMap((e) => TOLD_BY[e] ?? []))] : [];
    const lines = types.length === 0 ? [] : await this.facts.journal(w.orbitId, types, b.from, b.until, LINES);
    return { found: happened(lines, await this.known(w.orbitId, whose, lines), this.for(w)), ...readTo(lines.map((h) => h.at), LINES, b) };
  }

  async standing(w: Watch, s: Orbit, b: Between, trueSince: string | null): Promise<Read<Found>> {
    const whose = reaches(w, s.reach);
    if (whose === null) return { failing: TOO_FAR };
    const { trigger } = w.r.document;
    if (trigger.kind !== "condition" || !STANDING_FROM[trigger.condition.kind].includes("orbit")) return { found: [], until: b.until, cut: false };
    const c = trigger.condition;
    if (c.kind === "threshold") {
      const n = await this.facts.count(w.orbitId, whose, c.measure, new Date(w.now).toISOString());
      const since = n > c.above ? (trueSince ?? new Date(w.now).toISOString()) : null;
      return { found: since === null ? [] : [overNumber(c, s.reach, n, since)], until: b.until, cut: false, trueSince: since };
    }
    if (!isOfWork(c)) return { found: [], until: b.until, cut: false };
    const rows = await this.facts.mayBeSo(w.orbitId, whose, onlyOf(c, w.works, w.now), THINGS);
    return { found: standingWork(c, rows, w.works, this.for(w)), until: b.until, cut: false };
  }

  async gathered(w: Watch, s: Orbit, b: Between): Promise<Read<ToDo>> {
    const whose = reaches(w, s.reach);
    if (whose === null) return { failing: TOO_FAR };
    const { workTypes } = w.r.document;
    const wants = workTypes.length === 0 ? ORBIT_TYPES : ORBIT_TYPES.filter((t) => workTypes.includes(t));
    const asks = (...of: WorkType[]): boolean => of.some((t) => wants.includes(t));
    const f = this.for(w);
    const { orbitId } = w;
    const found = (await Promise.all([
      asks("mission", "result", "problem") ? this.facts.goingOn(orbitId, whose, asks("mission") ? b.from : null, THINGS).then((rows) => workToDo(rows, wants, f)) : [],
      asks("question") ? this.facts.questions(orbitId, whose, null, THINGS).then((rows) => questionsToDo(rows, f)) : [],
      asks("objective") ? this.facts.objectives(orbitId, whose, null, THINGS).then((rows) => objectivesToDo(rows, f)) : [],
      asks("requirement") ? this.facts.requirements(orbitId, whose, { since: b.from }, THINGS).then((rows) => requirementsToDo(rows, f)) : [],
      asks("approval") ? this.facts.approvals(orbitId, whose, null, THINGS).then((rows) => approvalsToDo(rows, f)) : [],
    ])).flat();
    return { found, until: b.until, cut: false };
  }

  async now(w: Watch, s: Orbit, o: Occurrence): Promise<Now> {
    const whose = reaches(w, s.reach);
    return whose === null ? { barred: TOO_FAR } : { so: await this.stillSo(w, whose, o) };
  }

  heardAt(): Promise<null> {
    return Promise.resolve(null);
  }

  private async stillSo(w: Watch, whose: Within, o: Occurrence): Promise<boolean> {
    const id = idOf(o.subject);
    if (o.subject.startsWith("orbit:question:")) return (await this.facts.questions(w.orbitId, whose, [id], 1)).some((q) => q.open);
    if (o.subject.startsWith("orbit:assignment:")) return (await this.facts.work(w.orbitId, whose, { assignments: [id] })).some((x) => (o.round.startsWith("hand-in-") ? waitsForAcceptance(x) && `hand-in-${x.handedIn?.revision}` === o.round : isBlocked(x)));
    const { trigger } = w.r.document;
    if (o.what !== "condition" || trigger.kind !== "condition") return true;
    const c = trigger.condition;
    if (c.kind === "threshold") return (await this.facts.count(w.orbitId, whose, c.measure, new Date(w.now).toISOString())) > c.above;
    return isOfWork(c) && (await this.facts.work(w.orbitId, whose, { missions: [id] })).some((x) => standsSo(c, x, w.works, w.now)?.round === o.round);
  }

  private for(w: Watch): For {
    return { ...whoseOf(w), now: w.now, ...(w.replay === true ? { replay: w.replay } : {}) };
  }

  // What the journal's lines are about, as it is now.
  private async known(orbitId: string, whose: Within, lines: readonly Happening[]): Promise<Known> {
    const of = (...types: string[]): string[] => [...new Set(lines.filter((h) => types.includes(h.type)).map((h) => h.aggregateId))];
    const roots = [...new Set([...of("MissionCompleted"), ...lines.flatMap((h) => (h.type === "FactoryVerificationSettled" && h.missionId !== null ? [h.missionId] : []))])];
    const [asked, settled] = [of("ClarificationRequested", "ClarificationEscalated"), lines.flatMap((h) => (h.type === "ApprovalGranted" ? [String(h.payload.approvalId)] : []))];
    const [moved, accepted] = [of("ObjectiveChanged"), of("FactoryRequirementAccepted")];
    const [work, questions, objectives, requirements, approvals] = await Promise.all([
      this.facts.work(orbitId, whose, { assignments: of("HandoffSubmitted", "AssignmentBlocked"), missions: roots }),
      asked.length === 0 ? [] : this.facts.questions(orbitId, whose, asked, LINES),
      moved.length === 0 ? [] : this.facts.objectives(orbitId, whose, moved, LINES),
      accepted.length === 0 ? [] : this.facts.requirements(orbitId, whose, { ids: accepted }, LINES),
      settled.length === 0 ? [] : this.facts.approvals(orbitId, whose, settled, LINES),
    ]);
    const root = (x: WorkFact): boolean => x.root;
    return { work: new Map(work.map((x) => [x.assignmentId, x])), missions: new Map(work.filter(root).map((x) => [x.missionId, x])), questions: byId(questions), objectives: byId(objectives), requirements: byId(requirements), approvals: byId(approvals) };
  }
}

const isOfWork = (c: StandingCondition): c is Extract<StandingCondition, { kind: "review_waiting" | "no_progress" | "due_soon" | "deliverable_missing" }> => ["review_waiting", "no_progress", "due_soon", "deliverable_missing"].includes(c.kind);
