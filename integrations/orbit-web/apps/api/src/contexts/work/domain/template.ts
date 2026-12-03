// A MISSION MADE FROM A TEMPLATE (0.8.2): every word of it is the owner's, from ONE revision of the template -- its title,
// goal, target, deliverables, acceptance criteria, priority, deadline and sources -- and it is accepted by the owner,
// always. Its INPUT is never part of it: the input is data its root reads (/input/request.json), so nothing an external
// system or an event sent becomes words a person or an employee reads as the work itself.
import type { CreateMissionRequest, MissionTemplateDocument } from "@orbit-web/contracts";

const HOUR_MS = 3_600_000;

// The mission a revision's document makes at `at` (queued when its employee is busy: automation never takes a "no").
export function instantiate(doc: MissionTemplateDocument, at: string): CreateMissionRequest {
  return {
    title: doc.title,
    goal: doc.goal,
    target: doc.target,
    whenBusy: "enqueue",
    workspaceId: doc.workspaceId,
    sourceRevisionIds: [...doc.sourceRevisionIds],
    deliverables: doc.deliverables.map((d) => ({ ...d })),
    acceptanceCriteria: [...doc.acceptanceCriteria],
    acceptanceMode: "owner_review",
    deadline: doc.deadlineHours === null ? null : new Date(Date.parse(at) + doc.deadlineHours * HOUR_MS).toISOString(),
    priority: doc.priority,
  };
}
