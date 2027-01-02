// WHAT A RESPONSIBILITY WOULD DO (Orbit Web 0.9.1, ADR 0069), seen before anybody switches it on. What its sources told in the
// days before, or say now, is asked every question the real thing asks, by the same code, and each thing comes to what it
// would come to -- and why. Nothing is begun by it, asked of anybody, sent or written down: it only reads what Orbit Web has,
// in a transaction in which the database lets it do nothing else, and nobody outside is asked anything.
//
// Three things are taken for granted, or there would be nothing to see: that it is switched on, with its owner's yes to what
// it says; that its employee's autonomy is on, as it is set now or as the request says; and that nothing holds them up for now,
// as their hours do, a pause, or other work. Which of these are not so is said (`assumed`, `now`). Everything else is as it is:
// what its employee may read, what the account's policy lets them, who is at what already.
//
// What is reckoned and not known is kept apart, in `estimate`. Seeing all of this switches nothing on.
import { AUTOMATION_LIMITS, isFieldPath, type ConditionTrace } from "./automation.js";
import { AUTONOMY_MODES, type AutonomyActionView, type AutonomyMode } from "./autonomy.js";
import { checkResponsibilityDocument, FINDING_FIELDS, RESPONSIBILITY_EVENT_NAMES, WEBHOOK_FIELD_PREFIX, WORK_TYPES, type FindingField, type ResponsibilityAccess, type ResponsibilityAction, type ResponsibilityDocument, type ResponsibilityEvent, type ResponsibilityPreview, type WorkType } from "./responsibilities.js";
import type { ResponsibilityPart, ResponsibilityWords } from "./responsibility-words.js";
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

export const SIMULATION_LIMITS = {
  // How far back what its sources told is looked through: what is kept of it is kept for so long.
  days: { min: 1, usual: 7, max: 30 },
  // Of one source, so much of what it told; of what is the responsibility's business, so many things are asked everything else;
  // and so many of each outcome are shown one by one.
  told: 1000,
  judged: 100,
  shown: 30,
  // Things a person makes up, to see what would come of them.
  examples: 10,
  exampleTitle: 300,
  exampleFields: 30,
  exampleText: 1000,
} as const;

// WHAT WOULD COME OF ONE THING. Each comes to exactly one of these.
//
//   begins        work on it would begin by itself
//   asks          its owner would be asked first
//   off_hours     work would begin, but not when it came: its employee did not work then
//   given         it would be among what the next piece of work is given to do
//   noted         it would be written down, and nothing begun
//   waits         something else has to be over first, or somebody put it off
//   handled       somebody is at it already, or was, or it is settled
//   blocked       something is in the way that a person has to change
//   over          it was its business when it was told of, and is over by now: what work on it would have met then, nobody knows
//   own_doing     it came of its employee's own work, or of a long chain of work that began by itself
//   not_matching  it is none of its business: another kind of thing, or not as its conditions say
export const SIMULATED_OUTCOMES = ["begins", "asks", "off_hours", "given", "noted", "waits", "handled", "blocked", "over", "own_doing", "not_matching"] as const;
export type SimulatedOutcome = (typeof SIMULATED_OUTCOMES)[number];

export const SIMULATED_OUTCOME_TEXT: Record<SimulatedOutcome, string> = {
  begins: "Work would begin",
  asks: "You would be asked first",
  off_hours: "Came outside working time: work would begin once its employee works again",
  given: "Would go into its next piece of work",
  noted: "Would be noted, and nothing begun",
  waits: "Would wait",
  handled: "Taken care of already",
  blocked: "Something is in the way",
  over: "Matched then, and is over by now",
  own_doing: "Came of its employee's own work",
  not_matching: "Does not match",
};

// One of its sources, and how far what it says can be relied on.
export interface SimulatedSource {
  source: string;
  name: string;
  // From when to when what it told was looked through (`from` null: what is so now was asked, whenever it became so).
  from: string | null;
  until: string;
  found: number;
  // When anything was heard of it last: of an event source, its last event; of your Orbit Today, when the place it has not read
  // for the longest was read (null: never; or it is Orbit Web itself, which knows at once).
  heardAt: string | null;
  // Why it could not be read at all: what is there is NOT KNOWN then, which is not that there is nothing.
  failing: string | null;
  // What of it could not be read, although the rest was.
  missing: string | null;
  // There is more than was looked through: everything after `until`.
  cut: boolean;
}

