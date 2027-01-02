// A RESPONSIBILITY, FROM SOMEBODY'S OWN WORDS (Orbit Web 0.9.1, ADR 0069). A person says what an employee is to look after, or what
// is to change about something it looks after already, and that employee's AI reads it. What comes of that is a DRAFT:
//
//   - it is made of what the words say. An AI only says which of them mean what: every name is looked up by Orbit Web among the
//     company's own records, every value is held to the check a form's are, and what was set aside is said;
//   - what could mean several things, or nothing that is there, is a QUESTION, never a guess. A person answers by choosing, by
//     leaving it out, or in more words;
//   - it is looked up again whenever it is read: what was missing when it was written may be there by now;
//   - it does nothing. Keeping it is the request a form makes (CreateResponsibilityRequest, ChangeResponsibilityRequest), and
//     switching it on is a person's yes to exactly what it says, like to any other. No words do either.
//
// Without an AI there is no draft, and everything else stays: the same document can be written by hand.
import type { ResponsibilityDocument, ResponsibilityPreview } from "./responsibilities.js";
import { RESPONSIBILITY_LIMITS } from "./responsibilities.js";
import type { ResponsibilityPart, ResponsibilityWords } from "./responsibility-words.js";
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

export const RESPONSIBILITY_DRAFT_LIMITS = {
  // What a person says in one go, and how often about one draft.
  wordsLength: 4000,
  rounds: 10,
  // The repositories they may choose beside their words.
  repositories: RESPONSIBILITY_LIMITS.repositories,
  // How many of an employee's are listed, and how long one is kept after anybody last said anything about it.
  listed: 20,
  keptDays: 30,
} as const;

// asked     its employee's AI reads what was said
// ready     it was read: `draft` is what came of it
// failed    what was said last came to nothing (`failure`); what had come of anything said before is still there
// stopped   a person did not want to wait
export const RESPONSIBILITY_DRAFT_STATES = ["asked", "ready", "failed", "stopped"] as const;
export type ResponsibilityDraftState = (typeof RESPONSIBILITY_DRAFT_STATES)[number];

// WHY SOMETHING IS ASKED BACK.
//   missing     something has to be named for this to work, and nothing was
//   unknown     nothing here is called that
//   ambiguous   several things here are called that
//   not_said    its AI named something the words do not
//   unclear     its AI could not tell what is meant
//   impossible  what was said cannot be as it was said (no such time zone, more than anybody may)
export const DRAFT_QUESTION_CODES = ["missing", "unknown", "ambiguous", "not_said", "unclear", "impossible"] as const;
export type DraftQuestionCode = (typeof DRAFT_QUESTION_CODES)[number];

// WHAT ANSWERS A QUESTION: one thing that is there, by its kind and its id (`repository:<id>`). `address` is a mail address, and
// `time_zone` an IANA name: of those anything that is one may be named. `today` is the owner's Orbit Today, and `action` one of
// RESPONSIBILITY_ACTIONS: yes, that too.
export const DRAFT_CHOICE_KINDS = ["repository", "project", "event_source", "today", "employee", "department", "mcp_server", "database", "mailbox", "teams_account", "chat", "address", "time_zone", "action"] as const;
export type DraftChoiceKind = (typeof DRAFT_CHOICE_KINDS)[number];
export interface DraftChoice {
  id: string;
  name: string;
}
export interface DraftQuestion {
  // What an answer names it by. The same question is called the same whenever the draft is read.
  key: string;
  // The part of the document it is about.
  at: string;
  code: DraftQuestionCode;
  // In one or two sentences: what is asked, and what the draft says until it is answered.
  words: string;
  // What the words call it (null: they do not).
  said: string | null;
  // What it could be, of what is there -- and of which kinds anything else that is there may be chosen as well (none: it is
  // answered in words, or left out).
  choices: DraftChoice[];
  kinds: DraftChoiceKind[];
  // Whether it may be left out. False: it cannot work without.
  optional: boolean;
}

// Something that was asked for and that no responsibility does, and why -- in Orbit Web's words.
export interface DraftCannot {
  said: string;
  words: string;
}

export interface ResponsibilityDraftResult {
  // As it would be kept: with everything nobody said anything about as it usually is -- or, of one that is there, as it is now.
  document: ResponsibilityDocument;
  // What that means, part by part.
  says: ResponsibilityWords[];
  questions: DraftQuestion[];
  // What a person answered of what was asked (null: that it is left out): it can be answered anew, like a question.
  settled: { question: DraftQuestion; choice: DraftChoice | null }[];
  cannot: DraftCannot[];
  // What Orbit Web made of the words that a person should know: nothing to do about any of it.
  notes: string[];
  // Why it could not be kept as it is, as its check says it (none: it could).
  incomplete: string[];
  // What switching it on would do, and what is in the way.
  preview: ResponsibilityPreview;
  // Of one that is there: what would change (none: nothing would, or it is a new one).
  changes: { part: ResponsibilityPart; before: string; after: string }[];
}

