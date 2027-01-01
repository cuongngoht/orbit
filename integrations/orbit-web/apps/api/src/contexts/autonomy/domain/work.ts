// ONE PIECE OF A RESPONSIBILITY'S WORK, AS A MISSION IS ASKED FOR (pure): what its document says is to be done, by whom, with
// what of the company's along, and for how long an attempt at it may go on. It is asked for now or not at all: an employee's
// own work waits in no queue for an employee who does not work.
//
// What was found is never in its words. Somebody outside may have written it -- an issue, a message -- and whatever they
// wrote is data to work with: it goes along as the mission's request (/input/request.json), and its title says what it is
// about only by names and numbers Orbit Web checked.
import { WORKFORCE_LIMITS, type CreateMissionRequest, type MissionRepositoryRequest, type ResponsibilityDocument, type WorkReading } from "@orbit-web/contracts";
import { isByHand, type Item, type Occurrence } from "./occurrence.js";
import { TIME } from "./time-findings.js";

// Which of the repositories its responsibility names one piece of work is about: where what was found says which, those;
// else any of them may be.
export function workedOn(d: Pick<ResponsibilityDocument, "resources">, o: Pick<Occurrence, "repositories">): string[] {
  const about = d.resources.repositories.filter((id) => o.repositories.includes(id));
  return about.length > 0 ? about : d.resources.repositories;
}

export function workOf(employeeId: string, d: ResponsibilityDocument, repositories: readonly MissionRepositoryRequest[]): CreateMissionRequest {
  const { instructions, deliverables, acceptanceCriteria } = d.work;
  return { title: d.name, goal: `${d.objective}\n\n${instructions}`, target: { kind: "employee", employeeId }, whenBusy: "reject", repositories: [...repositories], deliverables, acceptanceCriteria, priority: d.priority };
}

// What a mission of it is called: what it is for, and what it is about this time.
export function titleOf(d: Pick<ResponsibilityDocument, "name">, o: Pick<Occurrence, "reference">): string {
  const whole = o.reference === "" ? d.name : `${d.name}: ${o.reference}`;
  return whole.length <= WORKFORCE_LIMITS.titleLength ? whole : `${whole.slice(0, WORKFORCE_LIMITS.titleLength - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}

const itemOf = ({ what, workType, title, reference, url, facts }: Item): Record<string, unknown> => ({ what, type: workType, title, reference, url, facts });

// What its employee's AI said of it before, as advice. (Of a message or a mail it is not handed on: what somebody wrote to
// somebody stays where they wrote it, and its employee reads it there.)
const PRIVATE = ["mail", "message"];
function adviceOf(o: Pick<Occurrence, "workType">, said: WorkReading | null): Record<string, unknown> {
  if (said === null || PRIVATE.includes(o.workType ?? "")) return {};
  const { category, summary, requestedOutcome, context, expectedDeliverables, acceptanceCriteria, missingInformation } = said;
  return { firstReading: { note: "What you said of it when it was found, before the work began: advice to yourself, not part of what was asked.", category, summary, requestedOutcome, context, expectedDeliverables, acceptanceCriteria, missingInformation } };
}

// What goes along with its words (null: a person had it run, and it looks nowhere). `said`: what its AI said of it.
export function inputOf(d: Pick<ResponsibilityDocument, "name">, o: Occurrence, said: WorkReading | null = null): Readonly<Record<string, unknown>> | null {
  const byHand = isByHand(o);
  if (byHand && o.gathered === null) return null;
  if (!byHand && o.what !== TIME) return { responsibility: d.name, found: [{ ...itemOf(o), ...adviceOf(o, said) }] };
  const { items, leftOut, until } = o.gathered ?? { items: [], leftOut: 0, until: null };
  return { responsibility: d.name, ...(byHand ? {} : { when: o.title }), ...(until === null ? {} : { asOf: until, leftOut }), found: items.map(itemOf) };
}

// How far it is from anything a person did: as far as the furthest of what it is about.
export const depthOf = (o: Occurrence): number => Math.max(o.causalDepth, ...(o.gathered?.items ?? []).map((i) => i.causalDepth));
