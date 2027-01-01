// WHERE RESPONSIBILITIES LOOK (0.9.1, ADR 0069): one source of each kind, each asked the same four things -- what happened
// between two moments, what has become so, what there is now, and whether what was found still is. They read what Orbit Web
// has: nobody outside is asked here, and nothing is read that its employee may not know. A source that cannot answer says
// so; it never answers with nothing instead.
import type { ResponsibilitySource } from "@orbit-web/contracts";
import type { ToDo } from "../domain/gathering.js";
import type { Found, Occurrence } from "../domain/occurrence.js";
import type { Responsibility } from "../domain/responsibility.js";
import type { WorkingTime } from "../domain/working-time.js";
import type { EmployeeOfProfile } from "../infrastructure/profiles.repository.js";

export const WORK_SOURCES = Symbol("WORK_SOURCES");

// For whom it is asked.
export interface Watch {
  orbitId: string;
  r: Pick<Responsibility, "id" | "document">;
  e: EmployeeOfProfile;
  works: WorkingTime;
  // What the clock says: how old a thing is goes by it.
  now: number;
}
// From one moment to another, as things are written down.
export interface Between {
  from: string;
  until: string;
}

export interface Answer<T> {
  found: T[];
  // Up to where it was read, and whether there is more after that.
  until: string;
  cut: boolean;
  // Since when one of its counts is over its number (null: none is).
  trueSince?: string | null;
}
export type Read<T> = Answer<T> | { failing: string };

// Up to where a page of what was written down was read (`at`: when each line of it was; everything of its last moment is in
// it): where there is more, whoever goes on goes on from the next moment. (Moments are written to the millisecond.)
export function readTo(at: readonly string[], page: number, b: Between): Pick<Answer<unknown>, "until" | "cut"> {
  const last = at.at(-1);
  return at.length < page || last === undefined ? { until: b.until, cut: false } : { until: new Date(Date.parse(last) + 1).toISOString(), cut: true };
}

export interface WorkSource<S extends ResponsibilitySource = ResponsibilitySource> {
  readonly kind: S["kind"];
  happened(w: Watch, s: S, b: Between): Promise<Read<Found>>;
  standing(w: Watch, s: S, b: Between, trueSince: string | null): Promise<Read<Found>>;
  // (`cut`: there was more than one look takes, and nobody can say how much.)
  gathered(w: Watch, s: S, b: Between): Promise<Read<ToDo>>;
  // Whether what was found in it is still so. (What only ever happened, happened.)
  still(w: Watch, s: S, o: Occurrence): Promise<boolean>;
}
