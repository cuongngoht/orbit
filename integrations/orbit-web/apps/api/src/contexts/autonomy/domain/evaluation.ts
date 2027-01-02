// WHAT BECOMES OF SOMETHING FOUND (pure). The same questions in the same order, whatever was found and whoever looks: the
// first that has an answer settles it, and what none has an answer to may begin in its turn. Rules come first and cost
// nothing; what needs somebody else's answer is only asked when they leave it open.
//
//   1  is it nothing any more: its time was missed, its responsibility or its employee is off or has ended
//   2  would it go round in a circle: its own work, or the end of a long chain of work that began by itself (and, where it
//      would judge it: is it somebody else's)
//   3  is it what the responsibility is for: its kinds of work, its conditions
//   4  is it not the time: its owner put it off, a pause, its employee's hours
//   5  is it still so: it is closed since, or somebody else's, or its employee may not know of it any more
//   6  is somebody at it already, for the same purpose (already.ts)
//   7  was it at this again and again today, or is it one more of a great many things that came of one
//   8  is there anything to do: what its sources say there is, where it is about several things
//   9  may it begin: its employee only observes, nobody said yes, something it needs is not there
import { AUTOMATION_LIMITS, type AutonomyStandingView, type FailureClass, type ResponsibilityDocument, type ResponsibilityKind, type WorkDecision, type WorkType } from "@orbit-web/contracts";
import { evaluateConditions } from "../../automation/domain/conditions.js";
import { backoff } from "./looks.js";
import type { Gathering, Occurrence, OccurrenceFacts } from "./occurrence.js";
import { isPutOff } from "./precedence.js";
import { reasonOf, type Reason } from "./reasons.js";
import { hasEnded, type Responsibility } from "./responsibility.js";
import { missedOf, TIME } from "./time-findings.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// (`missionId`: the work it was decided by, or waits for.)
export type Verdict =
  | { to: "NO_ACTION"; reason: Reason; decision: WorkDecision; missionId?: string }
  | { to: "SUPERSEDED"; reason: Reason }
  | { to: "DEFERRED"; reason: Reason; until: number; missionId?: string }
  // That work stands for it: nothing is begun.
  | { to: "LINKED"; reason: Reason; decision: WorkDecision; missionId: string }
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
// What a piece of work came of: who made it is its `kind` and `ref`; of what an employee began by itself, whose that is and
// what it is for. `workers`: everybody who had a part in it.
export interface Origin {
  kind: string | null;
  ref: string | null;
  employeeId: string | null;
  work: string | null;
  workers: readonly string[];
}
export interface Whose {
  id: string;
  employeeId: string;
  kind: ResponsibilityKind;
}
// What judges somebody's work is never the work of whoever had a part in it, whoever gave that.
const JUDGES: readonly ResponsibilityKind[] = ["review", "verify"];
// Whether something came of a responsibility's own work -- or of its employee's other work of the same kind: nobody reports on
// their own report, nor looks into what they looked into, and nobody reviews what they made.
export const isOwnWork = (r: Whose, origin: Origin): boolean =>
  (origin.kind === "responsibility" && (origin.ref === r.id || (origin.employeeId === r.employeeId && origin.work === r.kind))) || (JUDGES.includes(r.kind) && origin.workers.includes(r.employeeId));
// How far it is from anything a person did.
export const isTooDeep = (f: { causalDepth: number }): boolean => f.causalDepth > AUTOMATION_LIMITS.maxCausalDepth;

function missed({ o }: Seen): Verdict | null {
  const times = missedOf(o);
  return times === null ? null : nothing(reasonOf("missed", times === 1 ? "Its time passed while nobody was there for it." : `${times} of its times passed while nobody was there for them.`));
}
// (What nobody can read says nothing of what it is for: a person saves it again.)
const unreadable = ({ r }: Seen): Verdict | null => (r.problems.length === 0 ? null : { to: "BLOCKED", reason: reasonOf("not_ready", "What its responsibility says cannot be read: it has to be saved again."), failure: "PERMANENT", until: null });
function isOff({ r, employee, started, now }: Seen): Verdict | null {
  if (r.state === "retired") return over(reasonOf("retired"));
  if (r.state !== "enabled" && r.state !== "paused") return over(reasonOf("switched_off"));
  if (hasEnded(r.document, started, now)) return over(reasonOf("ended"));
  if (employee.state === "off") return over(reasonOf("switched_off", "Its employee's autonomy is switched off."));
  return employee.state === "expired" ? over(reasonOf("ended", "The time its employee's autonomy was set for is over.")) : null;
}
const circles = ({ o, r }: Seen): Verdict | null => (o.facts.ownWork === true ? nothing(reasonOf(JUDGES.includes(r.document.kind) ? "not_independent" : "own_work")) : isTooDeep(o) ? nothing(reasonOf("too_deep")) : null);
const matches = ({ o, r }: Seen): Verdict | null => (o.what === TIME || isItsBusiness(r.document, o) ? null : nothing(reasonOf("not_matching")));
function notNow({ o, r, employee, now }: Seen): Verdict | null {
  const later = (reason: Reason, until: string | null): Verdict => ({ to: "DEFERRED", reason, until: until === null ? now + HOUR : Math.max(Date.parse(until), now) });
  if (isPutOff(o, now)) return later(putOffUntil(o.putOff?.until ?? null), o.putOff?.until ?? null);
  const until = r.pause?.until ?? null;
  if (r.state === "paused" && (until === null || Date.parse(until) > now)) return later(reasonOf("paused"), until);
  return employee.state === "on" ? null : later(reasonOf("not_now", employee.words), employee.until);
}

