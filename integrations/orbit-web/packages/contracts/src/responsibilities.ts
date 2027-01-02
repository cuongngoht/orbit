// WHAT AN EMPLOYEE LOOKS AFTER (Orbit Web 0.9.1, ADR 0069): a RESPONSIBILITY is a lasting obligation of one employee --
// what it watches, when, which of what it finds is its business, what it does about that, and its limits. It stays when a
// piece of work of it ends.
//
//   the DOCUMENT   everything a person decides about it. Every change is a new revision, and a revision never changes.
//   the STATE      a person's: draft, disabled, enabled, paused, retired. A new one never starts enabled.
//   the GRANT      a person's yes to exactly one revision, made by switching it on: which actions, resources and
//                  recipients its work may use, until when. A change of what it may reach or do ends it.
//   how it STANDS  worked out from all of that, and from its employee's own autonomy, every time it is asked.
//
// WHAT MAKES IT LOOK is its trigger: a time, something that happened, or something that has become true. Each is made of
// closed words this file lists: nothing in a responsibility is ever code, a query or a command. What is found is called by
// one name wherever it was found (`github:issue:<repository>:<number>`), so a webhook and a reading are one finding.
import type { AccessResourceKind, EffectiveAccessView } from "./access.js";
import { checkConditions, type ConditionGroup } from "./automation.js";
import type { AutonomyActionView, AutonomyMode } from "./autonomy.js";
import { checkLocalHours, isLocalDay, isLocalTime, todayInstant, type LocalHours } from "./today.js";
import type { Checked } from "./validate.js";
import { isDeliverableName, isTimeZone, isWorkforceId, WORKFORCE_LIMITS, type Deliverable } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[], of: string): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of ${of}`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const line = (v: unknown, max: number): string | null => {
  const t = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  return t.length > 0 && t.length <= max && !CONTROL.test(t) ? t : null;
};
const text = (v: unknown, max: number, allowEmpty = false): string | null => {
  const t = typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim() : null;
  return t !== null && (allowEmpty || t.length > 0) && t.length <= max && !CONTROL.test(t) ? t : null;
};
const intIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const oneOf = <T extends string>(v: unknown, of: readonly T[]): v is T => typeof v === "string" && (of as readonly string[]).includes(v);

export const RESPONSIBILITY_LIMITS = {
  nameLength: 80,
  descriptionLength: 500,
  objectiveLength: 500,
  // What an employee has (retired ones aside).
  perEmployee: 50,
  sources: 10,
  repositories: 50,
  resourcesOfAKind: 50,
  recipients: 20,
  events: 20,
  everyMinutesMin: 5,
  everyMinutesMax: 1440,
  dayEdgeMinutesMax: 720,
  catchUpMax: 7,
  hoursMax: 720,
  workingDaysMax: 60,
  failuresMax: 20,
  questionLength: 1000,
  startsPerDay: { min: 1, usual: 5, max: 100 },
  minutesPerAttempt: { min: 10, usual: 60, max: 480 },
  // How many of its results may wait for a person before it begins nothing new.
  openResults: { min: 1, usual: 3, max: 20 },
  // How many parts one piece of its work is given in, by everybody who leads any of it together.
  partsOfOneWork: 12,
  expiresAfterStartsMax: 10_000,
  escalateAfterHoursMax: 168,
} as const;

// What kind of obligation it is: words for people, and what its work is checked by (verification). Never what it may do.
export const RESPONSIBILITY_KINDS = ["monitor", "investigate", "review", "verify", "research", "report", "maintenance", "follow_up", "customer_support", "business_analysis", "custom"] as const;
export type ResponsibilityKind = (typeof RESPONSIBILITY_KINDS)[number];

// draft      written, never switched on
// disabled   switched off, or changed since a person said yes
// enabled    a person said yes to what it says now
// paused     switched on, and held for a while (until a time, or until it is resumed)
// retired    ended for ever; its history stays
export const RESPONSIBILITY_STATES = ["draft", "disabled", "enabled", "paused", "retired"] as const;
export type ResponsibilityState = (typeof RESPONSIBILITY_STATES)[number];
export type ResponsibilityCounts = Record<ResponsibilityState, number>;

// ---- what makes it look --------------------------------------------------------------------------------------------

// WHEN, in the employee's own time zone unless the trigger names another. `working_days`, `day_begins` and `day_ends` are
// the employee's: its working days, its days off and its hours.
export type TimeRule =
  | { kind: "once"; on: string; at: string }
  | ({ kind: "every"; minutes: number } & TimeWindow)
  | ({ kind: "hourly"; minute: number } & TimeWindow)
  | { kind: "daily"; at: string }
  | { kind: "working_days"; at: string }
  | { kind: "weekdays"; days: number[]; at: string }
  | { kind: "monthly"; day: number; at: string }
  | { kind: "quarterly"; day: number; at: string }
  | { kind: "day_begins"; after: number }
  | { kind: "day_ends"; before: number };
// What comes again and again through a day can be kept to some of it: to these days of the week (1 Monday .. 7 Sunday), and to
// these hours of each, counted from their beginning. Nothing named: whenever its employee works. It only ever narrows that.
export interface TimeWindow {
  days?: number[];
  hours?: LocalHours;
}
export type TimeKind = TimeRule["kind"];
export const TIME_KINDS = ["once", "every", "hourly", "daily", "working_days", "weekdays", "monthly", "quarterly", "day_begins", "day_ends"] as const satisfies readonly TimeKind[];

// What becomes of the times nobody was there for (Orbit Web was off, the employee was paused): none of them, one for all
// of them, or each of the last few (`catchUp`). Never more, however long it was.
export const MISSED_RUNS = ["skip", "run_once", "catch_up"] as const;
export type MissedRuns = (typeof MISSED_RUNS)[number];

// WHAT A FINDING IS ABOUT. A responsibility names which of these are its business (none named: all its sources find).
export const WORK_TYPES = ["bug", "issue", "task", "user_story", "pull_request", "check", "message", "mail", "webhook", "mission", "result", "question", "approval", "requirement", "objective", "problem"] as const;
export type WorkType = (typeof WORK_TYPES)[number];

// WHAT CAN HAPPEN, by the name every source gives it, and where it can be heard: a GitHub or Azure DevOps event source of
// Automation (`github`, `azure_devops`), one of a mailbox's folder (`email`), of a Teams conversation (`microsoft_teams`) or
// of any other system (`generic_webhook`); the owner's own Orbit Today (`today`), for what is the owner's; Orbit Web itself
// (`orbit`).
export type FindingOrigin = "github" | "azure_devops" | "generic_webhook" | "email" | "microsoft_teams" | "today" | "orbit";
export const RESPONSIBILITY_EVENTS = {
  "github.issue_opened": { from: ["github"], about: ["issue"] },
  "github.issue_assigned": { from: ["github", "today"], about: ["issue"] },
  "github.issue_reopened": { from: ["github"], about: ["issue"] },
  "github.issue_labelled": { from: ["github"], about: ["issue"] },
  "github.pull_request_opened": { from: ["github"], about: ["pull_request"] },
  "github.pull_request_updated": { from: ["github", "today"], about: ["pull_request"] },
  "github.review_requested": { from: ["github", "today"], about: ["pull_request"] },
  "github.changes_requested": { from: ["github"], about: ["pull_request"] },
  "github.check_failed": { from: ["github"], about: ["check"] },
  "github.workflow_failed": { from: ["github"], about: ["check"] },
  "azure.work_item_created": { from: ["azure_devops"], about: ["bug", "issue", "task", "user_story"] },
  "azure.work_item_assigned": { from: ["azure_devops", "today"], about: ["bug", "issue", "task", "user_story"] },
  "azure.work_item_changed": { from: ["azure_devops", "today"], about: ["bug", "issue", "task", "user_story"] },
  "azure.work_item_reopened": { from: ["azure_devops"], about: ["bug", "issue", "task", "user_story"] },
  "azure.pull_request_opened": { from: ["azure_devops"], about: ["pull_request"] },
  "azure.pull_request_updated": { from: ["azure_devops", "today"], about: ["pull_request"] },
  "azure.review_requested": { from: ["azure_devops", "today"], about: ["pull_request"] },
  "azure.build_failed": { from: ["azure_devops"], about: ["check"] },
  "teams.message_received": { from: ["microsoft_teams"], about: ["message"] },
  "email.mail_received": { from: ["email"], about: ["mail"] },
  "webhook.received": { from: ["generic_webhook"], about: ["webhook"] },
  "orbit.mission_completed": { from: ["orbit"], about: ["mission"] },
  "orbit.result_submitted": { from: ["orbit"], about: ["result"] },
  "orbit.question_asked": { from: ["orbit"], about: ["question"] },
  "orbit.work_blocked": { from: ["orbit"], about: ["problem"] },
  "orbit.verification_failed": { from: ["orbit"], about: ["check"] },
  "orbit.approval_granted": { from: ["orbit"], about: ["approval"] },
  "orbit.requirement_accepted": { from: ["orbit"], about: ["requirement"] },
  "orbit.objective_changed": { from: ["orbit"], about: ["objective"] },
  "orbit.problem_raised": { from: ["orbit"], about: ["problem"] },
} as const satisfies Record<string, { from: readonly FindingOrigin[]; about: readonly WorkType[] }>;
export type ResponsibilityEvent = keyof typeof RESPONSIBILITY_EVENTS;
export const RESPONSIBILITY_EVENT_NAMES = Object.keys(RESPONSIBILITY_EVENTS) as ResponsibilityEvent[];
export const heardFrom = (e: ResponsibilityEvent): readonly FindingOrigin[] => RESPONSIBILITY_EVENTS[e].from;
// Which kinds of things it is about. (A work item of a kind Orbit Web has no name for is of none.)
export const aboutWhat = (e: ResponsibilityEvent): readonly WorkType[] => RESPONSIBILITY_EVENTS[e].about;

// WHAT CAN BECOME TRUE of something its sources know, looked at again and again. It is found when it becomes true, and not
// again while it stays so.
//   unresolved          an issue or a work item is still open this long after it was opened
//   review_waiting      a result, or a pull request's review, has waited this long
//   no_progress         a mission has not moved for this many of the employee's working days
//   failing_repeatedly  the same check or build failed this many times within this many hours
//   due_soon            work is due within this many working days, and is not done
//   deliverable_missing a mission's deadline has passed without everything it asked for
//   threshold           one of Orbit Web's own counts is above a number
export const THRESHOLD_MEASURES = ["open_missions", "results_waiting", "questions_waiting", "blocked_work", "overdue_missions", "problems_open"] as const;
export type ThresholdMeasure = (typeof THRESHOLD_MEASURES)[number];
export type StandingCondition =
  | { kind: "unresolved"; hours: number }
  | { kind: "review_waiting"; hours: number }
  | { kind: "no_progress"; workingDays: number }
  | { kind: "failing_repeatedly"; times: number; hours: number }
  | { kind: "due_soon"; workingDays: number }
  | { kind: "deliverable_missing" }
  | { kind: "threshold"; measure: ThresholdMeasure; above: number };
export type StandingKind = StandingCondition["kind"];
export const STANDING_KINDS = ["unresolved", "review_waiting", "no_progress", "failing_repeatedly", "due_soon", "deliverable_missing", "threshold"] as const satisfies readonly StandingKind[];
// Where each can be known.
export const STANDING_FROM: Record<StandingKind, readonly FindingOrigin[]> = {
  unresolved: ["github", "azure_devops", "today"],
  review_waiting: ["today", "orbit"],
  no_progress: ["orbit"],
  failing_repeatedly: ["github", "azure_devops"],
  due_soon: ["today", "orbit"],
  deliverable_missing: ["orbit"],
  threshold: ["orbit"],
};
// ... and of which kinds of things (none: a number is no thing of any kind).
const WORK_ITEMS = ["bug", "issue", "task", "user_story"] as const;
export const STANDING_ABOUT: Record<StandingKind, readonly WorkType[]> = {
  unresolved: WORK_ITEMS,
  review_waiting: ["pull_request", "result"],
  no_progress: ["mission"],
  failing_repeatedly: ["check"],
  due_soon: [...WORK_ITEMS, "pull_request", "mission"],
  deliverable_missing: ["mission"],
  threshold: [],
};

export type ResponsibilityTrigger =
  // `timezone`: null, the employee's.
  | { kind: "time"; rule: TimeRule; timezone: string | null; missed: MissedRuns; catchUp: number }
  | { kind: "event"; events: ResponsibilityEvent[] }
  | { kind: "condition"; condition: StandingCondition; everyMinutes: number }
  // Only when a person has it run once.
  | { kind: "manual" };
export const TRIGGER_KINDS = ["time", "event", "condition", "manual"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

// ---- what it watches, and what its work may use --------------------------------------------------------------------

// Whose work Orbit Web's own facts are about: the employee's own, its team's (whoever it manages), its department's (a
// manager's), or the whole company's (the CEO's). Work it begins about any of that is given to read what was handed in of it --
// while it is still its employee's to know, and never what is restricted, or about something nobody has approved.
export const ORBIT_REACHES = ["own", "team", "department", "company"] as const;
export type OrbitReach = (typeof ORBIT_REACHES)[number];

export type ResponsibilitySource =
  // One of the account's event sources (Automation › Event sources). Of a GitHub or Azure DevOps one: only what happens in
  // these of the company's repositories (by their ids; an Azure DevOps project's work items go with its repositories).
  | { kind: "event_source"; sourceId: string; repositories: string[] }
  // The owner's own Orbit Today: only GitHub and Azure DevOps, only in these repositories, and only while the employee's
  // profile lets it (`readsToday`).
  | { kind: "today"; repositories: string[] }
  | { kind: "orbit"; reach: OrbitReach };
export const SOURCE_KINDS = ["event_source", "today", "orbit"] as const;

// What its work may use, of what its employee holds anyway: nothing named here gives an employee anything.
export interface ResponsibilityResources {
  // The company's repositories, by id: what a mission of it brings along, and what its calls to GitHub and Azure DevOps may
  // name.
  repositories: string[];
  mcpServers: string[];
  databases: string[];
  // Mail connections, and Teams accounts (each with the conversations the employee was granted).
  mailboxes: string[];
  teamsAccounts: string[];
  // The departments parts of its work may go to, of those its employee gives work to anyway: to whoever manages one, or is in
  // it. One made later is not among them, and the Software Factory never is: that takes an accepted requirement.
  departments: string[];
  // Who it may write to, where it may write at all: mail addresses, and Teams chats by their keys.
  recipients: string[];
}

// WHAT ITS WORK MAY DO, by the names the account's policy knows (governance-core ACTIONS). What is not here is refused to
// work that began by itself, whatever its employee may do for somebody: a deployment, a merge, a push onto a branch that is
// there, a write to a database, an assistant hired. (`connector.write` is a comment, a work item's state, or a change proposed
// as a pull request from a new branch. What is to be built goes to the Software Factory, as a requirement: factory.ts.)
export const RESPONSIBILITY_ACTIONS = ["workspace.execute", "repository.read", "tool.connector", "tool.web", "network.egress", "email.read", "teams.read", "work.delegate", "connector.write", "email.send", "teams.send"] as const;
export type ResponsibilityAction = (typeof RESPONSIBILITY_ACTIONS)[number];
// Those that change something outside Orbit Web: only in the mode governed_external.
export const OUTSIDE_ACTIONS: readonly ResponsibilityAction[] = ["connector.write", "email.send", "teams.send"];
export const isOutsideAction = (a: ResponsibilityAction): boolean => OUTSIDE_ACTIONS.includes(a);

// ---- what its results are checked by -------------------------------------------------------------------------------

// Who looks at a result before its owner does: nobody, Orbit Web itself (the evidence below is there), or another employee
// as well, who did not do the work. Whoever looks, the owner accepts.
export const VERIFIERS = ["nobody", "evidence", "employee"] as const;
export type Verifier = (typeof VERIFIERS)[number];

//   deliverables   every file it had to hand in is there, and says something
//   sources        what it claims names where it is from
//   revision       it worked on the version that was asked about, and that is still the newest
//   commands       it ran commands in its sandbox, and they ended well
//   criteria       its hand-in speaks to every acceptance criterion
export const EVIDENCE_KINDS = ["deliverables", "sources", "revision", "commands", "criteria"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface ResponsibilityVerification {
  by: Verifier;
  // `employee`: who (never its own employee).
  reviewerId: string | null;
  evidence: EvidenceKind[];
}

// ---- the document --------------------------------------------------------------------------------------------------

export interface ResponsibilityLimits {
  startsPerDay: number;
  minutesPerAttempt: number;
  openResults: number;
}

export interface ResponsibilityDocument {
  name: string;
  description: string;
  // What it is for, in the business's words.
  objective: string;
  kind: ResponsibilityKind;
  trigger: ResponsibilityTrigger;
  sources: ResponsibilitySource[];
  // None: whatever its sources find.
  workTypes: WorkType[];
  // What a finding has to say ({ all: [] }: nothing else), over the fields FINDING_FIELDS names -- and `event.<path>` of a
  // generic webhook.
  conditions: ConditionGroup;
  // Whether its employee's AI reads what passed the rules and says what it is, before any work begins (only of something
  // found: a time that came asks nothing first); `question` is what makes something worth it, in the owner's words. It
  // decides on nothing it may do.
  triage: { ai: boolean; question: string };
  work: { instructions: string; deliverables: Deliverable[]; acceptanceCriteria: string[] };
  actions: ResponsibilityAction[];
  resources: ResponsibilityResources;
  verification: ResponsibilityVerification;
  limits: ResponsibilityLimits;
  // Every start of it is asked about, whatever its employee's profile lets it do.
  askBeforeStart: boolean;
  // Who is told first when it cannot go on by itself: the owner, or its employee's manager (who can only when they look
  // after such problems themselves), and after how long the owner is told in any case.
  escalation: { to: "owner" | "manager"; afterHours: number };
  // What is put among what needs the owner, besides its results: what it found without acting on it, and its problems.
  notify: { findings: boolean; problems: boolean };
  // 0 to 9, as a mission's.
  priority: number;
  // It comes before everything but what runs already: for an incident.
  critical: boolean;
  // It is done even where somebody does the same about the same thing already: a second opinion of its own.
  independent: boolean;
  expiry: { at: string | null; afterStarts: number | null };
}

// One nobody has said anything about yet: it looks only when a person has it run, does its work in its own sandbox and nowhere
// else, and what it hands in is looked at before a person is asked to. What it is for and what it does is still to be said.
export const usualResponsibility = (): ResponsibilityDocument => ({
  name: "", description: "", objective: "", kind: "custom",
  trigger: { kind: "manual" }, sources: [], workTypes: [], conditions: { all: [] }, triage: { ai: false, question: "" },
  work: { instructions: "", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] },
  actions: ["workspace.execute"], resources: noResources(),
  verification: { by: "evidence", reviewerId: null, evidence: ["deliverables", "criteria"] },
  limits: { startsPerDay: RESPONSIBILITY_LIMITS.startsPerDay.usual, minutesPerAttempt: RESPONSIBILITY_LIMITS.minutesPerAttempt.usual, openResults: RESPONSIBILITY_LIMITS.openResults.usual },
  askBeforeStart: false, escalation: { to: "owner", afterHours: 24 }, notify: { findings: true, problems: true }, priority: 5, critical: false, independent: false, expiry: { at: null, afterStarts: null },
});

// THE FIELDS A FINDING HAS, by the names its conditions use -- where a source says them. (`state` is the provider's own word for
// it; `open`, whether that is one of those that are not over: an issue, a work item or a pull request.)
export const FINDING_FIELDS = {
  title: "text",
  type: "text",
  state: "text",
  open: "yes_no",
  labels: "list",
  priority: "number",
  severity: "text",
  author: "text",
  assignees: "list",
  repository: "text",
  project: "text",
  branch: "text",
  base: "text",
  draft: "yes_no",
  fork: "yes_no",
  check: "text",
  conclusion: "text",
  sender: "text",
  conversation: "text",
  employee: "text",
  department: "text",
  hours: "number",
  times: "number",
  dueInDays: "number",
} as const;
export type FindingField = keyof typeof FINDING_FIELDS;
export const WEBHOOK_FIELD_PREFIX = "event.";

// ---- the views -----------------------------------------------------------------------------------------------------

export interface ResponsibilityGrantView {
  id: string;
  // For one piece of work alone: a person had it run once. (It lets it look for nothing.)
  once: boolean;
  revision: number;
  actions: ResponsibilityAction[];
  resources: ResponsibilityResources;
  sources: ResponsibilitySource[];
  grantedBy: string;
  grantedAt: string;
  expiresAt: string | null;
  endedAt: string | null;
  endedBy: string | null;
  // Why it ended, in words.
  endReason: string | null;
}

// HOW IT STANDS NOW, worked out: `code` says which of these, `words` in one sentence.
export const RESPONSIBILITY_STANDINGS = ["draft", "disabled", "paused", "expired", "retired", "not_granted", "employee_off", "employee_resting", "stopped", "results_waiting", "limit_reached", "source_failing", "working", "watching"] as const;
export type ResponsibilityStanding = (typeof RESPONSIBILITY_STANDINGS)[number];
// Those in which it looks for work now, or is at it.
export const ACTIVE_STANDINGS: readonly ResponsibilityStanding[] = ["results_waiting", "limit_reached", "source_failing", "working", "watching"];

export interface ResponsibilityStandingView {
  code: ResponsibilityStanding;
  words: string;
  until: string | null;
}

// How one of its sources stands: `failing` is not "nothing found", and neither is `missing` -- what of it was not read the
// last time although the rest was, in words (null: nothing).
export interface ResponsibilitySourceHealth {
  source: string;
  readAt: string | null;
  failing: { since: string; times: number; words: string; retryAt: string | null } | null;
  missing: string | null;
}

export interface ResponsibilityView {
  id: string;
  employeeId: string;
  employeeName: string;
  state: ResponsibilityState;
  standing: ResponsibilityStandingView;
  pause: { since: string; until: string | null; reason: string } | null;
  revision: number;
  document: ResponsibilityDocument;
  // What this revision says, as the yes to it names it.
  digest: string;
  grant: ResponsibilityGrantView | null;
  nextLookAt: string | null;
  lookedAt: string | null;
  sources: ResponsibilitySourceHealth[];
  use: { startedToday: number; atWork: number; resultsWaiting: number; started: number };
  // What came of it last (null: nothing yet).
  last: { at: string; code: string; words: string; missionId: string | null } | null;
  copiedFrom: string | null;
  template: string | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  version: number;
}

// What an employee looks after (the retired ones are asked for by themselves).
export interface ResponsibilityList {
  employeeId: string;
  items: ResponsibilityView[];
  // How many of it are retired.
  retired: number;
}

export interface ResponsibilityRevisionView {
  revision: number;
  // Whose it was then.
  employeeId: string;
  employeeName: string;
  document: ResponsibilityDocument;
  digest: string;
  // Whether it changed what it may reach or do (a yes to the one before did not cover it).
  material: boolean;
  // Why it was handed over, where somebody said so ("": nobody did).
  reason: string;
  createdBy: string;
  createdAt: string;
}

export interface ResponsibilityHistory {
  responsibilityId: string;
  // Newest first, each at most 200.
  revisions: ResponsibilityRevisionView[];
  grants: ResponsibilityGrantView[];
}

// Something about a document that stops it from being switched on, or that a person should know before they do.
export interface ResponsibilityProblem {
  // Which part of the document (`sources`, `resources.repositories`, `actions` ...).
  at: string;
  code: string;
  words: string;
}

// WHAT SWITCHING IT ON WOULD DO, before anybody does: what the yes would cover, when it would look first, what is in the
// way, and what waits for somebody's approval each time all the same. Nothing is written.
export interface ResponsibilityPreview {
  digest: string;
  grant: { actions: ResponsibilityAction[]; resources: ResponsibilityResources; expiresAt: string | null };
  next: string[];
  problems: ResponsibilityProblem[];
  warnings: ResponsibilityProblem[];
  approvals: ResponsibilityProblem[];
  // What a change would do to a yes it has now (null: it has none, or nothing would change).
  change: { material: boolean; fields: string[] } | null;
}

// WHAT IT RESTS ON: everything its document names, and what has to be there for it to work -- each as it is now. What is
// `missing` stops it from being switched on; what is `wanting` it can do without, or only for a while.
export const DEPENDENCY_KINDS = ["employee", "manager", "reviewer", "event_source", "today", "orbit", "repository", "mcp_server", "database", "mailbox", "teams_account", "department", "policy"] as const;
export type DependencyKind = (typeof DEPENDENCY_KINDS)[number];
export interface ResponsibilityDependency {
  kind: DependencyKind;
  // Null: there is one of its kind (the policy, Orbit Today).
  id: string | null;
  name: string;
  state: "ready" | "wanting" | "missing";
  words: string;
}
export interface ResponsibilityDependencies {
  responsibilityId: string;
  revision: number;
  uses: ResponsibilityDependency[];
}

// WHAT ITS WORK COULD REACH NOW: of what it names, what its employee holds; of what it may do, what its employee's mode and
// the account's policy let it. Less than its document says, never more.
export interface ResponsibilityAccess {
  responsibilityId: string;
  employeeId: string;
  revision: number;
  // Its employee's mode (null: that is off, and only a person has it run).
  mode: AutonomyMode | null;
  // Whether a person's yes to what it says now is in force.
  granted: boolean;
  begins: { policy: "allow" | "require_approval" | "deny"; reasonCodes: string[] };
  actions: AutonomyActionView[];
  // Each resource it names, as its employee holds it now; `gone`: those that are not the company's any more.
  resources: EffectiveAccessView[];
  gone: { kind: AccessResourceKind; id: string }[];
  // Each department it names (`name` null: it is not there any more), and how many people of it could be given a part now: of
  // one its employee gives to through its manager, nobody else.
  departments: { id: string; name: string | null; people: number }[];
  recipients: string[];
}

// ---- requests ------------------------------------------------------------------------------------------------------

// POST /api/employees/:id/responsibilities (Idempotency-Key): a new draft.
export interface CreateResponsibilityRequest {
  document: ResponsibilityDocument;
  // The template or the proposal it was written from (null: neither).
  template: string | null;
}

// PUT /api/responsibilities/:id (If-Match): a new revision. Where the change is material, its grant ends and it is
// switched off -- unless the same request says yes to the new document, by its digest.
export interface ChangeResponsibilityRequest {
  document: ResponsibilityDocument;
  authorize: string | null;
}

// POST .../preview, and /api/employees/:id/responsibilities/preview for one that is not kept yet: nothing is written.
export interface PreviewResponsibilityRequest {
  // Null: what it says now.
  document: ResponsibilityDocument | null;
}

// POST .../run (Idempotency-Key): yes to one piece of work now, of exactly what it says now -- named by its digest --
// whatever its trigger says, and whether or not it or its employee is switched on.
export interface RunResponsibilityRequest {
  digest: string;
}

// POST .../enable (If-Match): yes to what it says now, named by its digest (as the page showed it).
export interface EnableResponsibilityRequest {
  digest: string;
  // Days until the yes ends (null: with the responsibility).
  expiresInDays: number | null;
}

// POST .../duplicate: for the same employee, or another one -- what it says, and neither its grant nor its history. Always
// switched off: what whoever gets it cannot reach is in the way of switching it on, until a person settles that.
export interface DuplicateResponsibilityRequest {
  employeeId: string | null;
  name: string | null;
}

// POST .../owner (If-Match): another employee looks after it from now on. Switched off, and its grant ends: what it found
// stays where it was, and what the new one cannot reach is in the way of switching it on again.
export interface HandOverResponsibilityRequest {
  employeeId: string;
  reason: string;
}

// ---- checks --------------------------------------------------------------------------------------------------------

const L = RESPONSIBILITY_LIMITS;

const ids = (v: unknown, at: string, max: number, errors: string[]): string[] => {
  if (!Array.isArray(v) || v.length > max || !v.every(isWorkforceId)) {
    errors.push(`${at} must be at most ${max} ids`);
    return [];
  }
  return [...new Set(v as string[])];
};
const words = <T extends string>(v: unknown, at: string, of: readonly T[], errors: string[], min = 0): T[] => {
  if (!Array.isArray(v) || v.length < min || !v.every((x) => oneOf(x, of))) {
    errors.push(`${at} must be a list${min > 0 ? ` of at least ${min}` : ""} of ${of.join(", ")}`);
    return [];
  }
  // In the vocabulary's own order, so lists that say the same are the same.
  return of.filter((x) => v.includes(x));
};

// Which fields each kind of time names, and whether each is what it should be.
const TIME_FIELDS: Record<TimeKind, Record<string, (v: unknown) => string | null>> = {
  once: { on: (v) => (isLocalDay(v) ? null : "must be a day, as YYYY-MM-DD"), at: localTime },
  every: { minutes: (v) => (intIn(v, L.everyMinutesMin, L.everyMinutesMax) ? null : `must be ${L.everyMinutesMin} to ${L.everyMinutesMax} minutes`) },
  hourly: { minute: (v) => (intIn(v, 0, 59) ? null : "must be a minute of the hour, 0 to 59") },
  daily: { at: localTime },
  working_days: { at: localTime },
  weekdays: { days: daysOfWeek, at: localTime },
  monthly: { day: dayOfMonth, at: localTime },
  quarterly: { day: dayOfMonth, at: localTime },
  day_begins: { after: (v) => (intIn(v, 0, L.dayEdgeMinutesMax) ? null : `must be 0 to ${L.dayEdgeMinutesMax} minutes`) },
  day_ends: { before: (v) => (intIn(v, 0, L.dayEdgeMinutesMax) ? null : `must be 0 to ${L.dayEdgeMinutesMax} minutes`) },
};
function localTime(v: unknown): string | null {
  return isLocalTime(v) ? null : "must be a time of day, as HH:MM";
}
function daysOfWeek(v: unknown): string | null {
  return Array.isArray(v) && v.length > 0 && v.every((d) => intIn(d, 1, 7)) && new Set(v).size === v.length ? null : "must be days of the week, each once: 1 (Monday) to 7";
}
function dayOfMonth(v: unknown): string | null {
  return intIn(v, 1, 28) ? null : "must be a day of the month, 1 to 28";
}

// ... and those it may name as well. One that names nothing is as if it were not there.
const isNothing = (v: unknown): boolean => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
const WINDOW: Record<string, (v: unknown) => string | null> = {
  days: (v) => (isNothing(v) ? null : daysOfWeek(v)),
  hours: (v) => (checkLocalHours(v, "hours").ok ? null : 'must be { from: "HH:MM", until: "HH:MM" }, two different times'),
};
const TIME_ALSO: Partial<Record<TimeKind, typeof WINDOW>> = { every: WINDOW, hourly: WINDOW };

const CONDITION_FIELDS: Record<StandingKind, Record<string, (v: unknown) => string | null>> = {
  unresolved: { hours },
  review_waiting: { hours },
  no_progress: { workingDays },
  failing_repeatedly: { times: (v) => (intIn(v, 2, L.failuresMax) ? null : `must be 2 to ${L.failuresMax}`), hours },
  due_soon: { workingDays },
  deliverable_missing: {},
  threshold: { measure: (v) => (oneOf(v, THRESHOLD_MEASURES) ? null : `must be one of ${THRESHOLD_MEASURES.join(", ")}`), above: (v) => (intIn(v, 0, 100_000) ? null : "must be a whole number from 0 to 100000") },
};
function hours(v: unknown): string | null {
  return intIn(v, 1, L.hoursMax) ? null : `must be 1 to ${L.hoursMax} hours`;
}
function workingDays(v: unknown): string | null {
  return intIn(v, 1, L.workingDaysMax) ? null : `must be 1 to ${L.workingDaysMax} working days`;
}

// One of several shapes told apart by `kind`: exactly the fields of its kind, each as it should be (`also`: and those it may
// leave out).
type Shapes = Record<string, (x: unknown) => string | null>;
// (What says the same is written the same.)
const inOneForm = (v: unknown): unknown => (Array.isArray(v) ? [...(v as number[])].sort((a, b) => a - b) : isRecord(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
function shaped<K extends string>(v: unknown, at: string, shapes: Record<K, Shapes>, errors: string[], also: Partial<Record<K, Shapes>> = {}): Record<string, unknown> | null {
  if (!isRecord(v) || !Object.hasOwn(shapes, String(v.kind))) {
    errors.push(`${at}.kind must be one of ${Object.keys(shapes).join(", ")}`);
    return null;
  }
  const own = shapes[v.kind as K];
  const fields = { ...own, ...also[v.kind as K] };
  const before = errors.length;
  errors.push(...unknownFields(v, ["kind", ...Object.keys(fields)], at));
  for (const [f, problem] of Object.entries(fields)) {
    const said = problem(v[f]);
    if (said !== null) errors.push(`${at}.${f} ${said}`);
  }
  const named = Object.keys(fields).filter((f) => Object.hasOwn(own, f) || !isNothing(v[f]));
  return errors.length > before ? null : { kind: v.kind, ...Object.fromEntries(named.map((f) => [f, inOneForm(v[f])])) };
}

export function checkTimeRule(v: unknown, at = "trigger.rule"): Checked<TimeRule> {
  const errors: string[] = [];
  const rule = shaped(v, at, TIME_FIELDS, errors, TIME_ALSO);
  return checked(errors, () => rule as TimeRule);
}

export function checkStandingCondition(v: unknown, at = "trigger.condition"): Checked<StandingCondition> {
  const errors: string[] = [];
  const condition = shaped(v, at, CONDITION_FIELDS, errors);
  return checked(errors, () => condition as StandingCondition);
}

export function checkTrigger(v: unknown): Checked<ResponsibilityTrigger> {
  if (!isRecord(v) || !oneOf(v.kind, TRIGGER_KINDS)) return { ok: false, errors: [`trigger.kind must be one of ${TRIGGER_KINDS.join(", ")}`] };
  if (v.kind === "manual") return checked(unknownFields(v, ["kind"], "trigger"), () => ({ kind: "manual" }));
  if (v.kind === "event") {
    const errors = unknownFields(v, ["kind", "events"], "trigger");
    const events = words(v.events, "trigger.events", RESPONSIBILITY_EVENT_NAMES, errors, 1);
    return checked(errors, () => ({ kind: "event", events }));
  }
  if (v.kind === "condition") {
    const errors = unknownFields(v, ["kind", "condition", "everyMinutes"], "trigger");
    const condition = checkStandingCondition(v.condition);
    if (!condition.ok) errors.push(...condition.errors);
    if (!intIn(v.everyMinutes, L.everyMinutesMin, L.everyMinutesMax)) errors.push(`trigger.everyMinutes must be ${L.everyMinutesMin} to ${L.everyMinutesMax}`);
    return checked(errors, () => ({ kind: "condition", condition: (condition as { value: StandingCondition }).value, everyMinutes: v.everyMinutes as number }));
  }
  const errors = unknownFields(v, ["kind", "rule", "timezone", "missed", "catchUp"], "trigger");
  const rule = checkTimeRule(v.rule);
  if (!rule.ok) errors.push(...rule.errors);
  if (v.timezone !== null && v.timezone !== undefined && !isTimeZone(v.timezone)) errors.push("trigger.timezone must be an IANA time zone, or null for the employee's");
  if (!oneOf(v.missed, MISSED_RUNS)) errors.push(`trigger.missed must be one of ${MISSED_RUNS.join(", ")}`);
  const catchUp = v.catchUp ?? 1;
  if (!intIn(catchUp, 1, L.catchUpMax)) errors.push(`trigger.catchUp must be 1 to ${L.catchUpMax}`);
  return checked(errors, () => ({ kind: "time", rule: (rule as { value: TimeRule }).value, timezone: (v.timezone as string | null | undefined) ?? null, missed: v.missed as MissedRuns, catchUp: catchUp as number }));
}

function sourcesOf(v: unknown, errors: string[]): ResponsibilitySource[] {
  if (!Array.isArray(v) || v.length > L.sources) {
    errors.push(`sources must be a list of at most ${L.sources}`);
    return [];
  }
  const out: ResponsibilitySource[] = [];
  v.forEach((x: unknown, i) => {
    const at = `sources[${i}]`;
    if (!isRecord(x) || !oneOf(x.kind, SOURCE_KINDS)) errors.push(`${at}.kind must be one of ${SOURCE_KINDS.join(", ")}`);
    else if (x.kind === "orbit") {
      errors.push(...unknownFields(x, ["kind", "reach"], at));
      if (!oneOf(x.reach, ORBIT_REACHES)) errors.push(`${at}.reach must be one of ${ORBIT_REACHES.join(", ")}`);
      else out.push({ kind: "orbit", reach: x.reach });
    } else {
      errors.push(...unknownFields(x, x.kind === "today" ? ["kind", "repositories"] : ["kind", "sourceId", "repositories"], at));
      const repositories = ids(x.repositories, `${at}.repositories`, L.repositories, errors);
      if (x.kind === "today") {
        if (repositories.length === 0) errors.push(`${at}.repositories must name at least one of the company's repositories`);
        out.push({ kind: "today", repositories });
      } else if (!isWorkforceId(x.sourceId)) errors.push(`${at}.sourceId must be the id of an event source`);
      else out.push({ kind: "event_source", sourceId: x.sourceId, repositories });
    }
  });
  const named = out.map((s) => (s.kind === "event_source" ? s.sourceId : s.kind));
  if (new Set(named).size !== named.length) errors.push("sources names the same source twice");
  return out;
}

