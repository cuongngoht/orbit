// THE VIRTUAL OFFICE (Orbit Web 0.8.0, ADR 0061): an account's office, its departments and AI employees, the missions
// and assignments they hold, what they hand in, what waits for a person, the schedules that make work, and the runtime
// connections an employee runs on. One definition for the API and the web app.
//
// FOUR THINGS, NEVER ONE WORD. A MISSION is what a person wants done. An ASSIGNMENT is the responsibility one employee
// holds for it. An ATTEMPT (a run) is one technical execution serving that responsibility. A HANDOFF is one concrete
// result handed to whoever accepts it. An assignment has many attempts and many handoffs; an employee holds at most ONE
// assignment at a time (the reservation), whatever is queued behind it.
//
// THREE AXES, NEVER ONE WORD. An employee's EMPLOYMENT (candidate ... archived) is the organisation's; their
// AVAILABILITY (available, busy, ineligible) is derived from the reservation and the conditions to run; the health of
// their CONNECTION and the state of a RUN are separate again. The office shows a WORK LABEL worked out from them.
import type { RunPurpose, SchedulingClass } from "./scheduling.js";
import type { DeliveryState, DeliveryView } from "./delivery.js";
import type { CompanyDeletion } from "./company-deletion.js";
import type { ProtectionEvidence } from "./runtime-security.js";
import type { Checked } from "./validate.js";
import type { HandoffAnswers } from "./verification.js";
import { isRuntimeKind, RUNTIME_KINDS, type RuntimeKind } from "./ai-connections.js";
import { checkResourceProfile, type ResourceEvidence, type ResourceProfile, type ResourceRevisionView, type RunCeiling, type SandboxState, type SandboxView, type UsageView } from "./resources.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const isWorkforceId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };

const line = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t.length > 0 && t.length <= max && !CONTROL.test(t) ? t : null;
};
const text = (v: unknown, max: number, allowEmpty = false): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\r\n?/g, "\n").trim();
  if ((!allowEmpty && t.length === 0) || t.length > max || CONTROL.test(t)) return null;
  return t;
};
const lines = (v: unknown, maxItems: number, maxLength: number): string[] | null => {
  if (!Array.isArray(v) || v.length > maxItems) return null;
  const out = v.map((x) => line(x, maxLength));
  return out.every((x) => x !== null) ? (out as string[]) : null;
};

export const WORKFORCE_LIMITS = {
  nameLength: 80,
  // (0.8.2) A department's responsibilities, in a person's words.
  responsibilitiesLength: 2000,
  titleLength: 120,
  goalLength: 8000,
  textLength: 8000,
  noteLength: 2000,
  listItems: 20,
  itemLength: 300,
  deliverables: 12,
  fileNameLength: 120,
  sources: 40,
  maxAssistants: 5,
  // The longest a temporary assistant is engaged (its mission's deadline, when sooner, ends it sooner).
  assistantDays: 7,
  delegationDepth: 3,
  reworkLimit: 5,
  replanLimit: 3,
  // Questions one assignment may ask (each ends its attempt), and how often a lead is woken for one question it has not
  // answered before the question goes one level up by itself.
  questionLimit: 3,
  answerWakes: 2,
} as const;

// ---- headers and error codes ----------------------------------------------------------------------------------------

// A command with a side effect names its request once: the same key and the same request answer the same result, the
// same key and another request is a conflict (409 idempotency_conflict). Kept for IDEMPOTENCY_TTL_HOURS.
export const IDEMPOTENCY_HEADER = "idempotency-key";
export const IDEMPOTENCY_TTL_HOURS = 24;
// The version of the record a change was made against (`If-Match: "<version>"`): a stale one is 412.
export const IF_MATCH_HEADER = "if-match";
export const CORRELATION_HEADER = "x-orbit-correlation";

export const WORKFORCE_ERRORS = {
  employeeBusy: "employee_busy",
  employeeIneligible: "employee_ineligible",
  staleVersion: "stale_version",
  staleHandoff: "stale_handoff",
  idempotencyConflict: "idempotency_conflict",
  invalidTransition: "invalid_transition",
  departmentNotEmpty: "department_not_empty",
  departmentArchived: "department_archived",
  quotaExceeded: "quota_exceeded",
  cycle: "relation_cycle",
  connectionUnavailable: "connection_unavailable",
  shellNotAttested: "shell_not_attested",
  officeNotSetUp: "office_not_set_up",
} as const;

// ---- the execution profile ----------------------------------------------------------------------------------------

// What a run is asked to use. Resolved in this order: the assignment's override, the employee's profile, the
// connection's recommendation. The backend holds every field to the connection's catalog at hire, at dispatch and at
// resume, and never silently changes the provider, the model or the effort to get past an error.
export interface ExecutionProfile {
  runtime: RuntimeKind;
  // The account's connection the employee runs on (null: the account's default connection of that runtime).
  connectionId: string | null;
  model: string;
  // Null: the model takes no effort level, or the runtime does not say.
  effort: string | null;
  // The runtime's own search (Claude Code's WebSearch, Codex's, AGY's), where the connection has it.
  webSearch: boolean;
  // Whether the run asks for the Orbit plugin's skills (Claude Code only; needs the owner's grant for the employee use
  // case). Its hooks are never loaded on the model plane.
  orbitPlugin: boolean;
  // The fields this profile leaves to its department's default, else the company's (execution precedence). Absent or
  // empty: every field is the profile's own, as every profile written before defaults existed. Never the runtime.
  inherit?: InheritableField[];
}

// What stands between an attempt and the rest of the machine, as the trusted side established it: the provider, whether
// the shell is granted and why, and how each limit is enforced (requested / applied / observed are kept apart).
export interface SandboxAttestation {
  provider: "container" | "process";
  // `attested`: filesystem, process, network and credential scope were checked from outside the shell for this attempt.
  // `not_isolated`: the development provider (no shell). `failed` / `expired`: the shell is refused, `detail` says why.
  state: "attested" | "not_isolated" | "failed" | "expired";
  shell: boolean;
  detail: string;
  checks: { name: string; ok: boolean; detail: string | null }[];
  checkedAt: string;
  // What the attempt's runtime security proved before anything it runs started (ADR 0063); absent before 0.8.1.
  protection?: ProtectionEvidence | null;
}

// ---- office, departments, employees ---------------------------------------------------------------------------------

export interface Office {
  id: string;
  name: string;
  version: number;
  createdAt: string;
  // The company's execution defaults, per runtime (execution precedence).
  defaults: ExecutionDefaults;
  // (0.9.1) Its owner is deleting it: what is being done now. From then on nothing of it begins or changes. Null: nobody is.
  deletion: CompanyDeletion | null;
}

export const SYSTEM_DEPARTMENT_KINDS = ["SOFTWARE_FACTORY"] as const;
export type SystemDepartmentKind = (typeof SYSTEM_DEPARTMENT_KINDS)[number];
export const isSystemDepartmentKind = (v: unknown): v is SystemDepartmentKind => typeof v === "string" && (SYSTEM_DEPARTMENT_KINDS as readonly string[]).includes(v);

export interface Department {
  id: string;
  name: string;
  position: number;
  archived: boolean;
  version: number;
  // Server-owned stable identity for built-in system departments (null for ordinary business departments).
  systemKind: SystemDepartmentKind | null;
  // Members not archived (the viewer's scope).
  members: number;
  // Its manager's appointment (null: none -- a department may have no manager yet), and its execution defaults.
  manager: AppointmentSummary | null;
  defaults: ExecutionDefaults;
  // (0.8.2) What it is responsible for, in a person's words: how the CEO chooses which department does what.
  responsibilities: string;
}

// An incumbent appointment, as a card or a page shows it.
export interface AppointmentSummary {
  appointmentId: string;
  employeeId: string;
  name: string;
  state: AppointmentState;
  slotRevision: number;
  version: number;
}

// `deleted`: an archived employee whose desk its owner deleted (Governance → Employee desks); kept for what refers to it.
export const EMPLOYMENT_STATES = ["candidate", "probation", "active", "suspended", "archived", "deleted"] as const;
export type Employment = (typeof EMPLOYMENT_STATES)[number];

export const AVAILABILITIES = ["available", "busy", "ineligible"] as const;
export type Availability = (typeof AVAILABILITIES)[number];

// What the office shows on a card, worked out from the reservation and the newest business state.
export const WORK_LABELS = ["ready", "working", "waiting_resources", "waiting_team", "waiting_info", "waiting_review", "paused", "cancelling", "reconciling", "not_ready"] as const;
export type WorkLabel = (typeof WORK_LABELS)[number];

// Work labels for employees holding an assignment that is NOT actively executing (blocked, awaiting review/info/resources/team, paused).
export const WAITING_WORK_LABELS: readonly WorkLabel[] = ["waiting_resources", "waiting_team", "waiting_info", "waiting_review", "paused", "cancelling", "reconciling"];
export const isWaitingWorkLabel = (label: WorkLabel): boolean => WAITING_WORK_LABELS.includes(label);
// A roster filter: an operational state (0.8.2; `waiting` is any held work with no live run), or a 0.8.1 work label.
export type RosterStatusFilter = WorkLabel | OperationalState;

export const WORK_LABEL_TEXT: Record<WorkLabel, string> = {
  ready: "Ready",
  working: "Working",
  waiting_resources: "Waiting for resources",
  waiting_team: "Waiting for teammates",
  waiting_info: "Waiting for information",
  waiting_review: "Waiting for review",
  paused: "Paused",
  cancelling: "Cancelling",
  reconciling: "Reconciling",
  not_ready: "Not ready",
};

// WHAT AN EMPLOYEE IS DOING NOW (0.8.2), from records only, ONE state each so that no count adds two of them up:
// `executing` needs a live run (an attempt starting, running or unknown, or a CEO Chat answer starting or running);
// `waiting` holds work with no live run (or is suspended while holding it), always with its reason and who it waits
// for; `available` holds nothing and could take work now; `not_ready` could not.
export const OPERATIONAL_STATES = ["executing", "waiting", "available", "not_ready"] as const;
export type OperationalState = (typeof OPERATIONAL_STATES)[number];

