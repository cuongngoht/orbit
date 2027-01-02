// A check that fails as it did before is the same failure, whatever commit or branch it fails at now: somebody is at it, or was
// -- and after so many tries a person looks.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Work } from "./already.js";
import { factsOfFailure, failureOf, sameFailure, triedBefore, triedSince, unreadRun, withFailure } from "./failures.js";
import { worksOn } from "./work.js";
import type { Occurrence } from "./occurrence.js";

const NOW = Date.parse("2027-01-04T02:00:00.000Z");
const at = (hours: number): string => new Date(NOW + hours * 3_600_000).toISOString();
const [A, B] = ["a".repeat(40), "b".repeat(40)];
const URL = "https://github.com/acme/tools/runs/4711";
const check = (over: Partial<Occurrence> = {}): Occurrence => ({ what: "github.check_failed", workType: "check", subject: "github:check:7:main:test", round: B, foundAt: at(-1), url: URL, facts: { check: "test", commit: B }, ...over }) as Occurrence;
const work = (over: Partial<Work> = {}): Work => ({ missionId: "m1", whose: "own", stands: "at_work", round: A, began: at(-5), exact: true, ...over });
const said = (works: Work[], begun = 1, most = 3): unknown => {
  const v = sameFailure(check(), works, { begun, most }, NOW);
  return v === null ? null : "reason" in v ? [v.to, v.reason.code, "missionId" in v ? v.missionId : null] : v;
};

describe("what went wrong in a check", () => {
  test("it is read once, of one thing that is a run", () => {
    assert.deepEqual(unreadRun(check()), { provider: "github", owner: "acme", name: "tools", check: 4711 });
    for (const o of [check({ what: "time" }), check({ what: "manual" }), check({ workType: "issue" }), check({ url: null }), check({ url: "https://ci.example/7" }), check({ facts: { failure: "x" } })]) assert.equal(unreadRun(o), null, JSON.stringify(o));
  });

  test("what it said is kept with its mark; what said nothing has none, and nothing is kept", () => {
    assert.deepEqual(factsOfFailure({ mark: "f", words: "test › npm test: ✖ rounds to cents" }), { failure: "f", failed: "test › npm test: ✖ rounds to cents" });
    assert.deepEqual([factsOfFailure({ mark: null, words: "test: Process completed with exit code 1." }), factsOfFailure({ mark: null, words: null })], [{}, {}]);
  });

  test("it is so for as long as it is that run of that commit", () => {
    const was = check({ facts: { commit: B, failure: "f", failed: "words", attempt: 2 } });
    const is = { title: "test", url: URL, facts: { commit: B, conclusion: "failure" } };
    assert.deepEqual(withFailure(was, is), { commit: B, conclusion: "failure", failure: "f", failed: "words" });
    assert.deepEqual(withFailure(was, { ...is, url: `${URL}2` }), is.facts, "another run of it");
    assert.deepEqual(withFailure(was, { ...is, facts: { commit: A } }), { commit: A });
  });

  test("whoever works on the check works on what went wrong in it as well", () => {
    assert.deepEqual(worksOn({ kind: "investigate" }, check()).map((t) => t.subject), ["github:check:7:main:test"]);
    const both = worksOn({ kind: "investigate" }, check({ facts: { failure: "f" } }));
    assert.deepEqual(both.map((t) => [t.subject, t.round]), [["github:check:7:main:test", B], ["failure:f", B]]);
    assert.deepEqual([failureOf(check()), failureOf(check({ facts: { failure: "f" } }))], [null, "failure:f"]);
  });
});

describe("the same failure again", () => {
  test("whoever is at it is at it, whichever commit they began on -- and so is what they handed in", () => {
    assert.deepEqual(said([work()]), ["LINKED", "joined", "m1"]);
    assert.deepEqual(said([work({ whose: "colleague" })]), ["LINKED", "linked", "m1"]);
    assert.deepEqual(said([work({ whose: "colleague", stands: "handed_in" })]), ["LINKED", "handed_in", "m1"]);
    const v = sameFailure(check(), [work()], { begun: 1, most: 3 }, NOW);
    assert.match(v !== null && "reason" in v ? v.reason.words : "", /same failure/);
  });

  test("what was done about it since it was found, or at this very commit, is not done again", () => {
    assert.deepEqual(said([work({ stands: "done", began: at(0) })]), ["NO_ACTION", "done_already", "m1"]);
    assert.deepEqual(said([work({ stands: "done", round: B })]), ["NO_ACTION", "done_already", "m1"]);
  });

  test("what was done before and did not help is tried again, so many times -- and then a person looks", () => {
    const done = [work({ stands: "done" })];
    assert.equal(said(done, 1), null);
    assert.equal(said(done, 2), null);
    assert.deepEqual(said(done, 3), ["BLOCKED", "same_failure", null]);
    assert.deepEqual(said([], 1, 1), ["BLOCKED", "same_failure", null], "whatever became of it");
    assert.equal(said([], 0, 1), null);
    const v = sameFailure(check(), done, { begun: 3, most: 3 }, NOW);
    assert.deepEqual(v?.to === "BLOCKED" && [v.failure, v.until], ["HUMAN_DECISION", NOW + 3_600_000], "and it is looked at again: it may pass meanwhile");
  });

  test("whoever tries again is told which time it is", () => {
    assert.deepEqual(triedBefore({ begun: 0, most: 3 }), {});
    assert.deepEqual(triedBefore({ begun: 1, most: 3 }), { attempt: 2, attempts: 3 });
    assert.deepEqual(triedBefore({ begun: 3, most: 3 }), { attempt: 4, attempts: 4 }, "a person had it go on");
    assert.equal(triedSince(NOW), "2026-12-21T02:00:00.000Z");
  });
});
