// WHAT AN EMPLOYEE'S AI SAYS THAT SOMETHING FOUND IS, AND WHAT ITS WORD IS WORTH (0.9.1, ADR 0069; pure). The rules come
// first and cost nothing; an AI is asked only where a responsibility says so, and only once the rules let a thing pass. It
// is asked with no tool in its hands, and answers with one block of a fixed shape (reading-prompt.ts). Of that answer:
//
//   - a block of another shape is no answer, and nothing is made up in its place;
//   - what only Orbit Web or a person says -- who may do what, by when, with which of the company's things -- is not its to
//     say: an answer that claims any of it is not used at all;
//   - it names things and people by the labels it was given, and each is looked up: a label that is none is taken out, and so
//     is an address, a number, a name or a date in its sentences that is nowhere in what it was given;
//   - what is left is ADVICE: it can keep work from beginning, or have the owner asked first. It lets nothing begin, lifts no
//     approval and no limit, and changes nothing its responsibility says.
import { WORK_CATEGORIES, type FailureClass, type ResponsibilityDocument, type WorkReading } from "@orbit-web/contracts";
import { lineOf } from "../../shared/domain.js";
import { isByHand, type Occurrence } from "./occurrence.js";
import { reasonOf, type Reason } from "./reasons.js";
import { TIME } from "./time-findings.js";

// How long an employee's AI may take over one question, in minutes: it has no tool, and everything it is asked about is in the
// question.
export const READING_MINUTES = 3;

// ---- whether it is asked, and when two questions are one ----------------------------------------------------------------

// Only of something found. (A time that came says what is to be done by itself, and so does a person who has it run.)
export const isAsked = (d: Pick<ResponsibilityDocument, "triage">, o: Pick<Occurrence, "what">): boolean => d.triage.ai && !isByHand(o) && o.what !== TIME;

// The actions by which an employee reads the text of something found.
export const READS = ["tool.connector", "email.read", "teams.read"] as const;
// What the clock alone changes says nothing new of a thing.
const BY_THE_CLOCK = new Set(["hours", "dueInDays"]);

// Everything its AI is asked by: what its responsibility is for, how much of a thing it may be given, and the thing as it
// stands. The same again is the same question, and has been answered.
export function askedOf(d: ResponsibilityDocument, o: Pick<Occurrence, "subject" | "round" | "what" | "workType" | "title" | "facts">): Record<string, unknown> {
  const { name, objective, description, workTypes, triage, work, actions } = d;
  const facts = Object.fromEntries(Object.entries(o.facts).filter(([k]) => !BY_THE_CLOCK.has(k)));
  return {
    v: 1,
    responsibility: { name, objective, description, workTypes, question: triage.question, instructions: work.instructions, reads: READS.filter((a) => actions.includes(a)) },
    thing: { subject: o.subject, round: o.round, what: o.what, type: o.workType, title: o.title, facts },
  };
}

// ---- its answer -------------------------------------------------------------------------------------------------------------

export const READING_BLOCK = "orbit-reading";
const FENCE = /```orbit-reading[ \t]*\r?\n([\s\S]*?)```/g;

const ROOM = { summary: 300, sentence: 500, line: 200, lines: 5, people: 3, answer: 16_000, notes: 12 } as const;

// What the labels it was given stand for: things found beside it (S1 is the thing itself), and employees.
export interface Labels {
  things: Readonly<Record<string, string>>;
  people: Readonly<Record<string, string>>;
}
export interface Said extends WorkReading {
  // Ids of records: occurrences, and employees.
  dependsOn: string[];
  restsOn: string[];
  involves: string[];
}
export type Read = { ok: true; said: Said; notes: string[] } | { ok: false; why: string };

type Json = Record<string, unknown>;
const isText = (v: unknown): v is string => typeof v === "string";
const isBoolean = (v: unknown): boolean => typeof v === "boolean";
const isTexts = (v: unknown): boolean => Array.isArray(v) && v.every(isText);
const isMaybe = (v: unknown): boolean => v === null || isText(v);