// What a live run does: an assignment's attempt (`work`), a lead's attempt that reviews its team's parts (`review`) or
// answers their questions (`answer`), or an answer in CEO Chat (`conversation`) -- or (0.9.1) its AI says what something is
// that one of its responsibilities found (`reading`).
export const ACTIVITY_KINDS = ["work", "review", "answer", "conversation", "reading"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

// Why held work is not executing: a closed list, each with the party it waits for (`Responsible`).
export const WAIT_REASONS = [
  "queued_admission",
  "employee_running",
  "previous_attempt",
  "unschedulable",
  "between_attempts",
  "subordinates",
  "manager_review",
  "owner_acceptance",
  "information_lead",
  "information_owner",
  "failed_attempt",
  "paused",
  "recovering",
  "cancelling",
  "suspended",
  "desk_publication",
] as const;
export type WaitReason = (typeof WAIT_REASONS)[number];

export const WAIT_REASON_TEXT: Record<WaitReason, string> = {
  queued_admission: "Waiting for an execution slot",
  employee_running: "Waiting for its other run to end",
  previous_attempt: "Waiting for its previous attempt to stop",
  unschedulable: "Cannot start as configured",
  between_attempts: "Its next attempt is being started",
  subordinates: "Waiting for its team",
  manager_review: "Waiting for its lead's review",
  owner_acceptance: "Waiting for your acceptance",
  information_lead: "Waiting for its lead's answer",
  information_owner: "Waiting for your answer",
  failed_attempt: "Needs your decision: its attempt failed",
  paused: "Paused",
  recovering: "Being recovered by Orbit",
  cancelling: "Being cancelled",
  suspended: "Suspended while holding work",
  desk_publication: "Waiting for accepted work to reach its desk",
};

// Who a wait is for: the owner (a decision or an action of theirs; the open Needs-me item when there is one), another
// employee (a lead's review or answer), the employee's own team (the holders of the parts still open), capacity (the
// company's budget or the host's, by the admission's code), or Orbit itself (an attempt being started, recovered or
// stopped).
export type Responsible =
  | { kind: "owner"; decisionId: string | null }
  | { kind: "employee"; employeeId: string; name: string }
  | { kind: "team"; employees: { employeeId: string; name: string }[] }
  | { kind: "capacity"; code: string | null }
  | { kind: "orbit" };
export const RESPONSIBLE_KINDS = ["owner", "employee", "team", "capacity", "orbit"] as const;
export type ResponsibleKind = (typeof RESPONSIBLE_KINDS)[number];

export interface Activity {
  kind: ActivityKind;
  runId: string;
  // When the run started (its planes ready), else when admission let it start; never when it was asked for.
  since: string;
}

export interface Waiting {
  reason: WaitReason;
  responsible: Responsible;
  // Since when, as the engine recorded it (null: it keeps no time for this wait).
  since: string | null;
  // The engine's own words, when it kept some (an admission's reason, a block's reason), bounded.
  detail: string | null;
}

export interface OperationalStatus {
  state: OperationalState;
  activity: Activity | null;
  waiting: Waiting | null;
  // Whether the held assignment is a part of a team's mission (false: a mission's root, or nothing held).
  part: boolean;
  // Work waiting behind the held assignment: claimable as soon as the employee is free, or gated (not eligible yet).
  queue: { claimable: number; gated: number };
}

export const EMPLOYEE_KINDS = ["permanent", "assistant"] as const;
export type EmployeeKind = (typeof EMPLOYEE_KINDS)[number];

// What an employee is, as one immutable revision. An assignment pins the revision it was claimed under.
export interface EmployeeProfile {
  title: string;
  duties: string;
  instructions: string;
  skills: string[];
  languages: string[];
  // Research workspaces whose sources the employee may be handed (ids the owner chose; each use is checked again).
  knowledge: string[];
  execution: ExecutionProfile;
  handoffStandard: string;
  reportingRule: string;
  // Delegation: whether this employee may give parts of their work to others, and how many temporary assistants.
  canDelegate: boolean;
  maxAssistants: number;
  canHirePermanent: boolean;
}

export interface ProfileRevision {
  revision: number;
  note: string;
  basedOn: number | null;
  createdBy: string;
  createdAt: string;
}

export interface HeldWork {
  assignmentId: string;
  missionId: string;
  title: string;
  state: AssignmentState;
  since: string;
}

export interface EmployeeCard {
  id: string;
  name: string;
  title: string;
  kind: EmployeeKind;
  departmentId: string | null;
  managerId: string | null;
  employment: Employment;
  availability: Availability;
  // The short word kept from 0.8.1, derived from `operational` (so `working` means executing, nothing else).
  workLabel: WorkLabel;
  // What the employee is doing now, from records only (0.8.2).
  operational: OperationalStatus;
  // Why the employee is not ready (a profile not activated, a suspension, a connection that cannot run).
  notReadyReason: string | null;
  // The assignment held now; null when none, or when the viewer may not read it.
  holding: HeldWork | null;
  // How many assignments wait behind the held one.
  queued: number;
  execution: ExecutionProfile;
  // A warning about the connection the employee runs on, shown beside the work label, never instead of it.
  connectionWarning: string | null;
  // Set for a temporary assistant: when its engagement ends.
  expiresAt: string | null;
  // The appointment the employee holds now (CEO, or its department's manager), if any: authority is this, never a title.
  role: AppointmentRole | null;
  version: number;
  updatedAt: string;
}

export interface EmployeeDetail extends EmployeeCard {
  profile: EmployeeProfile;
  profileRevision: number;
  revisions: ProfileRevision[];
  // The employee's desk: the directory the enterprise owns for their work, and how many accepted results changed it.
  desk: { id: string; version: number; files: number };
  queue: AssignmentSummary[];
  history: AssignmentSummary[];
  // The Personal Sandbox: its state, areas with their quotas, real use and enforcement level, and its resources.
  sandbox: SandboxView;
  resourceRevisions: ResourceRevisionView[];
  // The attempt running now, if any: its containers' resources and use.
  activeRun: RunView | null;
  // Its appointment now (null: none) and every appointment it held; the colleagues it may give work to without one.
  appointment: AppointmentView | null;
  appointments: AppointmentView[];
  delegationGrants: DelegationGrantView[];
}

// GOVERNANCE → EMPLOYEE DESKS (ADR 0061): every employee's desk -- of those in the office, and of those who left (archived,
// or rejected at the trial), whose storage stays committed until the owner deletes the desk here (POST
// /api/employees/:id/employment { command: "delete" }, If-Match the employee's version). A desk being deleted is listed
// until it is gone. Each one may be looked into (desks.ts); one whose employee is in the office and holds no work may
// be cleaned up.
export interface EmployeeDesk {
  employeeId: string;
  name: string;
  employment: Employment;
  // Why it left, as the owner said (null while it is in the office).
  reason: string | null;
  // When it left; null while it is in the office.
  leftAt: string | null;
  sandbox: { state: SandboxState; reason: string | null } | null;
  // What its desk and cache hold committed of the account's storage budget, and what was last measured in them, when.
  deskMiB: number;
  cacheMiB: number;
  deskUsedMiB: number | null;
  cacheUsedMiB: number | null;
  measuredAt: string | null;
  // How many accepted results changed the desk.
  deskVersion: number;
  // Accepted work its desk could not take, kept for the owner to publish or let go (desks.ts, DeskKeptTree).
  kept: number;
  // It holds an assignment, an attempt of it is running, accepted work of it is still to reach the desk, or a tree is
  // kept: its desk is not cleaned now.
  busy: boolean;
  canBrowse: boolean;
  canClean: boolean;
  // The employee's version: the delete names it.
  version: number;
}

export interface EmployeeDeskList {
  desks: EmployeeDesk[];
  storage: { budgetMiB: number; committedMiB: number };
  asOf: string;
}

// Company-wide counts, each in its own unit: EMPLOYEES (employees, ready, busy, working, waiting, notReady -- every
// employee in exactly one of ready, working, waiting, notReady), ASSIGNMENTS (queued) and OWNER DECISIONS (inbox and
// its breakdown; notices are counted apart and are never a decision).
export interface RosterCounts {
  employees: number;
  ready: number;
  // Employees holding an assignment (each executing it or waiting), whatever else they do.
  busy: number;
  // Employees with a live run (operational state `executing`): an attempt, or an answer in CEO Chat.
  working?: number;
  // Employees holding work with no live run (operational state `waiting`).
  waiting?: number;
  notReady: number;
  // Assignments queued behind held work.
  queued: number;
  // Open owner decisions (reviews + clarifications + other blockers); notices are not among them.
  inbox: number;
  reviews?: number;
  clarifications?: number;
  otherInbox?: number;
  // Open notices (a report delivered to the owner's Needs me): read and acknowledged, never decided.
  notices?: number;
}

export interface Roster {
  // Null: the account has no company yet (the page offers to activate it).
  office: Office | null;
  // The company's CEO (null: none yet -- a company works without one).
  ceo: AppointmentSummary | null;
  departments: Department[];
  employees: EmployeeCard[];
  // An opaque keyset cursor (department position, name, id) that stays valid whatever moved since the page before.
  nextCursor: string | null;
  // The account's office version this was read at, and when: a page says "data as of".
  version: number;
  asOf: string;
  // Company-wide, whatever the filter.
  counts: RosterCounts;
  // How many employees the filter matches (all its pages).
  filteredTotal?: number;
}

// Counts of one scope (the company, or one department), each in its own unit.
export interface OperationsCounts {
  // EMPLOYEES: each in exactly one operational state.
  employees: number;
  executing: number;
  waiting: number;
  available: number;
  notReady: number;
  // EMPLOYEES waiting, by who they wait for.
  waitingFor: Record<ResponsibleKind, number>;
  // EMPLOYEES who need the owner's attention (needsOwnerAttention), whichever state each is in.
  attention: number;
  // ASSIGNMENTS: held now, and queued behind held work.
  heldAssignments: number;
  queuedAssignments: number;
  // ROOT MISSIONS still open.
  openMissions: number;
}

// ONE read of the whole account's office for the Overview and the floor (0.8.2): every employee's operational status
// with the scope's counts, from one snapshot. Bounded: beyond OPERATIONS_PAGE employees it pages by a keyset cursor,
// while the counts are always the whole company's and each department's.
export interface OfficeOperations {
  office: Office | null;
  ceo: AppointmentSummary | null;
  departments: (Department & { counts: OperationsCounts })[];
  employees: EmployeeCard[];
  nextCursor: string | null;
  counts: OperationsCounts & {
    // OWNER DECISIONS open (notices apart).
    decisions: number;
    reviews: number;
    clarifications: number;
    otherDecisions: number;
    notices: number;
    // Employees with no department.
    unassigned: OperationsCounts;
  };
  version: number;
  asOf: string;
}

export const OPERATIONS_PAGE = 500;

// Whether an employee needs the owner's attention (0.8.2): a decision or an answer of the owner's, an attempt that failed,
// work that cannot start as configured, an employee not ready, or a connection that cannot run its next attempt. A pause
// or a suspension is the owner's own hold, not something new to act on; a colleague's review, a team still working,
// capacity and Orbit's own work are not the owner's to act on at all. The API counts by it and every page lists by it.
export function needsOwnerAttention(c: Pick<EmployeeCard, "operational" | "connectionWarning">): boolean {
  if (c.operational.state === "not_ready" || c.connectionWarning !== null) return true;
  const w = c.operational.waiting;
  if (w === null || w.reason === "paused" || w.reason === "suspended") return false;
  return w.responsible.kind === "owner" || w.reason === "unschedulable" || w.reason === "failed_attempt";
}

export interface EmployeeTemplate {
  id: string;
  name: string;
  description: string;
  profile: EmployeeProfile;
}

// Activating the company (POST /api/office/setup): its name, else the account's company name. A company starts EMPTY --
// no department, employee, mission or CEO -- so `departments` is accepted only empty: an older client's example
// departments are refused (422 departments_not_accepted), never made silently.
export interface SetUpOfficeRequest {
  name?: string;
  departments?: string[];
}

export interface CreateDepartmentRequest {
  name: string;
}

export interface UpdateDepartmentRequest {
  name?: string;
  position?: number;
  // (0.8.2) What it is responsible for (empty: not said).
  responsibilities?: string;
  // Its execution defaults, whole (what its employees run on where their profile leaves a field to it).
  defaults?: ExecutionDefaults;
}

export interface ArchiveDepartmentRequest {
  // Where its members go first: another department, or null for "Unassigned". Required when it has members.
  moveTo?: string | null;
}

export interface HireEmployeeRequest {
  name: string;
  departmentId?: string | null;
  managerId?: string | null;
  templateId?: string | null;
  profile: EmployeeProfile;
  // The Personal Sandbox's resource profile (revision 1 of the employee's resources).
  resources: ResourceProfile;
  // A candidate works a trial first. Skipping it is the owner's explicit choice, recorded with its reason.
  skipProbation?: boolean;
  skipReason?: string;
  // Optional explicit appointment created atomically with the hire (only "ceo" is supported;
  // authority still comes strictly from the appointment record, never from profile.title).
  appointRole?: "ceo" | null;
  appointReason?: string;
}

// PATCH /api/employees/:id/resources (If-Match): a new resource revision, for FUTURE attempts (an admitted attempt keeps
// the revision it was admitted under).
export interface UpdateResourcesRequest {
  resources: ResourceProfile;
  note?: string;
}

export interface UpdateEmployeeRequest {
  name?: string;
  managerId?: string | null;
  profile?: EmployeeProfile;
  note?: string;
  // Restore: the revision this change was copied from.
  basedOn?: number;
}

export interface MoveEmployeeRequest {
  departmentId: string | null;
}

// `delete`: an archived employee's desk deleted for good (its sandbox removed, its storage released).
export const EMPLOYMENT_COMMANDS = ["start_probation", "activate", "reject", "suspend", "reinstate", "archive", "delete"] as const;
export type EmploymentCommand = (typeof EMPLOYMENT_COMMANDS)[number];

export interface EmploymentRequest {
  command: EmploymentCommand;
  reason?: string;
  // Suspension: what happens to the assignment held now.
  held?: "keep_paused" | "cancel";
}

// A TEMPORARY ASSISTANT, as a lead's plan engages one (a part of its `delegate` tool that hires instead of naming
// someone): who it is, never how long or on what. Its mission bounds its engagement (released when the mission ends, at
// most WORKFORCE_LIMITS.assistantDays), its department's execution defaults -- else its lead's own -- what it runs on,
// and its lead's profile.maxAssistants how many it may have at once.
export interface HireAssistantRequest {
  name: string;
  title: string;
  duties: string;
  skills: string[];
  languages: string[];
}

// ---- missions, assignments, handoffs ------------------------------------------------------------------------------

export const ASSIGNMENT_STATES = [
  "QUEUED",
  "ASSIGNED",
  "RUNNING",
  "WAITING_FOR_SUBORDINATES",
  "ANSWERING",
  "BLOCKED",
  "PAUSED",
  "RECOVERING",
  "REVIEWING",
  "AWAITING_ACCEPTANCE",
  "CANCELLING",
  "COMPLETED",
  "CANCELLED",
  "FAILED_FINAL",
] as const;
export type AssignmentState = (typeof ASSIGNMENT_STATES)[number];

export const TERMINAL_STATES: readonly AssignmentState[] = ["COMPLETED", "CANCELLED", "FAILED_FINAL"];
// The states in which the assignment holds its employee: everything but the queue and the ends.
export const HOLDING_STATES: readonly AssignmentState[] = ASSIGNMENT_STATES.filter((s) => s !== "QUEUED" && !TERMINAL_STATES.includes(s));

export const isHolding = (s: AssignmentState): boolean => HOLDING_STATES.includes(s);
export const isTerminal = (s: AssignmentState): boolean => TERMINAL_STATES.includes(s);

export const ASSIGNMENT_STATE_TEXT: Record<AssignmentState, string> = {
  QUEUED: "Queued",
  ASSIGNED: "Assigned",
  RUNNING: "Working",
  WAITING_FOR_SUBORDINATES: "Waiting for teammates",
  ANSWERING: "Answering its team",
  BLOCKED: "Blocked",
  PAUSED: "Paused",
  RECOVERING: "Reconciling",
  REVIEWING: "In review",
  AWAITING_ACCEPTANCE: "Awaiting acceptance",
  CANCELLING: "Cancelling",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  FAILED_FINAL: "Failed",
};

export const ACCEPTANCE_MODES = ["owner_review", "manager_review"] as const;
export type AcceptanceMode = (typeof ACCEPTANCE_MODES)[number];

export const WHEN_BUSY = ["reject", "enqueue"] as const;
export type WhenBusy = (typeof WHEN_BUSY)[number];

export interface Deliverable {
  name: string;
  required: boolean;
}

// POST /api/missions (Idempotency-Key). The account and the actor are the session's: no request names them.
//   201  the employee was free: mission and assignment exist and the employee is reserved (state ASSIGNED)
//   202  `whenBusy: "enqueue"` and the employee holds other work: the mission exists, its assignment is QUEUED
//   409  employee_busy -- `whenBusy` absent or "reject" and the employee holds other work: NOTHING was created
// WHO A MISSION IS GIVEN TO (ADR 0061 §8): an employee by name, a DEPARTMENT (its manager in office, resolved when the
// mission is made) or the CEO. What a person saw as responsible before sending may be named (`expectedAssignee`): when the
// appointment moved since, the mission is refused (409 target_changed, with who is responsible now) and nothing is made.
export type MissionTarget = { kind: "employee"; employeeId: string } | { kind: "department"; departmentId: string } | { kind: "ceo" };
export const MISSION_TARGET_KINDS = ["employee", "department", "ceo"] as const;

export interface ExpectedAssignee {
  employeeId: string;
  // The appointment that made it responsible, and its slot revision (null for a mission given to an employee by name).
  appointmentId: string | null;
  appointmentRevision: number | null;
}

// Who is responsible for a target NOW (GET /api/missions/target), or why nobody is: the CEO slot is empty (no_ceo), the
// department has no manager (no_manager), the incumbent is suspended (appointment_suspended) or does not work
// (not_working), or the CEO has no department with a manager to give the work to (ceo_needs_departments).
export interface MissionTargetPreview {
  target: MissionTarget;
  responsible: (ExpectedAssignee & { employeeName: string; role: "ceo" | "manager" | null; departmentName: string | null }) | null;
  code: "no_ceo" | "no_manager" | "appointment_suspended" | "not_working" | "ceo_needs_departments" | "factory_transfer_required" | null;
  reason: string | null;
  // The company's registered repositories work given to this target may bring now (0.8.2), as the access resolver lets
  // its receiver -- or a department the work may be passed to -- read them at their default branch: what the mission is
  // then held to (none while nobody is responsible). Each attempt is held again to what its own employee may read.
  repositories: MissionRepositoryOffer[];
}

// A registered repository a mission may bring, and whose access lets it: the receiver's own, or a department the work
// may be passed to (its department's work, a manager's department, any department for the CEO's).
export interface MissionRepositoryOffer {
  source: "github" | "azure";
  // As GET /api/repositories names it: what CreateMissionRequest.repositories names.
  id: string;
  fullName: string;
  defaultBranch: string | null;
  readableBy: "employee" | "department";
}

// What an assignment was given to, as kept on it: the target asked and the appointment that resolved it.
export interface AssignmentTarget {
  kind: "employee" | "department" | "ceo";
  departmentId: string | null;
  departmentName: string | null;
  appointmentId: string | null;
  appointmentRevision: number | null;
}

export interface CreateMissionRequest {
  goal: string;
  title?: string;
  // Who it is given to: `target` (an employee, a department, the CEO), or -- as before -- `targetEmployeeId` alone. Both
  // must name the same employee (422 target_conflict).
  target?: MissionTarget;
  expectedAssignee?: ExpectedAssignee;
  targetEmployeeId?: string;
  whenBusy?: WhenBusy;
  // A research workspace whose sources the work may use, and the revisions it is pinned to.
  workspaceId?: string | null;
  sourceRevisionIds?: string[];
  // Repositories the work brings in (each one the employee may use on its Access tab), at its branch or the default one:
  // every attempt gets its employee's own managed copy of each (0.8.2, P13), mounted read-only and cloned into its work
  // tree.
  repositories?: MissionRepositoryRequest[];
  deliverables: Deliverable[];
  acceptanceCriteria: string[];
  acceptanceMode?: AcceptanceMode;
  deadline?: string | null;
  priority?: number;
  // An override of the employee's own execution profile for this mission (model and effort only).
  execution?: { model?: string; effort?: string | null };
}

// WORK ON WHAT NOBODY HAS REVIEWED (0.9.0): a mission about code or words from outside may be CONFINED. What it reads could
// have been written to misuse whoever reads it, so its people work with nothing that lasts and nothing that reaches out: no
// connector, no repository of the company's, no search of the web. Their work tree starts empty, whatever their desk holds,
// and nothing of it ever comes to a desk, a cache or a note they keep. What they hand in is all that is left.
export interface Confinement {
  // Whether they may run commands in that tree -- where the account's policy lets them run any.
  commands: boolean;
  // The most each attempt may use, whatever its employee's own profile allows.
  run: RunCeiling;
}

export const MAX_MISSION_REPOSITORIES = 5;

export interface MissionRepositoryRequest {
  source: "github" | "azure";
  // As GET /api/repositories names it.
  id: string;
  // null: the repository's default branch.
  branch: string | null;
}

// A repository a mission brings in, as it was granted.
export interface MissionRepositoryView {
  source: "github" | "azure";
  fullName: string;
  branch: string | null;
}

export interface MissionAccepted {
  missionId: string;
  assignmentId: string;
  state: AssignmentState;
  employeeId: string;
  // The account's office version after the command: a page keeps this result until its read catches up.
  resourceVersion: number;
  // Where to follow it.
  href: string;
  correlationId: string;
}

// What a 409 employee_busy carries in `error.details`.
export interface EmployeeBusyDetails {
  employeeId: string;
  // The work held, when the caller may read it.
  holding: HeldWork | null;
  correlationId: string;
}

export const MISSION_STATES = ["open", "completed", "cancelled", "failed"] as const;
export type MissionState = (typeof MISSION_STATES)[number];

export interface AssignmentSummary {
  id: string;
  missionId: string;
  title: string;
  employeeId: string;
  employeeName: string;
  state: AssignmentState;
  // Why it waits, and for whom.
  reason: string | null;
  waitingOn: string | null;
  deadline: string | null;
  version: number;
  updatedAt: string;
}

export interface RunView {
  id: string;
  attemptNo: number;
  state: RunState;
  // What was asked, what the backend resolved, what the runtime itself reported -- three records, never merged.
  requested: Partial<ExecutionProfile>;
  resolved: ExecutionProfile | null;
  observed: {
    model: string | null;
    effort: string | null | "unknown";
    plugins: string[] | "unknown";
    runtimeVersion: string | null;
    nativeSession: string | null;
    // Operational counts and CLI exit status reported by the worker (never prompt or file content).
    toolCalls?: number | null;
    webSearches?: number | null;
    exit?: { code: number | null; signal: string | null } | null;
  };
  // What the runtime reported about the model (null: it did not say -- never estimated as if it had).
  modelUsage: { costUsd: number | null; turns: number | null; durationMs: number | null };
  sandbox: SandboxAttestation | null;
  resources: ResourceEvidence | null;
  // What the two containers' cgroups showed.
  usage: { modelPlane: UsageView | null; toolPlane: UsageView | null };
  // Why it waits or cannot be scheduled, in words with the numbers.
  waitingReason: string | null;
  startedAt: string | null;
  endedAt: string | null;
  // How it ended, in words (a refusal, an exit status), masked.
  detail: string | null;
  // Why this attempt was started (claimed, a revision, an answer, a question to answer, its team to review, a resume).
  wakeReason: string | null;
  // The same, typed, and the class admission orders it by (scheduling.ts): a review never waits behind new work.
  purpose: RunPurpose;
  schedulingClass: SchedulingClass;
  // What it waits on, as a code (reserved_for_reviews, concurrency, budget_cpu, employee_running ...): null while it
  // waits on nothing. What an employee began by itself may also wait for its share (own_share, own_storage), for room for an
  // answer to a person (own_last_room), for minutes of its day (own_minutes) or for its AI connection (connection_busy,
  // connection_limited); and where it could never leave that room, it is own_last_place, own_last_cpu or own_last_memory
  // (0.9.1, docs/0.9.1-architecture.md).
  waitingCode: string | null;
}

// A run (an attempt) of an assignment. `waiting_for_resources`: it could be admitted as configured, but CPU, memory,
// concurrency or scratch is not free now -- it is admitted automatically when it is. `unschedulable`: as configured it can
// never fit (above the account's budget, the usable capacity, a per-employee limit, or it needs storage enforcement this
// host cannot give) -- a person changes something (Needs me says what). Neither changes the assignment's state, which
// keeps its employee.
export const RUN_STATES = ["requested", "waiting_for_resources", "unschedulable", "starting", "running", "succeeded", "failed", "interrupted", "cancelled", "unknown"] as const;
export type RunState = (typeof RUN_STATES)[number];

export interface AssignmentView extends AssignmentSummary {
  parentId: string | null;
  unitKey: string | null;
  // What it was given to (an employee, a department through its manager, the CEO) and by which appointment.
  target: AssignmentTarget | null;
  // Who reviews its hand-ins: the owner (a mission's root) or its lead (a part: the lead's own review, never the owner's).
  reviewedBy: "owner" | "lead";
  leadName: string | null;
  // 0-9: its place in its employee's queue, and among everything that waits to run (what waited longer goes up by itself).
  priority: number;
  // How many plans it gave, and questions it asked (each bounded: WORKFORCE_LIMITS.replanLimit, questionLimit).
  planCount: number;
  questionCount: number;
  // `dependsOn`: the keys of the parts of the same plan this part waits for (a part of a team's plan; [] otherwise).
  brief: { goal: string; deliverables: Deliverable[]; acceptanceCriteria: string[]; dependsOn: string[] };
  handoffRevision: number;
  reworkCount: number;
  // Pinned when the employee claimed it: the profile revision, the department then (id and name), the execution asked.
  pinned: { profileRevision: number | null; departmentId: string | null; departmentName: string | null; execution: ExecutionProfile | null };
  lastRun: RunView | null;
  attempts: number;
  claimedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  // What the viewer may do now (the backend decides again when asked).
  actions: AssignmentAction[];
}

export const ASSIGNMENT_ACTIONS = ["accept", "request_revision", "cancel", "pause", "resume", "answer", "retry", "prioritize", "hand_over", "repin"] as const;
export type AssignmentAction = (typeof ASSIGNMENT_ACTIONS)[number];

export interface ArtifactSourceRef {
  artifactId: string;
  handoffId: string;
  assignmentId: string;
  unitKey: string | null;
  employeeName: string;
  revision: number;
  name: string;
}

export interface ArtifactView {
  id: string;
  name: string;
  kind: "deliverable" | "attachment";
  mediaType: string;
  size: number;
  sha256: string;
  // Direct child hand-in artifact this file was attached from by reference (null when created in this hand-in).
  attachedFrom?: ArtifactSourceRef | null;
  // Original creator artifact when traceable (follows attachedFrom across delegation levels, e.g. employee -> manager -> CEO).
  origin?: ArtifactSourceRef | null;
}

export const CLAIM_ORIGINS = ["pinned_source", "brief", "web", "external"] as const;
export type ClaimOrigin = (typeof CLAIM_ORIGINS)[number];

export interface HandoffClaim {
  text: string;
  // Passage labels the server verified against the pinned research sources the assignment was given; empty: not verified against a pinned source.
  sources: { label: string; sourceId: string; revisionId: string; locator: string; excerpt: string }[];
  // True ONLY when every cited pinned research source holds the quoted words (never true for brief context or web links).
  supported: boolean;
  // Server-classified verification basis separating pinned-source matches, mission brief context, web refs, and unverified external claims.
  basis?: ClaimOrigin;
  // Verbatim excerpt found in the mission brief when basis === "brief".
  briefExcerpt?: string | null;
  // Web URL cited by the claim (never counts as pinned source verification).
  web?: { url: string; readAt: string } | null;
  // (0.9.1) Of work an employee began by itself: where it says that is from, each by its name (verification.ts, shownOf).
  from?: string[];
}

export const HANDOFF_STATUSES = ["submitted", "revision_requested", "accepted", "superseded"] as const;
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

export interface HandoffView {
  id: string;
  assignmentId: string;
  revision: number;
  // SHA-256 over the manifest and every artifact's hash: what an acceptance names.
  digest: string;
  summary: string;
  status: HandoffStatus;
  artifacts: ArtifactView[];
  claims: HandoffClaim[];
  // Required deliverables the handoff does not carry.
  missing: string[];
  // (0.9.1) What its employee says of each acceptance criterion, and what it does not know: of work they began by themselves
  // whose results are checked (null: nobody asked).
  answers: HandoffAnswers | null;
  submittedAt: string;
  submittedBy: string;
  review: { by: string; at: string; note: string } | null;
}

export interface TimelineEntry {
  seq: number;
  at: string;
  type: string;
  actor: string;
  summary: string;
  assignmentId: string | null;
}

export interface BlockingOwnerAction {
  decisionId: string;
  kind: InboxKind;
  title: string;
  missionId: string;
  assignmentId: string | null;
  tab: "overview" | "handoffs";
}

// For a QUEUED mission, what holds its assignee's single execution slot now.
// When `accessible` is false, all identifying fields are null so restricted assignment details are never revealed.
export interface QueuedBehind {
  accessible: boolean;
  assignmentId: string | null;
  missionId: string | null;
  title: string | null;
  state: AssignmentState | null;
  waitingOn: string | null;
  ownerAction: BlockingOwnerAction | null;
}

// (0.8.2) Why a mission's root has not started though its employee holds it: the run it waits with, as admission left it
// -- `requested` (not considered yet), `waiting_for_resources` (its code and the reason in words: `reserved_for_reviews`
// when new work is held so that reviews of handed-in work start first) or `unschedulable` (it can never start as
// configured; Needs me says what would let it). Read from the run, never inferred.
export const ADMISSION_WAIT_STATES = ["requested", "waiting_for_resources", "unschedulable"] as const;
export type AdmissionWaitState = (typeof ADMISSION_WAIT_STATES)[number];

export interface MissionAdmission {
  runState: AdmissionWaitState;
  waitingCode: string | null;
  waitingReason: string | null;
  // Since when it waits (null: not said by the run).
  waitingSince: string | null;
}

export interface MissionSummary {
  id: string;
  title: string;
  goal: string;
  state: MissionState;
  // The root assignment: who holds the mission.
  assignment: AssignmentSummary;
  deadline: string | null;
  nextAction: string | null;
  // When the root assignment is QUEUED, describes the assignment currently holding the assignee's slot.
  queuedBehind?: QueuedBehind | null;
  // When the root's run waits to start (0.8.2): what admission said of it. Null or absent: no run of the root waits.
  admission?: MissionAdmission | null;
  scheduleId: string | null;
  createdAt: string;
  updatedAt: string;
}

// A QUESTION one assignment asked, and where it went (ADR 0061 §8): to its lead (a part's question), or to the person who
// gave the work (the root's, or one a lead escalated with why). Answered once; the asker resumes once.
export const CLARIFICATION_KINDS = ["information", "human_decision", "beyond_authority", "deadline", "unanswered"] as const;
export type ClarificationKind = (typeof CLARIFICATION_KINDS)[number];
export const CLARIFICATION_STATES = ["open", "answered", "withdrawn"] as const;
export type ClarificationState = (typeof CLARIFICATION_STATES)[number];

export interface ClarificationView {
  id: string;
  askerAssignmentId: string;
  askerName: string;
  question: string;
  // Who it waits for now: its lead (an assignment) or the owner.
  addressee: "lead" | "owner";
  addresseeAssignmentId: string | null;
  addresseeName: string | null;
  kind: ClarificationKind;
  state: ClarificationState;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  askedAt: string;
  // Every hop, oldest first: to whom, why, when.
  route: { addressee: "lead" | "owner"; addresseeName: string | null; why: string; at: string }[];
}

// Who holds the mission's next move now, and why (a lead reviewing, a part working, a person deciding).
export interface ResponsibleNow {
  assignmentId: string;
  employeeId: string | null;
  name: string;
  what: string;
  why: string;
}

export interface MissionDetail extends MissionSummary {
  createdBy: string;
  // Where it came from (0.8.2): a person, a schedule, the CEO conversation, ... and the template it was made from.
  origin: MissionOriginView;
  // Who it was given to (the root assignment's target).
  target: AssignmentTarget | null;
  responsibleNow: ResponsibleNow[];
  clarifications: ClarificationView[];
  dataShares: DataShareView[];
  acceptanceMode: AcceptanceMode;
  acceptanceCriteria: string[];
  deliverables: Deliverable[];
  workspaceId: string | null;
  sourceRevisionIds: string[];
  // The repositories it brings in (every attempt gets its employee's own managed copy of each, cloned into /work/repos).
  repositories: MissionRepositoryView[];
  // What it is confined to (null: it is not).
  confined: Confinement | null;
  planRevision: number;
  assignments: AssignmentView[];
  handoffs: HandoffView[];
  timeline: TimelineEntry[];
  deliveries: DeliveryView[];
  resourceVersion: number;
}

// ONE MISSION'S EXCHANGES, as one thread (GET /api/missions/:id/messages): who gave which work to whom, who asked and who
// answered, what was handed in (with its files) and how it was reviewed -- read from the records the mission already keeps,
// in the words they were written with, each sender and recipient named. Nothing in it is written anew or summarised.
export const MISSION_MESSAGE_KINDS = ["given", "asked", "answered", "moved", "handed_in", "accepted", "revision", "notice"] as const;
export type MissionMessageKind = (typeof MISSION_MESSAGE_KINDS)[number];

// Who sent or receives a message: the owner, an employee (with its department), or Orbit itself.
export interface MissionParty {
  kind: "owner" | "employee" | "orbit";
  name: string;
  employeeId: string | null;
  departmentName: string | null;
}

// A file a hand-in carried: served by GET /api/artifacts/:artifactId/content.
export interface MissionMessageAttachment {
  artifactId: string;
  name: string;
  mediaType: string;
  size: number;
}

export interface MissionMessage {
  // Stable across reads: the kind and the record it comes from.
  id: string;
  at: string;
  kind: MissionMessageKind;
  from: MissionParty;
  to: MissionParty | null;
  // The assignment it is about: the mission's root or one of its parts.
  assignmentId: string | null;
  subject: string;
  body: string;
  attachments: MissionMessageAttachment[];
}

export interface MissionMessages {
  missionId: string;
  // Oldest first.
  messages: MissionMessage[];
}

// One change of a mission's team room, as the room's history keeps it: which file, what it became (its hash and size; null
// when it was removed), and the attempt of which employee and assignment changed it.
export interface TeamRoomChange {
  path: string;
  sha256: string | null;
  size: number | null;
  employeeId: string | null;
  employeeName: string | null;
  assignmentId: string | null;
  at: string;
}

// WHAT A LEAD SHARED WITH A PART OF ITS TEAM, on purpose (ADR 0061 §9): a source revision it reads itself, or the accepted
// hand-in of a part the recipient waits for -- its summary, or in full -- and whether the share still holds. A part reads
// nothing else of its mission.
export interface DataShareView {
  id: string;
  kind: "source" | "handoff";
  // The source revision shared (a source share).
  sourceRevisionId: string | null;
  // The part whose hand-in is shared (a hand-in share), and how much of it.
  fromUnit: string | null;
  mode: "summary" | "full";
  recipientAssignmentId: string;
  recipientUnit: string;
  recipientName: string;
  leadAssignmentId: string;
  sharedBy: string;
  sharedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
}

export interface MissionList {
  missions: MissionSummary[];
  nextCursor: string | null;
  version: number;
  asOf: string;
}

// The commands on one assignment. Each carries `If-Match: "<assignment version>"`; a review names the handoff digest
// the person was looking at.
export interface RequestRevisionRequest {
  handoffDigest: string;
  criteria: string;
}

export interface AcceptRequest {
  handoffDigest: string;
  note?: string;
}

export interface ReasonRequest {
  reason?: string;
}

export interface AnswerRequest {
  answer: string;
}

export interface CommandResult {
  assignmentId: string;
  state: AssignmentState;
  version: number;
  resourceVersion: number;
  correlationId: string;
}

// ---- needs me (the inbox) ------------------------------------------------------------------------------------------

export const INBOX_KINDS = ["acceptance", "information", "external_action", "reconciliation", "delivery_channel", "unschedulable", "blocked", "report", "desk_publication", "record_publication"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

export const INBOX_KIND_TEXT: Record<InboxKind, string> = {
  acceptance: "Review a result",
  information: "Provide information",
  external_action: "Approve an outside action",
  reconciliation: "Settle an outcome",
  delivery_channel: "Set up delivery",
  unschedulable: "Work that can never start as configured",
  blocked: "Work that is blocked",
  report: "A report delivered to you",
  desk_publication: "Accepted work its desk could not take",
  record_publication: "An accepted record that could not be published",
};

export const INBOX_STATES = ["open", "resolved", "expired", "withdrawn"] as const;
export type InboxState = (typeof INBOX_STATES)[number];

export interface InboxItem {
  id: string;
  kind: InboxKind;
  state: InboxState;
  missionId: string;
  assignmentId: string | null;
  title: string;
  reason: string;
  // Who waits for the decision.
  waiting: string | null;
  deadline: string | null;
  // What the decision is pinned to: answering against anything else is refused.
  pin: { assignmentVersion: number | null; handoffDigest: string | null; deliveryId: string | null };
  createdAt: string;
  resolvedAt: string | null;
  resolution: string | null;
}

// `all` is every open DECISION (reviews, clarifications, other); `notices` are what was delivered to the owner to read
// (a report), acknowledged rather than decided, and never counted as a decision (0.8.2).
export const INBOX_CATEGORIES = ["all", "reviews", "clarifications", "other", "notices"] as const;
export type InboxCategory = (typeof INBOX_CATEGORIES)[number];

// The kinds that are notices: read and acknowledged, never decided.
export const NOTICE_KINDS: readonly InboxKind[] = ["report"];

export interface InboxCounts {
  // Open decisions: reviews + clarifications + other.
  total: number;
  reviews: number;
  clarifications: number;
  other: number;
  // Open notices, apart from the decisions (0.8.2).
  notices: number;
}

export interface Inbox {
  items: InboxItem[];
  open: number;
  // Separate counts of open Needs me items by category (reviews vs clarifications vs other blockers).
  counts?: InboxCounts;
  nextCursor: string | null;
  version: number;
  asOf: string;
}

// ---- schedules, occurrences, deliveries ------------------------------------------------------------------------------

export const SCHEDULE_KINDS = ["daily", "weekly", "monthly", "quarterly"] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

// What a schedule does about a period nobody ran: make the newest missed one, make each missed one (bounded), or skip
// and say so.
export const MISSED_POLICIES = ["catch_up_latest", "catch_up_each", "skip"] as const;
export type MissedPolicy = (typeof MISSED_POLICIES)[number];

export const DELIVERY_CHANNELS = ["inbox", "external"] as const;
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];

export interface ScheduleRule {
  kind: ScheduleKind;
  // An IANA time zone and a local time of day ("08:00"). A local time that does not exist (a DST gap) runs at the first
  // instant after it; one that happens twice runs at its first.
  timezone: string;
  localTime: string;
  // weekly: 1 (Monday) .. 7; monthly and quarterly: the day of the month (1 .. 28).
  dayOfWeek?: number;
  dayOfMonth?: number;
  // The data the work covers: the period that just ENDED (a quarterly report on the first day of a quarter is about the
  // quarter before), or the one that starts.
  period: "previous" | "current";
}

export interface ScheduleRecipient {
  // An email of an Orbit principal (delivered to their inbox) or an outside address (needs an external channel).
  address: string;
  channel: DeliveryChannel;
}

export interface CreateScheduleRequest {
  name: string;
  rule: ScheduleRule;
  employeeId: string;
  mission: { goal: string; deliverables: Deliverable[]; acceptanceCriteria: string[]; workspaceId?: string | null; sourceRevisionIds?: string[] };
  recipients: ScheduleRecipient[];
  missedPolicy?: MissedPolicy;
  catchUpLimit?: number;
}

export interface UpdateScheduleRequest {
  name?: string;
  rule?: ScheduleRule;
  employeeId?: string;
  recipients?: ScheduleRecipient[];
  missedPolicy?: MissedPolicy;
  catchUpLimit?: number;
  state?: "active" | "paused";
}

export interface ScheduleRun {
  // The instant it is due (UTC), the same moment in the schedule's own zone, and the period it reports on.
  dueAt: string;
  local: string;
  periodKey: string;
  periodStart: string;
  periodEnd: string;
}

export interface ScheduleView {
  id: string;
  name: string;
  rule: ScheduleRule;
  employeeId: string;
  employeeName: string;
  recipients: ScheduleRecipient[];
  missedPolicy: MissedPolicy;
  catchUpLimit: number;
  state: "active" | "paused";
  revision: number;
  version: number;
  next: ScheduleRun[];
  lastOccurrence: OccurrenceView | null;
  // A schedule whose run failed is set aside, saying why, and tried again later (0.8.2): how many runs in a row failed,
  // the last error, and when it is tried again. Every other schedule runs meanwhile.
  failures: number;
  lastError: string | null;
  retryAt: string | null;
}

export const OCCURRENCE_STATES = ["created", "skipped"] as const;

export interface OccurrenceView {
  id: string;
  scheduleId: string;
  periodKey: string;
  dueAt: string;
  scheduleRevision: number;
  state: (typeof OCCURRENCE_STATES)[number];
  missionId: string | null;
  // Where the work stands, and where its report is.
  assignmentState: AssignmentState | null;
  delivery: DeliveryState | "none";
  createdAt: string;
}

// A delivery's states and its view: delivery.ts. Acceptance and delivery are two states: a report is `SENT` only with the
// receiver's receipt.

// A person's word about a delivery (delivery.ts says which states each may be said of): it reached the receiver some
// other way, it is to go again, or nothing more is done for it. Its reason is recorded.
export const DELIVERY_OUTCOMES = ["delivered", "resend", "cancel"] as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

export interface ResolveDeliveryRequest {
  outcome: DeliveryOutcome;
  reason: string;
}

// ---- mission origins and templates (0.8.2) ---------------------------------------------------------------------------

// WHERE A MISSION CAME FROM: a person (the owner, in their browser), a schedule's occurrence, the owner's CEO conversation,
// an external system's request through the Enterprise API, an automation's trigger rule, a business objective, a
// responsibility of the employee who does it, or the result of such work that a colleague checks (0.9.1). A mission made before
// 0.8.2 reads as a schedule's when a schedule made it, else as a person's.
export const MISSION_ORIGIN_KINDS = ["person", "schedule", "ceo_chat", "enterprise", "trigger", "objective", "responsibility", "check"] as const;
export type MissionOriginKind = (typeof MISSION_ORIGIN_KINDS)[number];

export interface MissionOriginView {
  kind: MissionOriginKind;
  // The record that made it: its schedule, its CEO conversation, the intake request, the trigger rule, the objective, the
  // responsibility, the mission whose result it checks (null: a person's).
  ref: string | null;
  // The reference the external system gave it -- unique for its origin -- (null: none was given).
  externalRef: string | null;
  // The template it was made from, at the revision pinned when it was made (null: none).
  template: { id: string; revision: number } | null;
  // How many automated steps led to it (0: none).
  causalDepth: number;
}

// A MISSION TEMPLATE (Automation › Templates): what a mission made from it is -- its title, goal, deliverables, acceptance
// criteria, target, priority and deadline, in the owner's own words -- and the INPUT it takes, held to a restricted schema.
// An input is DATA: kept beside the mission and given to its attempts as /input/request.json, never written into its
// title, goal or brief. Every change is a new revision that never changes; a mission pins the revision it was made from.
// A template's missions are always accepted by the owner.
export const TEMPLATE_LIMITS = {
  nameLength: 80,
  fields: 30,
  descriptionLength: 500,
  stringLength: 10_000,
  enumValues: 100,
  enumLength: 200,
  // An input, as JSON.
  inputBytes: 32_768,
  // A whole document, as JSON: what each part allows adds up to more than a template keeps.
  documentBytes: 65_536,
  deadlineHours: 8_760,
  // The destinations its missions' results go to (Automation › Destinations).
  destinations: 10,
} as const;

export const TEMPLATE_FIELD_TYPES = ["string", "number", "integer", "boolean"] as const;
export type TemplateFieldType = (typeof TEMPLATE_FIELD_TYPES)[number];

// One field of a template's input: a subset of JSON Schema's keywords -- no pattern, format, reference or nesting.
export interface TemplateInputField {
  type: TemplateFieldType;
  description?: string;
  // A string's.
  minLength?: number;
  maxLength?: number;
  enum?: string[];
  // A number's or an integer's.
  minimum?: number;
  maximum?: number;
}

// The input a template takes: a JSON Schema (2020-12) object of named scalar fields, closed to any other.
export interface TemplateInputSchema {
  type: "object";
  properties: Record<string, TemplateInputField>;
  required: string[];
  additionalProperties: false;
}

export type TemplateInput = Record<string, string | number | boolean>;

export interface MissionTemplateDocument {
  title: string;
  goal: string;
  target: MissionTarget;
  deliverables: Deliverable[];
  acceptanceCriteria: string[];
  priority: number;
  // A mission made from it is due this many hours after it is made (null: no deadline).
  deadlineHours: number | null;
  // The research sources its missions are given: a workspace and revisions of its sources (none: null and []).
  workspaceId: string | null;
  sourceRevisionIds: string[];
  inputSchema: TemplateInputSchema;
  // Where a result the owner accepted is delivered (0.8.2): destinations of the account, each once, none retired (none:
  // it is delivered nowhere but the mission).
  destinationIds: string[];
}

export const MISSION_TEMPLATE_STATES = ["active", "retired"] as const;
export type MissionTemplateState = (typeof MISSION_TEMPLATE_STATES)[number];

export interface MissionTemplateView {
  id: string;
  name: string;
  state: MissionTemplateState;
  // Its current revision, and that revision's document and digest (what a mission and an approval pin).
  revision: number;
  document: MissionTemplateDocument;
  digest: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface MissionTemplateRevisionView {
  revision: number;
  document: MissionTemplateDocument;
  digest: string;
  createdBy: string;
  createdAt: string;
}

export interface CreateMissionTemplateRequest {
  name: string;
  document: MissionTemplateDocument;
}

// PATCH /api/automation/templates/:id (If-Match): a new name, a new revision, retired or active again.
export interface UpdateMissionTemplateRequest {
  name?: string;
  document?: MissionTemplateDocument;
  state?: MissionTemplateState;
}

// ---- the office's notification on the app stream -------------------------------------------------------------------

// `automation` (0.8.2): mission templates, and what automation keeps beside them. `enterprise` (0.8.2): the service
// accounts of the Enterprise API, their keys, and the requests external systems made. `email` (0.8.2): the account's
// mailbox connections. `intelligence` (0.8.2): an employee's kept notes. `objectives` (0.8.2): company objectives, key
// results, evaluations and work proposals. `today` (0.9.0): what a person has to do -- its connections and sources, what
// was read of them, their plan, briefings and reminders.
export const OFFICE_AREAS = ["roster", "missions", "inbox", "schedules", "connections", "automation", "enterprise", "email", "teams", "intelligence", "objectives", "records", "today", "autonomy"] as const;
export type OfficeArea = (typeof OFFICE_AREAS)[number];

// An invalidation, never content: the page reads what it may read again. `version` is the account's office version
// after the change.
export interface OfficeChangedData {
  areas: OfficeArea[];
  missionId: string | null;
  version: number;
}

// ---- integration events (the durable catalog) ------------------------------------------------------------------------

// Every durable event of the workforce contexts, with the schema version its payload is validated against when it is
// written AND when it is read. Adding one is a row here and its producer.
export const INTEGRATION_EVENTS = {
  OfficeSetUp: 1,
  DepartmentCreated: 1,
  DepartmentChanged: 1,
  DepartmentArchived: 1,
  EmployeeHired: 1,
  EmployeeProfileRevised: 1,
  EmployeeEmploymentChanged: 1,
  EmployeeDepartmentChanged: 1,
  EmployeeActivated: 1,
  MissionCreated: 1,
  MissionPlanRevised: 1,
  // A manager gave parts of its assignment to its team, and woke to review what they handed in.
  AssignmentDelegated: 1,
  AssignmentReviewing: 1,
  AssignmentQueued: 1,
  AssignmentClaimed: 1,
  RunRequested: 1,
  RunStarted: 1,
  RunFinished: 1,
  StaleResultRejected: 1,
  HandoffSubmitted: 1,
  RevisionRequested: 1,
  AssignmentAccepted: 1,
  AssignmentBlocked: 1,
  AssignmentPaused: 1,
  AssignmentResumed: 1,
  AssignmentCancelling: 1,
  AssignmentCancelled: 1,
  AssignmentFailed: 1,
  InformationProvided: 1,
  ReservationReleased: 1,
  DecisionRequested: 1,
  DecisionResolved: 1,
  OccurrenceCreated: 1,
  ExecutiveMissionLinked: 1,
  DeliveryRequested: 1,
  DeliveryReconciled: 1,
  PluginGrantChanged: 1,
  SandboxProvisionRequested: 1,
  SandboxReady: 1,
  SandboxFailed: 1,
  // An archived employee's desk, deleted by its owner, read back gone (ADR 0061).
  SandboxDeleted: 1,
  // An accepted assignment's workspace was published to its employee's desk (and its toolbox), or could not be: kept
  // for the owner (the desk could not take it), or not published (nothing was left to publish).
  DeskPublished: 1,
  // The owner let a kept work tree go: it never reaches the desk, and its workspace goes (0.8.2).
  DeskTreeLetGo: 1,
  EmployeeResourcesRevised: 1,
  ResourcesReserved: 1,
  RunWaitingForResources: 1,
  RunUnschedulable: 1,
  ResourcesReleased: 1,
  BudgetChanged: 1,
  CapacityChanged: 1,
  ConnectionChanged: 1,
  // The company's authority: an appointment made, replaced, suspended, reinstated or revoked; a delegation granted or
  // revoked; open work handed from one employee to another.
  AppointmentChanged: 1,
  DelegationGrantChanged: 1,
  AssignmentHandedOver: 1,
  // A question one assignment asked (to its lead, or to the owner), answered once, moved one level up, or withdrawn; a
  // lead woken to answer its team.
  ClarificationRequested: 1,
  ClarificationAnswered: 1,
  ClarificationEscalated: 1,
  ClarificationWithdrawn: 1,
  AssignmentAnswering: 1,
  // (0.8.2) An approval was settled without its action running: rejected by the owner, or expired. What waits on it (an
  // intake request, a delivery, a mail to send) ends -- its aggregate is the approval.
  ApprovalSettled: 1,
  // (0.9.1) The owner granted an approval: what was asked for may be done now. (Whether it was is what its action says.)
  ApprovalGranted: 1,
  // (0.9.1) An objective is not what it was: how it stands changed, its state did, or a person changed what it aims at. (A
  // measurement that changes neither is none.)
  ObjectiveChanged: 1,
  // (0.8.2) The owner accepted a mission's result (its root assignment's hand-in, by id, revision and digest): the one
  // fact whatever acts on an accepted outcome reads, with the mission's origin and template.
  MissionCompleted: 1,
  // (0.8.2) A person's review lifted the last security incident that held an employee from automated work: its queue
  // moves (its aggregate is the employee).
  SecurityHoldLifted: 1,
  // (0.8.2, ADR 0065) Governed Autonomous Software Factory lifecycle events.
  FactoryRequirementAccepted: 1,
  FactoryOrderAuthorized: 1,
  FactoryCheckpointRecorded: 1,
  FactoryVerificationSettled: 1,
  FactoryCapabilityActivated: 1,
  FactoryExternalEffectSettled: 1,
} as const;

export type IntegrationEventType = keyof typeof INTEGRATION_EVENTS;

export const isIntegrationEventType = (v: unknown): v is IntegrationEventType => typeof v === "string" && Object.hasOwn(INTEGRATION_EVENTS, v);

export interface IntegrationEvent {
  id: string;
  type: IntegrationEventType;
  schemaVersion: number;
  accountId: string;
  aggregateType: "office" | "department" | "employee" | "sandbox" | "mission" | "assignment" | "run" | "schedule" | "delivery" | "connection" | "budget" | "appointment" | "delegation" | "clarification" | "conversation" | "approval" | "objective" | "factory_requirement" | "factory_order" | "factory_capability" | "factory_effect";
  aggregateId: string;
  aggregateVersion: number;
  // The order of events one save produced.
  ordinal: number;
  actor: string;
  occurredAt: string;
  correlationId: string;
  causationId: string | null;
  payload: Record<string, string | number | boolean | null>;
}

// ---- validators -------------------------------------------------------------------------------------------------------

const MODEL_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,79}$/;
const EFFORT_SHAPE = /^[a-z][a-z0-9-]{0,23}$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._ ()-]{0,119}$/;