export const EXAMPLE = "example";

export interface SimulatedThing {
  // The same for the same thing in the same round of it, whoever looks.
  key: string;
  // Where it was found, as `sources` names it (EXAMPLE: nowhere, a person made it up).
  source: string;
  what: string;
  workType: WorkType | null;
  title: string;
  url: string | null;
  reference: string;
  // When it was told of (null: it has become so, or is simply there).
  toldAt: string | null;
  outcome: SimulatedOutcome;
  reason: { code: string; words: string };
  // When that would be, where it would not be at once (null: at once, or nobody can say).
  until: string | null;
  // The mission that has it already.
  missionId: string | null;
  // Its employee's AI would be asked what it is before anything begins. What that would say is not known.
  asksAi: boolean;
  // Its place among those work would begin on, or be asked about, in the order its employee takes them; and what counts for it.
  place: number | null;
  why: string[];
  // Of what does not match: which kind of thing it would have to be (none: it is one of those), and each of its conditions that
  // did not hold, with what was found instead.
  wanted: WorkType[];
  conditions: ConditionTrace[];
}

// THE ONE PIECE OF WORK THERE WOULD BE, where it comes by the hour or by a person's word: about everything that is `given`.
export const SIMULATED_PIECES = ["begins", "asks", "noted", "waits", "blocked", "nothing"] as const;
export interface SimulatedPiece {
  outcome: (typeof SIMULATED_PIECES)[number];
  reason: { code: string; words: string };
  given: number;
  // How much more there is than one piece of work is given.
  leftOut: number;
}

// RECKONED, AND NOT KNOWN: from what came in the days looked at, and from the limits that are set.
export interface SimulatedEstimate {
  // How many pieces of work would have begun in so many days, each at its employee's hours and as far as the limits of a day let
  // it -- where things are found one by one, had every result been accepted in time; where it comes by the hour, how often its
  // time comes in the days ahead -- and the most in one of them.
  days: number;
  pieces: number;
  busiest: { day: string; pieces: number } | null;
  // How many of them would still have waited for their turn at the end: more came than a day has room for.
  behind: number;
  // The most there can be: pieces of its work in a day, results of it that wait for you at once, minutes of one attempt, and
  // minutes of everything its employee begins by itself in a day.
  most: { piecesADay: number; resultsAtOnce: number; minutesAnAttempt: number; minutesADay: number };
  // What an attempt has to itself while it runs (null: its employee has nothing set up for that yet).
  attempt: { cpuMillis: number; memoryMiB: number } | null;
  // Of how many of these its employee's AI would be asked first what they are.
  readings: number;
  // What its own attempts took until now, measured (null: it has had none).
  measured: { attempts: number; minutesEach: number } | null;
}

// WHAT IT COULD DO OUTSIDE ORBIT WEB, as its employee is taken to be set and as the policy is.
export interface SimulatedEffect {
  action: ResponsibilityAction;
  // Each time it is only proposed, and done when its owner said yes to exactly that.
  asksFirst: boolean;
  words: string;
}

export interface SimulatedCounts {
  // `told`: what was told of in so many days. `so`: what is so now. `given`: what its next piece of work could be about.
  basis: "told" | "so" | "given";
  days: number | null;
  // Everything that was found, each thing once, and what it comes to. What matches as well, and was asked nothing further
  // because there is so much of it, is `unasked`: all of these together are what was looked at.
  looked: number;
  counts: Record<SimulatedOutcome, number>;
  unasked: number;
  // How many of its sources could not be read, or not all of it: what is there is not known then, which is not that there is
  // nothing.
  unread: number;
  // (null: each thing it finds is a piece of work of its own.)
  piece: SimulatedPiece | null;
}

// WHAT A CHANGE WOULD CHANGE: how the responsibility as it is now does with the very same things, and which of them would come
// to something else.
export interface SimulatedComparison extends SimulatedCounts {
  // (Of `differs`: what was asked nothing further on either side is not among them.)
  changes: { part: ResponsibilityPart; before: string; after: string }[];
  // (null: as it was, or as it would be, it does not find that at all.)
  differs: { key: string; title: string; reference: string; before: SimulatedOutcome | null; after: SimulatedOutcome | null }[];
  // How many more there are of them than are listed.
  more: number;
}