// A mail address, or the key of a Teams chat as Orbit Web names it (TeamsConversation.key). A channel is read, and never written to.
const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const CHAT = /^teams:chat:[\x21-\x7e]{1,229}$/;
export const isMailRecipient = (v: string): boolean => ADDRESS.test(v);
export const isTeamsRecipient = (v: string): boolean => CHAT.test(v);

export const noResources = (): ResponsibilityResources => ({ repositories: [], mcpServers: [], databases: [], mailboxes: [], teamsAccounts: [], departments: [], recipients: [] });

function resourcesOf(v: unknown, errors: string[]): ResponsibilityResources {
  if (!isRecord(v)) {
    errors.push("resources must be a JSON object");
    return noResources();
  }
  errors.push(...unknownFields(v, Object.keys(noResources()), "resources"));
  const of = (k: Exclude<keyof ResponsibilityResources, "recipients">): string[] => ids(v[k] ?? [], `resources.${k}`, L.resourcesOfAKind, errors);
  const to = v.recipients ?? [];
  const recipients = Array.isArray(to) ? to.map((r) => (typeof r === "string" ? (r.includes("@") && !r.includes(":") ? r.trim().toLowerCase() : r.trim()) : "")) : [];
  if (!Array.isArray(to) || to.length > L.recipients || !recipients.every((r) => isMailRecipient(r) || isTeamsRecipient(r))) errors.push(`resources.recipients must be at most ${L.recipients} mail addresses or Teams chats`);
  return { repositories: of("repositories"), mcpServers: of("mcpServers"), databases: of("databases"), mailboxes: of("mailboxes"), teamsAccounts: of("teamsAccounts"), departments: of("departments"), recipients: [...new Set(recipients)] };
}

