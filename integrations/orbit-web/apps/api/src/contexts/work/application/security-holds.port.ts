// WHAT HOLDS WORK FROM A RETRY (ADR 0063): an incident of runtime security that requires a person's review before the
// assignment may run again -- and (0.8.2) what holds an EMPLOYEE from automated work: an incident about it that holds
// retries and is not resolved, so no external system or automation gives it work before a person looked. Bound by the
// composition (office.module.ts) to the security context's store; with none bound, nothing holds.
export const SECURITY_HOLDS = Symbol("SECURITY_HOLDS");

export interface SecurityHolds {
  heldBy(orbitId: string, assignmentId: string): Promise<{ id: string; title: string } | null>;
  employeeHeld(orbitId: string, employeeId: string): Promise<{ id: string; title: string } | null>;
}