export interface ResponsibilitySimulation extends SimulatedCounts {
  employeeId: string;
  employeeName: string;
  // (null: one that is not kept yet.)
  responsibilityId: string | null;
  digest: string;
  asOf: string;
  // How its employee is taken to be set.
  as: { mode: AutonomyMode; backgroundAllowed: boolean };
  // What is taken for granted here and is not so now.
  assumed: { code: string; words: string }[];
  // What holds its employee up now, whatever was found (none: nothing does).
  now: { code: string; words: string; until: string | null }[];
  sources: SimulatedSource[];
  // Those something would come of first; and how many more there are than are shown.
  things: SimulatedThing[];
  more: number;
  // What a person made up, and what would come of it: counted nowhere.
  examples: SimulatedThing[];
  // What it says, in words: what it does, what it hands in, who looks at that.
  says: ResponsibilityWords[];
  // What its yes would cover, and what is missing for it.
  preview: ResponsibilityPreview;
  access: Pick<ResponsibilityAccess, "begins" | "resources" | "gone" | "departments" | "recipients"> & { actions: AutonomyActionView[] };
  effects: SimulatedEffect[];
  estimate: SimulatedEstimate;
  // What is only known when the work begins.
  notes: string[];
  compared: SimulatedComparison | null;
}

// ---- requests ------------------------------------------------------------------------------------------------------

// Something a person makes up. Nothing is looked up about it: who could be at it, or whether it is so, nobody asks.
export interface SimulationExample {
  // What happened to it (null: it is what a condition or a time finds).
  event: ResponsibilityEvent | null;
  title: string;
  workType: WorkType | null;
  // Which of the company's repositories it is in (null: in none).
  repositoryId: string | null;
  // When it came (null: now).
  at: string | null;
  // What is known of it, by the names FINDING_FIELDS has, or `event.<path>` of a generic webhook.
  facts: Record<string, string | number | boolean | string[]>;
}

// POST /api/employees/:id/responsibilities/simulate: one that is not kept yet (`document` is needed then).
// POST /api/responsibilities/:id/simulate: one that is -- as it is, or as it would be with this document, side by side.
export interface SimulateResponsibilityRequest {
  document: ResponsibilityDocument | null;
  // How far back what its sources told is looked through (null: a week -- and where its work comes by the hour, as far as it is
  // from one of its times to the next). One that had pieces of work by the hour already looks no further back than to the last
  // of them, as it would.
  days: number | null;
  as: { mode: AutonomyMode; backgroundAllowed: boolean } | null;
  examples: SimulationExample[];
}

// ---- checks --------------------------------------------------------------------------------------------------------

