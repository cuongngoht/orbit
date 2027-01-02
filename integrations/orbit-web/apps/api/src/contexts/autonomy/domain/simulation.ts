// WHAT A SIMULATION MAKES OF IT (pure): things a responsibility never found, as they would have been written down, and the
// answers of the questions everything found is asked (evaluation.ts, already.ts, gathering.ts), as what would come of them.
// Nothing is judged here a second time: whatever those say is only given its name. What is reckoned -- how much work so many
// things would have been, day by day -- is reckoned by the limits that hold, and said to be that.
import {
  EXAMPLE, SIMULATED_OUTCOMES, SIMULATION_LIMITS,
  type ConditionTrace, type ResponsibilityDocument, type SimulatedCounts, type SimulatedOutcome, type SimulatedPiece, type SimulatedThing, type SimulationExample, type WorkType,
} from "@orbit-web/contracts";
import { evaluateConditions } from "../../automation/domain/conditions.js";
import { alreadyOf, type Work } from "./already.js";
import { fieldsOf, isItsBusiness, type Verdict } from "./evaluation.js";
import type { LeftOut } from "./gathering.js";
import type { Found, Occurrence } from "./occurrence.js";
import { reasonOf, type Reason, type ReasonCode } from "./reasons.js";
import type { Responsibility } from "./responsibility.js";
import { TIME } from "./time-findings.js";
import { dayEnds, localDay, worksFrom, type WorkingTime } from "./working-time.js";

// ---- a thing nobody found ------------------------------------------------------------------------------------------------

export const keyOf = (f: Pick<Found, "subject" | "round">): string => `${f.subject}@${f.round}`;

// The same thing in the same round once, as the first who told of it told it -- or the first as whom it is the
// responsibility's business: who knows more of a thing is heard, as when it is found for good.
export function once(found: readonly Found[], d: Pick<ResponsibilityDocument, "workTypes" | "conditions">): Found[] {
  const all = new Map<string, Found>();
  for (const f of found) {
    const was = all.get(keyOf(f));
    if (was === undefined || (!isItsBusiness(d, was) && isItsBusiness(d, f))) all.set(keyOf(f), f);
  }
  return [...all.values()];
}

// As it would have been written down when it was told of. (`n`: which of them it is. It has an id of its own, in the order
// they came, that is nobody's.)
export function asFound({ toldAt, ...f }: Found, r: Pick<Responsibility, "id" | "employeeId" | "revision">, n: number, now: string): Occurrence {
  return {
    ...f, id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, responsibilityId: r.id, employeeId: r.employeeId, revision: r.revision, state: "DISCOVERED", decision: null, reason: null, failure: null, dueAt: now, takenBy: null, tries: 0,
    gathered: null, readingId: null, failures: 0, priority: null, putOff: null, authorizationId: null, approvalId: null, missionId: null, beganAt: null, foundAt: toldAt ?? now, settledAt: null, updatedAt: now, version: 1,
  };
}

// What a person made up, as if it had been found. (`repository`: where they say it is, by its names.)
export function madeUp(x: SimulationExample, n: number, d: Pick<ResponsibilityDocument, "trigger">, repository: { id: string; fullName: string; project: string | null } | null, now: string): Found {
  const waitsFor = d.trigger.kind === "event" ? d.trigger.events[0] : d.trigger.kind === "condition" ? "condition" : TIME;
  const of = repository === null ? {} : { repository: repository.fullName, ...(repository.project === null ? {} : { project: repository.project }) };
  return {
    subject: `${EXAMPLE}:${n}`, round: "1", what: x.event ?? waitsFor ?? TIME, workType: x.workType, title: x.title, url: null, facts: { ...of, ...x.facts }, source: EXAMPLE, entry: null, correlationId: `${EXAMPLE}:${n}`, causalDepth: 0, reference: "",
    repositories: repository === null ? [] : [repository.id], toldAt: x.at ?? now,
  };
}

// ---- what comes of one ------------------------------------------------------------------------------------------------------

export interface Came {
  outcome: SimulatedOutcome;
  reason: { code: string; words: string };
  until: string | null;
  missionId: string | null;
}

