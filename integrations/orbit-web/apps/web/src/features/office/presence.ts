// WHAT AN EMPLOYEE IS DOING, IN ONE VOCABULARY (0.8.2). Every surface of the Office -- a card, a list row, a desk on the
// floor, the spotlight, a dialog, the pulse -- says an employee's state through this one mapping of the operational
// status the API derives from records (EmployeeCard.operational). Nothing here guesses from a 0.8.1 work label, a place
// on the floor or a timer: `executing` is a live run and nothing else, a wait always says why and who it waits for, and
// only a wait on the OWNER is the owner's to act on.
import { tokens } from "@fluentui/react-components";
import type { ActivityKind, EmployeeCard, OperationalState, Responsible, ResponsibleKind, WaitReason } from "@orbit-web/contracts";
import { t, type MessageKey } from "../../i18n";

export type PresenceKind = OperationalState;
export type PresenceTone = "brand" | "important" | "informative" | "warning" | "subtle" | "success" | "danger";

export interface Presence {
  kind: PresenceKind;
  // The state in one word -- Executing, Waiting, Available, Not ready -- as a filter and a count say it.
  word: string;
  // What it does, or why it waits, in a few words: "Reviewing its team's parts", "Waiting for its lead's review".
  label: string;
  // Who must act for a wait to end, by name ("Minh", "Lan, Oanh", "you", "capacity", "Orbit"); null when nothing waits.
  who: string | null;
  responsible: Responsible | null;
  // The owner is the one who must act (a decision, an answer, an acceptance of theirs).
  ownerActs: boolean;
  tone: PresenceTone;
  // Since when, as the engine recorded it (a run's start, a wait's start); null when it keeps no time.
  since: string | null;
  // The engine's own words (an admission's reason, a block's reason), or why the employee is not ready.
  detail: string | null;
}

const WORD: Record<PresenceKind, MessageKey> = {
  executing: "office.presence.state.executing",
  waiting: "office.presence.state.waiting",
  available: "office.presence.state.available",
  not_ready: "office.presence.state.not_ready",
};

// The state in one word, as a filter, a count and a badge say it.
export const stateWord = (state: OperationalState): string => t(WORD[state]);

const ACTIVITY: Record<ActivityKind, MessageKey> = {
  work: "office.presence.activity.work",
  review: "office.presence.activity.review",
  answer: "office.presence.activity.answer",
  conversation: "office.presence.activity.conversation",
};

const WAIT: Record<WaitReason, MessageKey> = {
  queued_admission: "office.presence.wait.queued_admission",
  employee_running: "office.presence.wait.employee_running",
  unschedulable: "office.presence.wait.unschedulable",
  between_attempts: "office.presence.wait.between_attempts",
  subordinates: "office.presence.wait.subordinates",
  manager_review: "office.presence.wait.manager_review",
  owner_acceptance: "office.presence.wait.owner_acceptance",
  information_lead: "office.presence.wait.information_lead",
  information_owner: "office.presence.wait.information_owner",
  failed_attempt: "office.presence.wait.failed_attempt",
  paused: "office.presence.wait.paused",
  recovering: "office.presence.wait.recovering",
  cancelling: "office.presence.wait.cancelling",
  suspended: "office.presence.wait.suspended",
};

// Who a count of waits is for, as a heading says it.
export const RESPONSIBLE_WORD: Record<ResponsibleKind, MessageKey> = {
  owner: "office.presence.responsibleKind.owner",
  employee: "office.presence.responsibleKind.employee",
  team: "office.presence.responsibleKind.team",
  capacity: "office.presence.responsibleKind.capacity",
  orbit: "office.presence.responsibleKind.orbit",
};

// The party a wait is for, by name.
export function whoOf(r: Responsible): string {
  if (r.kind === "owner") return t("office.presence.who.owner");
  if (r.kind === "employee") return r.name;
  if (r.kind === "team") return r.employees.length > 0 ? r.employees.map((x) => x.name).join(", ") : t("office.presence.who.team");
  if (r.kind === "capacity") return t("office.presence.who.capacity");
  return t("office.presence.who.orbit");
}

