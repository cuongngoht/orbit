// WHAT WAKES A RESPONSIBILITY (pure): the names of what has to happen for there to be anything to look at. Only what waits for
// an event listens; what comes by the hour, or has to become true by itself, is looked at when its time comes.
//
//   event_source:<id>   an event source of Automation took something
//   orbit.<event>       it happened in Orbit Web itself
//   today               the owner's Orbit Today was read again
import type { ResponsibilityDocument, ResponsibilityEvent, ResponsibilitySource } from "@orbit-web/contracts";

// One of its sources, as it is named wherever something is kept of it.
export const nameOf = (s: ResponsibilitySource): string => (s.kind === "event_source" ? `event_source:${s.sourceId}` : s.kind);

// When it is, as what a source tells is written down: Orbit Today writes by the clock everybody's day goes by, Automation and
// Orbit Web's own journal by the computer's. (They are one and the same, but where somebody sets the first one.)
export interface WrittenAt {
  clock: string;
  computer: string;
}
export const BY_THE_CLOCK: readonly string[] = ["today"];
export const writtenAt = (source: string, at: WrittenAt): string => (BY_THE_CLOCK.includes(source) ? at.clock : at.computer);
// The other way: when it was, by the clock everybody's day goes by, that a source wrote something down. (`now`: one moment, by
// both of them.)
export const byTheClock = (source: string, at: string, now: WrittenAt): string => (BY_THE_CLOCK.includes(source) ? at : new Date(Date.parse(at) + Date.parse(now.clock) - Date.parse(now.computer)).toISOString());

const isOrbits = (e: ResponsibilityEvent): boolean => e.startsWith("orbit.");

export function listensTo(d: Pick<ResponsibilityDocument, "trigger" | "sources">): string[] {
  const { trigger } = d;
  if (trigger.kind !== "event") return [];
  return d.sources.flatMap((s) => (s.kind === "orbit" ? trigger.events.filter(isOrbits) : trigger.events.some((e) => !isOrbits(e)) ? [nameOf(s)] : []));
}
