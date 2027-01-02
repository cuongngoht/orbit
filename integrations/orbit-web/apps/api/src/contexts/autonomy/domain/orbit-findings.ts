// ORBIT WEB'S OWN FACTS, AS SOMETHING FOUND (pure): a mission done, a result that waits, a question, work that is blocked, an
// objective that is not what it was. Each is one subject by its own id, and its ROUND says which time of it this is -- the
// hand-in, the deadline, the moment it last moved -- so the same thing is found once, however often it is looked at, and
// again when it is so anew.
//
// What is found is what is so, never what was: a result that was accepted before anybody looked is no result that waits.
// (Whoever asks what would have been found until now is told both.)
import type { IntegrationEventType, StandingCondition, WorkType } from "@orbit-web/contracts";
import { isOwnWork, type Origin, type Whose } from "./evaluation.js";
import type { ToDo } from "./gathering.js";
import type { Found, Item, OccurrenceFacts } from "./occurrence.js";
import { workingDaysLater, type WorkingTime } from "./working-time.js";

const HOUR = 3_600_000;
const DAY = 86_400_000;

// A mission by its root, or one part of it: whose it is, how it goes, and where it came from.
export interface WorkFact {
  assignmentId: string;
  root: boolean;
  state: string;
  waitingOn: string | null;
  reason: string | null;
  missionId: string;
  title: string;
  missionState: string;
  priority: number;
  deadline: string | null;
  employee: string;
  department: string | null;
  origin: Origin;
  causalDepth: number;
  // What everything that came of the same thing goes by, where its mission was begun by itself (null: it was not).
  correlationId: string | null;
  handedIn: { revision: number; at: string } | null;
  // When anything of its mission last moved.
  movedAt: string;
}
export interface QuestionFact {
  id: string;
  question: string;
  askedAt: string;
  open: boolean;
  missionId: string;
  mission: string;
  employee: string;
  department: string | null;
  origin: Origin;
  causalDepth: number;
  correlationId: string | null;
}
export interface ObjectiveFact {
  id: string;
  title: string;
  state: string;
  status: string | null;
  targetAt: string | null;
  employee: string | null;
  department: string | null;
}
export interface RequirementFact {
  id: string;
  revision: number;
  objective: string;
  acceptedAt: string;
}
export interface ApprovalFact {
  id: string;
  action: string;
  summary: string;
  state: string;
  requestedAt: string;
  employee: string | null;
}
// A line of the office's journal: what happened, to what, and when it was written down.
export interface Happening {
  seq: string;
  type: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  missionId: string | null;
  payload: Record<string, string | number | boolean | null>;
  at: string;
}

// For whom: the responsibility and its employee (their own work is told apart), and the moment. `replay`: what would have been
// found is asked, line by line, and not what there is to find (application/trying.ts).
export interface For extends Whose {
  now: number;
  replay?: true;
}

const hoursOf = (from: string, now: number): number => Math.max(0, Math.floor((now - Date.parse(from)) / HOUR));
const daysTo = (at: string, now: number): number => Math.floor((Date.parse(at) - now) / DAY);
const cut = (text: string, max = 300): string => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t || "(no title)" : `${t.slice(0, max - 1)}…`;
};
const known = (f: Record<string, OccurrenceFacts[string] | undefined>): OccurrenceFacts => Object.fromEntries(Object.entries(f).filter((e): e is [string, OccurrenceFacts[string]] => e[1] !== undefined && e[1] !== null));

const ORBIT = { url: null, source: "orbit" as const, repositories: [] as string[] };