export interface ResponsibilityDraftView {
  id: string;
  employeeId: string;
  employeeName: string;
  // What it is to change (null: it is a new one), and the version that had when this was read: what a change of it is sent with.
  responsibilityId: string | null;
  responsibilityVersion: number | null;
  state: ResponsibilityDraftState;
  // Everything that was said about it, in order, and the repositories that were chosen beside it.
  said: { words: string; repositories: DraftChoice[]; at: string }[];
  askedAt: string;
  endedAt: string | null;
  // What its AI waits for before it can begin (null: for nothing).
  waiting: string | null;
  // Which model read it last (null: none yet).
  model: string | null;
  failure: { code: string; words: string } | null;
  // What came of it so far (null: nothing yet).
  draft: ResponsibilityDraftResult | null;
  version: number;
}

export interface ResponsibilityDraftSummary {
  id: string;
  responsibilityId: string | null;
  state: ResponsibilityDraftState;
  // What was said first, cut short.
  words: string;
  askedAt: string;
}

// GET /api/employees/:id/responsibilities/drafts
export interface ResponsibilityDraftList {
  employeeId: string;
  // Why its AI could read nothing now, in words (null: it can). Everything can be written by hand all the same.
  unavailable: string | null;
  items: ResponsibilityDraftSummary[];
}

// ---- requests ------------------------------------------------------------------------------------------------------

// POST /api/employees/:id/responsibilities/drafts: a new one, or (`responsibilityId`) a change of one it has.
export interface DraftResponsibilityRequest {
  words: string;
  // The company's repositories the person chose beside their words ("the repositories I selected"), by id.
  repositories: string[];
  responsibilityId: string | null;
}

// POST /api/responsibility-drafts/:id/say (If-Match): more words about the same.
export interface SayMoreRequest {
  words: string;
  // Null: as they were chosen before.
  repositories: string[] | null;
}

// POST /api/responsibility-drafts/:id/settle (If-Match): what something means, by its id -- or (null) that it is left out. Of a
// question that is asked, or that was answered before.
export interface SettleDraftQuestionRequest {
  key: string;
  choice: string | null;
}

// ---- checks --------------------------------------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const unknown = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const L = RESPONSIBILITY_DRAFT_LIMITS;

// (As they were written: nothing of them is changed but the ends of their lines.)
function wordsOf(v: unknown, errors: string[]): string {
  const words = typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim() : "";
  if (words.length === 0 || words.length > L.wordsLength || CONTROL.test(words)) errors.push(`words must be 1-${L.wordsLength} characters: what it should look after, in your own words`);
  return words;
}
function repositoriesOf(v: unknown, errors: string[]): string[] {
  if (Array.isArray(v) && v.length <= L.repositories && v.every(isWorkforceId)) return [...new Set(v as string[])];
  errors.push(`repositories must be at most ${L.repositories} of the company's repositories, by their ids`);
  return [];
}

export function checkDraftResponsibility(body: unknown): Checked<DraftResponsibilityRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknown(body, ["words", "repositories", "responsibilityId"]);
  const words = wordsOf(body.words, errors);
  const repositories = repositoriesOf(body.repositories ?? [], errors);
  const responsibilityId = body.responsibilityId ?? null;
  if (responsibilityId !== null && !isWorkforceId(responsibilityId)) errors.push("responsibilityId must be the id of what is to change, or null");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { words, repositories, responsibilityId: responsibilityId as string | null } };
}

export function checkSayMore(body: unknown): Checked<SayMoreRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknown(body, ["words", "repositories"]);
  const words = wordsOf(body.words, errors);
  const repositories = body.repositories === undefined || body.repositories === null ? null : repositoriesOf(body.repositories, errors);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { words, repositories } };
}

const isLine = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !CONTROL.test(v);
export function checkSettleDraftQuestion(body: unknown): Checked<SettleDraftQuestionRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknown(body, ["key", "choice"]);
  if (!isLine(body.key, 500)) errors.push("key must name a question of this draft");
  if (body.choice !== null && !isLine(body.choice, 500)) errors.push("choice must be the id of what is meant, or null to leave it out");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { key: body.key as string, choice: body.choice as string | null } };
}