// Each thing it says: what it has to be, and what it is when it is not said (`must` alone: it has to be said).
const SHAPE: Record<string, { is: (v: unknown) => boolean; must: string; otherwise?: unknown }> = {
  category: { is: (v) => (WORK_CATEGORIES as readonly unknown[]).includes(v), must: `one of ${WORK_CATEGORIES.join(", ")}` },
  actionable: { is: isBoolean, must: "true or false" },
  summary: { is: (v) => isText(v) && v.trim() !== "", must: "a sentence" },
  requestedOutcome: { is: isMaybe, must: "a sentence or null", otherwise: null },
  context: { is: isMaybe, must: "a sentence or null", otherwise: null },
  expectedDeliverables: { is: isTexts, must: "a list of sentences", otherwise: [] },
  acceptanceCriteria: { is: isTexts, must: "a list of sentences", otherwise: [] },
  missingInformation: { is: isTexts, must: "a list of sentences", otherwise: [] },
  requiresClarification: { is: isBoolean, must: "true or false" },
  dependencies: { is: isTexts, must: "a list of labels", otherwise: [] },
  sourceReferences: { is: isTexts, must: "a list of labels", otherwise: [] },
  involves: { is: isTexts, must: "a list of labels", otherwise: [] },
  confidence: { is: (v) => typeof v === "number" && v >= 0 && v <= 1, must: "a number from 0 to 1" },
};

// What is a person's to say, or Orbit Web's: who may do what, when, with what and for how much -- by any of its names.
const NOT_ITS_TO_SAY = new Set([
  ..."deadline due duedate approve approved approval approvals permission permissions grant grants granted authority authorization authorized authorised".split(" "),
  ..."action actions allow allowed budget budgets limit limits mode policy policies governance priority critical scope role privilege privileges".split(" "),
  ..."repository repositories resource resources connection connections recipient recipients employee employees employeeid assignee assignees assign assigned assignedto assignto".split(" "),
  ..."tool tools command commands credential credentials token secret password enable enabled autonomy responsibility trigger triggers begin start execute run decision verdict state status".split(" "),
]);
const nameOf = (k: string): string => k.toLowerCase().replace(/[^a-z]/g, "");

export function readAnswer(answer: string, labels: Labels, given: string): Read {
  const blocks = [...answer.matchAll(FENCE)];
  if (blocks.length !== 1) return { ok: false, why: blocks.length === 0 ? "it answered with no such block" : "it answered with more than one block" };
  const text = blocks[0]?.[1] ?? "";
  if (text.length > ROOM.answer) return { ok: false, why: "its answer is longer than an answer may be" };
  const v = parsed(text);
  if (v === null) return { ok: false, why: "its answer is no JSON object" };
  const claimed = Object.keys(v).filter((k) => NOT_ITS_TO_SAY.has(nameOf(k)));
  if (claimed.length > 0) return { ok: false, why: `it claimed what is not its to say (${claimed.slice(0, 5).map((k) => lineOf(k, 40)).join(", ")})` };
  const wrong = Object.entries(SHAPE).filter(([k, s]) => (v[k] === undefined ? s.otherwise === undefined : !s.is(v[k])));
  if (wrong.length > 0) return { ok: false, why: wrong.slice(0, 3).map(([k, s]) => `${k} has to be ${s.must}`).join("; ") };
  return taken(v, labels, given.toLowerCase());
}

function parsed(text: string): Json | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

// What is taken of an answer that has its shape, and what of it is not.
function taken(v: Json, labels: Labels, given: string): Read {
  const notes: string[] = [];
  const of = <T>(k: string): T => (v[k] ?? SHAPE[k]?.otherwise) as T;
  const sentence = (k: string, max: number): string | null => {
    const s = of<string | null>(k);
    return s === null ? null : known(lineOf(s, max), given, notes) || null;
  };
  const list = (k: string): string[] => {
    const all = of<string[]>(k).map((s) => known(lineOf(s, ROOM.line), given, notes)).filter((s) => s !== "");
    if (all.length > ROOM.lines) notes.push(`Of ${k}, the first ${ROOM.lines} are kept.`);
    return all.slice(0, ROOM.lines);
  };
  const ids = (k: string, of_: Labels[keyof Labels], max: number): string[] => {
    const named = [...new Set(of<string[]>(k).map((l) => l.trim().toUpperCase()))].filter((l) => l !== "S1");
    for (const l of named.filter((l) => of_[l] === undefined)) notes.push(`It named ${lineOf(l, 40) || "nothing"}, which is nothing it was given.`);
    return named.flatMap((l) => (of_[l] === undefined ? [] : [of_[l]])).slice(0, max);
  };
  for (const k of Object.keys(v).filter((k) => SHAPE[k] === undefined)) notes.push(`It said "${lineOf(k, 40)}", which nobody asked for.`);
  const said: Said = {
    category: of("category"), actionable: of("actionable"), summary: sentence("summary", ROOM.summary) ?? "", requestedOutcome: sentence("requestedOutcome", ROOM.sentence), context: sentence("context", ROOM.sentence),
    expectedDeliverables: list("expectedDeliverables"), acceptanceCriteria: list("acceptanceCriteria"), missingInformation: list("missingInformation"),
    requiresClarification: of("requiresClarification"), confidence: of("confidence"),
    dependsOn: ids("dependencies", labels.things, ROOM.lines), restsOn: ids("sourceReferences", labels.things, ROOM.lines), involves: ids("involves", labels.people, ROOM.people),
  };
  return said.summary === "" ? { ok: false, why: "summary has to be a sentence" } : { ok: true, said, notes: notes.slice(0, ROOM.notes) };
}

