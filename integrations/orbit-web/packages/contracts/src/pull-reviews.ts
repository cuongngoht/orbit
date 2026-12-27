// REVIEWS PREPARED FOR A PERSON (Orbit Web 0.9.0, ADR 0067, F7): somebody asked the owner to review a pull request, it
// waited longer than a rule of theirs lets it, and a department prepared the draft of what they might say.
//
// The rule, what it starts work with, under which grant and limits, and its history are Automation's; the work is an
// ordinary mission of an ordinary department. What is kept here is the one thing neither knows: which VERSION of which
// change a draft is about -- its last commit, and where it left the branch it goes into -- so that one version is prepared
// once whatever asks for it, and a draft of an older version is never taken for one of this.
//
// A DRAFT IS HELD TO THE CHANGE. Every finding names a file and a line the change shows, and Orbit puts the line itself
// beside it; one that names anything else is not taken. Which commands ran is Orbit's own record, never the draft's word.
// Nothing is said at the provider: the draft is read, changed and copied by the person it was prepared for.
import { AUTOMATION_LIMITS, checkReviewTerms, grantLimitsOf, type AutomationGrantLimits, type AutomationGrantState, type ReviewTerms, type TriggerRuleView } from "./automation.js";
import type { TodaySince } from "./today-items.js";
import type { TodayTrouble } from "./today-sources.js";
import type { TodayProvider } from "./today.js";
import type { Checked } from "./validate.js";
import { isWorkforceId, type MissionState } from "./workforce.js";

export const PULL_REVIEW_LIMITS = {
  // A draft: its findings, and how long each part of it may be.
  findings: 50,
  summary: 4_000,
  title: 200,
  text: 2_000,
  path: 1_000,
  // What was only read, and what could not be verified.
  notes: 50,
  note: 500,
  // The person's own text of it (GitHub takes 65,536 characters in one comment).
  own: 60_000,
  // Commands shown with a draft, and versions listed of one pull request.
  ran: 100,
  versions: 10,
  // Reviews that wait, shown with a rule that is being written.
  outlook: 50,
} as const;

// ---- the draft ------------------------------------------------------------------------------------------------------------

// The file a draft is handed in as.
export const REVIEW_DRAFT_FILE = "review.json";

// How much a finding matters: `blocker` must be put right before the change goes in; a `note` need not be at all.
export const REVIEW_SEVERITIES = ["blocker", "major", "minor", "note"] as const;
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];
// What it is about: what the change does, what it does to data, who relied on how it was, what worked before, what no test
// holds, and who could misuse it.
export const REVIEW_AREAS = ["behaviour", "data", "compatibility", "regression", "tests", "security"] as const;
export type ReviewArea = (typeof REVIEW_AREAS)[number];
// Whose line it names: the file as the change leaves it, or as it was.
export const REVIEW_SIDES = ["new", "old"] as const;
export type ReviewSide = (typeof REVIEW_SIDES)[number];

export interface ReviewFinding {
  severity: ReviewSeverity;
  area: ReviewArea;
  file: string;
  side: ReviewSide;
  line: number;
  title: string;
  // What shows it, what comes of it, what would put it right, and what test would hold it.
  evidence: string;
  effect: string;
  fix: string;
  test: string;
}

export interface ReviewDraft {
  summary: string;
  findings: ReviewFinding[];
  // What was only read, never run; and what could not be verified, with why.
  read: string[];
  unverified: string[];
}

// A finding as Orbit took it: with the line it names, as the change shows it.
export interface HeldFinding extends ReviewFinding {
  code: string;
}

export interface HeldDraft extends Omit<ReviewDraft, "findings"> {
  findings: HeldFinding[];
}

// A command the work ran, as Orbit saw it.
export interface RanCommand {
  at: string;
  command: string;
  // Null: it was stopped, or did not end.
  exitCode: number | null;
  timedOut: boolean;
  seconds: number;
}

