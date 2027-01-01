// WHAT A RESPONSIBILITY'S WORK IS FOR, IN ONE NAME (pure). Two pieces of work are one where they are about the same thing, in
// the same round of it, for the same purpose: who investigates a bug, who checks its correction and who reviews the change
// do three things, and two who investigate it do one of them twice.
//
//   - Of a kind that says what its work is for, the purpose is that kind, whoever has it and whatever its result is called.
//   - Of one that does not -- a report of something, an eye on it, whatever its owner describes in their own words -- it is
//     what it is to come to, and what it hands in.
//   - Where its owner asked for an independent look (`independent`), it is its own alone: nobody else's work stands for it.
import type { ResponsibilityDocument, ResponsibilityKind, ResponsibilitySource } from "@orbit-web/contracts";

export type Hash = (v: unknown) => string;

const SAYS_LITTLE: readonly ResponsibilityKind[] = ["report", "monitor", "custom"];
const said = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

// (`hash`: nothing here makes one.)
export function purposeOf(r: { id: string; document: Pick<ResponsibilityDocument, "kind" | "independent" | "objective" | "work"> }, hash: Hash): string {
  const { kind, independent, objective, work } = r.document;
  if (independent) return `${kind}/${r.id}`;
  return SAYS_LITTLE.includes(kind) ? `${kind}/${hash({ objective: said(objective), deliverables: work.deliverables.map((d) => said(d.name)).sort() })}` : kind;
}

// Where work is given several things to do about, whether it does something with each of them: then what somebody is at
// already is not among them. (A report is of everything there is, and so is keeping an eye on it or asking after it: those
// are given all of it, whoever is at what.)
const DOES: readonly ResponsibilityKind[] = ["investigate", "review", "verify", "research", "maintenance", "customer_support", "business_analysis"];
export const doesEach = (kind: ResponsibilityKind): boolean => DOES.includes(kind);

// What a person or a rule gave somebody to do about a thing says nowhere what it is for in these words. It stands for what
// would be done with the thing itself, and of a pull request for its review -- never for a check of what was done with it, a
// report of it, or an eye on it.
const WITH_IT: readonly ResponsibilityKind[] = ["investigate", "research", "maintenance", "customer_support", "business_analysis", "custom"];
export const isDoneWithIt = (kind: ResponsibilityKind, workType: string | null): boolean => WITH_IT.includes(kind) || (kind === "review" && workType === "pull_request");

// One responsibility, and whose it is, beside another of the same purpose.
export interface Beside {
  employeeId: string;
  document: Pick<ResponsibilityDocument, "kind" | "trigger" | "sources" | "workTypes">;
}
const meet = <T>(a: readonly T[], b: readonly T[]): boolean => a.some((x) => b.includes(x));
// (Of Orbit Web itself two employees see the same where either looks beyond their own work.)
function lookAtTheSame(a: ResponsibilitySource, b: ResponsibilitySource, oneEmployee: boolean): boolean {
  if (a.kind === "orbit" || b.kind === "orbit") return a.kind === b.kind && (oneEmployee || (a.kind === "orbit" && a.reach !== "own") || (b.kind === "orbit" && b.reach !== "own"));
  if (meet(a.repositories, b.repositories)) return true;
  return a.kind === "event_source" && b.kind === "event_source" && a.sourceId === b.sourceId && (a.repositories.length === 0 || b.repositories.length === 0);
}
const leavesOut = ({ document: d }: Beside): boolean => d.trigger.kind === "event" || d.trigger.kind === "condition" || doesEach(d.kind);
// Whether two that are for the same look for it in the same place: what one of them has begun, the other leaves to it.
export function shareTheirWork(a: Beside, b: Beside): boolean {
  const kinds = a.document.workTypes.length === 0 || b.document.workTypes.length === 0 || meet(a.document.workTypes, b.document.workTypes);
  return kinds && leavesOut(a) && leavesOut(b) && a.document.sources.some((x) => b.document.sources.some((y) => lookAtTheSame(x, y, a.employeeId === b.employeeId)));
}