function workOf(v: unknown, errors: string[]): ResponsibilityDocument["work"] {
  const w = isRecord(v) ? v : {};
  if (!isRecord(v)) errors.push("work must be a JSON object");
  else errors.push(...unknownFields(v, ["instructions", "deliverables", "acceptanceCriteria"], "work"));
  const instructions = text(w.instructions, WORKFORCE_LIMITS.goalLength / 2);
  if (instructions === null) errors.push(`work.instructions must be 1-${WORKFORCE_LIMITS.goalLength / 2} characters: what to do about what it finds`);
  const files = Array.isArray(w.deliverables) ? w.deliverables : [];
  const deliverables = files.filter((d): d is Record<string, unknown> => isRecord(d)).map((d) => ({ name: d.name as string, required: d.required !== false }));
  if (!Array.isArray(w.deliverables) || files.length === 0 || files.length > WORKFORCE_LIMITS.deliverables || deliverables.length !== files.length || !deliverables.every((d) => isDeliverableName(d.name))) errors.push(`work.deliverables must be 1-${WORKFORCE_LIMITS.deliverables} files it hands in: { name: a plain file name, required }`);
  else if (new Set(deliverables.map((d) => d.name.toLowerCase())).size !== deliverables.length) errors.push("two of work.deliverables share a name");
  const said = Array.isArray(w.acceptanceCriteria) ? w.acceptanceCriteria.map((c) => line(c, WORKFORCE_LIMITS.itemLength)) : [];
  if (!Array.isArray(w.acceptanceCriteria) || said.length === 0 || said.length > WORKFORCE_LIMITS.listItems || said.some((c) => c === null)) errors.push(`work.acceptanceCriteria must be 1-${WORKFORCE_LIMITS.listItems} short lines: how anybody can tell it is done`);
  return { instructions: instructions ?? "", deliverables, acceptanceCriteria: said as string[] };
}

