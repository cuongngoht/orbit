// WHETHER A NOTE A PERSON ACCEPTED MAY BE KEPT (Employee intelligence, 0.8.2): pure. A note taken with the hand-in its
// mission's owner accepted is written into its employee's desk -- what that employee recalls from then on -- only while
//   - its employee is still employed (neither archived nor deleted) and its desk can take it: READY, it is written now;
//     being provisioned or failed, later; archived (frozen), being deleted or deleted, never;
//   - no note of that employee with the same name, accepted after it, is already kept -- that one replaced it;
//   - everything it rests on is still granted to its employee (a grant revoked or run out since: it is quarantined, for
//     a person to look at);
// and the account's policy lets it (`intelligence.promote`, asked last): anything but allow retires it, with that
// decision. Nothing asks a person to approve one, so a policy asking for an approval retires it too.
// Each check that fails says why, in words a person reads on the note.

export type Standing = { kind: "go" } | { kind: "wait"; why: string } | { kind: "end"; state: "retired" | "quarantined"; reason: string };

export interface PublicationFacts {
  // The employee's employment (null: no such employee).
  employment: string | null;
  // Its sandbox's state (null: it has none).
  sandbox: string | null;
  // A note of the same employee and name, accepted after this one, that is kept (its id), or null.
  newerKept: string | null;
  // What the note rests on that its employee is not let use now (grant-use scopes).
  ungranted: readonly string[];
}

const REASON_CHARS = 2000;
const LEFT = new Set(["archived", "deleted"]);

const ended = (state: "retired" | "quarantined", reason: string): Standing => ({ kind: "end", state, reason });

// The scopes named, as many as a reason holds, then how many more.
export function scopesText(scopes: readonly string[], room = REASON_CHARS - 120): string {
  const named: string[] = [];
  let used = 0;
  for (const s of scopes) {
    if (used + s.length + 2 > room) break;
    named.push(s);
    used += s.length + 2;
  }
  const more = scopes.length - named.length;
  return more > 0 ? `${named.join(", ")} (and ${more} more)` : named.join(", ");
}

// What the note's employee, its desk and the notes kept beside it make of it now. `written`: its file was written and read
// back already -- a desk that became unready since holds it all the same, so it does not wait.
export function standingOf(f: PublicationFacts, written = false): Standing {
  if (f.employment === null || LEFT.has(f.employment)) return ended("retired", "Its employee left before it was kept.");
  if (f.sandbox === null || f.sandbox === "DELETING" || f.sandbox === "DELETED") return ended("retired", "Its employee's desk was deleted before it was kept.");
  if (f.sandbox === "ARCHIVED") return ended("retired", "Its employee's desk is frozen: it was not kept.");
  if (!written && f.sandbox !== "READY") return { kind: "wait", why: `its employee's sandbox is ${f.sandbox}` };
  if (f.newerKept !== null) return ended("retired", `A note of the same name accepted after it (${f.newerKept}) is kept instead.`);
  if (f.ungranted.length > 0) return ended("quarantined", restsOnRevoked(f.ungranted));
  return { kind: "go" };
}

// The account's policy on keeping it: allowed, it goes; anything else ends it, saying which decision.
export function promotion(verdict: string, reasonCodes: readonly string[], decisionId: string): Standing {
  if (verdict === "allow") return { kind: "go" };
  if (verdict === "deny") return ended("retired", `The account's policy in effect does not let it become what its employee recalls (${reasonCodes.join(", ") || "deny"}; decision ${decisionId}).`);
  return ended("retired", `The account's policy asks a person to approve keeping it, and nothing asks one for that: it was not kept (approval_unsupported; decision ${decisionId}).`);
}

// Why a desk that answered, but did not take it, ends it.
export function refusedBy(refusal: "quota" | "frozen"): string {
  return refusal === "quota" ? "Its employee's desk had no room for it: it was not kept." : "Its employee's desk is frozen (its employee was archived): it was not kept.";
}

// Why a write Orbit Web gave up on ends it.
export function gaveUp(why: string): string {
  const all = `Orbit Web could not write it into its employee's desk: ${why}`;
  return all.length <= REASON_CHARS ? all : `${all.slice(0, REASON_CHARS - 1)}…`;
}

// Why a note is quarantined: what it rests on is no longer granted to its employee (before it was kept, or as it is
// recalled).
export const restsOnRevoked = (scopes: readonly string[]): string => `It rests on what its employee is no longer let use: ${scopesText(scopes)}.`;

// Why a kept note is no longer recalled: its file in its employee's desk is gone, or is not what was kept.
export const FILE_MISSING = "Its file is missing from its employee's desk: it is no longer recalled.";
export const FILE_DIFFERS = "Its file in its employee's desk is not what was kept (its digest differs): it is no longer recalled.";

export const WRITTEN = "Written into its employee's desk, and read back by its digest.";
export const KEPT = "Kept: its employee recalls it from now on.";
export const replacedBy = (id: string): string => `Replaced by a note of the same name accepted after it (${id}).`;
