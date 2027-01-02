// WHETHER WHAT AN EMPLOYEE'S OWN WORK CAME TO IS WHAT WAS ASKED FOR (Orbit Web 0.9.1, ADR 0069). Whoever did the work says how it
// meets what was asked of it, and that alone is never enough. Orbit Web looks for what shows it -- in what it wrote down itself
// while the work was done, and where a change was proposed -- and, where its responsibility says so, a colleague who had no
// part in it looks at it after that. What is wrong is sent back, a bounded number of times, or goes to the owner with what was
// found. The owner accepts a result or does not, whatever this comes to: nothing here accepts anything.
import type { ResponsibilityKind, Verifier } from "./responsibilities.js";
import type { Checked } from "./validate.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
// Somebody's words as they can be kept: their lines stay, and what is no character of any (a control character, half of one) goes.
// eslint-disable-next-line no-control-regex -- control characters are what it leaves out
const NONE = /[\u0000-\u0009\u000b-\u001f\u007f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
function said(v: unknown, max: number): string | null {
  const words = typeof v === "string" && v.length <= max * 2 ? v.replace(/\r\n?/g, "\n").replace(NONE, " ").trim() : "";
  return words !== "" && words.length <= max ? words : null;
}
const oneOf = <T extends string>(v: unknown, of: readonly T[]): v is T => (of as readonly unknown[]).includes(v);

export const VERIFICATION_LIMITS = {
  howLength: 1000,
  // What shows one thing, and how long the name of one of them is.
  shownBy: 10,
  refLength: 500,
  limits: 20,
  limitLength: 500,
  // Of who checks it.
  whyLength: 1000,
  corrections: 10,
  correctionLength: 500,
  summaryLength: 4000,
  verdictBytes: 262_144,
} as const;
const L = VERIFICATION_LIMITS;

// ---- what Orbit Web looks for ----------------------------------------------------------------------------------------------

//   deliverables   every file it had to hand in is there, can be opened, and says something
//   criteria       it speaks to every acceptance criterion, and names what shows that it is met
//   sources        whatever it claims says where it is from
//   limits         it says what it could not find out, what it took for granted, and what it is unsure of
//   revision       what it is about is still what it was when the work on it began
//   commands       it ran what tries its result in its sandbox, and that ended well
//   checks         what its provider runs on the change it proposed went well, for exactly what it proposed
export const EVIDENCE_KINDS = ["deliverables", "criteria", "sources", "limits", "revision", "commands", "checks"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

// What goes with a kind of work, where nobody said anything else: what somebody found out says where it is from and what it does
// not know; what somebody did on a machine shows what it ran; what looks at a version is about the newest.
const USUAL: Partial<Record<ResponsibilityKind, readonly EvidenceKind[]>> = {
  investigate: ["sources", "limits"],
  research: ["sources", "limits"],
  report: ["sources", "limits"],
  business_analysis: ["sources", "limits"],
  review: ["revision"],
  verify: ["revision"],
  maintenance: ["commands"],
};
export const usualEvidence = (kind: ResponsibilityKind): EvidenceKind[] => ["deliverables", "criteria", ...(USUAL[kind] ?? [])];

// ---- what shows something --------------------------------------------------------------------------------------------------

// Named in one line each:
//   file:report.md                       a file of the same hand-in
//   input:request.json                   a file it was given in /input
//   command:3                            the third command it ran in this attempt
//   query:<receiptId>                    what it read from a database, by the receipt that answer had
//   repository:acme/tools                a repository it was given (repository:acme/tools:src/app.ts: a file in it)
//   https://github.com/acme/tools/...    a page
// Anything else is in its own words (a mail it read, a table it asked): said, and nothing Orbit Web can look for.
export type Shown =
  | { kind: "file"; name: string }
  | { kind: "input"; name: string }
  | { kind: "command"; n: number }
  | { kind: "query"; id: string }
  | { kind: "repository"; name: string; path: string | null }
  | { kind: "page"; url: string }
  | { kind: "words"; words: string };

const NAMED = /^(file|input|command|query|repository)\s*:\s*(.*)$/is;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function shownOf(ref: string): Shown {
  const line = ref.trim().replace(/\s+/g, " ");
  if (/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(line)) return { kind: "page", url: line };
  const [, kind, rest = ""] = NAMED.exec(line) ?? [];
  const name = rest.trim();
  if (kind === undefined || name === "") return { kind: "words", words: line };
  if (kind.toLowerCase() === "command") return /^\d{1,6}$/.test(name) ? { kind: "command", n: Number(name) } : { kind: "words", words: line };
  if (kind.toLowerCase() === "query") return UUID.test(name) ? { kind: "query", id: name.toLowerCase() } : { kind: "words", words: line };
  if (kind.toLowerCase() === "repository") {
    const at = name.indexOf(":");
    return { kind: "repository", name: (at === -1 ? name : name.slice(0, at)).trim(), path: at === -1 ? null : name.slice(at + 1).trim().replace(/^\/+/, "") || null };
  }
  // (Whether its area is said before it, or not: there is one of each name.)
  return { kind: kind.toLowerCase() === "file" ? "file" : "input", name: name.replace(/^\/?(output|input)\//, "") };
}
export const SHOWN_FORMS = "file:<name> (a file of this hand-in), input:<name> (a file you were given in /input), command:<number> (a command you ran in this attempt, by the number its answer had), query:<receiptId> (what you read from a database, by the receiptId of that answer), repository:<owner/name> or repository:<owner/name>:<path> (a repository you were given or asked about), or the address of a page. Anything else (a mail, a message) in a few words that say exactly which.";

// ---- what whoever did the work says of it ------------------------------------------------------------------------------------

//   yes      it is met
//   partly   some of it is
//   no       it is not: more work could meet it
//   cannot   it cannot be met as things are: something is missing, or one thing asked for rules out another
export const CRITERION_ANSWERS = ["yes", "partly", "no", "cannot"] as const;
export type CriterionMet = (typeof CRITERION_ANSWERS)[number];

export interface CriterionAnswer {
  // The criterion, by its place in the list (1 is the first).
  n: number;
  met: CriterionMet;
  how: string;
  // What shows it (Shown).
  shownBy: string[];
}
export interface HandoffAnswers {
  // (None: nobody asked for them.)
  criteria: CriterionAnswer[];
  // What it could not find out, what it took for granted, and what it is unsure of.
  limits: string[];
}

// As it is handed in. `criteria`: how many there are; `asked`: whether it has to speak to every one of them (else what it says of
// them is taken as far as it can be read).
export function readAnswers(v: { criteria?: unknown; limits?: unknown }, { criteria, asked }: { criteria: number; asked: boolean }): Checked<HandoffAnswers> {
  const errors: string[] = [];
  const answers = (Array.isArray(v.criteria) ? v.criteria.slice(0, 100) : []).flatMap((x, i) => answerOf(x, i, criteria, errors) ?? []);
  const numbers = answers.map((a) => a.n);
  const without = Array.from({ length: criteria }, (_, i) => i + 1).filter((n) => !numbers.includes(n));
  // (Of one it spoke to in a way nobody could read, that is what is said.)
  if (without.length > 0 && errors.length === 0) errors.push(`criteria says nothing of criterion ${without.join(", ")}: answer each of the ${criteria}, by its number`);
  const twice = [...new Set(numbers.filter((n, i) => numbers.indexOf(n) !== i))];
  if (twice.length > 0) errors.push(`criteria answers criterion ${twice.join(", ")} more than once`);
  const limits = (Array.isArray(v.limits) ? v.limits : []).map((x) => said(x, L.limitLength));
  const wrong = limits.length > L.limits || limits.some((x) => x === null) ? [`limits is a list of at most ${L.limits} texts of 1-${L.limitLength} characters`] : [];
  const readable = answers.filter((a, i) => numbers.indexOf(a.n) === i).sort((a, b) => a.n - b.n);
  return checked([...(asked ? errors : []), ...wrong], () => ({ criteria: readable, limits: limits as string[] }));
}

function answerOf(x: unknown, i: number, criteria: number, errors: string[]): CriterionAnswer | null {
  const a = isRecord(x) ? x : {};
  const n = typeof a.number === "string" && /^\d{1,3}$/.test(a.number) ? Number(a.number) : a.number;
  const which = Number.isInteger(n) ? `criterion ${String(n)}` : `criteria[${i}]`;
  const wrong: string[] = [];
  if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > criteria) wrong.push(`${which}: number must be the criterion's own, 1${criteria === 1 ? "" : `-${criteria}`}`);
  if (!oneOf(a.met, CRITERION_ANSWERS)) wrong.push(`${which}: met must be one of ${CRITERION_ANSWERS.join(", ")}`);
  const how = said(a.how, L.howLength);
  if (how === null) wrong.push(`${which}: how says, in 1-${L.howLength} characters, how it is met -- or what is missing`);
  const shownBy = Array.isArray(a.shown_by) ? a.shown_by.map((r) => said(r, L.refLength)) : [];
  if (shownBy.length > L.shownBy || shownBy.some((r) => r === null)) wrong.push(`${which}: shown_by is a list of at most ${L.shownBy} names of 1-${L.refLength} characters`);
  errors.push(...wrong);
  return wrong.length > 0 ? null : { n: n as number, met: a.met as CriterionMet, how: how as string, shownBy: shownBy as string[] };
}

// ---- what a colleague says of it -----------------------------------------------------------------------------------------------

// The one file a colleague who checks a result hands in.
export const VERDICT_FILE = "verdict.json";
//   cannot_tell   nothing they were given shows whether it is
export const VERDICT_ANSWERS = ["yes", "partly", "no", "cannot_tell"] as const;
export type VerdictMet = (typeof VERDICT_ANSWERS)[number];
export interface CheckVerdict {
  criteria: { n: number; met: VerdictMet; why: string }[];
  // What has to change, where anything does: one thing each.
  corrections: string[];
  summary: string;
}

export const verdictForm = (criteria: number): string => `${VERDICT_FILE} is one JSON object with these fields and no others:
- "criteria": for each of the ${criteria} acceptance criteria one object {"number": its number, "met": "yes" | "partly" | "no" | "cannot_tell", "why": what you looked at and what you saw there, 1-${L.whyLength} characters}. "cannot_tell" is for what nothing you were given shows.
- "corrections": what has to change, one thing each, at most ${L.corrections} texts of 1-${L.correctionLength} characters. At least one where anything is "partly" or "no"; an empty list where nothing has to.
- "summary": what you make of it as a whole, 1-${L.summaryLength} characters.`;

export function readVerdict(file: string, criteria: number): Checked<CheckVerdict> {
  let v: unknown;
  try {
    v = JSON.parse(file.replace(/^\uFEFF/, ""));
  } catch {
    return { ok: false, errors: ["it is not valid JSON"] };
  }
  if (!isRecord(v)) return { ok: false, errors: ["it is not one JSON object"] };
  const errors = Object.keys(v).filter((k) => !["criteria", "corrections", "summary"].includes(k)).map((k) => `${k} is not one of its fields`);
  const given = Array.isArray(v.criteria) ? v.criteria.slice(0, 100) : [];
  const read = given.map((x, i) => {
    const a = isRecord(x) ? x : {};
    const which = Number.isInteger(a.number) ? `criterion ${String(a.number)}` : `criteria[${i}]`;
    const why = said(a.why, L.whyLength);
    if (!Number.isInteger(a.number) || (a.number as number) < 1 || (a.number as number) > criteria) errors.push(`${which}: number must be 1${criteria === 1 ? "" : `-${criteria}`}`);
    if (!oneOf(a.met, VERDICT_ANSWERS)) errors.push(`${which}: met must be one of ${VERDICT_ANSWERS.join(", ")}`);
    if (why === null) errors.push(`${which}: why must be 1-${L.whyLength} characters`);
    return { n: a.number as number, met: a.met as VerdictMet, why: why ?? "" };
  });
  const numbers = read.map((a) => a.n);
  const without = Array.from({ length: criteria }, (_, i) => i + 1).filter((n) => !numbers.includes(n));
  if (without.length > 0) errors.push(`criteria says nothing of criterion ${without.join(", ")}`);
  if (new Set(numbers).size !== numbers.length) errors.push("criteria speaks to one of them more than once");
  const corrections = Array.isArray(v.corrections) ? v.corrections.map((x) => said(x, L.correctionLength)) : [null];
  if (corrections.length > L.corrections || corrections.some((x) => x === null)) errors.push(`corrections must be a list of at most ${L.corrections} texts of 1-${L.correctionLength} characters`);
  else if (corrections.length === 0 && read.some((a) => a.met === "no" || a.met === "partly")) errors.push("corrections must say what has to change, where a criterion is not met");
  const summary = said(v.summary, L.summaryLength);
  if (summary === null) errors.push(`summary must be 1-${L.summaryLength} characters`);
  return checked(errors, () => ({ criteria: read.sort((a, b) => a.n - b.n), corrections: corrections as string[], summary: summary as string }));
}

// ---- what it came to -------------------------------------------------------------------------------------------------------------

//   PASSED                  what was asked for was found
//   FAILED                  something asked for was looked for, and it is not so
//   PARTIAL                 some of it is so, and some is not
//   BLOCKED                 it could not be looked at: who or what would show it was not to be had
//   INSUFFICIENT_EVIDENCE   nothing shows whether it is so
export const VERIFICATION_OUTCOMES = ["PASSED", "FAILED", "PARTIAL", "BLOCKED", "INSUFFICIENT_EVIDENCE"] as const;
export type VerificationOutcome = (typeof VERIFICATION_OUTCOMES)[number];

export interface EvidenceView {
  // What was looked for (`colleague`: what the colleague who checked it says).
  of: EvidenceKind | "colleague";
  outcome: VerificationOutcome;
  words: string;
  // The single things that rests on.
  details: string[];
  // When the oldest of what it was given, ran or read for that was (null: none of it has a time that is known). It knows
  // nothing of what came after.
  asOf: string | null;
}

// One thing it names as showing something, and whether that is there (null: nothing Orbit Web can look for).
export interface ShownView {
  ref: string;
  there: boolean | null;
  words: string;
  // When it was given that, ran it, or first read from there (null: it is part of the result itself, or nobody knows).
  at: string | null;
}
export interface CriterionCheckView {
  n: number;
  criterion: string;
  // What whoever did the work says of it (null: it does not speak to it).
  said: { met: CriterionMet; how: string; shownBy: ShownView[] } | null;
  // What the colleague who checked it says (null: nobody did).
  colleague: { met: VerdictMet; why: string } | null;
}

//   looking         Orbit Web looks for it, or waits for what a provider runs
//   with_colleague  a colleague checks it
//   settled         it came to something
//   let_go          what was handed in is not waiting any more: nobody has to know
export const RESULT_CHECK_STATES = ["looking", "with_colleague", "settled", "let_go"] as const;
export type ResultCheckState = (typeof RESULT_CHECK_STATES)[number];

// A change it proposed outside: the pull request as its provider calls it, and the one commit and the files that is.
export interface ProposedChangeView {
  where: string;
  branch: string;
  commit: string;
  files: string[];
  at: string;
}

// One look at one hand-in.
export interface ResultCheckView {
  handoffRevision: number;
  state: ResultCheckState;
  outcome: VerificationOutcome | null;
  evidence: EvidenceView[];
  criteria: CriterionCheckView[];
  limits: string[];
  // What it claims, and where each of that is from (empty: it was not asked to say so, and did not).
  claims: { text: string; from: ShownView[] }[];
  // What it proposes: in each repository what was proposed since the hand-in before, or else what was proposed last.
  proposed: ProposedChangeView[];
  // Who checks it, or did (null: nobody was asked); `missionId`: their work on it.
  colleague: { employeeId: string; name: string; missionId: string | null; summary: string | null } | null;
  // What followed: it waits for its owner, or its employee was asked to mend it -- and why that (null: nothing did yet).
  then: { to: "owner" | "employee"; code: string; words: string } | null;
  // What they were asked to mend.
  corrections: string[];
  askedAt: string;
  settledAt: string | null;
}

// Everything about one mission's results, the newest first.
export interface WorkVerificationView {
  missionId: string;
  by: Verifier;
  evidence: EvidenceKind[];
  // The repositories it was given, each at the commit its copy was made from (null: nobody knows).
  repositories: { repository: string; branch: string; revision: string | null }[];
  // How often it was sent back by itself, and how often it may be.
  sentBack: { made: number; most: number };
  results: ResultCheckView[];
}
