// THAT AN OBJECTIVE IS NOT WHAT IT WAS, as the office's journal says it (pure): how it stands changed, its state did, or a
// person changed what it aims at. It names what it is now and what it was, and nothing it says.
import type { ObjectiveState, ObjectiveStatus } from "@orbit-web/contracts";
import type { RaisedEvent } from "../../shared/domain.js";

export interface ObjectiveStands {
  state: ObjectiveState;
  status: ObjectiveStatus | null;
}

export const objectiveChanged = (id: string, version: number, now: ObjectiveStands, was: ObjectiveStands): RaisedEvent => ({
  type: "ObjectiveChanged", aggregateType: "objective", aggregateId: id, aggregateVersion: version, payload: { state: now.state, status: now.status, wasState: was.state, wasStatus: was.status },
});