const factsOf = (w: WorkFact, f: For, since: string): OccurrenceFacts => known({
  state: w.root && w.missionState !== "open" ? w.missionState : w.state.toLowerCase(), priority: w.priority, employee: w.employee, department: w.department ?? undefined, hours: hoursOf(since, f.now),
  dueInDays: w.deadline === null ? undefined : daysTo(w.deadline, f.now), ownWork: isOwnWork(f, w.origin) ? true : undefined, mission: w.missionId,
  // (What it says it needs, where it needs something: whoever looks into it begins there.)
  reason: isBlocked(w) && w.reason !== null ? cut(w.reason) : undefined,
});
const ofWork = (w: WorkFact, f: For, as: { what: string; workType: WorkType; subject: string; round: string; since: string; title?: string }): Item => ({
  ...ORBIT, subject: as.subject, round: as.round, what: as.what, workType: as.workType, title: cut(as.title ?? w.title), facts: factsOf(w, f, as.since), causalDepth: w.causalDepth + 1, reference: cut(w.title, 200),
});
const ofQuestion = (q: QuestionFact, f: For, what: string): Item => ({
  ...ORBIT, subject: `orbit:question:${q.id}`, round: "1", what, workType: "question", title: cut(q.question),
  facts: known({ state: q.open ? "open" : "answered", employee: q.employee, department: q.department ?? undefined, hours: hoursOf(q.askedAt, f.now), ownWork: isOwnWork(f, q.origin) ? true : undefined, mission: q.missionId }), causalDepth: q.causalDepth + 1, reference: cut(q.mission, 200),
});
const ofObjective = (o: ObjectiveFact, f: For, what: string, round: string): Item => ({
  ...ORBIT, subject: `orbit:objective:${o.id}`, round, what, workType: "objective", title: cut(o.title),
  facts: known({ state: o.state === "active" ? (o.status ?? "not_measured") : o.state, employee: o.employee ?? undefined, department: o.department ?? undefined, dueInDays: o.targetAt === null ? undefined : daysTo(o.targetAt, f.now) }), causalDepth: 1, reference: cut(o.title, 200),
});
const ofRequirement = (r: RequirementFact, f: For, what: string): Item => ({
  ...ORBIT, subject: `orbit:requirement:${r.id}`, round: `revision-${r.revision}`, what, workType: "requirement", title: cut(r.objective), facts: { state: "accepted", hours: hoursOf(r.acceptedAt, f.now) }, causalDepth: 1, reference: `requirement ${r.id.slice(0, 8)}`,
});
const ofApproval = (a: ApprovalFact, f: For, what: string): Item => ({
  ...ORBIT, subject: `orbit:approval:${a.id}`, round: "1", what, workType: "approval", title: cut(a.summary), facts: known({ state: a.state, hours: hoursOf(a.requestedAt, f.now), employee: a.employee ?? undefined, action: a.action }), causalDepth: 1, reference: `approval ${a.id.replace(/^apr-/, "").slice(0, 8)}`,
});

const ofMission = (w: WorkFact): string => `orbit:mission:${w.missionId}`;
const ofAssignment = (w: WorkFact): string => `orbit:assignment:${w.assignmentId}`;

export const waitsForAcceptance = (w: WorkFact): boolean => w.root && w.state === "AWAITING_ACCEPTANCE" && w.handedIn !== null;
// It needs something to go on, and it is no question: those are asked, and answered, as questions.
export const isBlocked = (w: WorkFact): boolean => w.state === "BLOCKED" && w.waitingOn !== "lead" && w.waitingOn !== "information";

// ---- what happened --------------------------------------------------------------------------------------------------

// What the journal's line says, as it is now (null: it is not so any more -- and nobody asks what was --, or nobody here may
// know of it).
// (`chain`: what it goes by, where its work began by itself.)
type Told = { item: Item; chain: string | null } | null;
export interface Known {
  work: ReadonlyMap<string, WorkFact>;
  missions: ReadonlyMap<string, WorkFact>;
  questions: ReadonlyMap<string, QuestionFact>;
  objectives: ReadonlyMap<string, ObjectiveFact>;
  requirements: ReadonlyMap<string, RequirementFact>;
  approvals: ReadonlyMap<string, ApprovalFact>;
}

const of = (item: Item, { correlationId: chain }: { correlationId: string | null } = { correlationId: null }): Told => ({ item, chain });
const isToTell = (so: boolean, f: For): boolean => so || f.replay === true;
const SAID: Record<string, (h: Happening, k: Known, f: For) => Told> = {
  MissionCompleted: (h, k, f) => {
    const w = k.missions.get(h.aggregateId);
    return w === undefined ? null : of(ofWork(w, f, { what: "orbit.mission_completed", workType: "mission", subject: ofMission(w), round: "completed", since: w.movedAt }), w);
  },
  HandoffSubmitted: (h, k, f) => {
    const w = k.work.get(h.aggregateId);
    const handedIn = w !== undefined && waitsForAcceptance(w) && w.handedIn?.revision === h.payload.revision ? w.handedIn : null;
    return w === undefined || !isToTell(handedIn !== null, f) ? null : of(ofWork(w, f, { what: "orbit.result_submitted", workType: "result", subject: ofAssignment(w), round: `hand-in-${String(h.payload.revision)}`, since: handedIn?.at ?? h.at }), w);
  },
  ClarificationRequested: (h, k, f) => {
    const q = k.questions.get(h.aggregateId);
    return q === undefined || !isToTell(q.open, f) ? null : of(ofQuestion(q, f, "orbit.question_asked"), q);
  },
  AssignmentBlocked: (h, k, f) => {
    const w = k.work.get(h.aggregateId);
    return w === undefined || !isToTell(isBlocked(w), f) ? null : of(ofWork(w, f, { what: "orbit.work_blocked", workType: "problem", subject: ofAssignment(w), round: `blocked-${h.aggregateVersion}`, since: w.movedAt }), w);
  },
  FactoryVerificationSettled: (h, k, f) => {
    const w = h.missionId === null ? undefined : k.missions.get(h.missionId);
    const { orderId, candidateTree, verdict } = h.payload;
    if (w === undefined || typeof orderId !== "string" || String(verdict).toLowerCase().startsWith("pass")) return null;
    return of(ofWork(w, f, { what: "orbit.verification_failed", workType: "check", subject: `orbit:order:${orderId}`, round: cut(String(candidateTree ?? h.seq), 120), since: w.movedAt }), w);
  },
  ApprovalGranted: (h, k, f) => {
    const a = k.approvals.get(String(h.payload.approvalId));
    return a === undefined ? null : of(ofApproval(a, f, "orbit.approval_granted"));
  },
  FactoryRequirementAccepted: (h, k, f) => {
    const r = k.requirements.get(h.aggregateId);
    return r === undefined ? null : of(ofRequirement(r, f, "orbit.requirement_accepted"));
  },
  ObjectiveChanged: (h, k, f) => {
    const o = k.objectives.get(h.aggregateId);
    return o === undefined ? null : of(ofObjective(o, f, "orbit.objective_changed", h.seq));
  },
};
// A question that moved up to somebody else is asked anew, of them.
SAID.ClarificationEscalated = SAID.ClarificationRequested as (typeof SAID)[string];