export const isDeliverableName = (v: unknown): v is string => typeof v === "string" && FILE_NAME.test(v) && !v.includes("..");

export function checkExecutionProfile(v: unknown): Checked<ExecutionProfile> {
  if (!isRecord(v)) return { ok: false, errors: ["execution must be an object"] };
  const errors = unknownFields(v, ["runtime", "connectionId", "model", "effort", "webSearch", "orbitPlugin", "inherit"]);
  const inherit = v.inherit === undefined ? [] : Array.isArray(v.inherit) && v.inherit.every((f) => (INHERITABLE_FIELDS as readonly unknown[]).includes(f)) ? [...new Set(v.inherit as InheritableField[])] : null;
  if (inherit === null) errors.push(`execution.inherit must list fields of ${INHERITABLE_FIELDS.join(", ")}`);
  const inheritsModel = inherit?.includes("model") === true;
  if (!isRuntimeKind(v.runtime)) errors.push(`execution.runtime must be one of ${RUNTIME_KINDS.join(", ")}`);
  if (v.connectionId !== undefined && v.connectionId !== null && !isWorkforceId(v.connectionId)) errors.push("execution.connectionId must be an id");
  if (!(inheritsModel && (v.model === undefined || v.model === "")) && (typeof v.model !== "string" || !MODEL_SHAPE.test(v.model))) errors.push("execution.model must be a model the runtime names");
  if (v.effort !== undefined && v.effort !== null && (typeof v.effort !== "string" || !EFFORT_SHAPE.test(v.effort))) errors.push("execution.effort must be an effort level the runtime names, or null");
  if (v.webSearch !== undefined && typeof v.webSearch !== "boolean") errors.push("execution.webSearch must be true or false");
  if (v.orbitPlugin !== undefined && typeof v.orbitPlugin !== "boolean") errors.push("execution.orbitPlugin must be true or false");
  return checked(errors, () => ({
    runtime: v.runtime as RuntimeKind,
    connectionId: (v.connectionId as string | null | undefined) ?? null,
    model: typeof v.model === "string" ? v.model : "",
    effort: (v.effort as string | null | undefined) ?? null,
    webSearch: v.webSearch === true,
    orbitPlugin: v.orbitPlugin === true,
    ...(inherit !== null && inherit.length > 0 ? { inherit } : {}),
  }));
}

