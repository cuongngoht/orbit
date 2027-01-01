// ONE PIECE OF A RESPONSIBILITY'S WORK, AS A MISSION IS ASKED FOR (pure): what its document says is to be done, by whom, with
// what of the company's along, and for how long an attempt at it may go on. It is asked for now or not at all: an employee's
// own work waits in no queue for an employee who does not work.
import type { CreateMissionRequest, MissionRepositoryRequest, ResponsibilityDocument } from "@orbit-web/contracts";

export function workOf(employeeId: string, d: ResponsibilityDocument, repositories: readonly MissionRepositoryRequest[]): CreateMissionRequest {
  const { instructions, deliverables, acceptanceCriteria } = d.work;
  return { title: d.name, goal: `${d.objective}\n\n${instructions}`, target: { kind: "employee", employeeId }, whenBusy: "reject", repositories: [...repositories], deliverables, acceptanceCriteria, priority: d.priority };
}