const L = SIMULATION_LIMITS;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const unknown = (v: Record<string, unknown>, allowed: readonly string[], of: string): string[] => Object.keys(v).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of ${of}`);
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;
const isLine = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max && !CONTROL.test(v);
const isMoment = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && /^\d{4}-\d\d-\d\dT/.test(v) && !Number.isNaN(Date.parse(v));
const isOneOf = <T extends string>(of: readonly T[], v: unknown): v is T => (of as readonly unknown[]).includes(v);

const isText = (v: unknown): v is string => typeof v === "string" && v.length <= L.exampleText;
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 50 && v.every((x) => isText(x));
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const IS: Record<(typeof FINDING_FIELDS)[FindingField], { of: (v: unknown) => boolean; words: string }> = {
  text: { of: isText, words: `a text of at most ${L.exampleText} characters` },
  number: { of: isNumber, words: "a number" },
  yes_no: { of: (v) => typeof v === "boolean", words: "true or false" },
  list: { of: isList, words: "a list of at most 50 texts" },
};
// (What it is called and what kind of thing it is stand beside its fields.)
const OF_ITSELF: readonly string[] = ["title", "type"];

function wrongFact(k: string, v: unknown): string | null {
  if (OF_ITSELF.includes(k)) return `is said beside them: title, workType`;
  if (k.startsWith(WEBHOOK_FIELD_PREFIX)) {
    if (!isFieldPath(k.slice(WEBHOOK_FIELD_PREFIX.length))) return `names no field: 1-${AUTOMATION_LIMITS.fieldPathKeys} keys joined by dots`;
    return isText(v) || isNumber(v) || typeof v === "boolean" || isList(v) ? null : `must be a text, a number, true or false, or a list of texts`;
  }
  const type = Object.hasOwn(FINDING_FIELDS, k) ? FINDING_FIELDS[k as FindingField] : undefined;
  if (type === undefined) return "is no field of anything a responsibility finds";
  return IS[type].of(v) ? null : `must be ${IS[type].words}`;
}

function exampleOf(at: string, v: unknown, errors: string[]): SimulationExample | null {
  if (!isRecord(v)) {
    errors.push(`${at} must be an object`);
    return null;
  }
  const before = errors.length;
  errors.push(...unknown(v, ["event", "title", "workType", "repositoryId", "at", "facts"], at));
  const [event, workType, repositoryId, when, facts] = [v.event ?? null, v.workType ?? null, v.repositoryId ?? null, v.at ?? null, v.facts ?? {}];
  if (event !== null && !isOneOf(RESPONSIBILITY_EVENT_NAMES, event)) errors.push(`${at}.event must be one of the events a responsibility can wait for, or null`);
  if (!isLine(v.title, L.exampleTitle)) errors.push(`${at}.title must be one line of 1-${L.exampleTitle} characters`);
  if (workType !== null && !isOneOf(WORK_TYPES, workType)) errors.push(`${at}.workType must be one of ${WORK_TYPES.join(", ")}, or null`);
  if (repositoryId !== null && !isWorkforceId(repositoryId)) errors.push(`${at}.repositoryId must be the id of one of the company's repositories, or null`);
  if (when !== null && !isMoment(when)) errors.push(`${at}.at must be a moment like 2027-01-04T09:00:00Z, or null`);
  if (!isRecord(facts) || Object.keys(facts).length > L.exampleFields) errors.push(`${at}.facts must be an object of at most ${L.exampleFields} fields`);
  else for (const [k, x] of Object.entries(facts)) {
    const wrong = wrongFact(k, x);
    if (wrong !== null) errors.push(`${at}.facts.${k.slice(0, 120)} ${wrong}`);
  }
  if (errors.length > before) return null;
  return { event: event as ResponsibilityEvent | null, title: (v.title as string).trim(), workType: workType as WorkType | null, repositoryId: repositoryId as string | null, at: when === null ? null : new Date(when as string).toISOString(), facts: facts as SimulationExample["facts"] };
}

function asOf(v: unknown, errors: string[]): SimulateResponsibilityRequest["as"] {
  if (v === undefined || v === null) return null;
  if (isRecord(v) && unknown(v, ["mode", "backgroundAllowed"], "as").length === 0 && isOneOf(AUTONOMY_MODES, v.mode) && typeof v.backgroundAllowed === "boolean") return { mode: v.mode, backgroundAllowed: v.backgroundAllowed };
  errors.push(`as must say how its employee is to be taken: { mode: ${AUTONOMY_MODES.join(" | ")}, backgroundAllowed: true | false }, or null for how they are set now`);
  return null;
}

export function checkSimulateResponsibility(body: unknown): Checked<SimulateResponsibilityRequest> {
  const b = body === undefined || body === null ? {} : body;
  if (!isRecord(b)) return NOT_OBJECT;
  const errors = unknown(b, ["document", "days", "as", "examples"], "this request");
  const document = b.document === undefined || b.document === null ? null : checkResponsibilityDocument(b.document);
  if (document !== null && !document.ok) errors.push(...document.errors);
  const days = b.days ?? null;
  if (days !== null && (!Number.isInteger(days) || (days as number) < L.days.min || (days as number) > L.days.max)) errors.push(`days must be a whole number from ${L.days.min} to ${L.days.max}, or null`);
  const as = asOf(b.as, errors);
  const given = b.examples ?? [];
  if (!Array.isArray(given) || given.length > L.examples) errors.push(`examples must be a list of at most ${L.examples}`);
  const examples = Array.isArray(given) && given.length <= L.examples ? given.map((x, n) => exampleOf(`examples[${n}]`, x, errors)) : [];
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { document: document === null ? null : (document as { value: ResponsibilityDocument }).value, days: days as number | null, as, examples: examples as SimulationExample[] } };
}

// ---- in words ------------------------------------------------------------------------------------------------------

