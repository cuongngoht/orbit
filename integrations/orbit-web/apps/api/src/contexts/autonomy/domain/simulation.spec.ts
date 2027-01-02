// What a simulation makes of the answers everything found is given (autonomy-simulation.spec.ts has it on the whole application).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { usualAutonomySettings, type SimulatedOutcome, type SimulatedThing } from "@orbit-web/contracts";
import { document, finding } from "../../../testing/autonomy-rows.js";
import type { Work } from "./already.js";
import type { Verdict } from "./evaluation.js";
import type { Occurrence } from "./occurrence.js";
import { reasonOf } from "./reasons.js";
import { asFound, beginsAs, comesTo, countsOf, deniedAs, differencesOf, givenAs, inItsTime, keyOf, madeUp, mismatchOf, once, pieceOf, reckoned, said, settledAs, shownOf } from "./simulation.js";

// A Monday, nine in the morning in Ho Chi Minh City, where it works from eight to six on weekdays.
const NOW = Date.parse("2027-01-04T02:00:00Z");
const HOUR = 3_600_000;
const at = (hours: number): string => new Date(NOW + hours * HOUR).toISOString();
const WORKS = usualAutonomySettings("Asia/Ho_Chi_Minh");
const R = { id: "r", employeeId: "tam", revision: 3 };
type Ended = Exclude<Verdict, { to: "READY" }>;

describe("a thing nobody found", () => {
  test("is there once, as whoever knows that it is the responsibility's business told of it", () => {
    const d = document({ conditions: { all: [{ field: "labels", op: "contains", value: "bug" }] } });
    const bare = finding(1, { facts: {} });
    const labelled = finding(1, { facts: { labels: ["bug"] }, source: "today" });
    assert.deepEqual(once([bare, labelled, finding(1, { facts: { labels: ["bug"] }, source: "another" }), finding(2, { facts: {} })], d).map((f) => [f.subject, f.source]), [[labelled.subject, "today"], [finding(2).subject, bare.source]]);
    assert.deepEqual(once([bare, { ...bare, round: "2" }], d).map(keyOf), [keyOf(bare), `${bare.subject}@2`], "another round of it is another");
  });

  test("is as it would have been written down when it was told of", () => {
    const o = asFound({ ...finding(1), toldAt: at(-3) }, R, 7, at(0));
    assert.deepEqual([o.id, o.responsibilityId, o.employeeId, o.revision, o.state, o.foundAt, o.failures, o.approvalId], ["00000000-0000-4000-8000-000000000007", "r", "tam", 3, "DISCOVERED", at(-3), 0, null]);
    assert.equal("toldAt" in o, false);
    assert.equal(asFound(finding(1), R, 0, at(0)).foundAt, at(0), "and what is simply so is found now");
  });

  test("that somebody makes up is what they say of it, in the repository they name", () => {
    const x = { event: null, title: "Made up", workType: "issue" as const, repositoryId: "r1", at: null, facts: { labels: ["bug"] } };
    const f = madeUp(x, 2, document({ trigger: { kind: "event", events: ["github.issue_assigned"] } }), { id: "r1", fullName: "org/fiber/web", project: "fiber" }, at(0));
    assert.deepEqual([f.subject, f.round, f.what, f.source, f.facts, f.repositories, f.toldAt, f.url], ["example:2", "1", "github.issue_assigned", "example", { repository: "org/fiber/web", project: "fiber", labels: ["bug"] }, ["r1"], at(0), null]);
    assert.equal(madeUp({ ...x, event: "github.issue_opened", at: at(-1) }, 1, document(), null, at(0)).what, "github.issue_opened");
    assert.deepEqual(madeUp(x, 1, document({ trigger: { kind: "manual" } }), null, at(0)).repositories, []);
  });
});

