import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AutonomyStandingView } from "@orbit-web/contracts";
import { document, finding } from "../../../testing/autonomy-rows.js";
import { AGAIN_A_DAY, anythingToDo, asksFirst, failureOf, firstLook, isItsBusiness, isOnlyNotNow, isOwnWork, lastDay, lastWord, mayBegin, OF_ONE_A_DAY, stillSo, TAKEN, tooOften, triedAgainAt, type AskedLast, type Origin, type Permission, type Seen, type Verdict } from "./evaluation.js";
import type { Occurrence } from "./occurrence.js";
import { reasonOf } from "./reasons.js";
import type { Responsibility } from "./responsibility.js";

const NOW = Date.parse("2027-01-04T02:00:00Z");
const HOUR = 3_600_000;
const at = (hours: number): string => new Date(NOW + hours * HOUR).toISOString();
const ON: AutonomyStandingView = { state: "on", words: "On.", until: null };
const seen = (f: Partial<Occurrence> = {}, r: Partial<Responsibility> = {}, over: Partial<Seen> = {}): Seen => ({
  o: { ...finding(1), priority: null, putOff: null, ...f } as Occurrence,
  r: { id: "r", state: "enabled", pause: null, problems: [], document: document(), ...r } as Responsibility,
  employee: ON, started: 0, now: NOW, ...over,
});
const code = (v: Verdict | null): string | null => (v === null ? null : v.to === "READY" ? "READY" : `${v.to} ${v.reason.code}`);

describe("the questions asked first, in their order", () => {
  test("what is its business, while everybody it is about works, has no answer yet", () => {
    assert.equal(firstLook(seen()), null);
  });

  test("a time that was missed is only written down, whatever else is so", () => {
    const v = firstLook(seen({ what: "time", facts: { missed: 3 } }, { state: "disabled" }));
    assert.equal(code(v), "NO_ACTION missed");
    assert.match(v?.to === "NO_ACTION" ? v.reason.words : "", /^3 of its times/);
  });

  test("what nobody can read begins nothing, and says so, until a person saves it again", () => {
    const v = firstLook(seen({}, { problems: ["kind must be one of monitor"], document: {} as Responsibility["document"] }));
    assert.deepEqual([code(v), v?.to === "BLOCKED" ? [v.failure, v.until] : null], ["BLOCKED not_ready", ["PERMANENT", null]]);
  });

  test("what is off or has ended looks after nothing any more", () => {
    assert.equal(code(firstLook(seen({}, { state: "retired" }))), "SUPERSEDED retired");
    assert.equal(code(firstLook(seen({}, { state: "disabled" }))), "SUPERSEDED switched_off");
    assert.equal(code(firstLook(seen({}, { document: document({ expiry: { at: at(-1), afterStarts: null } }) }))), "SUPERSEDED ended");
    assert.equal(code(firstLook(seen({}, { document: document({ expiry: { at: null, afterStarts: 2 } }) }, { started: 2 }))), "SUPERSEDED ended");
    assert.equal(code(firstLook(seen({}, {}, { employee: { state: "off", words: "", until: null } }))), "SUPERSEDED switched_off");
    assert.equal(code(firstLook(seen({}, {}, { employee: { state: "expired", words: "", until: null } }))), "SUPERSEDED ended");
  });

  test("nothing goes round in a circle", () => {
    assert.equal(code(firstLook(seen({ facts: { labels: ["bug"], ownWork: true } }))), "NO_ACTION own_work");
    assert.equal(code(firstLook(seen({ causalDepth: 4 }))), "NO_ACTION too_deep");
    assert.equal(firstLook(seen({ causalDepth: 3 })), null);
  });

  test("what is none of its business is not begun -- but a time is always its own", () => {
    assert.equal(code(firstLook(seen({ workType: "task" }))), "NO_ACTION not_matching");
    const bugs = { document: document({ conditions: { all: [{ field: "labels", op: "contains", value: "crash" }] } }) };
    assert.equal(code(firstLook(seen({}, bugs))), "NO_ACTION not_matching");
    assert.equal(firstLook(seen({ facts: { labels: ["crash"] } }, bugs)), null);
    assert.equal(firstLook(seen({ what: "time", workType: null, facts: {} }, bugs)), null);
  });

  test("a pause, a night, a weekend and an emergency stop only put it off", () => {
    const paused = (until: string | null): Verdict | null => firstLook(seen({}, { state: "paused", pause: { since: at(-2), until, reason: "" } }));
    assert.deepEqual([code(paused(at(5))), (paused(at(5)) as { until: number }).until], ["DEFERRED paused", NOW + 5 * HOUR]);
    assert.deepEqual([code(paused(null)), (paused(null) as { until: number }).until], ["DEFERRED paused", NOW + HOUR], "nobody can say when: it is asked again");
    assert.equal(paused(at(-1)), null, "a pause that is over is none");
    for (const state of ["resting", "paused", "away", "not_yet", "stopped"] as const) assert.equal(code(firstLook(seen({}, {}, { employee: { state, words: "Not now.", until: at(9) } }))), "DEFERRED not_now", state);
  });

  test("its owner's putting it off is asked before every other reason to wait, and is over when they said", () => {
    const off = (until: string | null, over: Partial<Seen> = {}): Verdict | null => firstLook(seen({ putOff: { at: at(-2), until } }, {}, over));
    assert.deepEqual([code(off(at(5))), (off(at(5)) as { until: number }).until], ["DEFERRED put_off", NOW + 5 * HOUR]);
    assert.deepEqual([code(off(null)), (off(null) as { until: number }).until], ["DEFERRED put_off", NOW + HOUR], "until they say otherwise: it is looked at now and then whether it is still to be done at all");
    assert.equal(off(at(0)), null);
    assert.equal(code(off(at(5), { employee: { state: "resting", words: "At night.", until: at(9) } })), "DEFERRED put_off");
    assert.equal(code(off(at(5), { employee: { state: "off", words: "", until: null } })), "SUPERSEDED switched_off", "what is over is over, put off or not");
  });
});

