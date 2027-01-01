// AN EMPLOYEE'S AUTONOMY PROFILE, READ (pure). One question is asked everywhere -- may this employee look for work, and
// begin it, now? -- and answered here alone.
//
// OFF is what everything unknown means: no profile, a switch that is not exactly `true`, a mode nobody knows, a limit that
// is no number, an hour that is no hour. A profile is read through the same check a person's request passes, so a row that
// no longer says something whole switches its employee off, and says what of it could not be read.
import { AUTONOMY_MODES, checkAutonomySettings, usualAutonomySettings, type AutonomyPause, type AutonomySettings, type AutonomyStandingView, type Employment, type NoAutonomyReason } from "@orbit-web/contracts";
import { worksFrom } from "./working-time.js";

export interface AutonomyProfile {
  employeeId: string;
  enabled: boolean;
  settings: AutonomySettings;
  pause: AutonomyPause | null;
  // What of it could not be read (none: all of it was).
  problems: string[];
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

// What is kept of one, as the database gives it: nothing of it is believed before it is checked.
export interface StoredProfile {
  employeeId: string;
  enabled: unknown;
  settings: Record<string, unknown>;
  pausedAt: string | null;
  pauseUntil: string | null;
  pauseReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export function readProfile(s: StoredProfile): AutonomyProfile {
  const read = checkAutonomySettings(s.settings);
  return {
    employeeId: s.employeeId,
    enabled: s.enabled === true && read.ok,
    settings: read.ok ? read.value : usualAutonomySettings("UTC"),
    pause: s.pausedAt === null ? null : { since: s.pausedAt, until: s.pauseUntil, reason: s.pauseReason ?? "" },
    problems: read.ok ? [] : read.errors,
    version: s.version,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    updatedBy: s.updatedBy,
  };
}

// Who an employee is, as far as whether they may have a profile, and whether they work now.
export interface Holder {
  kind: "permanent" | "assistant";
  factory: boolean;
  employment: Employment;
}

export function cannotHave(h: Holder): NoAutonomyReason | null {
  if (h.kind === "assistant") return "assistant";
  if (h.factory) return "factory";
  return h.employment === "archived" || h.employment === "deleted" ? "left" : null;
}

export const CANNOT_WORDS: Record<NoAutonomyReason, string> = {
  assistant: "A temporary assistant works on what its lead gives it: it looks after nothing by itself.",
  factory: "The Software Factory's engineer works on its orders: it looks after nothing by itself.",
  left: "It no longer works here.",
};

const until = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

// How an employee's autonomy stands at a moment. In this order: what switches everybody off comes before what one person
// set, and what a person has to change comes before what passes by itself.
export function standingOf(p: AutonomyProfile | null, h: Holder, stopped: boolean, now: number): AutonomyStandingView {
  const said = (state: AutonomyStandingView["state"], words: string, to: number | null = null): AutonomyStandingView => ({ state, words, until: until(to) });
  const cannot = cannotHave(h);
  if (cannot !== null) return said("off", CANNOT_WORDS[cannot]);
  if (p !== null && p.problems.length > 0) return said("off", `Off: its settings cannot be read (${p.problems.slice(0, 3).join("; ")}).`);
  if (p === null || !p.enabled || !AUTONOMY_MODES.includes(p.settings.mode)) return said("off", "Off: it works on what people and managers give it, and begins nothing by itself.");
  if (stopped) return said("stopped", "Stopped: the company's emergency stop holds everybody.");
  const { effectiveFrom, expiresAt } = p.settings;
  if (expiresAt !== null && Date.parse(expiresAt) <= now) return said("expired", "Ended: the time it was set for is over.");
  if (p.pause !== null && (p.pause.until === null || Date.parse(p.pause.until) > now)) return said("paused", p.pause.until === null ? "Paused until somebody resumes it." : "Paused for now.", p.pause.until === null ? null : Date.parse(p.pause.until));
  if (h.employment !== "active" && h.employment !== "probation") return said("away", "It does not work now: what it looks after waits.");
  if (effectiveFrom !== null && Date.parse(effectiveFrom) > now) return said("not_yet", "Not yet: it begins later.", Date.parse(effectiveFrom));
  const works = worksFrom(p.settings, now);
  if (works !== now) return said("resting", works === null ? "Its hours leave it no time to work in." : "Outside its working hours.", works);
  return said("on", "On: it looks for what its responsibilities say.");
}

// When it may look again by itself, as things are (null: a person has to change something first).
export const looksAgain = (s: AutonomyStandingView, now: number): number | null => (s.state === "on" ? now : s.until === null ? null : Date.parse(s.until));