// ---- where it stands --------------------------------------------------------------------------------------------------------

//   preparing  the change is fetched, and its version pinned
//   asked      the rule was asked to start the work (its owner's approval among what that may take)
//   working    a department works on it
//   checking   a draft was handed in: the pull request is read once more before it is shown as one of this version
//   ready      a draft of the version the pull request has
//   outdated   the pull request moved on: whatever was written is about an older version
//   stopped    nothing waits for it any more, or it may not go on
//   let_go     no work was started; the version may be asked for again
export const PULL_REVIEW_STATES = ["preparing", "asked", "working", "checking", "ready", "outdated", "stopped", "let_go"] as const;
export type PullReviewState = (typeof PULL_REVIEW_STATES)[number];
// Those under way: a version has one of them at most.
export const PULL_REVIEW_LIVE: readonly PullReviewState[] = ["preparing", "asked", "working", "checking"];

// How the draft of a review stands, said beside the pull request on a list.
export const TODAY_PREPARED = ["under_way", "ready", "outdated"] as const;
export type TodayPrepared = (typeof TODAY_PREPARED)[number];

export interface PullReviewView {
  id: string;
  // The thing on Today it is about (null: nothing its person may be shown now).
  key: string | null;
  provider: TodayProvider;
  // The company's repository, and what the pull request is called there.
  repository: string;
  label: string;
  // The version: the branch it goes into, where it left it (null: not found out yet), and its last commit.
  baseRef: string;
  mergeBase: string | null;
  headSha: string;
  state: PullReviewState;
  // Why it stands so, when it is more than its work: what moved, what ended it, why nothing was started.
  reason: TodayTrouble | null;
  rule: { id: string; name: string };
  mission: { id: string; title: string; state: MissionState } | null;
  // How large the change is (null: not found out yet).
  change: { files: number; additions: number; deletions: number; commits: number } | null;
  // Whether the work may run commands, and those it ran, in that order (of more than PULL_REVIEW_LIMITS.ran, the last).
  commands: boolean;
  ran: RanCommand[];
  draft: HeldDraft | null;
  draftedAt: string | null;
  // The person's own text of it (null: they changed nothing).
  own: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

// The drafts of one pull request, or of one mission: the newest version first.
export interface PullReviewsView {
  reviews: PullReviewView[];
  asOf: string;
}

// PUT /api/pull-reviews/:id/text (If-Match): the person's own text of a draft; null: the draft as it was handed in.
export interface SavePullReviewText {
  text: string | null;
}

// ---- a rule about reviews, written as one thing --------------------------------------------------------------------------------

// POST /api/pull-reviews/rules, PUT /api/pull-reviews/rules/:id (If-Match: the rule's version). One command makes, or
// changes, all that such a rule stands on: Orbit Web's own event source, a mission template with the words of the work, an
// automation grant with its limits, and the rule -- disabled until its owner enables it. Each is an ordinary one of its
// kind, on its own page of Automation.
export interface SaveReviewRule {
  name: string;
  // Who prepares the drafts: a department, whose manager shares the work out, or one of its people by name.
  departmentId: string;
  employeeId: string | null;
  review: ReviewTerms;
  limits: AutomationGrantLimits;
  // When its grant expires, counted from now (null: never; not said: as it is).
  expiresInDays?: number | null;
}

// GET /api/pull-reviews/rules/:id: such a rule, read as the one thing it was written as.
export interface ReviewRuleView {
  rule: TriggerRuleView;
  // Who prepares its drafts (departmentId null: the person it names is in no department now).
  departmentId: string | null;
  employeeId: string | null;
  limits: AutomationGrantLimits;
  // The grant it starts work under, as it stands now (expiresAt null: never).
  grant: { state: AutomationGrantState; expiresAt: string | null };
}

export interface ReviewRepositoryChoice {
  id: string;
  fullName: string;
  // Whether Orbit Today reads the reviews asked of the person there: a rule can only be about reviews it knows of.
  watched: boolean;
}

export interface ReviewDepartmentChoice {
  id: string;
  name: string;
  manager: string | null;
  // Why work can be given to it by nobody now (null: it can).
  closed: TodayTrouble | null;
  people: { id: string; name: string; title: string }[];
  // The repositories its people may read, by their ids.
  reads: string[];
}

// GET /api/pull-reviews/choices: what a rule about reviews can name.
export interface ReviewRuleChoices {
  repositories: ReviewRepositoryChoice[];
  departments: ReviewDepartmentChoice[];
  asOf: string;
}

// What the rule would do with one review that waits now.
//   prepare  its draft would be prepared now
//   later    not yet: it has not waited long enough, its last commit is new, or the limits are reached
//   done     this version has its draft, or is being prepared
//   never    it is not what the rule is about
export const REVIEW_OUTLOOKS = ["prepare", "later", "done", "never"] as const;
export type ReviewOutlook = (typeof REVIEW_OUTLOOKS)[number];

export interface ReviewRuleWaiting {
  key: string;
  label: string | null;
  title: string;
  place: string | null;
  since: TodaySince;
  outlook: ReviewOutlook;
  why: string;
}

// POST /api/pull-reviews/preview: what a rule would do, as it is written, with the reviews that wait for the person now.
// Nothing is written and no provider is asked.
export interface ReviewRulePreview {
  // What stands in its way whatever waits (none: nothing).
  problems: string[];
  waiting: ReviewRuleWaiting[];
  // How many more wait than are shown.
  more: number;
  asOf: string;
}

// ---- checks -------------------------------------------------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const LONE_SURROGATE = /\p{Cs}/u;
const said = (v: unknown, max: number): v is string => typeof v === "string" && v.trim() !== "" && v.length <= max && !CONTROL.test(v) && !LONE_SURROGATE.test(v);

function findingOf(v: unknown, at: string, errors: string[]): ReviewFinding {
  const L = PULL_REVIEW_LIMITS;
  const f = isRecord(v) ? v : {};
  const word = (k: string, list: readonly string[]): void => void (list.includes(f[k] as string) || errors.push(`${at}.${k} must be one of ${list.join(", ")}`));
  const text = (k: string, max: number): void => void (said(f[k], max) || errors.push(`${at}.${k} must be a text of 1-${max} characters`));
  word("severity", REVIEW_SEVERITIES);
  word("area", REVIEW_AREAS);
  word("side", REVIEW_SIDES);
  text("file", L.path);
  if (!Number.isInteger(f.line) || (f.line as number) < 1) errors.push(`${at}.line must be the number of a line`);
  text("title", L.title);
  for (const k of ["evidence", "effect", "fix", "test"]) text(k, L.text);
  const { severity, area, file, side, line, title, evidence, effect, fix, test } = f as unknown as ReviewFinding;
  return { severity, area, file, side, line, title, evidence, effect, fix, test };
}

// A draft as it is handed in: its shape alone. Whether what it names is there is asked of the change.
export function checkReviewDraft(v: unknown): Checked<ReviewDraft> {
  if (!isRecord(v)) return { ok: false, errors: ["the draft must be a JSON object"] };
  const L = PULL_REVIEW_LIMITS;
  const errors: string[] = [];
  if (!said(v.summary, L.summary)) errors.push(`summary must be a text of 1-${L.summary} characters`);
  const given = v.findings;
  if (!Array.isArray(given) || given.length > L.findings) errors.push(`findings must be a list of at most ${L.findings} (none is an answer)`);
  const findings = Array.isArray(given) ? given.slice(0, L.findings).map((f, i) => findingOf(f, `findings[${i}]`, errors)) : [];
  for (const k of ["read", "unverified"] as const) {
    const list = v[k] ?? [];
    if (!Array.isArray(list) || list.length > L.notes || !list.every((x) => said(x, L.note))) errors.push(`${k} must be a list of at most ${L.notes} texts of 1-${L.note} characters`);
  }
  return checked(errors, () => ({ summary: v.summary as string, findings, read: [...((v.read as string[] | undefined) ?? [])], unverified: [...((v.unverified as string[] | undefined) ?? [])] }));
}

export function checkSavePullReviewText(body: unknown): Checked<SavePullReviewText> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["text"]);
  if (body.text !== null && !said(body.text, PULL_REVIEW_LIMITS.own)) errors.push(`text must be 1-${PULL_REVIEW_LIMITS.own} characters, or null for the draft as it was handed in`);
  return checked(errors, () => ({ text: body.text as string | null }));
}