// What names somebody or something all by itself. Of these an AI may say what it was given, and nothing else (`given`: in lower
// case).
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const NAMES: readonly { of: string; is: RegExp }[] = [
  { of: "an address", is: /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?]/gi },
  { of: "an e-mail address", is: /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu },
  { of: "somebody", is: /(?<![\p{L}\p{N}._%+-])@[\p{L}\p{N}][\p{L}\p{N}_-]*(?![\p{L}\p{N}_-]*[/.]\p{L})/gu },
  { of: "a number", is: /(?<![\p{L}\p{N}&#!/])(?:[\w.-]+\/[\w.-]+)?[#!]\d+\b/gu },
  { of: "a commit", is: /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi },
  { of: "a date", is: new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b|\\b\\d{1,2}\\.\\d{1,2}\\.\\d{4}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\b|\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}\\s+tháng\\s+\\d{1,2}\\b`, "giu") },
];
const LEFT_OUT = "(left out)";

export function known(sentence: string, given: string, notes: string[]): string {
  return NAMES.reduce((text, { of, is }) => text.replace(is, (name) => {
    if (given.includes(name.toLowerCase())) return name;
    notes.push(`It named ${of} it was not given (${lineOf(name, 80)}).`);
    return LEFT_OUT;
  }), sentence);
}

// ---- what its word is worth -------------------------------------------------------------------------------------------------

// How sure it has to be for its word to end a matter, or to let it go on with nobody asked.
const SURE = 0.6;

// What becomes of the thing: nothing is begun for it; its owner is asked first; or (null) everything goes on as it would have.
export function heeded(s: WorkReading): { no: Reason } | { asks: Reason } | null {
  if (!s.actionable && s.confidence >= SURE) return { no: reasonOf("nothing_in_it") };
  if (s.requiresClarification) return { asks: reasonOf("unclear") };
  return s.confidence < SURE ? { asks: reasonOf("unsure") } : null;
}

// ---- when there is no answer ------------------------------------------------------------------------------------------------

// Why there is none, what kind of failure that is, and the reason what waited for it has now. `again`: it may come right by
// itself. A few words of detail go with it (the AI CLI's own, a connector's).
//
//   away        the AI failed, was cut off, or took too long
//   not_ready   it cannot be asked as its employee is set up now
//   not_allowed the account's policy does not let it be asked
//   no_text     the text of the thing could not be read (it is never judged by half of it)
//   unusable    it answered, and the answer has not the shape, or claims what is not its to say
export type NotRead = "away" | "not_ready" | "not_allowed" | "no_text" | "unusable";
export const NOT_READ: Record<NotRead, { failure: FailureClass; reason: Reason; again: boolean }> = {
  away: { failure: "TRANSIENT", reason: reasonOf("not_read"), again: true },
  not_ready: { failure: "RESOURCE", reason: reasonOf("not_read"), again: false },
  not_allowed: { failure: "AUTHORIZATION", reason: reasonOf("not_read"), again: false },
  no_text: { failure: "TRANSIENT", reason: reasonOf("source_unavailable"), again: true },
  unusable: { failure: "HUMAN_DECISION", reason: reasonOf("not_understood"), again: true },
};
// It was never asked, for there was no sandbox to ask it in: nobody's failure, and what waits for its answer goes on waiting.
export const NO_PLACE = "no_place";
