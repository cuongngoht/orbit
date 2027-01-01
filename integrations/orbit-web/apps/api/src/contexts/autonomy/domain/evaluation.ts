// WHAT BECOMES OF SOMETHING FOUND (pure). The same questions in the same order, whatever was found and whoever looks: the
// first that has an answer settles it, and what none has an answer to may begin in its turn. Rules come first and cost
// nothing; what needs somebody else's answer is only asked when they leave it open.
//
//   1  is it nothing any more: its time was missed, its responsibility or its employee is off or has ended
//   2  would it go round in a circle: its own work, or the end of a long chain of work that began by itself
//   3  is it what the responsibility is for: its kinds of work, its conditions
//   4  is it not the time: a pause, its employee's hours
//   5  is it still so: it is closed since, or somebody else's, or its employee may not know of it any more
//   6  is there anything to do: what its sources say there is, where it is about several things
//   7  may it begin: its employee only observes, nobody said yes, something it needs is not there
import { AUTOMATION_LIMITS, type AutonomyStandingView, type FailureClass, type ResponsibilityDocument, type WorkDecision, type WorkType } from "@orbit-web/contracts";
import { evaluateConditions } from "../../automation/domain/conditions.js";
import { backoff } from "./looks.js";
import type { Gathering, Occurrence, OccurrenceFacts } from "./occurrence.js";
import { reasonOf, type Reason } from "./reasons.js";
import { hasEnded, type Responsibility } from "./responsibility.js";
import { missedOf, TIME } from "./time-findings.js";

const HOUR = 3_600_000;

export type Verdict =
  | { to: "NO_ACTION"; reason: Reason; decision: WorkDecision }
  | { to: "SUPERSEDED"; reason: Reason }
  | { to: "DEFERRED"; reason: Reason; until: number }
  // `until`: when it is tried again by itself (null: not before something changes).
  | { to: "BLOCKED"; reason: Reason; failure: FailureClass; until: number | null }
  | { to: "READY"; authorizationId: string };

export interface Seen {
  o: Occurrence;
  r: Responsibility;
  employee: AutonomyStandingView;
  // How many pieces of work it has begun, ever.
  started: number;
  now: number;
}

const nothing = (reason: Reason, decision: WorkDecision = "NO_ACTION"): Verdict => ({ to: "NO_ACTION", reason, decision });
const over = (reason: Reason): Verdict => ({ to: "SUPERSEDED", reason });

// What a condition may ask about: what is known of it, and what it is called and is.
export const fieldsOf = (f: { title: string; workType: string | null; facts: OccurrenceFacts }): OccurrenceFacts => ({ ...f.facts, title: f.title, type: f.workType });

// Whether something is the responsibility's business: of its kinds of work, and as its conditions say.
export function isItsBusiness(d: Pick<ResponsibilityDocument, "workTypes" | "conditions">, f: { title: string; workType: string | null; facts: OccurrenceFacts }): boolean {
  if (d.workTypes.length > 0 && !d.workTypes.includes(f.workType as WorkType)) return false;
  return evaluateConditions(d.conditions, fieldsOf(f)).holds;
}
// What it came of, and how far that is from anything a person did.
export const isOwnWork = (r: Pick<Responsibility, "id">, origin: { kind: string | null; ref: string | null }): boolean => origin.kind === "responsibility" && origin.ref === r.id;
export const isTooDeep = (f: { causalDepth: number }): boolean => f.causalDepth > AUTOMATION_LIMITS.maxCausalDepth;

function missed({ o }: Seen): Verdict | null {
  const times = missedOf(o);
  return times === null ? null : nothing(reasonOf("missed", times === 1 ? "Its time passed while nobody was there for it." : `${times} of its times passed while nobody was there for them.`));
}
function isOff({ r, employee, started, now }: Seen): Verdict | null {
  if (r.state === "retired") return over(reasonOf("retired"));
  if (r.state !== "enabled" && r.state !== "paused") return over(reasonOf("switched_off"));
  if (hasEnded(r.document, started, now)) return over(reasonOf("ended"));
  if (employee.state === "off") return over(reasonOf("switched_off", "Its employee's autonomy is switched off."));
  return employee.state === "expired" ? over(reasonOf("ended", "The time its employee's autonomy was set for is over.")) : null;
}
const circles = ({ o }: Seen): Verdict | null => (o.facts.ownWork === true ? nothing(reasonOf("own_work")) : isTooDeep(o) ? nothing(reasonOf("too_deep")) : null);
const matches = ({ o, r }: Seen): Verdict | null => (o.what === TIME || isItsBusiness(r.document, o) ? null : nothing(reasonOf("not_matching")));
function notNow({ r, employee, now }: Seen): Verdict | null {
  const later = (reason: Reason, until: string | null): Verdict => ({ to: "DEFERRED", reason, until: until === null ? now + HOUR : Math.max(Date.parse(until), now) });
  const until = r.pause?.until ?? null;
  if (r.state === "paused" && (until === null || Date.parse(until) > now)) return later(reasonOf("paused"), until);
  return employee.state === "on" ? null : later(reasonOf("not_now", employee.words), employee.until);
}