// A wait on a person is said with its tone: the owner's is important, a colleague's or the team's informative, capacity
// a warning, Orbit's own (an attempt being started, recovered or stopped) and a pause or suspension subtle.
function waitTone(reason: WaitReason, r: Responsible): PresenceTone {
  if (reason === "paused" || reason === "suspended") return "subtle";
  if (reason === "unschedulable" || reason === "failed_attempt") return "danger";
  if (r.kind === "owner") return "important";
  if (r.kind === "employee" || r.kind === "team") return "informative";
  if (r.kind === "capacity") return "warning";
  return "subtle";
}

export function presenceOf(e: EmployeeCard): Presence {
  const o = e.operational;
  const word = t(WORD[o.state]);
  if (o.activity !== null) return { kind: "executing", word, label: t(ACTIVITY[o.activity.kind]), who: null, responsible: null, ownerActs: false, tone: "brand", since: o.activity.since, detail: null };
  if (o.waiting !== null) {
    const w = o.waiting;
    return { kind: "waiting", word, label: t(WAIT[w.reason]), who: whoOf(w.responsible), responsible: w.responsible, ownerActs: w.responsible.kind === "owner", tone: waitTone(w.reason, w.responsible), since: w.since, detail: w.detail };
  }
  if (o.state === "not_ready") return { kind: "not_ready", word, label: word, who: null, responsible: null, ownerActs: false, tone: "danger", since: null, detail: e.notReadyReason };
  return { kind: "available", word, label: word, who: null, responsible: null, ownerActs: false, tone: "success", since: null, detail: null };
}

// The whole of it as one sentence: "Waiting for its lead's review (Minh)", "Reviewing its team's parts", "Available".
// A wait on the owner, on capacity or on Orbit already says who in its words; one on a person names them.
export function presenceSentence(p: Presence): string {
  if (p.kind !== "waiting" || p.responsible === null) return p.kind === "not_ready" && p.detail ? t("office.presence.notReadyBecause", { reason: p.detail }) : p.label;
  return p.responsible.kind === "employee" || (p.responsible.kind === "team" && p.responsible.employees.length > 0) ? t("office.presence.waitsOn", { label: p.label, who: p.who ?? "" }) : p.label;
}

const TONE_COLOR: Record<PresenceTone, string> = {
  brand: tokens.colorBrandForeground1,
  important: tokens.colorPaletteBerryForeground1,
  informative: tokens.colorPaletteBlueForeground2,
  warning: tokens.colorPaletteDarkOrangeForeground1,
  subtle: tokens.colorNeutralForeground3,
  success: tokens.colorPaletteGreenForeground1,
  danger: tokens.colorPaletteRedForeground1,
};

export const presenceColor = (p: Presence): string => TONE_COLOR[p.tone];

// What the floor draws for a presence (its pose and desk lamp): the same state, never a different one.
export type DeskPose = "working" | "ready" | "waiting" | "paused" | "offline";

export function deskPoseOf(p: Presence): DeskPose {
  if (p.kind === "executing") return "working";
  if (p.kind === "available") return "ready";
  if (p.kind === "not_ready") return "offline";
  return p.tone === "subtle" && p.responsible?.kind !== "orbit" ? "paused" : "waiting";
}

// Whether an employee needs a person's attention: a decision or an answer of the owner's, an attempt that failed, work
// that cannot start as configured, an employee not ready, or a connection that cannot run its next attempt. A pause or
// a suspension the owner chose is the owner's own hold, not something new to act on; a colleague's review, a team still
// working, capacity and Orbit's own work are not the owner's to act on at all.
export function needsAttention(e: EmployeeCard): boolean {
  const p = presenceOf(e);
  return (p.ownerActs && p.tone !== "subtle") || p.kind === "not_ready" || p.tone === "danger" || e.connectionWarning !== null;
}