export function checkSaveReviewRule(body: unknown): Checked<SaveReviewRule> {
  if (!isRecord(body)) return NOT_OBJECT;
  const A = AUTOMATION_LIMITS;
  const errors = unknownFields(body, ["name", "departmentId", "employeeId", "review", "limits", "expiresInDays"]);
  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
  if (!said(name, A.nameLength)) errors.push(`name must be 1-${A.nameLength} printable characters`);
  if (!isWorkforceId(body.departmentId)) errors.push("departmentId must be a department's id");
  const employee = body.employeeId ?? null;
  if (employee !== null && !isWorkforceId(employee)) errors.push("employeeId must be an employee's id, or null for the department");
  const review = checkReviewTerms(body.review);
  if (!review.ok) errors.push(...review.errors);
  const limits = grantLimitsOf(body.limits, errors, "limits");
  const days = body.expiresInDays;
  if (days !== undefined && days !== null && !(Number.isInteger(days) && (days as number) >= 1 && (days as number) <= A.grantDaysMax)) errors.push(`expiresInDays must be 1-${A.grantDaysMax}, or null for never`);
  return checked(errors, () => ({
    name,
    departmentId: body.departmentId as string,
    employeeId: employee as string | null,
    review: (review as { ok: true; value: ReviewTerms }).value,
    limits,
    ...(days === undefined ? {} : { expiresInDays: days as number | null }),
  }));
}

