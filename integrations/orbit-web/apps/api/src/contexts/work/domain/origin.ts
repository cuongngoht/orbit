// WHERE A MISSION CAME FROM (0.8.2): who or what gave it -- a person, a schedule's occurrence, the owner's CEO
// conversation, an external system's request, a trigger rule -- kept on the mission itself (its origin kind, the record that made it, the reference an external system
// gave it, how many automated steps led to it, the template revision it was made from), so whatever acts on its outcome
// reads one fact. A mission made before 0.8.2 has no origin kind: it reads as a schedule's when a schedule made it, else
// as a person's.
import type { MissionOriginKind, MissionOriginView } from "@orbit-web/contracts";

export type MissionOrigin =
  | { kind: "person" }
  | { kind: "schedule"; scheduleId: string; occurrenceId: string }
  | { kind: "ceo_chat"; conversationId: string }
  // (0.8.2) An external system's request through the Enterprise API: its service account (the record a reference is
  // unique for), the request, and the reference the external system knows it by.
  | { kind: "enterprise"; serviceAccountId: string; requestId: string; externalRef: string | null }
  // (0.8.2) A trigger rule that matched an event: the rule (the record a reference is unique for, so one rule makes one
  // mission of one event), its execution, the event (the reference), the automation grant it started under, and how many
  // automated steps led to the event.
  | { kind: "trigger"; ruleId: string; executionId: string; eventId: string; grantId: string; causalDepth: number }
  // (0.8.2) An objective's accepted work proposal: the objective (origin_ref) and the proposal (external_ref, unique
  // for that objective so one proposal never makes two missions).
  | { kind: "objective"; objectiveId: string; proposalId: string }
  // (0.9.1) What an employee looks after: the responsibility (origin_ref), and what it found (external_ref, unique for that
  // responsibility: what was found once begins one mission), and how many automated steps led to that. Whether it began by
  // itself or a person had it run once, the work is its employee's own: done apart from what they were given.
  | { kind: "responsibility"; responsibilityId: string; occurrenceId: string; causalDepth: number }
  // (0.9.1) The result of such work, checked by a colleague who had no part in it: the mission it is of (origin_ref), and the
  // one time it is asked of them (external_ref). Theirs to do apart from what they were given, as that work was.
  | { kind: "check"; missionId: string; askedAs: string; causalDepth: number };

export const BY_A_PERSON: MissionOrigin = { kind: "person" };

// A mission is a person's only when the account's owner gives it: whatever else gives one (a schedule, an automation, an
// external system) says where it came from, so what acts on its outcome is never told a person asked.
export const originFits = (o: MissionOrigin, principalKind: string): boolean => o.kind !== "person" || principalKind === "owner";

// Work nobody gave in person, nor by a standing instruction of the owner's (a schedule), nor in the owner's CEO
// conversation: an external system's or an automation's, or what an employee began by itself. Such work waits for no person
// -- so none of it goes to an employee a security incident holds for a person's review.
export const AUTOMATED_ORIGIN_KINDS: readonly MissionOriginKind[] = ["enterprise", "trigger", "responsibility", "check"];
export const isAutomated = (o: MissionOrigin): boolean => AUTOMATED_ORIGIN_KINDS.includes(o.kind);

// (0.9.1) Work that is held to the yes of a responsibility, and done apart from what its employee was given: what they began by
// themselves, and a colleague's check of what came of that.
export const HELD_TO_A_YES: readonly MissionOriginKind[] = ["responsibility", "check"];
export const isHeldToAYes = (o: Pick<MissionOrigin, "kind">): boolean => HELD_TO_A_YES.includes(o.kind);

// The template revision a mission was made from.
export interface TemplatePin {
  id: string;
  revision: number;
}

// What a mission keeps of where it came from.
export interface OriginRecord {
  kind: MissionOriginKind;
  // The record that made it: its schedule, its CEO conversation (null: a person's).
  ref: string | null;
  // The reference an external system gave it, unique for its origin (null: none).
  externalRef: string | null;
  causalDepth: number;
  template: TemplatePin | null;
  // A schedule's mission: the schedule and the occurrence that made it.
  scheduleId: string | null;
  occurrenceId: string | null;
}

export function originRecord(o: MissionOrigin, template: TemplatePin | null = null): OriginRecord {
  const none = { externalRef: null, causalDepth: 0, template, scheduleId: null, occurrenceId: null };
  if (o.kind === "schedule") return { ...none, kind: "schedule", ref: o.scheduleId, scheduleId: o.scheduleId, occurrenceId: o.occurrenceId };
  if (o.kind === "ceo_chat") return { ...none, kind: "ceo_chat", ref: o.conversationId };
  if (o.kind === "enterprise") return { ...none, kind: "enterprise", ref: o.serviceAccountId, externalRef: o.externalRef };
  if (o.kind === "trigger") return { ...none, kind: "trigger", ref: o.ruleId, externalRef: o.eventId, causalDepth: o.causalDepth };
  if (o.kind === "objective") return { ...none, kind: "objective", ref: o.objectiveId, externalRef: o.proposalId };
  if (o.kind === "responsibility") return { ...none, kind: "responsibility", ref: o.responsibilityId, externalRef: o.occurrenceId, causalDepth: o.causalDepth };
  if (o.kind === "check") return { ...none, kind: "check", ref: o.missionId, externalRef: o.askedAs, causalDepth: o.causalDepth };
  return { ...none, kind: "person", ref: null };
}

// A stored mission's origin, as its columns keep it: its own -- or, made before 0.8.2 (no origin kind), a schedule's when
// a schedule made it, else a person's.
export function storedOrigin(c: { kind: string | null; ref: string | null; externalRef: string | null; causalDepth: number; templateId: string | null; templateRevision: number | null; scheduleId: string | null; occurrenceId: string | null }): OriginRecord {
  const before = c.kind === null;
  return {
    kind: before ? (c.scheduleId !== null ? "schedule" : "person") : (c.kind as MissionOriginKind),
    ref: before ? c.scheduleId : c.ref,
    externalRef: c.externalRef,
    causalDepth: c.causalDepth,
    template: c.templateId === null || c.templateRevision === null ? null : { id: c.templateId, revision: c.templateRevision },
    scheduleId: c.scheduleId,
    occurrenceId: c.occurrenceId,
  };
}

export const originView = (o: OriginRecord): MissionOriginView => ({ kind: o.kind, ref: o.ref, externalRef: o.externalRef, template: o.template, causalDepth: o.causalDepth });