const PROFILE_FIELDS = ["title", "duties", "instructions", "skills", "languages", "knowledge", "execution", "handoffStandard", "reportingRule", "canDelegate", "maxAssistants", "canHirePermanent"];

export function checkEmployeeProfile(v: unknown): Checked<EmployeeProfile> {
  if (!isRecord(v)) return { ok: false, errors: ["profile must be an object"] };
  const errors = unknownFields(v, PROFILE_FIELDS).map((e) => `profile.${e}`);
  const title = line(v.title, WORKFORCE_LIMITS.titleLength);
  const duties = text(v.duties ?? "", WORKFORCE_LIMITS.textLength, true);
  const instructions = text(v.instructions ?? "", WORKFORCE_LIMITS.textLength, true);
  const skills = lines(v.skills ?? [], WORKFORCE_LIMITS.listItems, WORKFORCE_LIMITS.itemLength);
  const languages = lines(v.languages ?? [], WORKFORCE_LIMITS.listItems, 40);
  const knowledge = Array.isArray(v.knowledge ?? []) && (v.knowledge as unknown[] | undefined ?? []).every(isWorkforceId) ? [...new Set((v.knowledge as string[] | undefined) ?? [])] : null;
  const execution = checkExecutionProfile(v.execution);
  const handoffStandard = text(v.handoffStandard ?? "", WORKFORCE_LIMITS.noteLength, true);
  const reportingRule = text(v.reportingRule ?? "", WORKFORCE_LIMITS.noteLength, true);
  const maxAssistants = v.maxAssistants ?? 0;
  if (title === null) errors.push(`profile.title must be 1-${WORKFORCE_LIMITS.titleLength} printable characters`);
  if (duties === null) errors.push("profile.duties is too long");
  if (instructions === null) errors.push("profile.instructions is too long");
  if (skills === null) errors.push("profile.skills must be a short list of short lines");
  if (languages === null) errors.push("profile.languages must be a short list of short lines");
  if (knowledge === null || knowledge.length > WORKFORCE_LIMITS.listItems) errors.push("profile.knowledge must be a short list of research workspace ids");
  if (!execution.ok) errors.push(...execution.errors.map((e) => `profile.${e}`));
  if (handoffStandard === null) errors.push("profile.handoffStandard is too long");
  if (reportingRule === null) errors.push("profile.reportingRule is too long");
  if (v.canDelegate !== undefined && typeof v.canDelegate !== "boolean") errors.push("profile.canDelegate must be true or false");
  if (v.canHirePermanent !== undefined && typeof v.canHirePermanent !== "boolean") errors.push("profile.canHirePermanent must be true or false");
  if (!Number.isInteger(maxAssistants) || (maxAssistants as number) < 0 || (maxAssistants as number) > WORKFORCE_LIMITS.maxAssistants) errors.push(`profile.maxAssistants must be 0-${WORKFORCE_LIMITS.maxAssistants}`);
  return checked(errors, () => ({
    title: title as string,
    duties: duties as string,
    instructions: instructions as string,
    skills: skills as string[],
    languages: languages as string[],
    knowledge: knowledge as string[],
    execution: (execution as { ok: true; value: ExecutionProfile }).value,
    handoffStandard: handoffStandard as string,
    reportingRule: reportingRule as string,
    canDelegate: v.canDelegate === true,
    maxAssistants: maxAssistants as number,
    canHirePermanent: v.canHirePermanent === true,
  }));
}