test("its conditions ask about what it is and what it is called too", () => {
  const f = finding(1);
  const all = (field: string, value: string) => isItsBusiness({ workTypes: [], conditions: { all: [{ field, op: "eq", value }] } }, f);
  assert.deepEqual([all("type", "issue"), all("title", "Issue 1"), all("type", "bug"), all("severity", "high")], [true, true, false, false], "what is not known of it is not so");
});

test("whether it is still so: what is over ends it, what its employee may not know waits for a person, and who cannot say is asked again", () => {
  assert.equal(stillSo({ so: true }, NOW), null);
  assert.equal(stillSo({ so: true, is: finding(2) }, NOW), null);
  assert.deepEqual([stillSo({ so: false }, NOW), (stillSo({ so: false, why: "Nobody watches it any more." }, NOW) as { reason: { words: string } }).reason.words].map((x) => (typeof x === "string" ? x : code(x))), ["NO_ACTION no_longer_so", "Nobody watches it any more."]);
  assert.deepEqual(stillSo({ barred: "Mai may not read acme/web." }, NOW), { to: "BLOCKED", reason: { code: "no_access", words: "Mai may not read acme/web." }, failure: "AUTHORIZATION", until: null });
  assert.deepEqual(stillSo({ failing: "It is paused." }, NOW), { to: "DEFERRED", reason: { code: "source_unavailable", words: "It is paused." }, until: NOW + HOUR / 6 });
  const snoozed = reasonOf("snoozed");
  assert.deepEqual(stillSo({ so: true, later: { reason: snoozed, until: at(3) } }, NOW), { to: "DEFERRED", reason: snoozed, until: NOW + 3 * HOUR }, "whose it is put it off where it was found");
  assert.deepEqual([null, at(-3)].map((until) => (stillSo({ so: true, later: { reason: snoozed, until } }, NOW) as { until: number }).until), [NOW + HOUR, NOW]);
  assert.equal(stillSo({ so: true, later: null }, NOW), null);
});

test("what came of a responsibility's own work is not its business, nor what came of its employee's other work of the same kind", () => {
  const david = { id: "r1", employeeId: "david", kind: "report" as const };
  const of = (over: Partial<Origin>): boolean => isOwnWork(david, { kind: "responsibility", ref: "r2", employeeId: "linh", work: "report", workers: ["linh"], ...over });
  assert.deepEqual([of({ ref: "r1" }), of({ employeeId: "david" })], [true, true], "its own, and another report of David's");
  assert.deepEqual([of({}), of({ employeeId: "david", work: "investigate" })], [false, false], "a colleague's report, and something else David looks after");
  assert.equal(of({ kind: "trigger", ref: "r1", employeeId: null, work: null }), false, "a rule of the same id is none");
  assert.equal(of({ kind: null, ref: null, employeeId: null, work: null }), false, "what a person gave is nobody's own");
});

