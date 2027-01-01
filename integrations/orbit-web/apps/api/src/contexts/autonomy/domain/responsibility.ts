// A RESPONSIBILITY, AS WHAT IT IS (pure): which acts a person may do to it in which state, what a person's yes to it
// covers, and how it stands now.
//
// A YES COVERS WHAT WAS SEEN. It names a document by its digest, and holds for as long as what it covered stays as it was.
// What is not covered changes nothing the employee may reach or do: what the responsibility is called, whom it tells and
// how much it matters. Everything else ends the yes, and switches it off until a person says yes to what it says now.
import { ACTIVE_STANDINGS, type AutonomyPause, type AutonomyStandingView, type ResponsibilityDocument, type ResponsibilityStanding, type ResponsibilityStandingView, type ResponsibilityState } from "@orbit-web/contracts";
import { conflictWith } from "../../shared/domain.js";

export interface Responsibility {
  id: string;
  employeeId: string;
  state: ResponsibilityState;
  pause: AutonomyPause | null;
  revision: number;
  document: ResponsibilityDocument;
  // What of it could not be read (none: all of it was). Any of it, and it is off.
  problems: string[];
  digest: string;
  copiedFrom: string | null;
  template: string | null;
  // From when on its times count: those up to then were dealt with (null: it was never on).
  since: string | null;
  nextLookAt: string | null;
  lookedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  retiredAt: string | null;
  version: number;
}

// ---- what a yes covers ---------------------------------------------------------------------------------------------

const NOT_COVERED = ["name", "description", "escalation", "notify", "priority"] as const satisfies readonly (keyof ResponsibilityDocument)[];

// The part of a document a person's yes is to. (Its digest is what an authorization keeps.)
export function covered(d: ResponsibilityDocument): Omit<ResponsibilityDocument, (typeof NOT_COVERED)[number]> {
  const { name: _n, description: _d, escalation: _e, notify: _t, priority: _p, ...rest } = d;
  return rest;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// Which parts two documents differ in. (Both were checked, so what says the same is written the same.)
export const changedParts = (a: ResponsibilityDocument, b: ResponsibilityDocument): (keyof ResponsibilityDocument)[] => (Object.keys(b) as (keyof ResponsibilityDocument)[]).filter((k) => !same(a[k], b[k]));
export const isMaterial = (parts: readonly (keyof ResponsibilityDocument)[]): boolean => parts.some((p) => !(NOT_COVERED as readonly string[]).includes(p));

// Whether a person's yes is to exactly this, and holds at a moment.
export const covers = (yes: { digest: string; expiresAt: string | null; endedAt: string | null } | null, digest: string, now: number): boolean =>
  yes !== null && yes.endedAt === null && yes.digest === digest && (yes.expiresAt === null || Date.parse(yes.expiresAt) > now);

// ---- what may be done to it ----------------------------------------------------------------------------------------

export type ResponsibilityAct = "change" | "enable" | "disable" | "pause" | "resume" | "retire" | "hand over" | "run once";
const IN: Record<ResponsibilityAct, readonly ResponsibilityState[]> = {
  change: ["draft", "disabled", "enabled", "paused"],
  // Switching on what is on says yes again, to what it says now (a later end, say).
  enable: ["draft", "disabled", "enabled", "paused"],
  disable: ["enabled", "paused"],
  pause: ["enabled"],
  resume: ["paused"],
  retire: ["draft", "disabled", "enabled", "paused"],
  "hand over": ["draft", "disabled", "enabled", "paused"],
  // Once, by a person who says yes to that one time: whatever its state, but never one that has ended.
  "run once": ["draft", "disabled", "enabled", "paused"],
};
const STATE_WORDS: Record<ResponsibilityState, string> = { draft: "a draft", disabled: "switched off", enabled: "switched on", paused: "paused", retired: "retired" };
const ACT_WORDS: Record<ResponsibilityAct, string> = { change: "changed", enable: "switched on", disable: "switched off", pause: "paused", resume: "resumed", retire: "retired", "hand over": "handed over", "run once": "run" };

export function assertMay(state: ResponsibilityState, act: ResponsibilityAct): void {
  if (!IN[act].includes(state)) throw conflictWith("invalid_transition", `This responsibility is ${STATE_WORDS[state]}: it cannot be ${ACT_WORDS[act]}.`);
}

// ---- how it stands now ---------------------------------------------------------------------------------------------

export interface StandingFacts {
  // Whether a yes to what it says now is in force.
  granted: boolean;
  // Its own results nobody accepted yet, what it has at work, and what it began today.
  resultsWaiting: number;
  atWork: number;
  startedToday: number;
  // How many times it has begun anything, ever.
  started: number;
  // One of its sources could not be read the last time.
  failing: boolean;
}

export const hasEnded = (d: ResponsibilityDocument, started: number, now: number): boolean => (d.expiry.at !== null && Date.parse(d.expiry.at) <= now) || (d.expiry.afterStarts !== null && started >= d.expiry.afterStarts);

export function responsibilityStanding(r: Pick<Responsibility, "state" | "pause" | "document" | "problems">, employee: AutonomyStandingView, f: StandingFacts, now: number): ResponsibilityStandingView {
  const said = (code: ResponsibilityStanding, words: string, until: string | null = null): ResponsibilityStandingView => ({ code, words, until });
  if (r.state === "retired") return said("retired", "Retired: it has ended, and its history stays.");
  if (r.state === "draft") return said("draft", "A draft: nobody has switched it on.");
  if (r.problems.length > 0) return said("disabled", `Off: what it says cannot be read (${r.problems.slice(0, 3).join("; ")}).`);
  if (r.state === "disabled") return said("disabled", "Switched off.");
  if (hasEnded(r.document, f.started, now)) return said("expired", "Ended: it was set to end by now.");
  const until = r.pause?.until ?? null;
  if (r.state === "paused" && (until === null || Date.parse(until) > now)) return said("paused", until === null ? "Paused until somebody resumes it." : "Paused for now.", until);
  if (!f.granted) return said("not_granted", "Nobody has said yes to what it says now.");
  if (employee.state === "stopped") return said("stopped", employee.words);
  if (employee.state === "resting") return said("employee_resting", employee.words, employee.until);
  if (employee.state !== "on") return said("employee_off", employee.words, employee.until);
  const { limits } = r.document;
  if (f.resultsWaiting >= limits.openResults) return said("results_waiting", `${f.resultsWaiting} of its results wait for you: it begins nothing new until one is settled.`);
  if (f.startedToday >= limits.startsPerDay) return said("limit_reached", `It began ${f.startedToday} pieces of work today, its limit.`);
  if (f.failing) return said("source_failing", "One of its sources cannot be read: that is not the same as nothing to do.");
  return f.atWork > 0 ? said("working", "At work on what it found.") : said("watching", r.document.trigger.kind === "manual" ? "Ready: it runs when you have it run." : "Watching.");
}

export const isActive = (s: ResponsibilityStandingView): boolean => ACTIVE_STANDINGS.includes(s.code);
