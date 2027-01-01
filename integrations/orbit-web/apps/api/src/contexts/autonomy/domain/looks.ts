// WHEN A RESPONSIBILITY IS LOOKED AT NEXT, AND WHICH OF ITS TIMES ARE OWED (pure: every instant is given, none is read).
//
// Nothing is looked at that could find nothing: what waits for an event is looked at when one comes, what comes by the hour
// at its next time, and only what has to become true by itself is looked at again and again -- while its employee works. (An
// event's sources are asked now and then although nothing came: that there is no news is only known of somebody who is
// there to tell it.) What nobody may look at now has no next time at all, until a person changes what is in its way.
import type { AutonomyStandingView, ResponsibilityTrigger, TimeRule } from "@orbit-web/contracts";
import { looksAgain } from "./profile.js";
import { hasEnded, type Responsibility } from "./responsibility.js";
import { duesAfter, nextDues, type Due } from "./times.js";
import { worksFrom, type WorkingTime } from "./working-time.js";

const MINUTE = 60_000;
const DAY = 86_400_000;
// How often the sources of events are asked whether they are there (minutes).
const ANYWAY = 60;

// From when on it may be looked at, as things are: now, or later by itself (null: a person has to change something first).
export function looksFrom(r: Pick<Responsibility, "state" | "pause" | "document" | "problems">, f: { granted: boolean; started: number }, employee: AutonomyStandingView, now: number): number | null {
  if ((r.state !== "enabled" && r.state !== "paused") || r.problems.length > 0 || !f.granted || hasEnded(r.document, f.started, now)) return null;
  const again = looksAgain(employee, now);
  if (again === null || r.state === "enabled") return again;
  const until = r.pause?.until ?? null;
  return until === null ? null : Math.max(again, Date.parse(until));
}

// A moment within `spread` that is always the same for the same thing: what is asked for every hour is not all asked for in
// one second of it.
export function apart(seed: string, spread: number): number {
  let h = 2_166_136_261;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16_777_619) >>> 0;
  return Math.floor((h / 4_294_967_296) * spread);
}

// How long until something that failed `failures` times is tried again: longer each time, up to an hour, and not at the
// moment everything else that failed with it is.
export function backoff(failures: number, seed: string): number {
  const minutes = Math.min(60, 2 ** Math.min(Math.max(failures, 1) - 1, 6));
  return minutes * MINUTE + apart(`${seed}:${failures}`, minutes * 12_000);
}

export interface Next {
  // Whose it is: what is asked for again and again is, at a moment of its own.
  id: string;
  now: number;
  // From when on it may be (looksFrom).
  from: number | null;
  works: WorkingTime;
  // Up to when its times were dealt with.
  since: number;
  // When a source that could not be read is tried again, and when what one look did not take is.
  retryAt: number | null;
  moreAt: number | null;
}

const sooner = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

// (null: not by itself.)
export function nextLook(t: ResponsibilityTrigger, n: Next): number | null {
  if (n.from === null || t.kind === "manual") return null;
  const wanted = (): number | null => {
    if (t.kind === "time") return nextDues(t.rule, t.timezone, n.works, n.since, 1)[0]?.at ?? null;
    const every = (t.kind === "event" ? ANYWAY : t.everyMinutes) * MINUTE;
    return sooner(sooner(n.retryAt, n.moreAt), worksFrom(n.works, n.now + every + apart(n.id, Math.min(every / 10, 5 * MINUTE))));
  };
  const at = wanted();
  return at === null ? null : Math.max(at, n.from);
}

// ---- its times ------------------------------------------------------------------------------------------------------

type TimeTrigger = Extract<ResponsibilityTrigger, { kind: "time" }>;

// What comes a little late was not missed: whoever looks was busy with somebody else, or was started again.
const IN_TIME = 15 * MINUTE;
// How far back a time is still looked for. Every few minutes of last week are nobody's any more.
const BACK = { often: 2 * DAY, named: 400 * DAY };
const isOften = (rule: TimeRule): boolean => rule.kind === "every" || rule.kind === "hourly";

export interface Owed {
  // Those to do something for, earliest first.
  make: Due[];
  // Those nothing is done for (null: none), the first and the last of them.
  missed: { times: number; first: number; last: number } | null;
}

// Which times came since, and for which of them something is done now: what its document says becomes of those nobody was
// there for. However many they are, never more than it says.
export function owed(t: TimeTrigger, works: WorkingTime, since: number, now: number): Owed {
  const came: Due[] = [];
  for (const due of duesAfter(t.rule, t.timezone, works, Math.max(since, now - (isOften(t.rule) ? BACK.often : BACK.named)))) {
    if (due.at > now) break;
    came.push(due);
  }
  const last = came.slice(t.missed === "catch_up" ? -t.catchUp : -1);
  const make = t.missed === "skip" ? last.filter((d) => now - d.at <= IN_TIME) : last;
  const missed = came.slice(0, came.length - make.length);
  return { make, missed: missed.length === 0 ? null : { times: missed.length, first: (missed[0] as Due).at, last: (missed.at(-1) as Due).at } };
}

// What becomes of the times of it that did not begin yet (`waiting`), when new ones come. A day's time is its own, and the
// later one stands in the place of the earlier. One of "every few minutes" is as good as the next: while one waits, no other
// is made. (As many as it catches up with may wait.)
export function inTurn(t: TimeTrigger, waiting: number, make: readonly Due[]): { make: Due[]; drop: number } {
  const room = t.missed === "catch_up" ? t.catchUp : 1;
  if (isOften(t.rule)) return { make: waiting >= room ? [] : make.slice(waiting - room), drop: 0 };
  return { make: [...make], drop: Math.min(waiting, Math.max(0, waiting + make.length - room)) };
}
