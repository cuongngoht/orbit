// WHAT THE PASS ASKS OF WHOEVER KNOWS EMPLOYEES' OWN WORK (0.9.1, ADR 0069): what each company lets it have together, and the
// minutes of a day it spends from. Asked only while some of it waits for a place, by the one pass that runs at a time, and so
// true until that pass has written what it let start. Bound by the composition (the autonomy context keeps both); with none
// bound there is no own work, and the pass asks nothing.
import type { CompanyAutonomySettings } from "@orbit-web/contracts";
import type { MinutesLeft } from "../domain/own-work.js";

export const OWN_WORK_ROOM = Symbol("OWN_WORK_ROOM");

// A run of own work that waits for a place: an attempt of a mission, or a question to its employee's AI (null: no mission).
export interface OwnWorkWaiting {
  runId: string;
  orbitId: string;
  employeeId: string;
  missionId: string | null;
}

export interface OwnWorkRoom {
  // How long a question to an employee's AI may take, in minutes.
  readonly questionMinutes: number;
  // What each of these companies keeps and limits, whether anybody ever said so or not.
  settings(accounts: readonly string[]): Promise<Map<string, CompanyAutonomySettings>>;
  // Which budgets of minutes each of these spends from, and what each of those has left: what goes on already is counted with
  // all the time it was given.
  minutes(runs: readonly OwnWorkWaiting[], now: number): Promise<{ from: Map<string, string[]>; left: Map<string, MinutesLeft> }>;
}
