// LIFECYCLE AND OWNER MODERATION RULES FOR EMPLOYEE EXPERIENCE (0.8.2, P6-4): pure.
// An employee's experience moves through its states only along allowed paths:
//   - Owner quarantine: published | active -> quarantined (note removed from desk, no longer recalled)
//   - Owner retire: accepted | published | active | quarantined -> retired (permanent; desk file removed)
//   - Owner restore: quarantined -> accepted ONLY when the employee is still employed, its desk is neither frozen nor
//     deleted, and every grant the note rests on still stands; from accepted it runs through experience.publish again
//     (policy check + digest-verified desk write).
//   - Lifecycle departure / desk deletion: accepted | published | active -> retired.
import type { ExperienceState } from "@orbit-web/contracts";
import { restsOnRevoked } from "./publication.js";

export const EXPERIENCE_QUARANTINABLE: readonly ExperienceState[] = ["published", "active"];
export const EXPERIENCE_RETIRABLE: readonly ExperienceState[] = ["accepted", "published", "active", "quarantined"];
export const EXPERIENCE_RESTORABLE: readonly ExperienceState[] = ["quarantined"];
export const EXPERIENCE_OPEN_STATES: readonly ExperienceState[] = ["accepted", "published", "active"];

const LEFT = new Set(["archived", "deleted"]);

export const canQuarantine = (state: string): boolean => (EXPERIENCE_QUARANTINABLE as readonly string[]).includes(state);
export const canRetire = (state: string): boolean => (EXPERIENCE_RETIRABLE as readonly string[]).includes(state);
export const canRestore = (state: string): boolean => (EXPERIENCE_RESTORABLE as readonly string[]).includes(state);

export const EMPLOYEE_LEFT_RETIRED = "Its employee left: the note is retired.";
export const EMPLOYEE_LEFT_BEFORE_KEPT = "Its employee left before it was kept.";
export const DESK_DELETED_RETIRED = "Its employee's desk was deleted: the note is retired.";
export const DESK_DELETED_BEFORE_KEPT = "Its employee's desk was deleted before it was kept.";
export const DESK_FROZEN_RETIRED = "Its employee's desk is frozen: it was not kept.";

export const ownerQuarantineReason = (reason: string): string => `Quarantined by a person of the account: ${reason}`;
export const ownerRetireReason = (reason: string): string => `Retired by a person of the account: ${reason}`;
export const ownerRestoreReason = (reason: string): string => `Restored by a person of the account: ${reason}`;

export interface RestoreFacts {
  state: string;
  employment: string | null;
  sandbox: string | null;
  ungranted: readonly string[];
}

export type RestoreCheck = { ok: true } | { ok: false; code: string; message: string };

export function checkRestore(f: RestoreFacts): RestoreCheck {
  if (!canRestore(f.state)) return { ok: false, code: "experience_not_restorable", message: `Only a quarantined note can be restored (this note is ${f.state}).` };
  if (f.employment === null || LEFT.has(f.employment)) return { ok: false, code: "employee_left", message: "Its employee left: a note of a former employee cannot be restored." };
  if (f.sandbox === null || f.sandbox === "DELETING" || f.sandbox === "DELETED") return { ok: false, code: "desk_deleted", message: "Its employee's desk was deleted: the note cannot be restored." };
  if (f.sandbox === "ARCHIVED") return { ok: false, code: "desk_frozen", message: "Its employee's desk is frozen: the note cannot be restored." };
  if (f.ungranted.length > 0) return { ok: false, code: "grants_not_held", message: restsOnRevoked(f.ungranted) };
  return { ok: true };
}

export function departureReason(employment: string | null, sandbox: string | null, state: string = "active"): string | null {
  const unkept = state === "accepted";
  if (employment === null || LEFT.has(employment)) return unkept ? EMPLOYEE_LEFT_BEFORE_KEPT : EMPLOYEE_LEFT_RETIRED;
  if (sandbox === null || sandbox === "DELETING" || sandbox === "DELETED") return unkept ? DESK_DELETED_BEFORE_KEPT : DESK_DELETED_RETIRED;
  if (sandbox === "ARCHIVED") return DESK_FROZEN_RETIRED;
  return null;
}
