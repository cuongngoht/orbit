// WHAT EMPLOYEES LOOK AFTER BY THEMSELVES (0.9.1), for a lead that chooses who does a part: whoever watches over something
// already knows it. Whoever keeps that says so (autonomy); with none bound nobody looks after anything.
export const STANDING_DUTIES = Symbol("STANDING_DUTIES");

export interface StandingDuty {
  name: string;
  // The company's repositories it is about, by their id.
  repositories: string[];
}

export interface StandingDuties {
  // Of each of these employees, what is switched on now (one with nothing is not in it).
  of(orbitId: string, employeeIds: readonly string[]): Promise<ReadonlyMap<string, StandingDuty[]>>;
}