// ---- the draft as one text ------------------------------------------------------------------------------------------------------

const list = (title: string, lines: readonly string[]): string[] => (lines.length === 0 ? [] : [`**${title}**`, ...lines.map((x) => `- ${x}`)]);
// One line, whatever was written over several.
const inOne = (s: string): string => s.trim().replace(/\s*\n\s*/g, " ");
const codeOf = (s: string): string => {
  const fence = "`".repeat(Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  return `${fence}${s.startsWith("`") || s.endsWith("`") ? ` ${s} ` : s}${fence}`;
};

const RAN = (c: RanCommand): string => `${codeOf(inOne(c.command))}: ${c.timedOut ? "stopped after its time" : c.exitCode === null ? "did not end" : `ended with ${c.exitCode}`}`;

// The draft as Markdown: what its person reads, and what they copy unless they wrote their own.
export function reviewText(d: HeldDraft, ran: readonly RanCommand[]): string {
  const findings = d.findings.flatMap((f) => [
    `### ${f.severity}: ${inOne(f.title)}`,
    `${codeOf(`${f.file}:${f.line}`)}${f.side === "old" ? " (as it was)" : ""} · ${f.area}`,
    ...(f.code.trim() === "" ? [] : [codeOf(f.code.trim())]),
    f.evidence.trim(),
    `**Effect:** ${f.effect.trim()}`,
    `**Suggested fix:** ${f.fix.trim()}`,
    `**Test that would hold it:** ${f.test.trim()}`,
  ]);
  return [d.summary.trim(), ...(findings.length === 0 ? ["No finding."] : findings), ...list("Commands that ran", ran.map(RAN)), ...list("Only read, not run", d.read.map(inOne)), ...list("Not verified", d.unverified.map(inOne))]
    .join("\n\n")
    .replace(/\n\n- /g, "\n- ");
}
