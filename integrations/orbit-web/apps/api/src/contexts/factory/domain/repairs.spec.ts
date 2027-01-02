// How often a delivery is mended by itself, and when its owner has the word instead.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectRequiredWorkflow } from "@orbit-web/contracts";
import type { CheckRun } from "./checks.js";
import { repairsOf, type TriedDelivery } from "./repairs.js";

const CI: ProjectRequiredWorkflow = { provider: "github_actions", repositoryId: "r1", workflowId: "7", name: "ci", path: null, revision: null };
const LINT: ProjectRequiredWorkflow = { ...CI, workflowId: "8", name: "lint" };
const AT = "2026-12-18T08:10:00.000Z";

let n = 0;
type Came = "passed" | "running" | { mark: string | null; words?: string };
// A pull request that was opened, and what its checks came to.
const pull = (came: Came | Record<string, Came>, over: Partial<TriedDelivery> = {}): TriedDelivery => {
  n += 1;
  const head = String(n).padStart(40, "a");
  const each = typeof came === "string" || "mark" in came ? { "7": came as Came } : came;
  const ran = (workflowId: string, c: Came): CheckRun => ({
    workflowId, runKey: `${n}-${workflowId}`, runNumber: n, attempt: 1, startedBy: "push", headCommit: head, tested: "head", testedCommit: head, baseCommit: null, why: null, revision: null,
    url: `https://github.com/acme/app/actions/runs/${n}`, startedAt: AT, changedAt: AT,
    ...(typeof c === "string" ? { outcome: c === "passed" ? "succeeded" : "running", said: c, failure: null } : { outcome: "failed", said: "failure", failure: { mark: c.mark, words: c.words ?? null } }),
  });
  return { repositoryId: "r1", state: "open", head, openedAt: AT, baseBranch: "main", seenHead: head, goesOnto: "main", checkedAt: AT, askedFor: ["7", "8"], dueAt: null, problem: null, runs: Object.entries(each).map(([id, c]) => ran(id, c)), sinceTheirWord: true, ...over };
};
const of = (pulls: TriedDelivery[], required = [CI], repositoryId = "r1") => repairsOf(pulls, required, repositoryId);

describe("how often a delivery is mended by itself", () => {
  test("nothing is to be mended of what passed, was never opened, or has nothing to pass", () => {
    assert.deepEqual([of([]), of([pull("passed")]), of([pull({ mark: "a" })], []), of([pull({ mark: "a" })], [{ ...CI, repositoryId: "r2" }])], [null, null, null, null]);
    assert.equal(of([pull({ mark: "a" }, { state: "merged" })]), null, "its owner let it in");
  });

  test("each that was opened after one that did not pass was to mend it, whether or not anybody waited for what that one came to", () => {
    assert.deepEqual(of([pull({ mark: "a" })]), { made: 0, most: 2, over: null });
    assert.deepEqual(of([pull("running"), pull({ mark: "a" })]), { made: 1, most: 2, over: null });
    assert.deepEqual(of([pull("running"), pull("running")]), { made: 1, most: 2, over: null });
    assert.deepEqual(of([pull({ mark: "b" }), pull({ mark: "a" })]), { made: 1, most: 2, over: null });
  });

  test("so many were to mend it, and none of them passed: its owner has the word", () => {
    const spent = of([pull({ mark: "c" }), pull({ mark: "b" }), pull({ mark: "a" })]);
    assert.deepEqual([spent?.made, spent?.most, /^3 pull requests .* none of them has passed its checks$/.test(spent?.over ?? "")], [2, 2, true], spent?.over ?? "");
    assert.notEqual(of([pull("running"), pull("running"), pull("running")])?.over, null, "nor is a fourth opened while nobody knows yet what the third comes to");
  });

  test("it failed in the very same way again: whoever mends it has not found what is wrong, and it ends there", () => {
    const same = of([pull({ mark: "a", words: "test › npm test: ✖ rounds to cents" }), pull({ mark: "a" })]);
    assert.deepEqual(same, { made: 1, most: 2, over: "what was to mend it failed in the same way as the one before (test › npm test: ✖ rounds to cents)" });
    assert.equal(of([pull({ mark: null }), pull({ mark: null })])?.over, null, "what nobody can tell apart is not called the same");
    assert.equal(of([pull("running"), pull({ mark: "a" }), pull({ mark: "a" })])?.over?.startsWith("3 pull requests"), true, "the last two are what counts");
  });

  test("the same is every check that failed, and not one of them", () => {
    const required = [CI, LINT];
    assert.equal(of([pull({ "7": { mark: "a" }, "8": { mark: "x" } }), pull({ "7": { mark: "a" }, "8": "passed" })], required)?.over, null);
    assert.equal(of([pull({ "7": { mark: "a" }, "8": { mark: null } }), pull({ "7": { mark: "a" }, "8": { mark: null } })], required)?.over, null);
    assert.notEqual(of([pull({ "7": { mark: "a" }, "8": { mark: "x" } }), pull({ "7": { mark: "a" }, "8": { mark: "x" } })], required)?.over, null);
  });

  test("one that passed, one that was merged, and their owner's word have it begin anew; that one was closed has not", () => {
    const three = (between: TriedDelivery): unknown => of([pull({ mark: "c" }), between, pull({ mark: "b" }), pull({ mark: "a" })]);
    assert.deepEqual([three(pull("passed")), three(pull({ mark: "x" }, { state: "merged" }))], [{ made: 0, most: 2, over: null }, { made: 0, most: 2, over: null }]);
    assert.deepEqual(of([pull({ mark: "a" }), pull({ mark: "a" }, { sinceTheirWord: false }), pull({ mark: "b" }, { sinceTheirWord: false })]), { made: 0, most: 2, over: null });
    assert.deepEqual(of([pull({ mark: "b" }), pull({ mark: "a" }, { state: "closed" })]), { made: 1, most: 2, over: null });
    assert.deepEqual(of([pull({ mark: "b" }), pull({ mark: "a" }, { seenHead: "f".repeat(40) })]), { made: 1, most: 2, over: null }, "nor that somebody put something on its branch");
  });

  test("what another repository's came to is no matter of this one's", () => {
    const theirs = { repositoryId: "r2" };
    assert.deepEqual(of([pull({ mark: "a" }, theirs), pull({ mark: "a" }), pull({ mark: "b" }, theirs)], [CI, { ...CI, repositoryId: "r2" }]), { made: 0, most: 2, over: null });
  });
});
