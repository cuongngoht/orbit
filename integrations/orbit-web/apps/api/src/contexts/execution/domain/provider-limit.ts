// WHEN AN AI PROVIDER HAS MORE FOR A CONNECTION AGAIN (pure; 0.9.1, ADR 0069): what a run that ended says of it. A subscription
// gives so much in a few hours or in a week, and an API so much a minute: what comes after that is refused, by the same words
// over and over. Somebody who asked for something is told so each time; what nobody asked for does not ask again and again.
import { QUOTA_PATTERN, RESET_WINDOW_PATTERN } from "./run-failure.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Where the provider did not say when: a quarter of an hour, then twice as long each time it is so again, up to four hours.
const FIRST = 15 * MINUTE;
const MOST = 4 * 60 * MINUTE;
// No window of a provider's is longer than a week: what it says beyond that was misread.
const LONGEST = 8 * DAY;

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

// That there is no more, and when there will be (in milliseconds; null: it did not say).
export interface ToldLimit {
  until: number | null;
}

// What a run on a connection came to, as far as its provider is concerned.
export interface RunOnProvider {
  // When its CLI was started (null: it never was, and says nothing of its provider).
  began: string | null;
  // It was given what it asked for.
  answered: boolean;
  // What its CLI said as it failed, and what it said of a limit on the way (null: nothing).
  said: string;
  told: ToldLimit | null;
}

// A line of Claude Code's that says so (null: it says nothing of it; one that only warns is not a limit).
export function limitTold(line: Readonly<Record<string, unknown>>): ToldLimit | null {
  const info = line.type === "rate_limit_event" && isRecord(line.rate_limit_info) ? line.rate_limit_info : null;
  if (info?.status !== "rejected") return null;
  return { until: typeof info.resetsAt === "number" && Number.isFinite(info.resetsAt) ? info.resetsAt * 1000 : null };
}

const UNITS: Readonly<Record<string, number>> = { d: DAY, h: 60 * MINUTE, m: MINUTE, s: 1000 };
const lengthOf = (said: string): number => [...said.matchAll(/([0-9]+)([dhms])/gi)].reduce((ms, [, n, unit]) => ms + Number(n) * (UNITS[String(unit).toLowerCase()] ?? 0), 0);

// The limit a run met (null: it met none).
export function limitMet(r: RunOnProvider, now: number): ToldLimit | null {
  if (r.began === null || r.answered) return null;
  if (r.told !== null) return r.told;
  if (!QUOTA_PATTERN.test(r.said)) return null;
  const after = RESET_WINDOW_PATTERN.exec(r.said)?.[1];
  return { until: after === undefined ? null : now + lengthOf(after) };
}

// When it is asked again. `met`: how many times in a row it was so.
export function overAt({ until }: ToldLimit, met: number, now: number): number {
  return until !== null && until > now ? Math.min(until, now + LONGEST) : now + Math.min(MOST, FIRST * 2 ** Math.min(met - 1, 10));
}