// `name: null` -- none typed: the account's company name is the company's. `departments` is what the request named (the
// service refuses any), kept so the refusal can say what it was.
export function checkSetUpOffice(body: unknown): Checked<{ name: string | null; departments: string[] }> {
  if (body === undefined || body === null) return { ok: true, value: { name: null, departments: [] } };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "departments"]);
  const name = body.name === undefined ? undefined : line(body.name, WORKFORCE_LIMITS.nameLength);
  const departments = body.departments === undefined ? [] : lines(body.departments, 12, WORKFORCE_LIMITS.nameLength);
  if (name === null) errors.push(`name must be 1-${WORKFORCE_LIMITS.nameLength} printable characters`);
  if (departments === null) errors.push("departments must be a list of names");
  return checked(errors, () => ({ name: name ?? null, departments: [...new Set(departments as string[])] }));
}

export function checkCreateDepartment(body: unknown): Checked<CreateDepartmentRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name"]);
  const name = line(body.name, WORKFORCE_LIMITS.nameLength);
  if (name === null) errors.push(`name must be 1-${WORKFORCE_LIMITS.nameLength} printable characters`);
  return checked(errors, () => ({ name: name as string }));
}

export function checkUpdateDepartment(body: unknown): Checked<UpdateDepartmentRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "position", "defaults", "responsibilities"]);
  const name = body.name === undefined ? undefined : line(body.name, WORKFORCE_LIMITS.nameLength);
  if (name === null) errors.push(`name must be 1-${WORKFORCE_LIMITS.nameLength} printable characters`);
  if (body.position !== undefined && (!Number.isInteger(body.position) || (body.position as number) < 0 || (body.position as number) > 999)) errors.push("position must be 0-999");
  const defaults = body.defaults === undefined ? undefined : checkExecutionDefaults(body.defaults);
  if (defaults !== undefined && !defaults.ok) errors.push(...defaults.errors);
  const responsibilities = body.responsibilities === undefined ? undefined : typeof body.responsibilities === "string" && body.responsibilities.length <= WORKFORCE_LIMITS.responsibilitiesLength && !CONTROL.test(body.responsibilities) ? body.responsibilities.trim() : null;
  if (responsibilities === null) errors.push(`responsibilities must be text of at most ${WORKFORCE_LIMITS.responsibilitiesLength} characters`);
  if (body.name === undefined && body.position === undefined && body.defaults === undefined && body.responsibilities === undefined) errors.push("nothing to change: send name, position, defaults or responsibilities");
  return checked(errors, () => ({
    ...(name !== undefined ? { name: name as string } : {}),
    ...(body.position !== undefined ? { position: body.position as number } : {}),
    ...(defaults !== undefined && defaults.ok ? { defaults: defaults.value } : {}),
    ...(typeof responsibilities === "string" ? { responsibilities } : {}),
  }));
}

export function checkArchiveDepartment(body: unknown): Checked<ArchiveDepartmentRequest> {
  if (body === undefined || body === null) return { ok: true, value: {} };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["moveTo"]);
  if (body.moveTo !== undefined && body.moveTo !== null && !isWorkforceId(body.moveTo)) errors.push("moveTo must be a department id, or null for Unassigned");
  return checked(errors, () => (body.moveTo !== undefined ? { moveTo: body.moveTo as string | null } : {}));
}

const optionalId = (v: unknown): boolean => v === undefined || v === null || isWorkforceId(v);

export function checkHireEmployee(body: unknown): Checked<HireEmployeeRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "departmentId", "managerId", "templateId", "profile", "resources", "skipProbation", "skipReason", "appointRole", "appointReason"]);
  const resources = checkResourceProfile(body.resources);
  if (!resources.ok) errors.push(...resources.errors);
  const name = line(body.name, WORKFORCE_LIMITS.nameLength);
  const profile = checkEmployeeProfile(body.profile);
  const skipReason = body.skipReason === undefined ? "" : text(body.skipReason, WORKFORCE_LIMITS.noteLength, true);
  const appointReason = body.appointReason === undefined ? "" : text(body.appointReason, WORKFORCE_LIMITS.noteLength, true);
  if (name === null) errors.push(`name must be 1-${WORKFORCE_LIMITS.nameLength} printable characters`);
  if (!optionalId(body.departmentId)) errors.push("departmentId must be an id or null");
  if (!optionalId(body.managerId)) errors.push("managerId must be an id or null");
  if (body.templateId !== undefined && body.templateId !== null && line(body.templateId, 80) === null) errors.push("templateId must be a template's id");
  if (!profile.ok) errors.push(...profile.errors);
  if (body.skipProbation !== undefined && typeof body.skipProbation !== "boolean") errors.push("skipProbation must be true or false");
  if (skipReason === null) errors.push("skipReason is too long");
  if (body.skipProbation === true && (skipReason ?? "").length === 0) errors.push("skipReason says why the trial is skipped: it is recorded with the decision");
  if (body.appointRole !== undefined && body.appointRole !== null && body.appointRole !== "ceo") errors.push("appointRole must be ceo or null");
  if (appointReason === null) errors.push("appointReason is too long");
  if (body.appointRole === "ceo" && body.departmentId !== undefined && body.departmentId !== null) errors.push("the CEO belongs to no department: departmentId must be null when appointRole is ceo");
  if (body.appointRole !== "ceo" && (appointReason ?? "").length > 0) errors.push("appointReason applies only when appointRole is ceo");
  return checked(errors, () => ({
    name: name as string,
    departmentId: (body.departmentId as string | null | undefined) ?? null,
    managerId: (body.managerId as string | null | undefined) ?? null,
    templateId: (body.templateId as string | null | undefined) ?? null,
    profile: (profile as { ok: true; value: EmployeeProfile }).value,
    resources: (resources as { ok: true; value: ResourceProfile }).value,
    skipProbation: body.skipProbation === true,
    skipReason: skipReason as string,
    ...(body.appointRole === "ceo" ? { appointRole: "ceo" as const, ...(appointReason ? { appointReason } : {}) } : {}),
  }));
}

export function checkUpdateEmployee(body: unknown): Checked<UpdateEmployeeRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "managerId", "profile", "note", "basedOn"]);
  const name = body.name === undefined ? undefined : line(body.name, WORKFORCE_LIMITS.nameLength);
  const profile = body.profile === undefined ? undefined : checkEmployeeProfile(body.profile);
  const note = body.note === undefined ? "" : text(body.note, WORKFORCE_LIMITS.noteLength, true);
  if (name === null) errors.push(`name must be 1-${WORKFORCE_LIMITS.nameLength} printable characters`);
  if (body.managerId !== undefined && !optionalId(body.managerId)) errors.push("managerId must be an id or null");
  if (profile !== undefined && !profile.ok) errors.push(...profile.errors);
  if (note === null) errors.push("note is too long");
  if (body.basedOn !== undefined && (!Number.isInteger(body.basedOn) || (body.basedOn as number) < 1)) errors.push("basedOn must be a profile revision");
  if (body.name === undefined && body.managerId === undefined && body.profile === undefined) errors.push("nothing to change: send name, managerId or profile");
  return checked(errors, () => ({
    ...(name !== undefined ? { name: name as string } : {}),
    ...(body.managerId !== undefined ? { managerId: body.managerId as string | null } : {}),
    ...(profile !== undefined ? { profile: (profile as { ok: true; value: EmployeeProfile }).value } : {}),
    note: note as string,
    ...(body.basedOn !== undefined ? { basedOn: body.basedOn as number } : {}),
  }));
}

export function checkMoveEmployee(body: unknown): Checked<MoveEmployeeRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["departmentId"]);
  if (body.departmentId !== null && !isWorkforceId(body.departmentId)) errors.push("departmentId must be a department id, or null for Unassigned");
  return checked(errors, () => ({ departmentId: body.departmentId as string | null }));
}

export function checkUpdateResources(body: unknown): Checked<Required<UpdateResourcesRequest>> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["resources", "note"]);
  const resources = checkResourceProfile(body.resources);
  const note = body.note === undefined ? "" : text(body.note, WORKFORCE_LIMITS.noteLength, true);
  if (!resources.ok) errors.push(...resources.errors);
  if (note === null) errors.push("note is too long");
  return checked(errors, () => ({ resources: (resources as { ok: true; value: ResourceProfile }).value, note: note as string }));
}