function verificationOf(v: unknown, errors: string[]): ResponsibilityVerification {
  const x = isRecord(v) ? v : {};
  if (!isRecord(v)) errors.push("verification must be a JSON object");
  else errors.push(...unknownFields(v, ["by", "reviewerId", "evidence"], "verification"));
  if (!oneOf(x.by, VERIFIERS)) errors.push(`verification.by must be one of ${VERIFIERS.join(", ")}`);
  const evidence = words(x.evidence ?? [], "verification.evidence", EVIDENCE_KINDS, errors);
  if (x.by === "evidence" && evidence.length === 0) errors.push("verification.evidence must name at least one thing to check");
  if (x.by === "employee" && !isWorkforceId(x.reviewerId)) errors.push("verification.reviewerId must be the employee who checks it");
  if (x.by !== "employee" && x.reviewerId !== null && x.reviewerId !== undefined) errors.push("verification.reviewerId is only for verification by an employee");
  return { by: x.by as Verifier, reviewerId: x.by === "employee" ? (x.reviewerId as string) : null, evidence };
}

function limitsOf(v: unknown, errors: string[]): ResponsibilityLimits {
  const x = isRecord(v) ? v : {};
  const names = ["startsPerDay", "minutesPerAttempt", "openResults"] as const;
  if (!isRecord(v)) errors.push("limits must be a JSON object");
  else errors.push(...unknownFields(v, names, "limits"));
  for (const n of names) if (!intIn(x[n], L[n].min, L[n].max)) errors.push(`limits.${n} must be a whole number from ${L[n].min} to ${L[n].max}`);
  return { startsPerDay: x.startsPerDay as number, minutesPerAttempt: x.minutesPerAttempt as number, openResults: x.openResults as number };
}

