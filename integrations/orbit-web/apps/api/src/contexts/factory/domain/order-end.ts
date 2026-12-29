// WHETHER A WORK ORDER'S WORK IS OVER (Factory domain, pure), told of the three states that say so: the order's own, its
// mission's and its root assignment's. Work that is being called off is over from the moment its owner said so. The order's
// own record hears of an acceptance only: that its work was called off, or failed, is known of the work and nowhere else.
const CALLED_OFF = new Set(["CANCELLED", "CANCELLING", "cancelled"]);
const FAILED = new Set(["FAILED", "FAILED_FINAL", "failed"]);

type Ended = "CANCELLED" | "FAILED";
const WHY: Readonly<Record<Ended, string>> = { CANCELLED: "the work it is of was cancelled", FAILED: "the work it is of failed" };

function endedAs(...states: string[]): Ended | null {
  if (states.some((s) => CALLED_OFF.has(s))) return "CANCELLED";
  return states.some((s) => FAILED.has(s)) ? "FAILED" : null;
}

// Why it is over without having been accepted (null: it is not).
export function overOf(...states: string[]): string | null {
  const ended = endedAs(...states);
  return ended === null ? null : WHY[ended];
}

// Its owner accepted what came of it.
export const wasAccepted = (order: string, mission: string): boolean => order === "ACCEPTED" || mission === "completed";

interface Stands {
  readonly state: string;
  readonly missionState: string;
  readonly assignmentState: string;
}

// Why no attempt is made of it any more, whichever way it ended (null: one may be).
export const endOf = (o: Stands): string | null => (wasAccepted(o.state, o.missionState) ? "its result was accepted" : overOf(o.state, o.missionState, o.assignmentState));

// What is said of it in one word: how it ended, else what its own record says of it.
export const standsAs = (o: Stands): string => (wasAccepted(o.state, o.missionState) ? o.state : (endedAs(o.state, o.missionState, o.assignmentState) ?? o.state));
