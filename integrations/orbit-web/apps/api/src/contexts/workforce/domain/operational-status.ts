// WHAT AN EMPLOYEE IS DOING NOW, worked out from records only (0.8.2), for every reader of the office: the roster's
// cards, the Office's operations snapshot, the CEO's records. Pure: the facts are read elsewhere, in one snapshot.
//
// ONE state per employee, so no count adds two of them up. `executing` needs a LIVE run -- an attempt starting,
// running or unknown, of work the employee holds in an acting state, or an answer in CEO Chat starting or running; an
// assignment that is ASSIGNED or RUNNING with no live run is never "working". `waiting` holds work with no live run (or a
// CEO Chat answer still to be admitted), with a closed reason and the party it waits for. `available` holds nothing and
// could take work now; `not_ready` could not, and says why -- in the same words the claim path refuses with
// (EmployeeEligibility reads `notReadyReasonOf` too, so a card can never call ready an employee a claim refuses).
import type { Activity, ActivityKind, AssignmentState, Availability, Employment, OperationalStatus, Responsible, RunState, SandboxState, Waiting, WaitReason, WorkLabel } from "@orbit-web/contracts";
import { WORKING } from "./employee.js";

// ---------------------------------------------------------------------------------------------------------------
// Readiness: whether the employee could take work now, as the claim path decides it.

export interface ReadinessFacts {
  name: string;
  employment: Employment;
  expiresAt: string | null;
  sandbox: { state: SandboxState; reason: string | null } | null;
  // The execution fields neither the profile, its department nor the company names (resolveExecution).
  unresolved: readonly string[];
  // Whether the connection the employee's execution resolves to can run employees now (employeeUse), and why not.
  connection: { ready: boolean; reason: string | null };
}

// A recorded reason inside a sentence of ours: without its own closing period.
const clause = (x: string | null | undefined, otherwise: string): string => (x === null || x === undefined || x.trim() === "" ? otherwise : x.trim().replace(/\.+$/, ""));