// A field of a condition is one a finding has: of FINDING_FIELDS, or of what a generic webhook sent.
function conditionFields(group: ConditionGroup, errors: string[]): void {
  for (const n of "all" in group ? group.all : group.any) {
    if ("field" in n) {
      if (!Object.hasOwn(FINDING_FIELDS, n.field) && !n.field.startsWith(WEBHOOK_FIELD_PREFIX)) errors.push(`conditions: ${n.field} is not a field of what it finds (${Object.keys(FINDING_FIELDS).join(", ")}, or ${WEBHOOK_FIELD_PREFIX}<field> of a webhook)`);
    } else conditionFields(n, errors);
  }
}

// What one part says against another: each is right by itself, and together they could never work.
function agreement(d: ResponsibilityDocument, errors: string[]): void {
  const { trigger: t, sources, actions, resources: r } = d;
  if ((t.kind === "event" || t.kind === "condition") && sources.length === 0) errors.push("sources must name where it looks, for a responsibility that reacts to something");
  const known = sources.map((s) => (s.kind === "event_source" ? null : s.kind));
  const reachable = (from: readonly FindingOrigin[]): boolean => known.some((k) => k === null || from.includes(k));
  if (t.kind === "event") for (const e of t.events) if (!reachable(heardFrom(e))) errors.push(`trigger.events: none of its sources can tell ${e}`);
  if (t.kind === "condition" && !reachable(STANDING_FROM[t.condition.kind])) errors.push(`trigger.condition: none of its sources can tell ${t.condition.kind}`);
  if (d.triage.ai && (t.kind === "time" || t.kind === "manual")) errors.push("triage.ai is only for what is found: a responsibility that begins at set times, or by hand, asks nothing first");
  const needs: [ResponsibilityAction, boolean, string][] = [
    ["repository.read", r.repositories.length > 0, "resources.repositories must name a repository for repository.read"],
    ["connector.write", r.repositories.length > 0, "resources.repositories must name a repository for connector.write"],
    ["email.read", r.mailboxes.length > 0, "resources.mailboxes must name a mailbox for email.read"],
    ["email.send", r.mailboxes.length > 0 && r.recipients.some(isMailRecipient), "email.send needs a mailbox in resources.mailboxes and a mail address in resources.recipients"],
    ["teams.read", r.teamsAccounts.length > 0, "resources.teamsAccounts must name a Teams account for teams.read"],
    ["work.delegate", r.departments.length > 0, "resources.departments must name a department for work.delegate"],
    ["teams.send", r.teamsAccounts.length > 0 && r.recipients.some(isTeamsRecipient), "teams.send needs an account in resources.teamsAccounts and a chat in resources.recipients"],
  ];
  for (const [action, there, said] of needs) if (actions.includes(action) && !there) errors.push(said);
}