const many = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;
const PIECE_TEXT: Record<SimulatedPiece["outcome"], string> = {
  begins: "One piece of work would begin",
  asks: "You would be asked whether one piece of work may begin",
  noted: "Its time would be noted, and nothing begun",
  waits: "Its work would wait",
  blocked: "Its work could not begin: something is in the way",
  nothing: "No work would begin",
};
const LOOKED_AT: Record<SimulatedCounts["basis"], (n: number, days: number | null) => string> = {
  told: (n, days) => `${n === 0 ? "Nothing" : many(n, "thing", "things")} came in the last ${days === 1 ? "day" : `${days ?? 0} days`}.`,
  so: (n) => (n === 0 ? "There is nothing to look at now." : `${many(n, "thing there is now was", "things there are now were")} looked at.`),
  given: (n) => (n === 0 ? "There is nothing for it to look at now." : `There ${n === 1 ? "is" : "are"} ${many(n, "thing", "things")} its next piece of work could be about.`),
};

// "46 things came in the last 7 days. Work would begin: 7. Taken care of already: 3. …", and no number that nobody counted.
export function simulationInWords({ basis, days, looked, counts, unasked, unread, piece }: SimulatedCounts): string {
  // (A piece of work that looks nowhere is all there is to say of it; and nobody says there is nothing who could not look.)
  const first = looked === 0 && (unread > 0 || (piece !== null && piece.outcome !== "nothing" && piece.given === 0)) ? [] : [LOOKED_AT[basis](looked, days)];
  const unknown = unread === 0 ? [] : [`${unread === 1 ? "One of its sources" : `${unread} of its sources`} could not be read, or not all of it: what is there is not known.`];
  const said = SIMULATED_OUTCOMES.filter((o) => counts[o] > 0).map((o) => `${SIMULATED_OUTCOME_TEXT[o]}: ${counts[o]}.`);
  const further = unasked === 0 ? [] : [`${many(unasked, "more matches", "more match")}, and ${unasked === 1 ? "was" : "were"} asked nothing further.`];
  const work = piece === null ? [] : [`${PIECE_TEXT[piece.outcome]}${piece.given === 0 ? "" : `, about ${many(piece.given, "thing", "things")}`}${piece.leftOut === 0 ? "" : ` (${many(piece.leftOut, "more waits", "more wait")} for the next)`}.`];
  return [...first, ...unknown, ...said, ...further, ...work].join(" ");
}

const RECKONED: Record<SimulatedCounts["basis"], (e: SimulatedEstimate) => string> = {
  told: (e) => `About ${many(e.pieces, "piece", "pieces")} of work would have begun in ${many(e.days, "day", "days")}${e.busiest === null || e.days === 1 ? "" : `, at most ${e.busiest.pieces} in one of them`}.`,
  so: (e) => `About ${many(e.pieces, "piece", "pieces")} of work would begin on the first day.`,
  given: (e) => (e.pieces === 0 ? "It begins when you have it run." : `Its time comes ${e.pieces === 1 ? "once" : `${e.pieces} times`} in the next ${many(e.days, "day", "days")}.`),
};

// What is reckoned, in words: each of these is an estimate, or a limit that is set.
export function estimateInWords(basis: SimulatedCounts["basis"], e: SimulatedEstimate): string[] {
  const { most, attempt, measured } = e;
  return [
    RECKONED[basis](e),
    ...(e.behind === 0 ? [] : [`${e.behind} more would have waited for a day with room.`]),
    `At most ${many(most.piecesADay, "piece of its work begins", "pieces of its work begin")} in a day, and while ${many(most.resultsAtOnce, "result waits", "results wait")} for you nothing new does.`,
    `An attempt takes at most ${many(most.minutesAnAttempt, "minute", "minutes")}${attempt === null ? "" : `, with ${attempt.cpuMillis / 1000} vCPU and ${attempt.memoryMiB} MiB of memory to itself`}.`,
    `Everything its employee begins by itself takes at most ${many(most.minutesADay, "minute", "minutes")} in a day.`,
    ...(e.readings === 0 ? [] : [`Its employee's AI would be asked what ${many(e.readings, "of them is", "of them are")} first.`]),
    ...(measured === null ? [] : [`Its ${many(measured.attempts, "attempt", "attempts")} until now took ${many(measured.minutesEach, "minute", "minutes")} on average.`]),
    "What its AI costs for that is not known beforehand.",
  ];
}
