// WHAT A NEW ATTEMPT IS FOR (Work, pure): the purpose a run is asked for with (contracts/scheduling.ts), from what its
// assignment does once the run's transition is made. Work brought back -- resumed, retried, an answer it waited for --
// does what its assignment was doing: a lead brought back into its review still reviews (a REVIEW, never queued behind
// new work), one brought back into its team's questions still answers them. Everything else is asked for as it is.
import type { AssignmentState, RunPurpose } from "@orbit-web/contracts";

const BROUGHT_BACK: readonly RunPurpose[] = ["resume", "retry", "information"];

export function runPurposeIn(state: AssignmentState, asked: RunPurpose): RunPurpose {
  if (!BROUGHT_BACK.includes(asked)) return asked;
  if (state === "REVIEWING") return "review";
  if (state === "ANSWERING") return "answer";
  return asked;
}

// A person's Retry: recovery when the work was being reconciled (its last run's end was not known) or its last run was
// stopped for runtime security -- a person reviewed that and let it run again -- else what the assignment goes back to.
export function retryPurpose(wasRecovering: boolean, lastStop: string | null, state: AssignmentState): RunPurpose {
  if (wasRecovering || lastStop === "security") return "recovery";
  return runPurposeIn(state, "retry");
}