describe("what comes of one", () => {
  const none = (code: Parameters<typeof reasonOf>[0]): Ended => ({ to: "NO_ACTION", decision: "NO_ACTION", reason: reasonOf(code) });
  const outcome = (v: Ended): SimulatedOutcome => comesTo(v).outcome;

  test("is what the answer that settles it says", () => {
    for (const [code, is] of [
      ["not_matching", "not_matching"], ["nothing_in_it", "not_matching"], ["own_work", "own_doing"], ["not_independent", "own_doing"], ["too_deep", "own_doing"], ["no_longer_so", "over"], ["observed", "noted"], ["done_already", "handled"],
    ] as const) assert.equal(outcome(none(code)), is, code);
    assert.equal(outcome({ to: "SUPERSEDED", reason: reasonOf("ended") }), "blocked");
    assert.equal(outcome({ to: "BLOCKED", reason: reasonOf("no_access"), failure: "AUTHORIZATION", until: null }), "blocked");
    const linked = comesTo({ to: "LINKED", reason: reasonOf("linked"), decision: "LINK_EXISTING_WORK", missionId: "m1" });
    assert.deepEqual([linked.outcome, linked.missionId], ["handled", "m1"]);
  });

  test("where it waits: for how long, where somebody knows, and not when it would be asked again", () => {
    const later = (code: Parameters<typeof reasonOf>[0], putOff: Occurrence["putOff"] = null): [SimulatedOutcome, string | null] => {
      const c = comesTo({ to: "DEFERRED", reason: reasonOf(code), until: NOW + HOUR }, { putOff });
      return [c.outcome, c.until];
    };
    assert.deepEqual(later("source_unavailable"), ["waits", null]);
    assert.deepEqual(later("earlier_at_work"), ["waits", null]);
    assert.deepEqual(later("snoozed"), ["waits", at(1)]);
    assert.deepEqual(later("often"), ["waits", at(1)]);
    assert.deepEqual(later("put_off", { until: at(5) } as Occurrence["putOff"]), ["waits", at(5)]);
    assert.deepEqual(later("put_off"), ["waits", null], "until they say otherwise");
    assert.deepEqual(later("asked_already"), ["handled", null], "somebody found it before");
  });

  test("where it was found before, what became of it -- if that is the last word on it", () => {
    const was = (state: Occurrence["state"], code: Parameters<typeof reasonOf>[0], missionId: string | null = null): ReturnType<typeof settledAs> => settledAs({ state, reason: reasonOf(code), missionId });
    assert.deepEqual([was("LINKED", "started", "m1")?.outcome, was("LINKED", "started", "m1")?.missionId], ["handled", "m1"]);
    for (const [state, code] of [["CANCELLED", "called_off"], ["NO_ACTION", "declined"], ["NO_ACTION", "done_already"]] as const) assert.equal(was(state, code)?.outcome, "handled", code);
    for (const code of ["not_matching", "no_longer_so", "observed"] as const) assert.equal(was("NO_ACTION", code), null, `${code}: whoever finds it again asks again`);
    for (const state of ["READY", "DEFERRED", "BLOCKED", "WAITING_APPROVAL", "SUPERSEDED"] as const) assert.equal(was(state, "busy"), null, state);
    assert.equal(was("NO_ACTION", "own_work")?.outcome, "own_doing");
  });

  test("one that may begin does, or its owner is asked, or is told who says no", () => {
    assert.deepEqual([beginsAs(null).outcome, beginsAs(reasonOf("asks_first")).outcome, deniedAs(reasonOf("policy_denies")).outcome], ["begins", "asks", "blocked"]);
  });

  test("what came when nobody worked waits for the morning, and nothing else does", () => {
    const night = inItsTime(said("begins", "begins"), WORKS, at(13));
    assert.deepEqual([night.outcome, night.reason.code, night.until], ["off_hours", "off_hours", at(23)], "ten at night, until eight");
    assert.deepEqual([inItsTime(beginsAs(reasonOf("asks_first")), WORKS, at(13)).reason.code, inItsTime(said("begins", "begins"), WORKS, at(0)).outcome], ["off_hours_asks", "begins"]);
    assert.equal(inItsTime(said("begins", "begins"), WORKS, null).outcome, "begins", "nobody says when it became so");
    assert.equal(inItsTime(comesTo({ to: "NO_ACTION", decision: "NO_ACTION", reason: reasonOf("not_matching") }), WORKS, at(13)).outcome, "not_matching");
    assert.equal(inItsTime(said("begins", "begins"), { ...WORKS, workingDays: [] }, at(0)).until, null, "one that never works");
  });

  test("of several things there are to do about, what becomes of each", () => {
    const o = { round: "opened", foundAt: at(-1) };
    const work = (over: Partial<Work>): Work => ({ missionId: "m1", whose: "colleague", stands: "at_work", round: "opened", began: at(-2), exact: true, ...over });
    const as = (out: Parameters<typeof givenAs>[0], works: Work[] = []): [SimulatedOutcome, string, string | null] => {
      const c = givenAs(out, o, works, NOW);
      return [c.outcome, c.reason.code, c.missionId];
    };
    assert.deepEqual(as(null), ["given", "given", null]);
    assert.deepEqual(as("handed_over"), ["handled", "handed_over", null]);
    assert.deepEqual(as("no_room"), ["waits", "no_room", null]);
    assert.deepEqual([as("own_work"), as("too_deep"), as("not_matching")], [["own_doing", "own_work", null], ["own_doing", "too_deep", null], ["not_matching", "not_matching", null]]);
    assert.deepEqual(as("taken", [work({})]), ["handled", "linked", "m1"]);
    assert.deepEqual(as("taken", [work({ stands: "about_to", missionId: null })]), ["handled", "asked_already", null]);
    assert.deepEqual(as("taken"), ["handled", "asked_already", null]);
  });

  test("why it is none of its business: the kinds it would have to be of, and each condition that does not hold", () => {
    const d = document({ workTypes: ["bug"], conditions: { all: [{ field: "labels", op: "contains", value: "bug" }, { field: "open", op: "eq", value: true }] } });
    const none = mismatchOf(d, { title: "A", workType: "issue", facts: { labels: ["idea"], open: true } });
    assert.deepEqual([none.wanted, none.conditions.map((c) => c.field)], [["bug"], ["labels"]]);
    assert.deepEqual(mismatchOf(d, { title: "A", workType: "bug", facts: { labels: ["bug"], open: true } }), { wanted: [], conditions: [] });
  });
});

