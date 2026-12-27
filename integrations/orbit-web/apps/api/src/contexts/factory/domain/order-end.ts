// WHETHER A WORK ORDER'S WORK IS OVER (Factory domain, pure), told of the three states that say so: the order's own, its
// mission's and its root assignment's. Work that is being called off is over from the moment its owner said so.
const CALLED_OFF = new Set(["CANCELLED", "CANCELLING", "cancelled"]);
const FAILED = new Set(["FAILED_FINAL", "failed"]);

// Why it is over without having been accepted (null: it is not).
export function overOf(...states: string[]): string | null {
  if (states.some((s) => CALLED_OFF.has(s))) return "the work it is of was cancelled";
  return states.some((s) => FAILED.has(s)) ? "the work it is of failed" : null;
}

// Its owner accepted what came of it.
export const wasAccepted = (order: string, mission: string): boolean => order === "ACCEPTED" || mission === "completed";

// Why no attempt is made of it any more, whichever way it ended (null: one may be).
export const endOf = (o: { readonly state: string; readonly missionState: string; readonly assignmentState: string }): string | null =>
  wasAccepted(o.state, o.missionState) ? "its result was accepted" : overOf(o.state, o.missionState, o.assignmentState);
