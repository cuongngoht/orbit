// THE STATES OF AN OCCURRENCE, AND THE ONLY WAYS BETWEEN THEM (pure). One table says what may follow what, who may say so
// and what has to be shown for it; whatever is not in it is refused. What it says of each step:
//
//   from       the states it may be in before (none: it is found)
//   by         `sweep`: the one sweep, which holds it · `person`: the owner's own act · `system`: what follows from
//              something else that happened (its employee left, it was changed, an approval ended)
//   asked      the states a person may say it from as well: nobody has to look at something first for its owner to put it
//              off, or to give it to somebody else
//   shows      what the step has to bring with it, or it is refused
//   recorded   whether a decision row is written for it (having something in hand for a moment is none)
//
// A step said again changes nothing: an occurrence is saved against the version it was read at, and only whoever has it in
// hand may move it on. Having it in hand ends by itself (`dueAt`), so whoever did not come back blocks nobody.
import { isSettledOccurrence, type AutonomyOccurrenceState, type FailureClass, type WorkDecision } from "@orbit-web/contracts";
import { conflictWith } from "../../shared/domain.js";
import { TIME } from "./time-findings.js";

export type OccurrenceFacts = Record<string, string | number | boolean | null | string[]>;

export interface Found {
  subject: string;
  round: string;
  what: string;
  workType: string | null;
  title: string;
  url: string | null;
  facts: OccurrenceFacts;
  source: string;
  entry: string | null;
  correlationId: string;
  causalDepth: number;
  // What its work is called, beside its responsibility's own name: ids, and names Orbit Web checked -- never what somebody
  // outside wrote.
  reference: string;
  // Which of the company's repositories it is about, by their ids (none: it is about none, or nobody can say).
  repositories: string[];
  // When it was told of, for whoever asks what would have been found (simulation.ts). Nothing keeps it: what is kept says when
  // it was found.
  toldAt?: string;
}

// One thing a piece of work is about, where it is about several. (`entry`: the event it is, of what is one and nothing else.
// `before`: how often its employee was given it among others already, just as it is.)
export type Item = Omit<Found, "entry" | "correlationId" | "toldAt"> & { entry?: string | null; before?: number };
// What was there when its time came (`until`): those things, how many more there were than one piece of work is given, and from
// where each of its sources is read on the next time. Of what somebody else is at: what that is (`taken`), and the news among
// it that their work began before, which waits for the next time (`waits`, each with when it was written down).
export interface Gathering {
  items: Item[];
  leftOut: number;
  until: string;
  next: Record<string, string>;
  taken: string[];
  waits: { item: Item; newsAt: string }[];
}

export interface Occurrence extends Found {
  id: string;
  responsibilityId: string;
  employeeId: string;
  revision: number;
  state: AutonomyOccurrenceState;
  decision: WorkDecision | null;
  reason: { code: string; words: string } | null;
  failure: FailureClass | null;
  dueAt: string | null;
  takenBy: string | null;
  tries: number;
  // What was gathered for it (null: it is about what was found, and nothing else).
  gathered: Gathering | null;
  // What its employee's AI was asked about it (reading.ts; null: nothing).
  readingId: string | null;
  // How often it could not go on, since it was found or somebody last changed what was in its way.
  failures: number;
  // Its place among the others, as a person said it (null: its responsibility's own).
  priority: number | null;
  // When a person put it off, and until when (null: until they say otherwise).
  putOff: { at: string; until: string | null } | null;
  authorizationId: string | null;
  approvalId: string | null;
  // The mission it was begun as (`beganAt`), or else the one it stands by: somebody is at it there, or was, or may be.
  missionId: string | null;
  beganAt: string | null;
  foundAt: string;
  settledAt: string | null;
  updatedAt: string;
  version: number;
}

// A person had it run once: nothing was found, and the yes it rests on may be to this one piece of work alone.
export const BY_HAND = "manual";
export const isByHand = (o: Pick<Found, "what">): boolean => o.what === BY_HAND;
// Whether it is about the one thing that was found (and not about whatever there is when its time comes, or a person has it
// run).
export const isOneThing = (o: Pick<Found, "what">): boolean => o.what !== TIME && !isByHand(o);

export type Mover = "sweep" | "person" | "system";
type Shown = "reason" | "due" | "hand" | "failure" | "authorization" | "approval" | "mission";

interface Step {
  from: readonly AutonomyOccurrenceState[];
  by: readonly Mover[];
  asked?: readonly AutonomyOccurrenceState[];
  shows: readonly Shown[];
  recorded: boolean;
}

const OPEN: readonly AutonomyOccurrenceState[] = ["DISCOVERED", "EVALUATING", "DEFERRED", "WAITING_APPROVAL", "READY", "DISPATCHING", "BLOCKED"];