// A responsibility's document, whole and in one form: what says the same is the same, so its digest names what it says.
export function checkResponsibilityDocument(v: unknown): Checked<ResponsibilityDocument> {
  if (!isRecord(v)) return { ok: false, errors: ["document must be a JSON object"] };
  const errors = unknownFields(v, ["name", "description", "objective", "kind", "trigger", "sources", "workTypes", "conditions", "triage", "work", "actions", "resources", "verification", "limits", "askBeforeStart", "escalation", "notify", "priority", "critical", "independent", "expiry"], "document");
  const name = line(v.name, L.nameLength);
  const description = text(v.description ?? "", L.descriptionLength, true);
  const objective = text(v.objective, L.objectiveLength);
  if (name === null) errors.push(`name must be 1-${L.nameLength} printable characters`);
  if (description === null) errors.push(`description must be at most ${L.descriptionLength} characters`);
  if (objective === null) errors.push(`objective must be 1-${L.objectiveLength} characters: what it is for`);
  if (!oneOf(v.kind, RESPONSIBILITY_KINDS)) errors.push(`kind must be one of ${RESPONSIBILITY_KINDS.join(", ")}`);
  const trigger = checkTrigger(v.trigger);
  const conditions = checkConditions(v.conditions);
  if (!trigger.ok) errors.push(...trigger.errors);
  if (conditions.ok) conditionFields(conditions.value, errors);
  else errors.push(...conditions.errors);
  const sources = sourcesOf(v.sources, errors);
  const workTypes = words(v.workTypes ?? [], "workTypes", WORK_TYPES, errors);
  const triage = isRecord(v.triage) ? v.triage : {};
  const question = text(triage.question ?? "", L.questionLength, true);
  if (!isRecord(v.triage) || unknownFields(v.triage, ["ai", "question"], "triage").length > 0 || typeof triage.ai !== "boolean" || question === null) errors.push(`triage must be { ai: true or false, question: at most ${L.questionLength} characters }`);
  const work = workOf(v.work, errors);
  const actions = words(v.actions, "actions", RESPONSIBILITY_ACTIONS, errors);
  const resources = resourcesOf(v.resources, errors);
  const verification = verificationOf(v.verification, errors);
  const limits = limitsOf(v.limits, errors);
  if (typeof v.askBeforeStart !== "boolean") errors.push("askBeforeStart must be true or false");
  const e = isRecord(v.escalation) ? v.escalation : {};
  if (unknownFields(e, ["to", "afterHours"], "escalation").length > 0 || (e.to !== "owner" && e.to !== "manager") || !intIn(e.afterHours, 1, L.escalateAfterHoursMax)) errors.push(`escalation must be { to: owner or manager, afterHours: 1 to ${L.escalateAfterHoursMax} }`);
  const n = isRecord(v.notify) ? v.notify : {};
  if (unknownFields(n, ["findings", "problems"], "notify").length > 0 || typeof n.findings !== "boolean" || typeof n.problems !== "boolean") errors.push("notify must be { findings, problems }, each true or false");
  if (!intIn(v.priority, 0, 9)) errors.push("priority must be 0-9");
  for (const f of ["critical", "independent"] as const) if (typeof v[f] !== "boolean") errors.push(`${f} must be true or false`);
  const x = isRecord(v.expiry) ? v.expiry : {};
  const ends = todayInstant(x.at);
  if (unknownFields(x, ["at", "afterStarts"], "expiry").length > 0 || (x.at !== null && ends === null) || (x.afterStarts !== null && !intIn(x.afterStarts, 1, L.expiresAfterStartsMax))) errors.push(`expiry must be { at: an ISO time or null, afterStarts: 1 to ${L.expiresAfterStartsMax} or null }`);
  const document = (): ResponsibilityDocument => ({
    name: name as string,
    description: description as string,
    objective: objective as string,
    kind: v.kind as ResponsibilityKind,
    trigger: (trigger as { value: ResponsibilityTrigger }).value,
    sources,
    workTypes,
    conditions: (conditions as { value: ConditionGroup }).value,
    triage: { ai: triage.ai as boolean, question: question as string },
    work,
    actions,
    resources,
    verification,
    limits,
    askBeforeStart: v.askBeforeStart as boolean,
    escalation: { to: e.to as "owner" | "manager", afterHours: e.afterHours as number },
    notify: { findings: n.findings as boolean, problems: n.problems as boolean },
    priority: v.priority as number,
    critical: v.critical as boolean,
    independent: v.independent as boolean,
    expiry: { at: ends, afterStarts: x.afterStarts as number | null },
  });
  if (errors.length === 0) agreement(document(), errors);
  return checked(errors, document);
}