test("nobody reviews or verifies what they had a part in, whoever gave it to them; what judges nothing may look at it", () => {
  const given = (kind: "review" | "verify" | "follow_up", workers: string[]): boolean => isOwnWork({ id: "r1", employeeId: "david", kind }, { kind: null, ref: null, employeeId: null, work: null, workers });
  assert.deepEqual([given("review", ["linh", "david"]), given("verify", ["david"]), given("review", ["linh"]), given("follow_up", ["david"])], [true, true, false, false]);
  const own = seen({ facts: { labels: ["bug"], ownWork: true } });
  const judging = { ...own, r: { ...own.r, document: { ...own.r.document, kind: "review" as const } } };
  assert.deepEqual([code(firstLook(judging)), code(firstLook(own))], ["NO_ACTION not_independent", "NO_ACTION own_work"]);
});

describe("whether it was at this again and again", () => {
  const began = (...hours: number[]): string[] => hours.map((h) => at(h));
  const many = (n: number, from = -20): string[] => Array.from({ length: n }, (_, i) => at(from + i / 100));
  test("one thing is worked on so often a day by one responsibility, whatever becomes of it meanwhile", () => {
    assert.equal(tooOften({ causalDepth: 0 }, { onIt: many(AGAIN_A_DAY - 1), ofTheSame: [] }, NOW), null);
    const v = tooOften({ causalDepth: 0 }, { onIt: began(-20, -10, -5, -2, -1), ofTheSame: [] }, NOW);
    assert.deepEqual([code(v), (v as { until: number }).until], ["DEFERRED often", NOW + 4 * HOUR], "until the first of them is a day ago");
    assert.deepEqual((tooOften({ causalDepth: 0 }, { onIt: began(-23, -20, -10, -5, -2, -1), ofTheSame: [] }, NOW) as { until: number }).until, NOW + 4 * HOUR, "with one more, the one that makes room");
  });

  test("and so much comes of one thing in a day, of all that began by itself: what a person's own thing leads to is not counted", () => {
    const all = many(OF_ONE_A_DAY);
    assert.equal(tooOften({ causalDepth: 0 }, { onIt: [], ofTheSame: all }, NOW), null, "nothing began by itself before it");
    assert.equal(code(tooOften({ causalDepth: 1 }, { onIt: [], ofTheSame: all }, NOW)), "DEFERRED too_many");
    assert.equal(tooOften({ causalDepth: 1 }, { onIt: [], ofTheSame: all.slice(1) }, NOW), null);
    assert.equal(Date.parse(lastDay(NOW)), NOW - 24 * HOUR);
  });
});

describe("whether there is anything to do", () => {
  const g = (n: number, taken: string[] = []) => ({ items: Array.from({ length: n }, (_, i) => finding(i)), leftOut: 0, until: at(0), next: {}, taken, waits: [] });
  test("nothing there ends it; a source that cannot be read is not the same as nothing", () => {
    assert.equal(anythingToDo(null), null);
    assert.equal(anythingToDo(g(1)), null);
    assert.equal(code(anythingToDo(g(0))), "NO_ACTION nothing_found");
    assert.equal(anythingToDo(g(1, ["acme/tools#7"])), null, "what nobody is at is left");
    assert.deepEqual([code(anythingToDo(g(0, ["acme/tools#7"]))), (anythingToDo(g(0, ["acme/tools#7"])) as { decision: string }).decision], ["NO_ACTION all_at_work", "IGNORE_DUPLICATE"]);
    const v = anythingToDo({ failing: "GitHub does not answer.", retryAt: NOW + 7 });
    assert.deepEqual(v, { to: "DEFERRED", reason: { code: "source_unavailable", words: "GitHub does not answer." }, until: NOW + 7 });
  });
});

