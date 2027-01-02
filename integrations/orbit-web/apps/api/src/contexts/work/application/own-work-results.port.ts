// WHAT AN EMPLOYEE'S OWN WORK IS ABOUT, WHERE THAT IS WHAT SOMEBODY HANDED IN (0.9.1): whoever looks after what their team
// hands in has to read it, and a report says what it was. Only the root of a mission its employee began by themselves is
// given any of it -- never a part of it, and not whoever takes the mission over. Whoever keeps what such work began about
// answers this (autonomy); with none bound, nothing is given.
import type { GrantedHandoffInput } from "../../execution/application/run-outcomes.port.js";

export const OWN_WORK_RESULTS = Symbol("OWN_WORK_RESULTS");

export interface OwnWorkResults {
  // Worked out again at every look, like everything an attempt reads: whoever may not know of somebody's work any more
  // reads none of it. `withheld`: what is not given, and why, one line each.
  of(orbitId: string, missionId: string, employeeId: string): Promise<{ handoffs: GrantedHandoffInput[]; withheld: string[] }>;
}