const DIGEST = /^[0-9a-f]{64}$/;
const isDigest = (v: unknown): v is string => typeof v === "string" && DIGEST.test(v);
const TEMPLATE = /^[a-z][a-z0-9-]{1,63}$/;

export function checkCreateResponsibility(body: unknown): Checked<CreateResponsibilityRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["document", "template"], "this request");
  const document = checkResponsibilityDocument(body.document);
  if (!document.ok) errors.push(...document.errors);
  const template = body.template ?? null;
  if (template !== null && (typeof template !== "string" || !TEMPLATE.test(template))) errors.push("template must be the id of a responsibility template, or null");
  return checked(errors, () => ({ document: (document as { value: ResponsibilityDocument }).value, template: template as string | null }));
}

export function checkChangeResponsibility(body: unknown): Checked<ChangeResponsibilityRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["document", "authorize"], "this request");
  const document = checkResponsibilityDocument(body.document);
  if (!document.ok) errors.push(...document.errors);
  const authorize = body.authorize ?? null;
  if (authorize !== null && !isDigest(authorize)) errors.push("authorize must be the digest of the document it says yes to, or null");
  return checked(errors, () => ({ document: (document as { value: ResponsibilityDocument }).value, authorize: authorize as string | null }));
}

export function checkPreviewResponsibility(body: unknown): Checked<PreviewResponsibilityRequest> {
  const b = body === undefined || body === null ? {} : body;
  if (!isRecord(b)) return NOT_OBJECT;
  const errors = unknownFields(b, ["document"], "this request");
  const document = b.document === undefined || b.document === null ? null : checkResponsibilityDocument(b.document);
  if (document !== null && !document.ok) errors.push(...document.errors);
  return checked(errors, () => ({ document: document === null ? null : (document as { value: ResponsibilityDocument }).value }));
}

