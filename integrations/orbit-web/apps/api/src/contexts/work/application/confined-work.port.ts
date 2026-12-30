// WORK ON SOMETHING NOBODY HERE HAS APPROVED (a port of Work's, bound by office.module.ts to whoever laid it out). A confined
// mission (CT/workforce.ts, Confinement) is about files Orbit Web itself put together: the change of a pull request. Work asks
// for those files, whether the work may still go on, and whether what its root hands in is an answer to it. What the files
// are, and what an answer is, is not Work's to know.
import type { MissionFile } from "../../execution/application/run-outcomes.port.js";

export const CONFINED_WORK = Symbol("CONFINED_WORK");

export interface ConfinedWork {
  // Why the work may not go on as things are now (null: it may). Asked when an attempt starts, and at every tool it calls.
  standing(orbitId: string, missionId: string): Promise<string | null>;
  // Its files, as far as this employee may read what they are of; and why the rest is withheld.
  files(orbitId: string, missionId: string, employeeId: string): Promise<{ files: MissionFile[]; withheld: string[] }>;
  read(orbitId: string, missionId: string, name: string): Promise<Buffer>;
  // What the root is about to hand in, held to what the work is about: refused (a conflict, said to whoever hands it in) when
  // it is no answer to it. What it gives back keeps the answer, in the same transaction, once the hand-in itself is kept.
  answered(orbitId: string, missionId: string, artifacts: readonly { name: string; sha256: string; size: number }[]): Promise<(handoffId: string) => Promise<void>>;
}