export function notReadyReasonOf(f: ReadinessFacts, now: number = Date.now()): string | null {
  if (f.employment === "candidate") return `${f.name} is hired but not started: begin the trial or activate.`;
  if (!WORKING.includes(f.employment)) return `${f.name} is ${f.employment === "deleted" ? "archived, and their desk deleted" : f.employment}: only an employee on trial or active takes work.`;
  if (f.expiresAt !== null && Date.parse(f.expiresAt) <= now) return `${f.name}'s engagement as an assistant ended.`;
  if (f.sandbox === null || f.sandbox.state === "PROVISIONING") return `${f.name}'s Personal Sandbox is being prepared${f.sandbox?.reason ? `: ${clause(f.sandbox.reason, "")}` : ""}.`;
  if (f.sandbox.state === "FAILED") return `${f.name}'s Personal Sandbox could not be prepared: ${clause(f.sandbox.reason, "no reason given")}.`;
  if (f.sandbox.state !== "READY") return `${f.name}'s Personal Sandbox is ${f.sandbox.state === "ARCHIVED" ? "archived" : "deleted"}.`;
  if (f.unresolved.length > 0) return `${f.name}'s profile leaves its ${f.unresolved.join(" and ")} to its department or company, and neither names one: set a default, or choose it on the profile.`;
  if (!f.connection.ready) return `${f.name}'s AI connection cannot run work now: ${clause(f.connection.reason, "no reason given")}.`;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// The operational state.

export interface HeldFacts {
  assignmentId: string;
  missionId: string;
  state: AssignmentState;
  // What a BLOCKED assignment waits on: "lead" (a question to its lead), "information" (a question to the owner),
  // "owner" (a failed attempt or a person's action); null otherwise.
  waitingOn: string | null;
  // The engine's words for a block (bounded where it is kept).
  reason: string | null;
  // A part of a team's mission (it has a parent), and the employee holding that parent (its lead).
  part: boolean;
  lead: { employeeId: string; name: string } | null;
  // For a lead: the holders of its parts still to hand in (not ended, not awaiting its review), each once.
  openParts: { employeeId: string; name: string }[];
  // The open owner decision on this assignment, if any (an acceptance, a question, a block, an unschedulable run).
  decisionId: string | null;
  // When the assignment last moved (its state's start, as near as the records tell).
  updatedAt: string;
}

export interface AttemptFacts {
  id: string;
  state: RunState;
  // What admission said about a run it holds back: its code (0.8.2: kept on the run) and its words.
  waitingCode: string | null;
  waitingReason: string | null;
  waitingSince: string | null;
  requestedAt: string;
  // When it started (its planes ready), else when admission reserved its resources; null: neither yet.
  startedAt: string | null;
}

export interface ConversationFacts {
  id: string;
  state: "requested" | "waiting" | "starting" | "running";
  since: string;
  waitingReason: string | null;
  // Whether it is what its AI is asked about something found, and no answer in CEO Chat.
  reading?: boolean;
}

export interface OperationalFacts {
  readiness: ReadinessFacts;
  held: HeldFacts | null;
  // The newest attempt of the held assignment (null: none yet).
  attempt: AttemptFacts | null;
  // Its run without tools not ended yet (null: none): an answer in CEO Chat, or what its AI is asked about something found.
  conversation: ConversationFacts | null;
  queue: { claimable: number; gated: number };
  // The open Needs-me item about accepted work its desk could not take (0.8.2; null: none): what its next attempt waits
  // for, from the owner.
  deskDecisionId?: string | null;
}

export interface OperationalCard extends OperationalStatus {
  label: WorkLabel;
  availability: Availability;
  notReadyReason: string | null;
  connectionWarning: string | null;
}

const LIVE_ATTEMPT: readonly RunState[] = ["starting", "running", "unknown"];
// The states in which a live attempt is the employee DOING the work (a pause, a recovery or a cancellation with its
// attempt still alive is that attempt being stopped or looked for: a wait).
const ACTING: Partial<Record<AssignmentState, ActivityKind>> = { ASSIGNED: "work", RUNNING: "work", REVIEWING: "review", ANSWERING: "answer" };

const owner = (decisionId: string | null): Responsible => ({ kind: "owner", decisionId });
const ORBIT: Responsible = { kind: "orbit" };

function activityOf(f: OperationalFacts): Activity | null {
  const kind = f.held === null ? undefined : ACTING[f.held.state];
  if (kind !== undefined && f.attempt !== null && LIVE_ATTEMPT.includes(f.attempt.state)) return { kind, runId: f.attempt.id, since: f.attempt.startedAt ?? f.attempt.requestedAt };
  if (f.conversation !== null && (f.conversation.state === "starting" || f.conversation.state === "running")) return { kind: f.conversation.reading === true ? "reading" : "conversation", runId: f.conversation.id, since: f.conversation.since };
  return null;
}

const wait = (reason: WaitReason, responsible: Responsible, since: string | null, detail: string | null): Waiting => ({ reason, responsible, since, detail: detail === null ? null : detail.slice(0, 300) });

// An acting state with no live attempt: its newest attempt waits to be admitted, cannot be, or there is none yet.
function admissionWait(f: OperationalFacts, h: HeldFacts): Waiting {
  const a = f.attempt;
  if (a !== null && a.state === "unschedulable") return wait("unschedulable", owner(h.decisionId), a.waitingSince ?? a.requestedAt, a.waitingReason);
  if (a !== null && (a.state === "requested" || a.state === "waiting_for_resources")) {
    if (a.waitingCode === "employee_running") return wait("employee_running", ORBIT, a.waitingSince ?? a.requestedAt, a.waitingReason);
    if (a.waitingCode === "previous_attempt") return wait("previous_attempt", ORBIT, a.waitingSince ?? a.requestedAt, a.waitingReason);
    // Its employee's accepted work has not reached the desk: kept for the owner (Needs me), or still being published.
    if (a.waitingCode === "desk_kept") return wait("desk_publication", owner(f.deskDecisionId ?? null), a.waitingSince ?? a.requestedAt, a.waitingReason);
    if (a.waitingCode === "desk_publishing") return wait("desk_publication", ORBIT, a.waitingSince ?? a.requestedAt, a.waitingReason);
    return wait("queued_admission", { kind: "capacity", code: a.waitingCode }, a.waitingSince ?? a.requestedAt, a.waitingReason);
  }
  return wait("between_attempts", ORBIT, h.updatedAt, null);
}

function blockedWait(h: HeldFacts): Waiting {
  if (h.waitingOn === "lead" && h.lead !== null) return wait("information_lead", { kind: "employee", ...h.lead }, h.updatedAt, h.reason);
  if (h.waitingOn === "information") return wait("information_owner", owner(h.decisionId), h.updatedAt, h.reason);
  return wait("failed_attempt", owner(h.decisionId), h.updatedAt, h.reason);
}

function heldWait(f: OperationalFacts, h: HeldFacts): Waiting {
  if (f.readiness.employment === "suspended") return wait("suspended", owner(null), h.updatedAt, null);
  if (h.state === "PAUSED") return wait("paused", owner(null), h.updatedAt, null);
  if (h.state === "RECOVERING") return wait("recovering", ORBIT, h.updatedAt, null);
  if (h.state === "CANCELLING") return wait("cancelling", ORBIT, h.updatedAt, null);
  // Every part handed in (or ended): Orbit wakes the lead to review them -- nobody of the team is waited for.
  if (h.state === "WAITING_FOR_SUBORDINATES" && h.openParts.length === 0) return wait("between_attempts", ORBIT, h.updatedAt, null);
  if (h.state === "WAITING_FOR_SUBORDINATES") return wait("subordinates", { kind: "team", employees: h.openParts }, h.updatedAt, null);
  if (h.state === "AWAITING_ACCEPTANCE" && h.part && h.lead !== null) return wait("manager_review", { kind: "employee", ...h.lead }, h.updatedAt, null);
  if (h.state === "AWAITING_ACCEPTANCE") return wait("owner_acceptance", owner(h.decisionId), h.updatedAt, null);
  if (h.state === "BLOCKED") return blockedWait(h);
  return admissionWait(f, h);
}

// A CEO Chat answer not admitted yet, with no work held: the employee waits for it to be.
function conversationWait(c: ConversationFacts): Waiting {
  return wait("queued_admission", { kind: "capacity", code: null }, c.since, c.waitingReason);
}

// The 0.8.1 word, kept for its readers, derived from the state: `working` is executing and nothing else.
const LABEL_OF: Record<WaitReason, WorkLabel> = {
  queued_admission: "waiting_resources",
  employee_running: "waiting_resources",
  previous_attempt: "waiting_resources",
  unschedulable: "waiting_resources",
  between_attempts: "waiting_resources",
  subordinates: "waiting_team",
  manager_review: "waiting_review",
  owner_acceptance: "waiting_review",
  information_lead: "waiting_info",
  information_owner: "waiting_info",
  failed_attempt: "waiting_info",
  paused: "paused",
  suspended: "paused",
  recovering: "reconciling",
  cancelling: "cancelling",
  desk_publication: "waiting_resources",
};

function idleAvailability(notReady: string | null): "available" | "ineligible" {
  return notReady === null ? "available" : "ineligible";
}

export function operationalStatusOf(f: OperationalFacts, now: number = Date.now()): OperationalCard {
  const notReady = notReadyReasonOf(f.readiness, now);
  const held = f.held;
  const warning = held !== null && !f.readiness.connection.ready ? `${f.readiness.name}'s AI connection cannot run work now: ${clause(f.readiness.connection.reason, "no reason given")}. New attempts wait.` : null;
  const base = { part: held?.part ?? false, queue: f.queue, connectionWarning: warning };
  const activity = activityOf(f);
  // Answering with no tool holds no work: whether it could take some is the claim path's answer, as for anyone idle.
  if (activity !== null) return { ...base, state: "executing", activity, waiting: null, label: "working", availability: held !== null ? "busy" : idleAvailability(notReady), notReadyReason: held !== null ? null : notReady };
  if (held !== null) {
    const waiting = heldWait(f, held);
    return { ...base, state: "waiting", activity: null, waiting, label: LABEL_OF[waiting.reason], availability: "busy", notReadyReason: null };
  }
  if (f.conversation !== null) return { ...base, state: "waiting", activity: null, waiting: conversationWait(f.conversation), label: "waiting_resources", availability: idleAvailability(notReady), notReadyReason: notReady };
  if (notReady !== null) return { ...base, state: "not_ready", activity: null, waiting: null, label: "not_ready", availability: "ineligible", notReadyReason: notReady };
  return { ...base, state: "available", activity: null, waiting: null, label: "ready", availability: "available", notReadyReason: null };
}