export function checkEmployment(body: unknown): Checked<EmploymentRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["command", "reason", "held"]);
  const reason = body.reason === undefined ? "" : text(body.reason, WORKFORCE_LIMITS.noteLength, true);
  if (!(EMPLOYMENT_COMMANDS as readonly unknown[]).includes(body.command)) errors.push(`command must be one of ${EMPLOYMENT_COMMANDS.join(", ")}`);
  if (reason === null) errors.push("reason is too long");
  if (body.held !== undefined && body.held !== "keep_paused" && body.held !== "cancel") errors.push("held must be keep_paused or cancel");
  return checked(errors, () => ({ command: body.command as EmploymentCommand, reason: reason as string, ...(body.held !== undefined ? { held: body.held as "keep_paused" | "cancel" } : {}) }));
}

export function checkHireAssistant(body: unknown): Checked<HireAssistantRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "title", "duties", "skills", "languages"]);
  const name = line(body.name, WORKFORCE_LIMITS.nameLength);
  const title = line(body.title, WORKFORCE_LIMITS.titleLength);
  const duties = text(body.duties ?? "", WORKFORCE_LIMITS.textLength, true);
  const skills = lines(body.skills ?? [], WORKFORCE_LIMITS.listItems, WORKFORCE_LIMITS.itemLength);
  const languages = lines(body.languages ?? [], WORKFORCE_LIMITS.listItems, 40);
  if (name === null) errors.push(`name must be 1-${WORKFORCE_LIMITS.nameLength} printable characters`);
  if (title === null) errors.push(`title must be 1-${WORKFORCE_LIMITS.titleLength} printable characters`);
  if (duties === null) errors.push("duties is too long");
  if (skills === null) errors.push("skills must be a short list of short lines");
  if (languages === null) errors.push("languages must be a short list of short lines");
  return checked(errors, () => ({ name: name as string, title: title as string, duties: duties as string, skills: skills as string[], languages: languages as string[] }));
}

function deliverablesOf(v: unknown, errors: string[]): Deliverable[] {
  if (!Array.isArray(v) || v.length > WORKFORCE_LIMITS.deliverables) {
    errors.push(`deliverables must be a list of at most ${WORKFORCE_LIMITS.deliverables} { name, required }`);
    return [];
  }
  const out: Deliverable[] = [];
  for (const d of v) {
    if (!isRecord(d) || !isDeliverableName(d.name) || (d.required !== undefined && typeof d.required !== "boolean")) errors.push("each deliverable is { name: a plain file name, required: true or false }");
    else out.push({ name: d.name, required: d.required !== false });
  }
  if (new Set(out.map((d) => d.name.toLowerCase())).size !== out.length) errors.push("two deliverables share a name");
  return out;
}

const isInstant = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));

// A branch's name as git takes it: no leading dash, no "..", nothing a ref may not hold.
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*[\u0000-\u0020~^:?*[\\\u007f])(?!.*\/\/)(?!.*\.lock$)[^/][\s\S]{0,199}$/;
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const REPO_ID = /^[^\u0000-\u001f\u007f]{1,300}$/;

function repositoriesOf(v: unknown): MissionRepositoryRequest[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_MISSION_REPOSITORIES) return null;
  const out: MissionRepositoryRequest[] = [];
  for (const r of v) {
    if (!isRecord(r) || Object.keys(r).some((k) => !["source", "id", "branch"].includes(k))) return null;
    if ((r.source !== "github" && r.source !== "azure") || typeof r.id !== "string" || !REPO_ID.test(r.id)) return null;
    const branch = r.branch === undefined || r.branch === null ? null : typeof r.branch === "string" && BRANCH.test(r.branch) && !r.branch.endsWith("/") ? r.branch : undefined;
    if (branch === undefined || out.some((o) => o.source === r.source && o.id === r.id)) return null;
    out.push({ source: r.source, id: r.id, branch });
  }
  return out;
}

// The target a mission names: `target`, or the legacy `targetEmployeeId` (both: they must agree -- target_conflict).
function targetOf(t: unknown, legacy: unknown, errors: string[]): MissionTarget | null {
  if (t === undefined) {
    if (legacy === undefined) errors.push("target must name who the mission is given to: an employee, a department or the CEO");
    else if (!isWorkforceId(legacy)) errors.push("targetEmployeeId must be an employee's id");
    return isWorkforceId(legacy) ? { kind: "employee", employeeId: legacy } : null;
  }
  if (!isRecord(t) || !(MISSION_TARGET_KINDS as readonly unknown[]).includes(t.kind)) {
    errors.push(`target.kind must be one of ${MISSION_TARGET_KINDS.join(", ")}`);
    return null;
  }
  const keys = t.kind === "employee" ? ["kind", "employeeId"] : t.kind === "department" ? ["kind", "departmentId"] : ["kind"];
  if (Object.keys(t).some((k) => !keys.includes(k))) errors.push(`target of kind ${String(t.kind)} names only ${keys.join(", ")}`);
  if (t.kind === "employee" && !isWorkforceId(t.employeeId)) errors.push("target.employeeId must be an employee's id");
  if (t.kind === "department" && !isWorkforceId(t.departmentId)) errors.push("target.departmentId must be a department's id");
  const target: MissionTarget = t.kind === "employee" ? { kind: "employee", employeeId: t.employeeId as string } : t.kind === "department" ? { kind: "department", departmentId: t.departmentId as string } : { kind: "ceo" };
  if (legacy !== undefined && (target.kind !== "employee" || legacy !== target.employeeId)) errors.push("target_conflict: targetEmployeeId and target name different employees");
  return target;
}

function expectedOf(v: unknown, errors: string[]): ExpectedAssignee | null {
  if (!isRecord(v) || !isWorkforceId(v.employeeId) || !(v.appointmentId === null || isWorkforceId(v.appointmentId)) || !(v.appointmentRevision === null || (Number.isInteger(v.appointmentRevision) && (v.appointmentRevision as number) >= 1))) {
    errors.push("expectedAssignee must be { employeeId, appointmentId (or null), appointmentRevision (or null) }");
    return null;
  }
  return { employeeId: v.employeeId, appointmentId: v.appointmentId as string | null, appointmentRevision: v.appointmentRevision as number | null };
}

export function checkCreateMission(body: unknown): Checked<Required<Omit<CreateMissionRequest, "title" | "execution" | "expectedAssignee">> & Pick<CreateMissionRequest, "execution" | "expectedAssignee"> & { title: string }> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["goal", "title", "target", "expectedAssignee", "targetEmployeeId", "whenBusy", "workspaceId", "sourceRevisionIds", "repositories", "deliverables", "acceptanceCriteria", "acceptanceMode", "deadline", "priority", "execution"]);
  const target = targetOf(body.target, body.targetEmployeeId, errors);
  const expected = body.expectedAssignee === undefined ? undefined : expectedOf(body.expectedAssignee, errors);
  const goal = text(body.goal, WORKFORCE_LIMITS.goalLength);
  const title = body.title === undefined ? null : line(body.title, WORKFORCE_LIMITS.titleLength);
  const criteria = lines(body.acceptanceCriteria ?? [], WORKFORCE_LIMITS.listItems, WORKFORCE_LIMITS.itemLength);
  const deliverables = deliverablesOf(body.deliverables ?? [], errors);
  const sources = body.sourceRevisionIds ?? [];
  const repositories = repositoriesOf(body.repositories);
  if (repositories === null) errors.push(`repositories must be at most ${MAX_MISSION_REPOSITORIES} repositories, each named once: { source: github or azure, id, branch? }`);
  const execution = body.execution;
  if (goal === null) errors.push(`goal must be 1-${WORKFORCE_LIMITS.goalLength} characters`);
  if (body.title !== undefined && title === null) errors.push(`title must be 1-${WORKFORCE_LIMITS.titleLength} printable characters`);

  if (body.whenBusy !== undefined && !(WHEN_BUSY as readonly unknown[]).includes(body.whenBusy)) errors.push(`whenBusy must be one of ${WHEN_BUSY.join(", ")}`);
  if (!optionalId(body.workspaceId)) errors.push("workspaceId must be a research workspace id or null");
  if (!Array.isArray(sources) || sources.length > WORKFORCE_LIMITS.sources || !sources.every(isWorkforceId)) errors.push(`sourceRevisionIds must be at most ${WORKFORCE_LIMITS.sources} revision ids`);
  else if (sources.length > 0 && (body.workspaceId === undefined || body.workspaceId === null)) errors.push("sourceRevisionIds needs the workspaceId they belong to");
  if (criteria === null) errors.push("acceptanceCriteria must be a short list of short lines");
  if (body.acceptanceMode !== undefined && !(ACCEPTANCE_MODES as readonly unknown[]).includes(body.acceptanceMode)) errors.push(`acceptanceMode must be one of ${ACCEPTANCE_MODES.join(", ")}`);
  if (body.deadline !== undefined && body.deadline !== null && !isInstant(body.deadline)) errors.push("deadline must be an ISO time or null");
  if (body.priority !== undefined && (!Number.isInteger(body.priority) || (body.priority as number) < 0 || (body.priority as number) > 9)) errors.push("priority must be 0-9");
  if (execution !== undefined) {
    if (!isRecord(execution) || Object.keys(execution).some((k) => k !== "model" && k !== "effort")) errors.push("execution may override model and effort only");
    else {
      if (execution.model !== undefined && (typeof execution.model !== "string" || !MODEL_SHAPE.test(execution.model))) errors.push("execution.model must be a model the runtime names");
      if (execution.effort !== undefined && execution.effort !== null && (typeof execution.effort !== "string" || !EFFORT_SHAPE.test(execution.effort))) errors.push("execution.effort must be an effort level the runtime names, or null");
    }
  }
  return checked(errors, () => ({
    goal: goal as string,
    title: title ?? (goal as string).split("\n")[0]!.slice(0, WORKFORCE_LIMITS.titleLength),
    target: target as MissionTarget,
    targetEmployeeId: (target as MissionTarget).kind === "employee" ? (target as { employeeId: string }).employeeId : "",
    ...(expected !== undefined && expected !== null ? { expectedAssignee: expected } : {}),
    whenBusy: (body.whenBusy as WhenBusy | undefined) ?? "reject",
    workspaceId: (body.workspaceId as string | null | undefined) ?? null,
    sourceRevisionIds: [...new Set(sources as string[])],
    repositories: repositories ?? [],
    deliverables,
    acceptanceCriteria: criteria as string[],
    acceptanceMode: (body.acceptanceMode as AcceptanceMode | undefined) ?? "owner_review",
    deadline: body.deadline === undefined || body.deadline === null ? null : new Date(body.deadline as string).toISOString(),
    priority: (body.priority as number | undefined) ?? 5,
    ...(execution !== undefined ? { execution: execution as { model?: string; effort?: string | null } } : {}),
  }));
}

const DIGEST = /^[0-9a-f]{64}$/;

export function checkRequestRevision(body: unknown): Checked<RequestRevisionRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["handoffDigest", "criteria"]);
  const criteria = text(body.criteria, WORKFORCE_LIMITS.textLength);
  if (typeof body.handoffDigest !== "string" || !DIGEST.test(body.handoffDigest)) errors.push("handoffDigest must be the digest of the handoff being reviewed");
  if (criteria === null) errors.push("criteria says what must change");
  return checked(errors, () => ({ handoffDigest: body.handoffDigest as string, criteria: criteria as string }));
}

export function checkAccept(body: unknown): Checked<Required<AcceptRequest>> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["handoffDigest", "note"]);
  const note = body.note === undefined ? "" : text(body.note, WORKFORCE_LIMITS.noteLength, true);
  if (typeof body.handoffDigest !== "string" || !DIGEST.test(body.handoffDigest)) errors.push("handoffDigest must be the digest of the handoff being accepted");
  if (note === null) errors.push("note is too long");
  return checked(errors, () => ({ handoffDigest: body.handoffDigest as string, note: note as string }));
}

export function checkReason(body: unknown): Checked<Required<ReasonRequest>> {
  if (body === undefined || body === null) return { ok: true, value: { reason: "" } };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["reason"]);
  const reason = body.reason === undefined ? "" : text(body.reason, WORKFORCE_LIMITS.noteLength, true);
  if (reason === null) errors.push("reason is too long");
  return checked(errors, () => ({ reason: reason as string }));
}

export function checkAnswer(body: unknown): Checked<AnswerRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["answer"]);
  const answer = text(body.answer, WORKFORCE_LIMITS.textLength);
  if (answer === null) errors.push("answer must say something");
  return checked(errors, () => ({ answer: answer as string }));
}


const LOCAL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// An IANA zone NAME ("Asia/Ho_Chi_Minh", "UTC", "Etc/GMT-7"), never a UTC offset ("+07:00"): an offset is no zone, and
// PostgreSQL reads one with the POSIX sign (east becomes west).
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;

export function isTimeZone(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > 64 || !ZONE_NAME.test(v)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

export function checkScheduleRule(v: unknown): Checked<ScheduleRule> {
  if (!isRecord(v)) return { ok: false, errors: ["rule must be an object"] };
  const errors = unknownFields(v, ["kind", "timezone", "localTime", "dayOfWeek", "dayOfMonth", "period"]).map((e) => `rule.${e}`);
  if (!(SCHEDULE_KINDS as readonly unknown[]).includes(v.kind)) errors.push(`rule.kind must be one of ${SCHEDULE_KINDS.join(", ")}`);
  if (!isTimeZone(v.timezone)) errors.push("rule.timezone must be an IANA time zone (Asia/Ho_Chi_Minh)");
  if (typeof v.localTime !== "string" || !LOCAL_TIME.test(v.localTime)) errors.push("rule.localTime must be HH:MM");
  if (v.kind === "weekly" && (!Number.isInteger(v.dayOfWeek) || (v.dayOfWeek as number) < 1 || (v.dayOfWeek as number) > 7)) errors.push("rule.dayOfWeek must be 1 (Monday) to 7");
  if ((v.kind === "monthly" || v.kind === "quarterly") && v.dayOfMonth !== undefined && (!Number.isInteger(v.dayOfMonth) || (v.dayOfMonth as number) < 1 || (v.dayOfMonth as number) > 28)) errors.push("rule.dayOfMonth must be 1-28");
  if (v.period !== undefined && v.period !== "previous" && v.period !== "current") errors.push("rule.period must be previous or current");
  return checked(errors, () => ({
    kind: v.kind as ScheduleKind,
    timezone: v.timezone as string,
    localTime: v.localTime as string,
    ...(v.kind === "weekly" ? { dayOfWeek: v.dayOfWeek as number } : {}),
    ...(v.kind === "monthly" || v.kind === "quarterly" ? { dayOfMonth: (v.dayOfMonth as number | undefined) ?? 1 } : {}),
    period: (v.period as "previous" | "current" | undefined) ?? "previous",
  }));
}

const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function recipientsOf(v: unknown, errors: string[]): ScheduleRecipient[] {
  if (!Array.isArray(v) || v.length > 10) {
    errors.push("recipients must be a list of at most 10 { address, channel }");
    return [];
  }
  const out: ScheduleRecipient[] = [];
  for (const r of v) {
    const address = isRecord(r) && typeof r.address === "string" ? r.address.trim().toLowerCase() : "";
    if (!isRecord(r) || !ADDRESS.test(address) || !(DELIVERY_CHANNELS as readonly unknown[]).includes(r.channel)) errors.push(`each recipient is { address: an email, channel: ${DELIVERY_CHANNELS.join(" | ")} }`);
    else out.push({ address, channel: r.channel as DeliveryChannel });
  }
  return out;
}

export function checkCreateSchedule(body: unknown): Checked<Required<CreateScheduleRequest>> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "rule", "employeeId", "mission", "recipients", "missedPolicy", "catchUpLimit"]);
  const name = line(body.name, WORKFORCE_LIMITS.nameLength);
  const rule = checkScheduleRule(body.rule);
  const mission = isRecord(body.mission) ? body.mission : {};
  const goal = text(mission.goal, WORKFORCE_LIMITS.goalLength);
  const criteria = lines(mission.acceptanceCriteria ?? [], WORKFORCE_LIMITS.listItems, WORKFORCE_LIMITS.itemLength);
  const deliverables = deliverablesOf(mission.deliverables ?? [], errors);
  const sources = mission.sourceRevisionIds ?? [];
  const recipients = recipientsOf(body.recipients ?? [], errors);
  if (name === null) errors.push(`name must be 1-${WORKFORCE_LIMITS.nameLength} printable characters`);
  if (!rule.ok) errors.push(...rule.errors);
  if (!isWorkforceId(body.employeeId)) errors.push("employeeId must be an employee's id");
  if (goal === null) errors.push("mission.goal says what each period's work is");
  if (criteria === null) errors.push("mission.acceptanceCriteria must be a short list of short lines");
  if (!optionalId(mission.workspaceId)) errors.push("mission.workspaceId must be a research workspace id or null");
  if (!Array.isArray(sources) || !sources.every(isWorkforceId) || sources.length > WORKFORCE_LIMITS.sources) errors.push("mission.sourceRevisionIds must be revision ids");
  else if (sources.length > 0 && (mission.workspaceId === undefined || mission.workspaceId === null)) errors.push("mission.sourceRevisionIds needs the workspaceId they belong to");
  if (body.missedPolicy !== undefined && !(MISSED_POLICIES as readonly unknown[]).includes(body.missedPolicy)) errors.push(`missedPolicy must be one of ${MISSED_POLICIES.join(", ")}`);
  if (body.catchUpLimit !== undefined && (!Number.isInteger(body.catchUpLimit) || (body.catchUpLimit as number) < 1 || (body.catchUpLimit as number) > 8)) errors.push("catchUpLimit must be 1-8");
  return checked(errors, () => ({
    name: name as string,
    rule: (rule as { ok: true; value: ScheduleRule }).value,
    employeeId: body.employeeId as string,
    mission: { goal: goal as string, deliverables, acceptanceCriteria: criteria as string[], workspaceId: (mission.workspaceId as string | null | undefined) ?? null, sourceRevisionIds: [...new Set(sources as string[])] },
    recipients,
    missedPolicy: (body.missedPolicy as MissedPolicy | undefined) ?? "catch_up_each",
    catchUpLimit: (body.catchUpLimit as number | undefined) ?? 4,
  }));
}