export const STEPS: Record<AutonomyOccurrenceState, Step> = {
  DISCOVERED: { from: [], by: ["sweep", "person"], shows: [], recorded: true },
  // (From itself, and from DISPATCHING: whoever had it in hand did not come back. A mission is made in one transaction
  // with the step that says so, so an occurrence that says none has none.)
  EVALUATING: { from: ["DISCOVERED", "EVALUATING", "DISPATCHING", "DEFERRED", "BLOCKED", "WAITING_APPROVAL"], by: ["sweep"], shows: ["hand"], recorded: false },
  NO_ACTION: { from: ["EVALUATING", "DISPATCHING", "WAITING_APPROVAL"], by: ["sweep", "system"], shows: ["reason"], recorded: true },
  DEFERRED: { from: ["EVALUATING", "READY", "DISPATCHING", "WAITING_APPROVAL"], by: ["sweep", "person", "system"], asked: OPEN, shows: ["reason", "due"], recorded: true },
  WAITING_APPROVAL: { from: ["EVALUATING", "DISPATCHING"], by: ["sweep"], shows: ["reason", "authorization", "approval"], recorded: true },
  // (From DISPATCHING: somebody was before it after all, and it waits for its turn again.)
  READY: { from: ["EVALUATING", "DISPATCHING", "WAITING_APPROVAL"], by: ["sweep", "system"], shows: ["authorization"], recorded: true },
  DISPATCHING: { from: ["READY"], by: ["sweep"], shows: ["hand", "authorization"], recorded: false },
  LINKED: { from: ["EVALUATING", "DISPATCHING", "WAITING_APPROVAL"], by: ["sweep", "person", "system"], asked: OPEN, shows: ["mission"], recorded: true },
  BLOCKED: { from: ["EVALUATING", "READY", "DISPATCHING", "WAITING_APPROVAL"], by: ["sweep", "system"], shows: ["reason", "failure"], recorded: true },
  SUPERSEDED: { from: OPEN, by: ["sweep", "system"], shows: ["reason"], recorded: true },
  CANCELLED: { from: OPEN, by: ["person", "system"], shows: ["reason"], recorded: true },
};

// What a step brings with it.
export interface Shows {
  decision?: WorkDecision;
  reason?: { code: string; words: string };
  failure?: FailureClass;
  dueAt?: string | null;
  // Who has it in hand from now on (with `dueAt`: until when).
  hand?: string;
  authorizationId?: string;
  approvalId?: string;
  // The mission it is settled by, or waits for -- and whether that was made for it.
  missionId?: string;
  began?: boolean;
  gathered?: Gathering;
  readingId?: string;
  // It is put off (until then, or until its owner says otherwise), or not any more (null).
  putOff?: { until: string | null } | null;
}

const THERE: Record<Shown, (o: Occurrence, s: Shows) => boolean> = {
  reason: (_, s) => s.reason !== undefined && s.reason.code !== "" && s.reason.words !== "",
  due: (_, s) => typeof s.dueAt === "string",
  hand: (_, s) => s.hand !== undefined && typeof s.dueAt === "string",
  failure: (_, s) => s.failure !== undefined,
  authorization: (o, s) => (s.authorizationId ?? o.authorizationId) !== null,
  approval: (_, s) => s.approvalId !== undefined,
  mission: (_, s) => s.missionId !== undefined,
};

export function maySay(from: AutonomyOccurrenceState, to: AutonomyOccurrenceState, by: Mover): boolean {
  const step = STEPS[to];
  return step.by.includes(by) && (step.from.includes(from) || (by === "person" && step.asked?.includes(from) === true));
}

// The occurrence after a step -- or the step's refusal, naming what it lacks. Nothing of the one given is changed.
export function moved(o: Occurrence, to: AutonomyOccurrenceState, by: Mover, s: Shows, at: string): Occurrence {
  const step = STEPS[to];
  if (!maySay(o.state, to, by)) throw conflictWith("invalid_transition", `An occurrence that is ${o.state} cannot become ${to}${step.from.includes(o.state) ? ` by ${by === "person" ? "a person" : `the ${by}`}` : ""}.`, { from: o.state, to, by });
  const lacks = step.shows.filter((x) => !THERE[x](o, s));
  if (lacks.length > 0) throw conflictWith("invalid_transition", `An occurrence becomes ${to} only with its ${lacks.join(" and its ")}.`, { from: o.state, to, lacks });
  const settled = isSettledOccurrence(to);
  const inHand = to === "EVALUATING" || to === "DISPATCHING";
  const now = to === "READY" || to === "DISCOVERED" ? at : null;
  return {
    ...o,
    state: to,
    decision: s.decision ?? (inHand ? o.decision : null),
    reason: s.reason ?? (inHand ? o.reason : null),
    failure: to === "BLOCKED" ? (s.failure ?? null) : null,
    dueAt: settled ? null : (s.dueAt ?? now),
    takenBy: inHand ? (s.hand ?? null) : null,
    tries: inHand ? o.tries + 1 : settled || to === "READY" ? 0 : o.tries,
    gathered: s.gathered ?? o.gathered,
    readingId: s.readingId ?? o.readingId,
    putOff: s.putOff === undefined ? o.putOff : s.putOff === null ? null : { at, until: s.putOff.until },
    failures: to === "BLOCKED" ? o.failures + 1 : o.failures,
    authorizationId: s.authorizationId ?? o.authorizationId,
    approvalId: s.approvalId ?? o.approvalId,
    missionId: s.missionId ?? (inHand ? o.missionId : null),
    beganAt: s.missionId !== undefined && s.began === true ? at : o.beganAt,
    settledAt: settled ? at : null,
    updatedAt: at,
  };
}