describe("all of them together", () => {
  const thing = (key: string, outcome: SimulatedOutcome, over: Partial<SimulatedThing> = {}): SimulatedThing =>
    ({ key, source: "s", what: "w", workType: null, title: key, url: null, reference: "", toldAt: null, outcome, reason: { code: "", words: "" }, until: null, missionId: null, asksAi: false, place: null, why: [], wanted: [], conditions: [], ...over });

  test("are counted by what they come to", () => {
    const counts = countsOf([thing("a", "begins"), thing("b", "begins"), thing("c", "over")]);
    assert.deepEqual([counts.begins, counts.over, counts.asks], [2, 1, 0]);
  });

  test("those something would come of are shown first, in their order, and so many of each", () => {
    const begin = Array.from({ length: 32 }, (_, n) => thing(`b${n}`, "begins", { place: 32 - n }));
    const shown = shownOf([thing("old", "not_matching", { toldAt: at(-2) }), thing("new", "not_matching", { toldAt: at(-1) }), ...begin, thing("asked", "asks", { place: 40 })]);
    assert.deepEqual(shown.slice(0, 2).map((t) => t.place), [1, 2]);
    assert.deepEqual(shown.slice(-3).map((t) => t.key), ["asked", "new", "old"]);
    assert.equal(shown.length, 33, "thirty of those that begin, and the rest");
  });

  test("of two ways to say it, what would come to something else -- but for what was asked nothing", () => {
    const before = [thing("a", "begins"), thing("b", "begins"), thing("c", "over"), thing("d", "begins")];
    const after = [thing("a", "begins"), thing("b", "asks"), thing("e", "begins"), thing("d", "asks")];
    assert.deepEqual(differencesOf(before, after, new Set(["d"])).map((x) => [x.key, x.before, x.after]), [["b", "begins", "asks"], ["e", null, "begins"], ["c", "over", null]]);
  });

  test("the one piece of work there is: about what it is given, or about nothing", () => {
    const g = { given: 3, leftOut: 1 };
    assert.deepEqual(pieceOf(null, g), { outcome: "begins", reason: { code: "begins", words: "Nothing is in its way: it would begin by itself." }, ...g });
    for (const code of ["nothing_found", "all_at_work"] as const) assert.deepEqual([pieceOf(comesTo({ to: "NO_ACTION", decision: "NO_ACTION", reason: reasonOf(code) }), g).outcome, pieceOf(comesTo({ to: "NO_ACTION", decision: "NO_ACTION", reason: reasonOf(code) }), g).given], ["nothing", 0]);
    assert.equal(pieceOf(comesTo({ to: "DEFERRED", reason: reasonOf("source_unavailable"), until: NOW }), g).outcome, "waits");
    assert.equal(pieceOf(comesTo({ to: "NO_ACTION", decision: "NO_ACTION", reason: reasonOf("observed") }), g).outcome, "noted");
    assert.equal(pieceOf(beginsAs(reasonOf("policy_asks")), g).outcome, "asks");
  });
});

describe("what is reckoned", () => {
  const came = (...hours: number[]): number[] => hours.map((h) => NOW + h * HOUR);

  test("each begins once its employee works after it came", () => {
    // Nine and ten on Monday; ten at night, so on Tuesday; Saturday, so on the Monday after, which is not there yet.
    assert.deepEqual(reckoned(came(0, 1, 13, 5 * 24), NOW + 6 * 24 * HOUR, WORKS, 50), { pieces: 3, busiest: { day: "2027-01-04", pieces: 2 }, behind: 1 });
  });

  test("and no more in a day than a day has room for: the rest goes on to the next, and what is left at the end is said", () => {
    const many = came(...Array.from({ length: 7 }, (_, n) => n / 10));
    assert.deepEqual(reckoned(many, NOW + 24 * HOUR, WORKS, 3), { pieces: 6, busiest: { day: "2027-01-04", pieces: 3 }, behind: 1 });
    assert.deepEqual(reckoned(many, NOW + 48 * HOUR, WORKS, 3), { pieces: 7, busiest: { day: "2027-01-04", pieces: 3 }, behind: 0 });
  });

  test("nothing came, or nobody ever works: nothing begins", () => {
    assert.deepEqual(reckoned([], NOW, WORKS, 3), { pieces: 0, busiest: null, behind: 0 });
    assert.deepEqual(reckoned(came(0, 1), NOW + 48 * HOUR, { ...WORKS, workingDays: [] }, 3), { pieces: 0, busiest: null, behind: 2 });
  });
});