// What nobody says but a simulation.
const WORDS = {
  begins: "Nothing is in its way: work on it would begin by itself.",
  off_hours: "It came when its employee did not work. Once they do again, work on it would begin.",
  off_hours_asks: "It came when its employee did not work. Once they do again, you would be asked whether work on it may begin.",
  given: "It is there, and its next piece of work would be given it.",
  handed_over: "An earlier piece of its work was given it already, and nothing was said of it since.",
  no_room: "One piece of work is given only so much: the one after that would be given it.",
  other_event: "This responsibility does not wait for that to happen.",
  elsewhere: "This responsibility does not watch that repository.",
  looks_nowhere: "This responsibility looks nowhere: its work is about nothing that is found.",
} as const;
export const said = (outcome: SimulatedOutcome, code: keyof typeof WORDS): Came => ({ outcome, reason: { code, words: WORDS[code] }, until: null, missionId: null });

const BY_ITS_REASON: Partial<Record<ReasonCode, SimulatedOutcome>> = {
  not_matching: "not_matching", nothing_in_it: "not_matching",
  own_work: "own_doing", not_independent: "own_doing", too_deep: "own_doing",
  no_longer_so: "over", missed: "over",
  observed: "noted",
  // (Somebody found it before, and waits with it.)
  asked_already: "handled",
};
const BY_ITS_END: Record<Exclude<Verdict["to"], "READY">, SimulatedOutcome> = { NO_ACTION: "handled", LINKED: "handled", DEFERRED: "waits", BLOCKED: "blocked", SUPERSEDED: "blocked" };
// Those that are over at a time somebody knows. (Of all others the time is when it is asked again.)
const OVER_THEN: readonly string[] = ["snoozed", "often", "too_many"];

// What an answer that settles it, or has it wait, would come to.
export function comesTo(v: Exclude<Verdict, { to: "READY" }>, o: Pick<Occurrence, "putOff"> | null = null): Came {
  const until = v.to !== "DEFERRED" ? null : v.reason.code === "put_off" ? (o?.putOff?.until ?? null) : OVER_THEN.includes(v.reason.code) ? new Date(v.until).toISOString() : null;
  return { outcome: BY_ITS_REASON[v.reason.code] ?? BY_ITS_END[v.to], reason: v.reason, until, missionId: "missionId" in v ? (v.missionId ?? null) : null };
}

// The answers that hold only for as long as things are as they were: who finds it again asks again.
const ASKED_AGAIN: readonly string[] = ["not_matching", "no_longer_so", "observed"];
// What became of one that was found before, where that is the last word on it (null: it is not).
export function settledAs(o: Pick<Occurrence, "state" | "reason" | "missionId">): Came | null {
  if ((o.state !== "LINKED" && o.state !== "CANCELLED" && o.state !== "NO_ACTION") || o.reason === null || ASKED_AGAIN.includes(o.reason.code)) return null;
  return { outcome: BY_ITS_REASON[o.reason.code as ReasonCode] ?? "handled", reason: o.reason, until: null, missionId: o.missionId };
}

// What one that may begin comes to, by what it is asked last (`asks` null: nobody is asked).
export const beginsAs = (asks: Reason | null): Came => (asks === null ? said("begins", "begins") : { outcome: "asks", reason: asks, until: null, missionId: null });
export const deniedAs = (reason: Reason): Came => ({ outcome: "blocked", reason, until: null, missionId: null });

// The same of one that came when its employee does not work: it waits until they do, and that is all that is in its way.
export function inItsTime(c: Came, works: WorkingTime, toldAt: string | null): Came {
  if (toldAt === null || (c.outcome !== "begins" && c.outcome !== "asks")) return c;
  const [came, from] = [Date.parse(toldAt), worksFrom(works, Date.parse(toldAt))];
  return from === came ? c : { ...said("off_hours", c.outcome === "begins" ? "off_hours" : "off_hours_asks"), until: from === null ? null : new Date(from).toISOString() };
}

// What becomes of one of several things a piece of work could be about, by why it is left out (null: it is given it).
export function givenAs(out: LeftOut | null, o: Pick<Occurrence, "round" | "foundAt">, works: readonly Work[], now: number): Came {
  if (out === null) return said("given", "given");
  if (out === "handed_over") return said("handled", "handed_over");
  if (out === "no_room") return said("waits", "no_room");
  if (out === "taken") {
    const by = alreadyOf(o, works, now);
    return by === null || by.to === "READY" ? { outcome: "handled", reason: reasonOf("asked_already"), until: null, missionId: null } : comesTo(by);
  }
  return comesTo({ to: "NO_ACTION", reason: reasonOf(out), decision: "NO_ACTION" });
}

// Why it is none of the responsibility's business: the kinds of work it would have to be one of, and each condition that does
// not hold of it.
export function mismatchOf(d: Pick<ResponsibilityDocument, "workTypes" | "conditions">, f: Parameters<typeof isItsBusiness>[1]): { wanted: WorkType[]; conditions: ConditionTrace[] } {
  const wanted = d.workTypes.length > 0 && !d.workTypes.includes(f.workType as WorkType) ? d.workTypes : [];
  return { wanted, conditions: evaluateConditions(d.conditions, fieldsOf(f)).trace.filter((t) => !t.holds) };
}

