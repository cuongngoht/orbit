// A TIME THAT CAME, AS SOMETHING FOUND (pure). Every time of a responsibility is a round of one subject, by the name its rule
// gives it, so whoever finds it, and however often, finds it once. Those nobody was there for, and that nothing is done for,
// are one finding together: that they passed is written down, and nothing else comes of it.
import type { ResponsibilityTrigger } from "@orbit-web/contracts";
import { wallAt } from "../../work/domain/schedule.js";
import type { Found, Occurrence } from "./occurrence.js";
import { zoneOf, type Due } from "./times.js";

export const TIME = "time";
// Times that passed, and that nothing is done for: how many (null: it is not about such).
export const missedOf = (o: Pick<Occurrence, "facts">): number | null => (typeof o.facts.missed === "number" ? o.facts.missed : null);

// What it was given to do was read too long ago to begin by it. (What its owner approved is what they approved.)
const FRESH_MS = 3_600_000;
export const isStale = (o: Pick<Occurrence, "what" | "gathered" | "approvalId" | "updatedAt">, now: number): boolean => o.what === TIME && o.gathered !== null && o.approvalId === null && now - Date.parse(o.updatedAt) > FRESH_MS;

type TimeTrigger = Extract<ResponsibilityTrigger, { kind: "time" }>;

// As the clock on the wall shows it where the rule names its times: "2027-01-04 09:00". (`own`: its employee's zone.)
const shown = (t: TimeTrigger, own: string, at: number): string => new Date(wallAt(zoneOf(t.rule, t.timezone, own), at)).toISOString().slice(0, 16).replace("T", " ");

const NOTHING_KNOWN = { subject: TIME, what: TIME, workType: null, url: null, source: TIME, entry: null, causalDepth: 0, repositories: [] as string[] };

export function timeFound(id: string, t: TimeTrigger, own: string, due: Due): Found {
  const when = shown(t, own, due.at);
  return { ...NOTHING_KNOWN, round: due.key, title: when, reference: when, facts: {}, correlationId: `time:${id}:${due.key}` };
}

export function timesMissed(id: string, t: TimeTrigger, own: string, missed: { times: number; first: number; last: number }): Found {
  const [first, last] = [shown(t, own, missed.first), shown(t, own, missed.last)];
  const round = `missed-${new Date(missed.last).toISOString()}`;
  return { ...NOTHING_KNOWN, round, title: missed.times === 1 ? `${last} passed` : `${missed.times} times passed: ${first} to ${last}`, reference: last, facts: { missed: missed.times }, correlationId: `time:${id}:${round}` };
}
