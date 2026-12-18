// WHAT AN INTERNAL SOURCE TAKES OF ORBIT WEB'S OWN FACTS (0.8.2, pure): a fact of the account's own work, read as an
// incoming event of its internal sources.
//
//   - its id is the fact's own (the journal's), so a fact delivered again is the same event;
//   - its fields are what the fact says of the work -- ids, revisions, digests, where it came from -- and never a word of
//     the work itself: no title, goal, hand-in summary or file;
//   - its causal depth is ONE MORE than the mission's own, so missions that each start from the completion of the one
//     before end where any chain of automation does (AUTOMATION_LIMITS.maxCausalDepth); a depth the fact does not state
//     is taken as past it -- a chain whose length is not known is not continued.
import { AUTOMATION_LIMITS, type InternalEventType } from "@orbit-web/contracts";

export type FactValue = string | number | boolean | null;

// A fact of the account's journal, as the dispatcher hands it over.
export interface InternalFact {
  id: string;
  type: string;
  occurredAt: string;
  correlationId: string;
  aggregateType: string;
  aggregateId: string;
  payload: Readonly<Record<string, FactValue>>;
}

export interface InternalEvent {
  eventType: InternalEventType;
  externalEventId: string;
  occurredAt: string;
  // In this order: what the event's digest is taken over and its projection made from.
  fields: Record<string, FactValue>;
  causalDepth: number;
  correlationId: string | null;
}

// What a completed mission's fact says that a rule may read: the mission, its root's hand-in the owner accepted, and where
// the mission came from.
const MISSION_COMPLETED_FIELDS = ["rootAssignmentId", "handoffId", "handoffRevision", "handoffDigest", "originKind", "originRef", "externalRef", "templateId", "templateRevision", "scheduleId"] as const;

// The column the depth is kept in takes no more.
const DEPTH_CEILING = 100;

const isDepth = (v: FactValue | undefined): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

// The fact as an internal event (null: it is no fact an internal source takes).
export function internalEventOf(f: InternalFact): InternalEvent | null {
  if (f.type !== "MissionCompleted" || f.aggregateType !== "mission") return null;
  const fields: Record<string, FactValue> = { missionId: f.aggregateId };
  for (const k of MISSION_COMPLETED_FIELDS) fields[k] = f.payload[k] ?? null;
  const depth = f.payload.causalDepth;
  return {
    eventType: "MissionCompleted",
    externalEventId: f.id,
    occurredAt: f.occurredAt,
    fields,
    causalDepth: Math.min(isDepth(depth) ? depth + 1 : AUTOMATION_LIMITS.maxCausalDepth + 1, DEPTH_CEILING),
    correlationId: f.correlationId.length > 0 && f.correlationId.length <= 200 ? f.correlationId : null,
  };
}