export function checkUpdateSchedule(body: unknown): Checked<UpdateScheduleRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const fields = ["name", "rule", "employeeId", "recipients", "missedPolicy", "catchUpLimit", "state"];
  const errors = unknownFields(body, fields);
  const name = body.name === undefined ? undefined : line(body.name, WORKFORCE_LIMITS.nameLength);
  const rule = body.rule === undefined ? undefined : checkScheduleRule(body.rule);
  const recipients = body.recipients === undefined ? undefined : recipientsOf(body.recipients, errors);
  if (fields.every((f) => body[f] === undefined)) errors.push("nothing to change");
  if (name === null) errors.push(`name must be 1-${WORKFORCE_LIMITS.nameLength} printable characters`);
  if (rule !== undefined && !rule.ok) errors.push(...rule.errors);
  if (body.employeeId !== undefined && !isWorkforceId(body.employeeId)) errors.push("employeeId must be an employee's id");
  if (body.missedPolicy !== undefined && !(MISSED_POLICIES as readonly unknown[]).includes(body.missedPolicy)) errors.push(`missedPolicy must be one of ${MISSED_POLICIES.join(", ")}`);
  if (body.catchUpLimit !== undefined && (!Number.isInteger(body.catchUpLimit) || (body.catchUpLimit as number) < 1 || (body.catchUpLimit as number) > 8)) errors.push("catchUpLimit must be 1-8");
  if (body.state !== undefined && body.state !== "active" && body.state !== "paused") errors.push("state must be active or paused");
  return checked(errors, () => ({
    ...(name !== undefined ? { name: name as string } : {}),
    ...(rule !== undefined ? { rule: (rule as { ok: true; value: ScheduleRule }).value } : {}),
    ...(body.employeeId !== undefined ? { employeeId: body.employeeId as string } : {}),
    ...(recipients !== undefined ? { recipients } : {}),
    ...(body.missedPolicy !== undefined ? { missedPolicy: body.missedPolicy as MissedPolicy } : {}),
    ...(body.catchUpLimit !== undefined ? { catchUpLimit: body.catchUpLimit as number } : {}),
    ...(body.state !== undefined ? { state: body.state as "active" | "paused" } : {}),
  }));
}

export function checkResolveDelivery(body: unknown): Checked<ResolveDeliveryRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["outcome", "reason"]);
  const reason = text(body.reason, WORKFORCE_LIMITS.noteLength);
  if (!(DELIVERY_OUTCOMES as readonly unknown[]).includes(body.outcome)) errors.push(`outcome must be one of ${DELIVERY_OUTCOMES.join(", ")}`);
  if (reason === null) errors.push("reason says why: it is recorded");
  return checked(errors, () => ({ outcome: body.outcome as DeliveryOutcome, reason: reason as string }));
}

// ---- mission templates: their documents, input schemas and inputs ----------------------------------------------------

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
// An unpaired surrogate is not text (PostgreSQL refuses it in JSON).
const LONE_SURROGATE = /\p{Cs}/u;
const FIELD_KEYWORDS: Record<TemplateFieldType, readonly string[]> = {
  string: ["type", "description", "minLength", "maxLength", "enum"],
  number: ["type", "description", "minimum", "maximum"],
  integer: ["type", "description", "minimum", "maximum"],
  boolean: ["type", "description"],
};

// UTF-8 bytes of a string (no TextEncoder here: the contracts are typed without a DOM or Node library).
export const utf8Length = (s: string): number => {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) as number;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
};

const isLength = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= TEMPLATE_LIMITS.stringLength;

function stringFieldOf(name: string, f: Record<string, unknown>, errors: string[]): Pick<TemplateInputField, "minLength" | "maxLength" | "enum"> {
  const out: Pick<TemplateInputField, "minLength" | "maxLength" | "enum"> = {};
  if (f.minLength !== undefined) {
    if (isLength(f.minLength)) out.minLength = f.minLength;
    else errors.push(`${name}.minLength must be a whole number 0-${TEMPLATE_LIMITS.stringLength}`);
  }
  if (f.maxLength !== undefined) {
    if (isLength(f.maxLength) && f.maxLength >= 1) out.maxLength = f.maxLength;
    else errors.push(`${name}.maxLength must be a whole number 1-${TEMPLATE_LIMITS.stringLength}`);
  }
  if (out.minLength !== undefined && out.maxLength !== undefined && out.minLength > out.maxLength) errors.push(`${name}.minLength is more than its maxLength`);
  if (f.enum !== undefined) {
    const values = Array.isArray(f.enum) && f.enum.length >= 1 && f.enum.length <= TEMPLATE_LIMITS.enumValues ? f.enum.map((v) => line(v, TEMPLATE_LIMITS.enumLength)) : null;
    if (values === null || values.some((v, i) => v === null || v !== (f.enum as unknown[])[i]) || new Set(values).size !== values.length) errors.push(`${name}.enum must be 1-${TEMPLATE_LIMITS.enumValues} different values, each a line of at most ${TEMPLATE_LIMITS.enumLength} characters`);
    else out.enum = values as string[];
  }
  return out;
}

function numberFieldOf(name: string, f: Record<string, unknown>, integer: boolean, errors: string[]): Pick<TemplateInputField, "minimum" | "maximum"> {
  const out: Pick<TemplateInputField, "minimum" | "maximum"> = {};
  const bound = (v: unknown): v is number => typeof v === "number" && (integer ? Number.isSafeInteger(v) : Number.isFinite(v));
  for (const k of ["minimum", "maximum"] as const) {
    if (f[k] === undefined) continue;
    if (bound(f[k])) out[k] = f[k];
    else errors.push(`${name}.${k} must be ${integer ? "a whole number" : "a number"}`);
  }
  if (out.minimum !== undefined && out.maximum !== undefined && out.minimum > out.maximum) errors.push(`${name}.minimum is more than its maximum`);
  return out;
}

function fieldOf(name: string, f: unknown, errors: string[]): TemplateInputField | null {
  if (!isRecord(f) || !(TEMPLATE_FIELD_TYPES as readonly unknown[]).includes(f.type)) {
    errors.push(`${name} must be { type: ${TEMPLATE_FIELD_TYPES.join(" | ")}, ... }`);
    return null;
  }
  const type = f.type as TemplateFieldType;
  const stray = Object.keys(f).filter((k) => !FIELD_KEYWORDS[type].includes(k));
  if (stray.length > 0) errors.push(`${name}: a ${type} field takes only ${FIELD_KEYWORDS[type].join(", ")} (not ${stray.slice(0, 5).join(", ")})`);
  const description = f.description === undefined ? undefined : text(f.description, TEMPLATE_LIMITS.descriptionLength);
  if (description === null) errors.push(`${name}.description must be 1-${TEMPLATE_LIMITS.descriptionLength} characters`);
  const rest = type === "string" ? stringFieldOf(name, f, errors) : type === "boolean" ? {} : numberFieldOf(name, f, type === "integer", errors);
  return { type, ...(description !== undefined && description !== null ? { description } : {}), ...rest };
}

// The input a template takes, held to the subset of JSON Schema it may use (the object's fields: strings, numbers,
// integers and booleans, bounded; no pattern, format, reference or nesting; nothing else accepted).
export function checkTemplateInputSchema(v: unknown): Checked<TemplateInputSchema> {
  if (!isRecord(v)) return { ok: false, errors: ["inputSchema must be { type: object, properties, required, additionalProperties: false }"] };
  const errors = unknownFields(v, ["type", "properties", "required", "additionalProperties"]).map((e) => `inputSchema: ${e}`);
  if (v.type !== "object") errors.push("inputSchema.type must be object");
  if (v.additionalProperties !== undefined && v.additionalProperties !== false) errors.push("inputSchema.additionalProperties must be false: a template takes only the fields it names");
  const properties: Record<string, TemplateInputField> = {};
  const given = v.properties === undefined ? {} : v.properties;
  if (!isRecord(given) || Object.keys(given).length > TEMPLATE_LIMITS.fields) errors.push(`inputSchema.properties must name at most ${TEMPLATE_LIMITS.fields} fields`);
  else
    for (const [name, f] of Object.entries(given)) {
      if (!FIELD_NAME.test(name)) {
        errors.push(`inputSchema.properties: a field's name is a letter, then letters, digits or underscores (at most 64)`);
        continue;
      }
      const field = fieldOf(`inputSchema.properties.${name}`, f, errors);
      if (field !== null) properties[name] = field;
    }
  const required = v.required === undefined ? [] : v.required;
  if (!Array.isArray(required) || required.some((r) => typeof r !== "string" || !Object.hasOwn(properties, r)) || new Set(required).size !== required.length) errors.push("inputSchema.required must name fields of its properties, each once");
  return checked(errors, () => ({ type: "object" as const, properties, required: [...(required as string[])], additionalProperties: false as const }));
}

// Why a value is not one a field takes (null: it is). It never repeats the value.
function valueProblem(f: TemplateInputField, value: unknown): string | null {
  if (f.type === "boolean") return typeof value === "boolean" ? null : "must be true or false";
  if (f.type === "number" || f.type === "integer") {
    const ok = typeof value === "number" && (f.type === "integer" ? Number.isSafeInteger(value) : Number.isFinite(value));
    if (!ok) return f.type === "integer" ? "must be a whole number" : "must be a number";
    if (f.minimum !== undefined && (value as number) < f.minimum) return `must be at least ${f.minimum}`;
    if (f.maximum !== undefined && (value as number) > f.maximum) return `must be at most ${f.maximum}`;
    return null;
  }
  if (typeof value !== "string") return "must be text";
  if (CONTROL.test(value) || LONE_SURROGATE.test(value)) return "must be text without control characters";
  const max = f.maxLength ?? TEMPLATE_LIMITS.stringLength;
  if (value.length < (f.minLength ?? 0) || value.length > max) return `must be ${f.minLength ?? 0}-${max} characters`;
  if (f.enum !== undefined && !f.enum.includes(value)) return `must be one of the template's values (${f.enum.slice(0, 10).join(", ")}${f.enum.length > 10 ? ", ..." : ""})`;
  return null;
}

// An input, held to its template's schema: an object of the fields it names (null or absent: not given), each of the
// field's type and bounds, every required one given, nothing else -- and at most TEMPLATE_LIMITS.inputBytes as JSON.
// What it answers names fields, never a value.
export function checkTemplateInput(schema: TemplateInputSchema, v: unknown): Checked<TemplateInput> {
  if (!isRecord(v)) return { ok: false, errors: ["the input must be a JSON object of the template's fields"] };
  const errors: string[] = [];
  const unknown = Object.keys(v).filter((k) => !Object.hasOwn(schema.properties, k));
  if (unknown.length > 0) errors.push(`the template's input has no ${unknown.every((k) => FIELD_NAME.test(k)) ? unknown.slice(0, 5).join(", ") : "such fields"} (it takes ${Object.keys(schema.properties).join(", ") || "no fields"})`);
  const input: TemplateInput = {};
  for (const [name, field] of Object.entries(schema.properties)) {
    const value = Object.hasOwn(v, name) ? v[name] : undefined;
    if (value === undefined || value === null) {
      if (schema.required.includes(name)) errors.push(`${name} is required`);
      continue;
    }
    const problem = valueProblem(field, value);
    if (problem !== null) errors.push(`${name} ${problem}`);
    else input[name] = value as string | number | boolean;
  }
  if (errors.length === 0 && utf8Length(JSON.stringify(input)) > TEMPLATE_LIMITS.inputBytes) errors.push(`the input is larger than ${TEMPLATE_LIMITS.inputBytes} bytes as JSON`);
  return checked(errors, () => input);
}

