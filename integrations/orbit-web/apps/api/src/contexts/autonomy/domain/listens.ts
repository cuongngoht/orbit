// WHAT WAKES A RESPONSIBILITY (pure): the names of what has to happen for there to be anything to look at. Only what waits for
// an event listens; what comes by the hour, or has to become true by itself, is looked at when its time comes.
//
//   event_source:<id>   an event source of Automation took something
//   orbit.<event>       it happened in Orbit Web itself
//   today               the owner's Orbit Today was read again
import type { ResponsibilityDocument, ResponsibilityEvent, ResponsibilitySource } from "@orbit-web/contracts";

// One of its sources, as it is named wherever something is kept of it.
export const nameOf = (s: ResponsibilitySource): string => (s.kind === "event_source" ? `event_source:${s.sourceId}` : s.kind);

const isOrbits = (e: ResponsibilityEvent): boolean => e.startsWith("orbit.");

export function listensTo(d: Pick<ResponsibilityDocument, "trigger" | "sources">): string[] {
  const { trigger } = d;
  if (trigger.kind !== "event") return [];
  return d.sources.flatMap((s) => (s.kind === "orbit" ? trigger.events.filter(isOrbits) : trigger.events.some((e) => !isOrbits(e)) ? [nameOf(s)] : []));
}