// Which lines of the journal tell each of these.
export const TOLD_BY: Record<string, readonly IntegrationEventType[]> = {
  "orbit.mission_completed": ["MissionCompleted"],
  "orbit.result_submitted": ["HandoffSubmitted"],
  "orbit.question_asked": ["ClarificationRequested", "ClarificationEscalated"],
  "orbit.work_blocked": ["AssignmentBlocked"],
  "orbit.verification_failed": ["FactoryVerificationSettled"],
  "orbit.approval_granted": ["ApprovalGranted"],
  "orbit.requirement_accepted": ["FactoryRequirementAccepted"],
  "orbit.objective_changed": ["ObjectiveChanged"],
};
export const HEARD_TYPES: readonly IntegrationEventType[] = [...new Set(Object.values(TOLD_BY).flat())];
// What is said when one of them is written.
export const heardAs = (type: IntegrationEventType): string[] => Object.entries(TOLD_BY).filter(([, types]) => types.includes(type)).map(([event]) => event);

// What of it there is to find, the newest round of each thing only, in the order it happened. (What would have been found: each
// round of it, and when it was told of.)
export function happened(lines: readonly Happening[], k: Known, f: For): Found[] {
  const newest = new Map<string, Found>();
  for (const h of lines) {
    const told = SAID[h.type]?.(h, k, f) ?? null;
    if (told === null) continue;
    const { subject, round } = told.item;
    const key = f.replay === true ? `${subject}\n${round}` : subject;
    newest.delete(key);
    newest.set(key, { ...told.item, entry: h.seq, correlationId: told.chain ?? h.correlationId, ...(f.replay === true ? { toldAt: h.at } : {}) });
  }
  return [...newest.values()];
}

// ---- what has become so ---------------------------------------------------------------------------------------------

type OfWork = Extract<StandingCondition, { kind: "review_waiting" | "no_progress" | "due_soon" | "deliverable_missing" }>;

const overdue = (w: WorkFact, now: number): boolean => w.deadline !== null && Date.parse(w.deadline) <= now && w.missionState === "open" && !waitsForAcceptance(w);

// Whether it is so of a piece of work that goes on, and since which moment of it (null: it is not).
export function standsSo(c: OfWork, w: WorkFact, works: WorkingTime, now: number): { round: string; since: string } | null {
  if (!w.root || w.missionState !== "open") return null;
  if (c.kind === "review_waiting") return w.handedIn !== null && waitsForAcceptance(w) && Date.parse(w.handedIn.at) + c.hours * HOUR <= now ? { round: `hand-in-${w.handedIn.revision}`, since: w.handedIn.at } : null;
  if (c.kind === "no_progress") return !waitsForAcceptance(w) && workingDaysLater(works, Date.parse(w.movedAt), c.workingDays) <= now ? { round: `still-${w.movedAt}`, since: w.movedAt } : null;
  if (c.kind === "deliverable_missing") return overdue(w, now) ? { round: `due-${w.deadline as string}`, since: w.deadline as string } : null;
  return w.deadline !== null && !waitsForAcceptance(w) && Date.parse(w.deadline) > now && Date.parse(w.deadline) <= workingDaysLater(works, now, c.workingDays) ? { round: `due-${w.deadline}`, since: new Date(now).toISOString() } : null;
}