// ---- all of them together -------------------------------------------------------------------------------------------------

export function countsOf(things: readonly Pick<SimulatedThing, "outcome">[]): SimulatedCounts["counts"] {
  const counts = Object.fromEntries(SIMULATED_OUTCOMES.map((o) => [o, 0])) as SimulatedCounts["counts"];
  for (const t of things) counts[t.outcome] += 1;
  return counts;
}

const when = (t: Pick<SimulatedThing, "toldAt">): number => (t.toldAt === null ? 0 : Date.parse(t.toldAt));
// Those something would come of first, each in its place, and of the rest the newest first: so many of each.
export function shownOf(things: readonly SimulatedThing[]): SimulatedThing[] {
  const rank = (t: SimulatedThing): number => SIMULATED_OUTCOMES.indexOf(t.outcome);
  const all = [...things].sort((a, b) => rank(a) - rank(b) || (a.place ?? Infinity) - (b.place ?? Infinity) || when(b) - when(a) || (a.key < b.key ? -1 : 1));
  const n = new Map<SimulatedOutcome, number>();
  return all.filter((t) => {
    n.set(t.outcome, (n.get(t.outcome) ?? 0) + 1);
    return (n.get(t.outcome) as number) <= SIMULATION_LIMITS.shown;
  });
}

type Tried = Pick<SimulatedThing, "key" | "title" | "reference" | "outcome">;
// Which of these would come to something else (`unasked`: what either of them asked nothing further says nothing).
export function differencesOf(before: readonly Tried[], after: readonly Tried[], unasked: ReadonlySet<string>): { key: string; title: string; reference: string; before: SimulatedOutcome | null; after: SimulatedOutcome | null }[] {
  const [was, is] = [before, after].map((of) => new Map(of.map((t) => [t.key, t]))) as [Map<string, Tried>, Map<string, Tried>];
  return [...new Set([...is.keys(), ...was.keys()])].filter((key) => !unasked.has(key) && was.get(key)?.outcome !== is.get(key)?.outcome).map((key) => {
    const { title, reference } = (is.get(key) ?? was.get(key)) as Tried;
    return { key, title, reference, before: was.get(key)?.outcome ?? null, after: is.get(key)?.outcome ?? null };
  });
}

// What one piece of work there would be comes to, by the answer that settles it (null: none does, and it may begin).
export function pieceOf(came: Came | null, { given, leftOut }: Pick<SimulatedPiece, "given" | "leftOut">): SimulatedPiece {
  const { outcome, reason } = came ?? said("begins", "begins");
  const code = reason.code === "nothing_found" || reason.code === "all_at_work" ? "nothing" : outcome;
  const as = code === "nothing" || code === "asks" || code === "noted" || code === "waits" || code === "blocked" || code === "begins" ? code : "nothing";
  const words = as === "begins" ? "Nothing is in its way: it would begin by itself." : reason.words;
  return { outcome: as, reason: { code: reason.code, words }, given: as === "nothing" ? 0 : given, leftOut: as === "nothing" ? 0 : leftOut };
}

// ---- what is reckoned -----------------------------------------------------------------------------------------------------

// On which of its days so many pieces of work would have begun: each as soon as its employee works after it came, and no more
// in a day than a day has room for. What is not begun `until` then is `behind`.
export function reckoned(came: readonly number[], until: number, works: WorkingTime, aDay: number): { pieces: number; busiest: { day: string; pieces: number } | null; behind: number } {
  const days = new Map<string, number>();
  let free = -Infinity;
  let behind = 0;
  for (const at of [...came].sort((a, b) => a - b)) {
    let begins = worksFrom(works, Math.max(at, free));
    while (begins !== null && begins <= until && (days.get(localDay(works.timezone, begins)) ?? 0) >= aDay) {
      free = dayEnds(works.timezone, begins);
      begins = worksFrom(works, free);
    }
    if (begins === null || begins > until) {
      behind += 1;
      continue;
    }
    const day = localDay(works.timezone, begins);
    days.set(day, (days.get(day) ?? 0) + 1);
  }
  const [busiest] = [...days].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return { pieces: [...days.values()].reduce((n, x) => n + x, 0), busiest: busiest === undefined ? null : { day: busiest[0], pieces: busiest[1] }, behind };
}