export function checkRunResponsibility(body: unknown): Checked<RunResponsibilityRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["digest"], "this request");
  if (!isDigest(body.digest)) errors.push("digest must be the digest of what it says now, as its page showed it");
  return checked(errors, () => ({ digest: body.digest as string }));
}

export function checkEnableResponsibility(body: unknown): Checked<EnableResponsibilityRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["digest", "expiresInDays"], "this request");
  if (!isDigest(body.digest)) errors.push("digest must be the digest of what it says now, as its page showed it");
  const days = body.expiresInDays ?? null;
  if (days !== null && !intIn(days, 1, 365)) errors.push("expiresInDays must be 1 to 365, or null");
  return checked(errors, () => ({ digest: body.digest as string, expiresInDays: days as number | null }));
}

export function checkDuplicateResponsibility(body: unknown): Checked<DuplicateResponsibilityRequest> {
  const b = body === undefined || body === null ? {} : body;
  if (!isRecord(b)) return NOT_OBJECT;
  const errors = unknownFields(b, ["employeeId", "name"], "this request");
  const employeeId = b.employeeId ?? null;
  const name = b.name === undefined || b.name === null ? null : line(b.name, L.nameLength);
  if (employeeId !== null && !isWorkforceId(employeeId)) errors.push("employeeId must be an employee's id, or null for the same employee");
  if (b.name !== undefined && b.name !== null && name === null) errors.push(`name must be 1-${L.nameLength} printable characters`);
  return checked(errors, () => ({ employeeId: employeeId as string | null, name }));
}

export function checkHandOverResponsibility(body: unknown): Checked<HandOverResponsibilityRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["employeeId", "reason"], "this request");
  const reason = text(body.reason ?? "", 300, true);
  if (!isWorkforceId(body.employeeId)) errors.push("employeeId must be an employee's id");
  if (reason === null) errors.push("reason must be at most 300 characters");
  return checked(errors, () => ({ employeeId: body.employeeId as string, reason: reason as string }));
}