// What it can only be so of, as far as that can be asked for: nobody reads everything that goes on to find what stands still.
export interface Only {
  waiting: boolean;
  handedInBy: string | null;
  movedBy: string | null;
  dueAfter: string | null;
  dueBy: string | null;
}
export function onlyOf(c: OfWork, works: WorkingTime, now: number): Only {
  const at = (ms: number): string => new Date(ms).toISOString();
  const any: Only = { waiting: false, handedInBy: null, movedBy: null, dueAfter: null, dueBy: null };
  if (c.kind === "review_waiting") return { ...any, waiting: true, handedInBy: at(now - c.hours * HOUR) };
  // (So many working days are as many days at least, but for the hours a change of the clocks takes from one.)
  if (c.kind === "no_progress") return { ...any, movedBy: at(now - c.workingDays * DAY + 2 * HOUR) };
  return c.kind === "deliverable_missing" ? { ...any, dueBy: at(now) } : { ...any, dueAfter: at(now), dueBy: at(workingDaysLater(works, now, c.workingDays)) };
}

export function standingWork(c: OfWork, rows: readonly WorkFact[], works: WorkingTime, f: For): Found[] {
  return rows.flatMap((w) => {
    const so = standsSo(c, w, works, f.now);
    if (so === null) return [];
    const waits = c.kind === "review_waiting";
    return [{ ...ofWork(w, f, { what: "condition", workType: waits ? "result" : "mission", subject: waits ? ofAssignment(w) : ofMission(w), round: so.round, since: so.since }), entry: null, correlationId: w.correlationId ?? `mission:${w.missionId}` }];
  });
}

const MEASURED: Record<string, string> = {
  open_missions: "missions are open", results_waiting: "results wait for the owner", questions_waiting: "questions wait for an answer", blocked_work: "pieces of work are blocked", overdue_missions: "missions are past their deadline", problems_open: "problems of responsibilities are open",
};
// One of Orbit Web's own counts is over its number: one thing, from the moment it went over until it is not any more.
export function overNumber(c: Extract<StandingCondition, { kind: "threshold" }>, reach: string, n: number, trueSince: string): Found {
  return { ...ORBIT, subject: `orbit:count:${c.measure}:${reach}`, round: trueSince, what: "condition", workType: null, title: `${n} ${MEASURED[c.measure] ?? c.measure}: more than ${c.above}`, facts: { times: n }, causalDepth: 1, reference: c.measure.replace(/_/g, " "), entry: null, correlationId: `count:${c.measure}:${trueSince}` };
}

// ---- what there is --------------------------------------------------------------------------------------------------

export const ORBIT_TYPES: readonly WorkType[] = ["mission", "result", "problem", "question", "objective", "requirement", "approval"];

const there = (item: Item): ToDo => ({ item, newsAt: null });

// Each piece of work as the first of these kinds it is that is asked for: what waits for somebody is that before it is a
// mission among others. (That one has ended is news.)
export function workToDo(rows: readonly WorkFact[], wants: readonly WorkType[], f: For): ToDo[] {
  return rows.flatMap((w) => {
    if (wants.includes("result") && waitsForAcceptance(w)) return [there(ofWork(w, f, { what: "time", workType: "result", subject: ofAssignment(w), round: `hand-in-${w.handedIn?.revision ?? 0}`, since: w.handedIn?.at ?? w.movedAt }))];
    if (wants.includes("problem") && isBlocked(w)) return [there(ofWork(w, f, { what: "time", workType: "problem", subject: ofAssignment(w), round: `blocked-${w.movedAt}`, since: w.movedAt }))];
    if (!wants.includes("mission") || !w.root) return [];
    return [{ item: ofWork(w, f, { what: "time", workType: "mission", subject: ofMission(w), round: w.movedAt, since: w.movedAt }), newsAt: w.missionState === "open" ? null : w.movedAt }];
  });
}
export const questionsToDo = (rows: readonly QuestionFact[], f: For): ToDo[] => rows.map((q) => there(ofQuestion(q, f, "time")));
export const objectivesToDo = (rows: readonly ObjectiveFact[], f: For): ToDo[] => rows.map((o) => there(ofObjective(o, f, "time", o.status ?? o.state)));
export const requirementsToDo = (rows: readonly RequirementFact[], f: For): ToDo[] => rows.map((r) => ({ item: ofRequirement(r, f, "time"), newsAt: r.acceptedAt }));
export const approvalsToDo = (rows: readonly ApprovalFact[], f: For): ToDo[] => rows.map((a) => there(ofApproval(a, f, "time")));
