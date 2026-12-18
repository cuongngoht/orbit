// WHAT AN ATTEMPT LEAVES OF WHAT ITS WORK TAUGHT IT (Employee intelligence, 0.8.2): the notes an employee wrote in its
// work tree (/work/.orbit/experience), handed by the worker to the context that keeps experience when the attempt handed
// its work in -- and, for the employee's own `experience_validate`, what would be made of one note. Bound by the
// composition; with none bound, notes are left where they were written.
export const EXPERIENCE_INTAKE = Symbol("EXPERIENCE_INTAKE");

export interface AttemptRef {
  id: string;
  employeeId: string;
  assignmentId: string;
}

// One file of the notes' folder, as the worker found it: its bytes (null: larger than a note may be, never read).
export interface NoteFile {
  name: string;
  size: number;
  bytes: Buffer | null;
}

// `upcoming`: the hand-in its evidence names that is not made yet -- the next one of this work, which the note is taken with
// if it is made with it (null: none).
export type NoteCheck = { ok: true; kind: string; title: string; evidence: number; upcoming: number | null } | { ok: false; problems: string[] };

export interface ExperienceIntake {
  // Whether this attempt handed its work in -- the one moment its notes are taken.
  handedIn(orbitId: string, runId: string): Promise<boolean>;
  // The notes this attempt left, taken with its hand-in; `left`: what of the folder was not taken, and why.
  take(orbitId: string, run: AttemptRef, files: readonly NoteFile[], left: readonly string[]): Promise<void>;
  // What taking this note would make of it now (its format, and whether its evidence names what its employee was given).
  check(orbitId: string, run: AttemptRef, bytes: Buffer): Promise<NoteCheck>;
}