// Questions 1 to 4.
const FIRST = [missed, isOff, circles, matches, notNow];
export function firstLook(s: Seen): Verdict | null {
  for (const ask of FIRST) {
    const said = ask(s);
    if (said !== null) return said;
  }
  return null;
}

// What where it was found says of it now: it is not so any more; it is, and how it stands now where that can be said; its
// employee may not know of it any more; or nobody can say.
export type Fresh = Pick<Occurrence, "title" | "url" | "facts">;
export type Now = { so: false; why?: string } | { so: true; is?: Fresh } | { barred: string } | { failing: string };

// How long it waits before somebody is asked again who could not say.
const CANNOT_SAY = 10 * 60_000;

// Question 5.
export function stillSo(n: Now, now: number): Verdict | null {
  if ("barred" in n) return { to: "BLOCKED", reason: reasonOf("no_access", n.barred), failure: "AUTHORIZATION", until: null };
  if ("failing" in n) return { to: "DEFERRED", reason: reasonOf("source_unavailable", n.failing), until: now + CANNOT_SAY };
  return n.so ? null : nothing(reasonOf("no_longer_so", n.why));
}

// What its sources say there is to do (null: it is about what was found, and nothing else), or that one of them cannot say.
export type Gathered = Gathering | { failing: string; retryAt: number } | null;

// Question 6.
export function anythingToDo(g: Gathered): Verdict | null {
  if (g === null) return null;
  if ("failing" in g) return { to: "DEFERRED", reason: reasonOf("source_unavailable", g.failing), until: g.retryAt };
  return g.items.length === 0 ? nothing(reasonOf("nothing_found")) : null;
}

export interface Permission {
  mode: string | null;
  // A person's yes to what it says now, in force.
  yes: { id: string } | null;
  // What of it is not there, or is not its any more (null: nothing) -- and whether that comes right by itself.
  barred: { code: string; words: string; passes: boolean } | null;
  // How often it could not go on before, and what it is tried again by.
  failures: number;
  seed: string;
}

// What nobody puts right by waiting, and what a person has to let it have again.
const PERMANENT = ["autonomy_not_possible", "responsibility_unreadable", "too_many_repositories"];
// What is only not now: an emergency stop is lifted, and whoever is away comes back.
const PASSES = ["autonomy_stopped", "employee_away"];
export const isOnlyNotNow = (barred: { code: string }): boolean => PASSES.includes(barred.code);

// Question 7.
export function mayBegin(p: Permission, now: number): Verdict {
  if (p.mode === "observe" || p.mode === null) return nothing(reasonOf("observed"));
  if (p.yes === null) return { to: "BLOCKED", reason: reasonOf("no_grant"), failure: "AUTHORIZATION", until: null };
  if (p.barred !== null && isOnlyNotNow(p.barred)) return { to: "DEFERRED", reason: reasonOf("not_now", p.barred.words), until: now + HOUR };
  if (p.barred?.passes === true) return { to: "BLOCKED", reason: reasonOf("not_ready", p.barred.words), failure: "RESOURCE", until: now + backoff(p.failures + 1, p.seed) };
  if (p.barred !== null) return { to: "BLOCKED", reason: reasonOf("not_ready", p.barred.words), failure: PERMANENT.includes(p.barred.code) ? "PERMANENT" : "AUTHORIZATION", until: null };
  return { to: "READY", authorizationId: p.yes.id };
}

// Who is asked before it begins (null: nobody -- its employee may begin by itself, and so may this responsibility).
export function asksFirst(d: Pick<ResponsibilityDocument, "askBeforeStart">, settings: { mode: string; backgroundAllowed: boolean }): Reason | null {
  if (settings.mode === "recommend") return reasonOf("asks_first", "Its employee recommends, and begins what you approve.");
  if (!settings.backgroundAllowed) return reasonOf("asks_first", "Its employee asks for your approval before it begins anything by itself.");
  return d.askBeforeStart ? reasonOf("asks_first", "This responsibility asks for your approval before each piece of work.") : null;
}

// When something that failed by no fault of its own is tried again: later each time, and after as many tries as its employee
// is allowed not by itself any more.
export const triedAgainAt = (failures: number, tries: number, seed: string, now: number): number | null => (failures >= tries ? null : now + backoff(failures + 1, seed));

// Who is not free for it now, or whose desk or connection is not ready: that passes.
const WAITED_FOR = ["employee_busy", "employee_ineligible"];
// What kind of failure it is that the office did not make its mission, by what it refused it with.
export function failureOf(kind: string, code: string): FailureClass {
  if (code === "security_review_required") return "HUMAN_DECISION";
  if (kind === "unavailable" || kind === "limited") return "TRANSIENT";
  if (kind === "forbidden") return "AUTHORIZATION";
  return WAITED_FOR.includes(code) ? "RESOURCE" : "PERMANENT";
}