export function checkMissionTemplateDocument(v: unknown): Checked<MissionTemplateDocument> {
  if (!isRecord(v)) return { ok: false, errors: ["document must be a JSON object"] };
  const errors = unknownFields(v, ["title", "goal", "target", "deliverables", "acceptanceCriteria", "priority", "deadlineHours", "workspaceId", "sourceRevisionIds", "inputSchema", "destinationIds"]).map((e) => `document: ${e}`);
  const title = line(v.title, WORKFORCE_LIMITS.titleLength);
  const goal = text(v.goal, WORKFORCE_LIMITS.goalLength);
  const target = targetOf(v.target, undefined, errors);
  const deliverables = deliverablesOf(v.deliverables ?? [], errors);
  const criteria = lines(v.acceptanceCriteria ?? [], WORKFORCE_LIMITS.listItems, WORKFORCE_LIMITS.itemLength);
  const sources = v.sourceRevisionIds ?? [];
  const destinations = v.destinationIds ?? [];
  const schema = checkTemplateInputSchema(v.inputSchema ?? { type: "object", properties: {}, required: [], additionalProperties: false });
  if (title === null) errors.push(`document.title must be 1-${WORKFORCE_LIMITS.titleLength} printable characters`);
  if (goal === null) errors.push(`document.goal must be 1-${WORKFORCE_LIMITS.goalLength} characters`);
  if (criteria === null) errors.push("document.acceptanceCriteria must be a short list of short lines");
  if (v.priority !== undefined && (!Number.isInteger(v.priority) || (v.priority as number) < 0 || (v.priority as number) > 9)) errors.push("document.priority must be 0-9");
  if (v.deadlineHours !== undefined && v.deadlineHours !== null && (!Number.isInteger(v.deadlineHours) || (v.deadlineHours as number) < 1 || (v.deadlineHours as number) > TEMPLATE_LIMITS.deadlineHours)) errors.push(`document.deadlineHours must be 1-${TEMPLATE_LIMITS.deadlineHours} hours, or null`);
  if (!optionalId(v.workspaceId)) errors.push("document.workspaceId must be a research workspace id or null");
  if (!Array.isArray(sources) || sources.length > WORKFORCE_LIMITS.sources || !sources.every(isWorkforceId)) errors.push(`document.sourceRevisionIds must be at most ${WORKFORCE_LIMITS.sources} revision ids`);
  else if (sources.length > 0 && (v.workspaceId === undefined || v.workspaceId === null)) errors.push("document.sourceRevisionIds needs the workspaceId they belong to");
  if (!Array.isArray(destinations) || destinations.length > TEMPLATE_LIMITS.destinations || !destinations.every(isWorkforceId)) errors.push(`document.destinationIds must be at most ${TEMPLATE_LIMITS.destinations} destination ids`);
  else if (new Set(destinations).size !== destinations.length) errors.push("document.destinationIds names a destination twice");
  if (!schema.ok) errors.push(...schema.errors);
  if (errors.length === 0 && utf8Length(JSON.stringify(v)) > TEMPLATE_LIMITS.documentBytes) errors.push(`the document is larger than ${TEMPLATE_LIMITS.documentBytes} bytes as JSON`);
  return checked(errors, () => ({
    title: title as string,
    goal: goal as string,
    target: target as MissionTarget,
    deliverables,
    acceptanceCriteria: criteria as string[],
    priority: (v.priority as number | undefined) ?? 5,
    deadlineHours: (v.deadlineHours as number | null | undefined) ?? null,
    workspaceId: (v.workspaceId as string | null | undefined) ?? null,
    sourceRevisionIds: [...new Set(sources as string[])],
    inputSchema: (schema as { ok: true; value: TemplateInputSchema }).value,
    destinationIds: destinations as string[],
  }));
}

export function checkCreateMissionTemplate(body: unknown): Checked<CreateMissionTemplateRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "document"]);
  const name = line(body.name, TEMPLATE_LIMITS.nameLength);
  if (name === null) errors.push(`name must be 1-${TEMPLATE_LIMITS.nameLength} printable characters`);
  const document = checkMissionTemplateDocument(body.document);
  if (!document.ok) errors.push(...document.errors);
  return checked(errors, () => ({ name: name as string, document: (document as { ok: true; value: MissionTemplateDocument }).value }));
}

export function checkUpdateMissionTemplate(body: unknown): Checked<UpdateMissionTemplateRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "document", "state"]);
  const name = body.name === undefined ? undefined : line(body.name, TEMPLATE_LIMITS.nameLength);
  if (name === null) errors.push(`name must be 1-${TEMPLATE_LIMITS.nameLength} printable characters`);
  const document = body.document === undefined ? undefined : checkMissionTemplateDocument(body.document);
  if (document !== undefined && !document.ok) errors.push(...document.errors);
  if (body.state !== undefined && !(MISSION_TEMPLATE_STATES as readonly unknown[]).includes(body.state)) errors.push(`state must be one of ${MISSION_TEMPLATE_STATES.join(", ")}`);
  if (name === undefined && document === undefined && body.state === undefined) errors.push("send a name, a document or a state to change");
  return checked(errors, () => ({
    ...(name !== undefined && name !== null ? { name } : {}),
    ...(document !== undefined && document.ok ? { document: document.value } : {}),
    ...(body.state !== undefined ? { state: body.state as MissionTemplateState } : {}),
  }));
}

// `If-Match: "7"` (or 7): the version a change was made against. Null: absent or not a version.
export function versionOf(header: unknown): number | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string") return null;
  const m = /^(?:W\/)?"?(\d{1,12})"?$/.exec(raw.trim());
  return m ? Number(m[1]) : null;
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

export const isIdempotencyKey = (v: unknown): v is string => typeof v === "string" && IDEMPOTENCY_KEY.test(v);

// ---- the organization: appointments, delegation grants, execution defaults --------------------------------------------

// AN APPOINTMENT is the company's authority -- its CEO, a department's MANAGER -- held by an existing employee, never a
// title, instructions or a profile switch (canDelegate grants nothing). At most one INCUMBENT (active or suspended) per
// slot and per employee; a manager is a member of its department. Each slot's appointments are numbered (`slotRevision`)
// so a mission given "to the Research department" names the appointment it was resolved to. An appointment that ended
// (revoked, or replaced by the next) is history: who held it, when, and why it ended.
export const APPOINTMENT_ROLES = ["ceo", "manager"] as const;
export type AppointmentRole = (typeof APPOINTMENT_ROLES)[number];
export const APPOINTMENT_STATES = ["active", "suspended", "revoked", "replaced"] as const;
export type AppointmentState = (typeof APPOINTMENT_STATES)[number];
export const isIncumbent = (s: AppointmentState): boolean => s === "active" || s === "suspended";

export interface AppointmentView {
  id: string;
  role: AppointmentRole;
  // The manager's department (null for the CEO).
  departmentId: string | null;
  departmentName: string | null;
  employeeId: string;
  employeeName: string;
  state: AppointmentState;
  slotRevision: number;
  // The appointment this one replaced, when it did.
  replaces: string | null;
  reason: string;
  appointedBy: string;
  appointedAt: string;
  endedBy: string | null;
  endedAt: string | null;
  endReason: string | null;
  version: number;
}

// GET /api/office/appointments: the incumbents, then every appointment newest first.
export interface AppointmentsView {
  ceo: AppointmentView | null;
  managers: AppointmentView[];
  history: AppointmentView[];
  asOf: string;
}

// POST /api/office/appointments (a slot with no incumbent: 409 appointment_conflict otherwise -- replace it).
export interface AppointRequest {
  role: AppointmentRole;
  departmentId?: string;
  employeeId: string;
  reason?: string;
}

// POST /api/office/appointments/:id/replace (If-Match the appointment's version): the incumbent ends `replaced` and the
// new one starts, in one transaction. Open work the replaced one holds stays with it until it is handed over.
export interface ReplaceAppointmentRequest {
  employeeId: string;
  reason?: string;
}

// POST /api/office/appointments/:id/{suspend,reinstate,revoke} (If-Match).
export interface AppointmentChangeRequest {
  reason?: string;
}

export function checkAppoint(body: unknown): Checked<{ role: AppointmentRole; departmentId: string | null; employeeId: string; reason: string }> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["role", "departmentId", "employeeId", "reason"]);
  if (!(APPOINTMENT_ROLES as readonly unknown[]).includes(body.role)) errors.push(`role must be one of ${APPOINTMENT_ROLES.join(", ")}`);
  if (body.role === "manager" && !isWorkforceId(body.departmentId)) errors.push("a manager's departmentId must be the department's id");
  if (body.role === "ceo" && body.departmentId !== undefined && body.departmentId !== null) errors.push("a CEO has no department");
  if (!isWorkforceId(body.employeeId)) errors.push("employeeId must be an employee's id");
  const reason = body.reason === undefined ? "" : text(body.reason, 1000, true);
  if (reason === null) errors.push("reason must be at most 1000 printable characters");
  return checked(errors, () => ({ role: body.role as AppointmentRole, departmentId: body.role === "manager" ? (body.departmentId as string) : null, employeeId: body.employeeId as string, reason: reason as string }));
}

export function checkReplaceAppointment(body: unknown): Checked<{ employeeId: string; reason: string }> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["employeeId", "reason"]);
  if (!isWorkforceId(body.employeeId)) errors.push("employeeId must be an employee's id");
  const reason = body.reason === undefined ? "" : text(body.reason, 1000, true);
  if (reason === null) errors.push("reason must be at most 1000 printable characters");
  return checked(errors, () => ({ employeeId: body.employeeId as string, reason: reason as string }));
}

export function checkAppointmentChange(body: unknown): Checked<{ reason: string }> {
  if (body === undefined || body === null) return { ok: true, value: { reason: "" } };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["reason"]);
  const reason = body.reason === undefined ? "" : text(body.reason, 1000, true);
  if (reason === null) errors.push("reason must be at most 1000 printable characters");
  return checked(errors, () => ({ reason: reason as string }));
}

// A DELEGATION GRANT: what lets an employee who holds no appointment give work to colleagues -- named employees, or a
// department's members -- made by a person (office.roster.manage), revoked by a new row's state, never silently.
export type DelegationTarget = { kind: "employee"; employeeId: string } | { kind: "department"; departmentId: string };

export interface DelegationGrantView {
  id: string;
  employeeId: string;
  target: DelegationTarget & { name: string };
  state: "active" | "revoked";
  note: string;
  grantedBy: string;
  grantedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
  version: number;
}

export interface GrantDelegationRequest {
  target: DelegationTarget;
  note?: string;
}

export function checkGrantDelegation(body: unknown): Checked<{ target: DelegationTarget; note: string }> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["target", "note"]);
  const t = body.target;
  let target: DelegationTarget | null = null;
  if (isRecord(t) && t.kind === "employee" && isWorkforceId(t.employeeId) && Object.keys(t).length === 2) target = { kind: "employee", employeeId: t.employeeId };
  else if (isRecord(t) && t.kind === "department" && isWorkforceId(t.departmentId) && Object.keys(t).length === 2) target = { kind: "department", departmentId: t.departmentId };
  if (target === null) errors.push('target must be {"kind":"employee","employeeId":…} or {"kind":"department","departmentId":…}');
  const note = body.note === undefined ? "" : text(body.note, 500, true);
  if (note === null) errors.push("note must be at most 500 printable characters");
  return checked(errors, () => ({ target: target as DelegationTarget, note: note as string }));
}

// EXECUTION DEFAULTS: what a department -- else the company -- chooses for an employee of a runtime that leaves a field to
// it (ExecutionProfile.inherit). A default of another runtime never applies: nothing here switches an employee's
// provider. Precedence, field by field: the mission's own override > the employee's profile > its department's default
// > the company's default.
export const INHERITABLE_FIELDS = ["connection", "model", "effort"] as const;
export type InheritableField = (typeof INHERITABLE_FIELDS)[number];

export interface ExecutionDefault {
  connectionId?: string | null;
  model?: string;
  effort?: string | null;
}

export type ExecutionDefaults = Partial<Record<RuntimeKind, ExecutionDefault>>;

// Which layer gave each field of a pinned execution.
export const EXECUTION_LAYERS = ["mission", "employee", "department", "company", "runtime"] as const;
export type ExecutionLayer = (typeof EXECUTION_LAYERS)[number];
export type ExecutionSources = Record<InheritableField, ExecutionLayer>;

export function checkExecutionDefaults(v: unknown): Checked<ExecutionDefaults> {
  if (!isRecord(v)) return { ok: false, errors: ["defaults must be an object"] };
  const errors = unknownFields(v, [...RUNTIME_KINDS]);
  const out: ExecutionDefaults = {};
  for (const runtime of RUNTIME_KINDS) {
    const d = v[runtime];
    if (d === undefined) continue;
    if (!isRecord(d)) {
      errors.push(`defaults.${runtime} must be an object`);
      continue;
    }
    errors.push(...unknownFields(d, ["connectionId", "model", "effort"]).map((e) => `defaults.${runtime}.${e}`));
    if (d.connectionId !== undefined && d.connectionId !== null && !isWorkforceId(d.connectionId)) errors.push(`defaults.${runtime}.connectionId must be an id`);
    if (d.model !== undefined && (typeof d.model !== "string" || !MODEL_SHAPE.test(d.model))) errors.push(`defaults.${runtime}.model must be a model the runtime names`);
    if (d.effort !== undefined && d.effort !== null && (typeof d.effort !== "string" || !EFFORT_SHAPE.test(d.effort))) errors.push(`defaults.${runtime}.effort must be an effort level, or null`);
    out[runtime] = {
      ...(d.connectionId !== undefined ? { connectionId: d.connectionId as string | null } : {}),
      ...(d.model !== undefined ? { model: d.model as string } : {}),
      ...(d.effort !== undefined ? { effort: d.effort as string | null } : {}),
    };
  }
  return checked(errors, () => out);
}

// PATCH /api/office/defaults (If-Match the office's version).
export interface UpdateOfficeDefaultsRequest {
  defaults: ExecutionDefaults;
}

export function checkUpdateOfficeDefaults(body: unknown): Checked<UpdateOfficeDefaultsRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["defaults"]);
  const defaults = checkExecutionDefaults(body.defaults);
  if (!defaults.ok) errors.push(...defaults.errors);
  return checked(errors, () => ({ defaults: (defaults as { ok: true; value: ExecutionDefaults }).value }));
}

// POST /api/assignments/:id/hand-over (If-Match): open work moves to another employee -- a person's act, never a side
// effect of a replaced appointment.
export interface HandOverRequest {
  employeeId: string;
  reason?: string;
}

export function checkHandOver(body: unknown): Checked<{ employeeId: string; reason: string }> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["employeeId", "reason"]);
  if (!isWorkforceId(body.employeeId)) errors.push("employeeId must be an employee's id");
  const reason = body.reason === undefined ? "" : text(body.reason, 1000, true);
  if (reason === null) errors.push("reason must be at most 1000 printable characters");
  return checked(errors, () => ({ employeeId: body.employeeId as string, reason: reason as string }));
}

// WHAT ORBIT WEB GAVE UP ON (0.8.2): an event a consumer of the office could not handle after its last attempt, and a
// background job that failed every try -- each kept with its reason, and tried again only by the account's owner.
//   GET  /api/office/dead-letters           the account's, newest first
//   POST /api/office/dead-letters/requeue   one of them tried again (recorded on the account's chain)
export interface DeadDeliveryView {
  consumerId: string;
  eventId: string;
  eventType: string;
  missionId: string | null;
  attempts: number;
  error: string | null;
  failedAt: string;
}

export interface DeadJobView {
  id: string;
  kind: string;
  attempts: number;
  error: string | null;
  createdAt: string;
  failedAt: string;
}

export interface DeadLetters {
  deliveries: DeadDeliveryView[];
  jobs: DeadJobView[];
}

export type RequeueDeadLetterRequest = { kind: "delivery"; consumerId: string; eventId: string } | { kind: "job"; jobId: string };

const CONSUMER_ID = /^[a-z][a-z0-9_.-]{0,63}$/;

export function checkRequeueDeadLetter(body: unknown): Checked<RequeueDeadLetterRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  if (body.kind === "delivery") {
    const errors = unknownFields(body, ["kind", "consumerId", "eventId"]);
    if (typeof body.consumerId !== "string" || !CONSUMER_ID.test(body.consumerId)) errors.push("consumerId must be a consumer's name");
    if (!isWorkforceId(body.eventId)) errors.push("eventId must be an event's id");
    return checked(errors, () => ({ kind: "delivery", consumerId: body.consumerId as string, eventId: body.eventId as string }));
  }
  if (body.kind === "job") {
    const errors = unknownFields(body, ["kind", "jobId"]);
    if (!isWorkforceId(body.jobId)) errors.push("jobId must be a job's id");
    return checked(errors, () => ({ kind: "job", jobId: body.jobId as string }));
  }
  return { ok: false, errors: ['kind must be "delivery" or "job"'] };
}