describe("whether it may begin", () => {
  const p = (over: Partial<Permission> = {}): Permission => ({ mode: "internal", yes: { id: "y" }, barred: null, failures: 0, seed: "s", ...over });
  const barred = (c: string, passes = false) => ({ code: c, words: "Something is in the way.", passes });

  test("only with a person's yes, and nothing in the way", () => {
    assert.deepEqual(mayBegin(p(), NOW), { to: "READY", authorizationId: "y" });
    assert.equal(code(mayBegin(p({ mode: "observe" }), NOW)), "NO_ACTION observed");
    assert.equal(code(mayBegin(p({ mode: null }), NOW)), "NO_ACTION observed", "one whose mode nobody knows begins nothing");
    assert.deepEqual(mayBegin(p({ yes: null }), NOW), { to: "BLOCKED", reason: { code: "no_grant", words: "Nobody has said yes to what its responsibility says now." }, failure: "AUTHORIZATION", until: null });
  });

  test("what is in the way is told apart: what passes, what is given back, what somebody has to change", () => {
    const of = (b: Permission["barred"], failures = 0): [string | null, string | null, number | null] => {
      const v = mayBegin(p({ barred: b, failures }), NOW);
      return [code(v), v.to === "BLOCKED" ? v.failure : null, "until" in v ? v.until : null];
    };
    assert.deepEqual(of(barred("autonomy_stopped")), ["DEFERRED not_now", null, NOW + HOUR]);
    assert.deepEqual(of(barred("employee_away")).slice(0, 1), ["DEFERRED not_now"]);
    const [is, kind, until] = of(barred("responsibility_not_ready", true));
    assert.deepEqual([is, kind], ["BLOCKED not_ready", "RESOURCE"]);
    assert.ok((until as number) > NOW && (until as number) < NOW + 2 * 60_000, "a desk that is being made ready");
    assert.ok((of(barred("responsibility_not_ready", true), 5)[2] as number) > NOW + 30 * 60_000, "and later each time");
    assert.deepEqual(of(barred("responsibility_not_ready")), ["BLOCKED not_ready", "AUTHORIZATION", null]);
    assert.deepEqual(of(barred("too_many_repositories")), ["BLOCKED not_ready", "PERMANENT", null]);
    assert.deepEqual([isOnlyNotNow({ code: "autonomy_stopped" }), isOnlyNotNow({ code: "responsibility_not_ready" })], [true, false]);
  });

  test("who is asked before it begins", () => {
    const ask = (askBeforeStart: boolean, mode: string, backgroundAllowed: boolean): boolean => asksFirst({ askBeforeStart }, { mode, backgroundAllowed }) !== null;
    assert.deepEqual([ask(false, "internal", true), ask(false, "governed_external", true)], [false, false]);
    assert.deepEqual([ask(false, "recommend", true), ask(false, "internal", false), ask(true, "internal", true)], [true, true, true], "whoever recommends, whoever was not let begin by itself, and what asks itself");
  });

  test("what it is asked last: the policy before anybody, and whoever was asked already nothing more", () => {
    const free = { mode: "internal", backgroundAllowed: true };
    const last = (over: Partial<AskedLast> = {}, settings = free, askBeforeStart = false): string | null => {
      const word = lastWord({ askBeforeStart }, settings, { policy: { verdict: "allow", reasonCodes: ["ALLOWED"] }, approved: false, named: false, said: null, ...over });
      return "denied" in word ? `denied ${word.denied.code}` : word.asks === null ? null : word.asks.code;
    };
    const [denies, asks] = [{ verdict: "deny" as const, reasonCodes: ["RULE_MATCHED"] }, { verdict: "require_approval" as const, reasonCodes: [] }];
    assert.equal(last(), null, "nobody is asked, and it begins");
    assert.deepEqual([last({ policy: denies, approved: true }), last({ policy: denies, named: true })], ["denied policy_denies", "denied policy_denies"], "no yes gets round it");
    assert.deepEqual([last({ policy: asks }), last({ policy: asks, approved: true })], ["policy_asks", null]);
    assert.deepEqual([last({ named: true, policy: asks }), last({ named: true, approved: true })], ["seems_at_work", null], "somebody may be at it: a person says");
    assert.deepEqual([last({ said: reasonOf("unclear") }), last({ said: reasonOf("unclear"), policy: asks })], ["unclear", "policy_asks"]);
    assert.deepEqual([last({}, { mode: "recommend", backgroundAllowed: true }), last({}, free, true), last({ approved: true }, free, true)], ["asks_first", "asks_first", null]);
  });
});

test("what failed is tried again later each time, and not for ever", () => {
  const [a, b] = [triedAgainAt(0, 3, "s", NOW), triedAgainAt(2, 3, "s", NOW)];
  assert.ok(a !== null && b !== null && a > NOW && b > a);
  assert.deepEqual([triedAgainAt(3, 3, "s", NOW), triedAgainAt(0, 0, "s", NOW)], [null, null]);
});

test("what the office refuses is told apart by what would help", () => {
  const of: [string, string, string][] = [
    ["conflict", "security_review_required", "HUMAN_DECISION"], ["unavailable", "azure_unreachable", "TRANSIENT"], ["limited", "rate_limited", "TRANSIENT"], ["forbidden", "policy_denied", "AUTHORIZATION"],
    ["conflict", "employee_busy", "RESOURCE"], ["conflict", "employee_ineligible", "RESOURCE"], ["conflict", TAKEN, "RESOURCE"], ["invalid", "title_too_long", "PERMANENT"],
  ];
  for (const [kind, is, failure] of of) assert.equal(failureOf(kind, is), failure, is);
});
