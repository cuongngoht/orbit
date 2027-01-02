// ONE PIECE OF A RESPONSIBILITY'S WORK, AS A MISSION IS ASKED FOR (pure): what its document says is to be done, by whom, with
// what of the company's along, and for how long an attempt at it may go on. It is asked for now or not at all: an employee's
// own work waits in no queue for an employee who does not work.
//
// What was found is never in its words. Somebody outside may have written it -- an issue, a message -- and whatever they
// wrote is data to work with: it goes along as the mission's request (/input/request.json), and its title says what it is
// about only by names and numbers Orbit Web checked.
import { PREPARED_REQUIREMENT, PREPARED_REQUIREMENT_FORM, WORKFORCE_LIMITS, type CreateMissionRequest, type MissionRepositoryRequest, type ResponsibilityDocument, type WorkReading } from "@orbit-web/contracts";
import { failureOf } from "./failures.js";
import { nameOf } from "./listens.js";
import { isByHand, isOneThing, type Item, type Occurrence } from "./occurrence.js";
import { doesEach } from "./purpose.js";

// Which of the repositories its responsibility names one piece of work is about: where what was found says which, those;
// else any of them may be.
export function workedOn(d: Pick<ResponsibilityDocument, "resources">, o: Pick<Occurrence, "repositories">): string[] {
  const about = d.resources.repositories.filter((id) => o.repositories.includes(id));
  return about.length > 0 ? about : d.resources.repositories;
}

// What somebody has to be let read to do this one piece of it: where this was found, in the repositories it is about -- or all
// that its responsibility watches, where whatever there was is its work.
export function toBeRead(d: ResponsibilityDocument, o: Pick<Occurrence, "what" | "source" | "repositories">): ResponsibilityDocument {
  const sources = isOneThing(o) ? d.sources.filter((s) => nameOf(s) === o.source).map((s) => (s.kind === "orbit" || o.repositories.length === 0 ? s : { ...s, repositories: o.repositories })) : d.sources;
  return { ...d, sources, resources: { ...d.resources, repositories: workedOn(d, o) } };
}

// (Where it comes among everything else is not part of what it is, and of no approval of it: a person moves that whenever they
// like.)
export function workOf(employeeId: string, d: ResponsibilityDocument, repositories: readonly MissionRepositoryRequest[]): Omit<CreateMissionRequest, "priority"> {
  const { instructions, deliverables, acceptanceCriteria } = d.work;
  // (Where a requirement is to be prepared, its employee is told what one looks like: it is held to that when it is handed in.)
  const form = deliverables.some((x) => x.name === PREPARED_REQUIREMENT) ? `\n\n${PREPARED_REQUIREMENT_FORM}` : "";
  return { title: d.name, goal: `${d.objective}\n\n${instructions}${form}`, target: { kind: "employee", employeeId }, whenBusy: "reject", repositories: [...repositories], deliverables, acceptanceCriteria };
}
export const priorityOf = (d: Pick<ResponsibilityDocument, "priority">, o: Pick<Occurrence, "priority">): number => o.priority ?? d.priority;

// How its first attempt stands among everything of the account that waits to run: before all of it, where a person marked it
// as critical; like anything somebody gave, where a person had it run, or it waited for days; else last (null), since nobody
// waits for it.
export type Pressing = "critical" | "asked" | null;
export const pressingOf = (d: Pick<ResponsibilityDocument, "critical">, o: Pick<Occurrence, "what">, waitedLong = false): Pressing => (d.critical ? "critical" : isByHand(o) || waitedLong ? "asked" : null);

// The things its work does something with, so that nobody else does the same with them meanwhile: of a check that failed, what
// went wrong in it as well, which fails others.
export function worksOn(d: Pick<ResponsibilityDocument, "kind">, o: Occurrence): Pick<Item, "subject" | "round">[] {
  if (!isOneThing(o)) return doesEach(d.kind) ? (o.gathered?.items ?? []) : [];
  const failure = failureOf(o);
  return failure === null ? [o] : [o, { subject: failure, round: o.round }];
}

// What a mission of it is called: what it is for, and what it is about this time.
export function titleOf(d: Pick<ResponsibilityDocument, "name">, o: Pick<Occurrence, "reference">): string {
  const whole = o.reference === "" ? d.name : `${d.name}: ${o.reference}`;
  return whole.length <= WORKFORCE_LIMITS.titleLength ? whole : `${whole.slice(0, WORKFORCE_LIMITS.titleLength - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}

// (Something it was given among others before, and is still there just as it was: whether that was to be is its to find out.)
const itemOf = ({ what, workType, title, reference, url, facts, before }: Item): Record<string, unknown> => ({ what, type: workType, title, reference, url, facts, ...(before === undefined ? {} : { givenBefore: before }) });
// What of it is somebody else's now.
const othersOf = (taken: readonly string[]): Record<string, unknown> => (taken.length === 0 ? {} : { others: { note: "Somebody is at work on these for the same purpose, or did it already: they are not yours to do.", things: taken } });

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
  if (isOneThing(o)) return { responsibility: d.name, found: [{ ...itemOf(o), ...adviceOf(o, said) }] };
  const { items, leftOut, until, taken } = o.gathered ?? { items: [], leftOut: 0, until: null, taken: [] };
  return { responsibility: d.name, ...(byHand ? {} : { when: o.title }), ...(until === null ? {} : { asOf: until, leftOut }), found: items.map(itemOf), ...othersOf(taken) };
}

// How far it is from anything a person did: as far as the furthest of what it is about.
export const depthOf = (o: Occurrence): number => Math.max(o.causalDepth, ...(o.gathered?.items ?? []).map((i) => i.causalDepth));
