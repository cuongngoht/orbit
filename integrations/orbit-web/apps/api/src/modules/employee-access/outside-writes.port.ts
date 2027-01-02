// WHO IS TOLD BEFORE AN EMPLOYEE'S WORK WRITES OUTSIDE (employee-access module, a port; 0.9.1, ADR 0069). What is written at a
// provider comes back as an event of that provider's, which says nothing of who was behind it. Whoever watches those events
// for employees has to know before the first of them can come: so it is told before anything is written, and where it cannot
// keep that, nothing is.
//
// The office fills the slot when it starts, so that this module needs nothing of what listens. Unfilled, nobody is told.
import { Injectable } from "@nestjs/common";
import type { AccessConnector } from "@orbit-web/contracts";

export type OutsideWriting =
  // (`repository`: as its connector calls it. `change`: the one commit it proposes, and the files that touches.)
  | { what: "pull_request"; connector: AccessConnector; repository: string; branch: string; change: { commit: string; files: string[] } }
  | { what: "state"; connector: "azure"; organization: string; item: number; state: string };
export interface OutsideWrites {
  // Something of a mission's is about to be written. Returns whom to tell the number it was given (of a pull request).
  before(orbitId: string, missionId: string, w: OutsideWriting): Promise<(number: number) => Promise<void>>;
}

const nobody = (): Promise<void> => Promise.resolve();

@Injectable()
export class OutsideWritesSlot implements OutsideWrites {
  private filled: OutsideWrites | null = null;

  fill(kept: OutsideWrites): void {
    this.filled = kept;
  }

  before(orbitId: string, missionId: string, w: OutsideWriting): Promise<(number: number) => Promise<void>> {
    return this.filled === null ? Promise.resolve(nobody) : this.filled.before(orbitId, missionId, w);
  }
}