export const putOffUntil = (until: string | null): Reason => reasonOf("put_off", until === null ? "You put it off until you say otherwise." : "You put it off for a while.");

// Questions 1 to 4.
const FIRST = [missed, unreadable, isOff, circles, matches, notNow];
export function firstLook(s: Seen): Verdict | null {
  for (const ask of FIRST) {
    const said = ask(s);
    if (said !== null) return said;
  }
  return null;
}

// What where it was found says of it now: it is not so any more; it is, and how it stands now where that can be said; its
// employee may not know of it any more; whose it is put it off there; or nobody can say.
export type Fresh = Pick<Occurrence, "title" | "url" | "facts">;
export type Now = { so: false; why?: string } | { so: true; is?: Fresh; later?: { reason: Reason; until: string | null } | null } | { barred: string } | { failing: string };

// How long it waits before somebody is asked again who could not say.
const CANNOT_SAY = 10 * 60_000;

// How often what its owner is asked about is looked at while they have not answered: nobody is left with a question about
// something that is over.
export const ASKED_STILL = HOUR;

// Question 5.
export function stillSo(n: Now, now: number): Verdict | null {
  if ("barred" in n) return { to: "BLOCKED", reason: reasonOf("no_access", n.barred), failure: "AUTHORIZATION", until: null };
  if ("failing" in n) return { to: "DEFERRED", reason: reasonOf("source_unavailable", n.failing), until: now + CANNOT_SAY };
  if (!n.so) return nothing(reasonOf("no_longer_so", n.why));
  const later = n.later ?? null;
  return later === null ? null : { to: "DEFERRED", reason: later.reason, until: later.until === null ? now + HOUR : Math.max(Date.parse(later.until), now) };
}

// How often one responsibility is at work on one and the same thing in a day, whatever becomes of that thing meanwhile; and
// how much is begun in a day of all that came of one thing, once some of it began by itself. So whatever goes round in a
// circle all the same -- through a provider, through several employees -- goes round slowly, and a person sees it.
export const AGAIN_A_DAY = 5;
export const OF_ONE_A_DAY = 20;
// When, since a day ago, each piece of its work on this very thing was begun, and each that came of the same as this did,
// earliest first.
export interface Lately {
  onIt: readonly string[];
  ofTheSame: readonly string[];
}
export const lastDay = (now: number): string => new Date(now - DAY).toISOString();

// Question 7.
export function tooOften(o: Pick<Occurrence, "causalDepth">, { onIt, ofTheSame }: Lately, now: number): Verdict | null {
  const room = (began: readonly string[], most: number): number | null => (began.length < most ? null : Math.max(now, Date.parse(began[began.length - most] as string) + DAY));
  const often = room(onIt, AGAIN_A_DAY);
  if (often !== null) return { to: "DEFERRED", reason: reasonOf("often"), until: often };
  const many = o.causalDepth === 0 ? null : room(ofTheSame, OF_ONE_A_DAY);
  return many === null ? null : { to: "DEFERRED", reason: reasonOf("too_many"), until: many };
}

// What its sources say there is to do (null: it is about what was found, and nothing else), or that one of them cannot say.
export type Gathered = Gathering | { failing: string; retryAt: number } | null;

// Question 8.
export function anythingToDo(g: Gathered): Verdict | null {
  if (g === null) return null;
  if ("failing" in g) return { to: "DEFERRED", reason: reasonOf("source_unavailable", g.failing), until: g.retryAt };
  if (g.items.length > 0) return null;
  return g.taken.length > 0 ? nothing(reasonOf("all_at_work"), "IGNORE_DUPLICATE") : nothing(reasonOf("nothing_found"));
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

// Question 9.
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

// What one that may begin is asked last: what the account's policy says of it, and whether its owner is asked before it does.
// (`named`: a mission under way names it, and may be about it already: nobody but a person says. `said`: what its employee's
// AI said of it makes it a question. Whoever said yes to just this is asked nothing more.)
export interface AskedLast {
  policy: { verdict: "allow" | "deny" | "require_approval"; reasonCodes: readonly string[] };
  approved: boolean;
  named: boolean;
  said: Reason | null;
}
// (`asks` null: nobody is asked, and it begins.)
export function lastWord(d: Pick<ResponsibilityDocument, "askBeforeStart">, settings: { mode: string; backgroundAllowed: boolean }, { policy, approved, named, said }: AskedLast): { denied: Reason } | { asks: Reason | null } {
  if (policy.verdict === "deny") return { denied: reasonOf("policy_denies", `The account's policy does not let it begin (${policy.reasonCodes.join(", ")}).`) };
  if (approved) return { asks: null };
  if (named) return { asks: reasonOf("seems_at_work") };
  return { asks: policy.verdict === "require_approval" ? reasonOf("policy_asks") : (said ?? asksFirst(d, settings)) };
}

// When something that failed by no fault of its own is tried again: later each time, and after as many tries as its employee
// is allowed not by itself any more.
export const triedAgainAt = (failures: number, tries: number, seed: string, now: number): number | null => (failures >= tries ? null : now + backoff(failures + 1, seed));

// Who is not free for it now, whose desk or connection is not ready, or what somebody else has begun: that passes.
export const TAKEN = "taken";
const WAITED_FOR = ["employee_busy", "employee_ineligible", TAKEN];
// What kind of failure it is that the office did not make its mission, by what it refused it with.
export function failureOf(kind: string, code: string): FailureClass {
  if (code === "security_review_required") return "HUMAN_DECISION";
  if (kind === "unavailable" || kind === "limited") return "TRANSIENT";
  if (kind === "forbidden") return "AUTHORIZATION";
  return WAITED_FOR.includes(code) ? "RESOURCE" : "PERMANENT";
}
