// WHAT MAY BE MERGED: the work's own pull request, at the commit that was verified, once its checks passed there.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryChecksReview, FactoryPullRequestReview } from "@orbit-web/contracts";
import { mergeOf, notToBeMerged, type MergeInput } from "./merge.js";

const HEAD = "a".repeat(40);
const pr = (over: Partial<FactoryPullRequestReview> = {}): FactoryPullRequestReview => ({ status: "opened", url: "https://github.com/acme/app/pull/42", number: 42, state: "open", draft: false, title: "Totals agree", target: "github:acme/app", headBranch: "feat/totals", baseBranch: "main", headCommit: HEAD, baseCommit: "b".repeat(40), tree: "7".repeat(40), branchOut: true, automatic: false, approvalId: "apr-1", proposalId: "p1", intentId: "i1", reason: null, nextAt: null, may: [], earlier: [], ...over });
const checks = (status: FactoryChecksReview["status"] = "passed"): FactoryChecksReview => ({ status, commit: HEAD, required: [], why: null, readAt: null, problem: null, nextAt: null });

test("a merge names its pull request, its commit, where it goes and how: anything else is no merge", () => {
  const whole = { prNumber: 42, expectedHeadSha: HEAD, baseBranch: " main " };
  assert.deepEqual(mergeOf({ ...whole, requiredWorkflows: [], trusted: true }), { prNumber: 42, expectedHeadSha: HEAD, baseBranch: "main", mergeMethod: "squash" }, "what the caller says of checks is not even kept");
  const wrong: [Record<string, unknown>, RegExp][] = [
    [{ prNumber: "42" }, /prNumber/],
    [{ prNumber: 0 }, /prNumber/],
    [{ expectedHeadSha: HEAD.slice(0, 12) }, /all 40 characters/],
    [{ baseBranch: " " }, /baseBranch/],
    [{ mergeMethod: "force" }, /squash, merge, rebase/],
  ];
  for (const [over, why] of wrong) assert.match((mergeOf({ ...whole, ...over }) as { wrong: string }).wrong, why);
});

test("it may be the one that was opened for the work, at its commit, onto its branch, with its checks passed: as it is kept here", () => {
  const merge = mergeOf({ prNumber: 42, expectedHeadSha: HEAD, baseBranch: "main" }) as MergeInput;
  const code = (d: { pullRequest?: FactoryPullRequestReview; checks?: FactoryChecksReview }, over: Partial<MergeInput> = {}, target = "github:acme/app"): string | undefined => notToBeMerged({ pullRequest: pr(), checks: checks(), ...d }, target, { ...merge, ...over } as MergeInput)?.code;
  assert.equal(code({}), undefined);
  assert.deepEqual([code({ pullRequest: pr({ status: "outdated" }) }), code({ pullRequest: pr({ state: "merged" }) })], ["no_open_pull_request", "no_open_pull_request"]);
  assert.deepEqual([code({}, { prNumber: 43 }), code({}, {}, "github:acme/other")], ["not_its_pull_request", "not_its_pull_request"]);
  assert.deepEqual([code({}, { expectedHeadSha: "c".repeat(40) }), code({}, { baseBranch: "release" })], ["not_its_commit", "not_its_base"]);
  for (const status of ["waiting", "failed", "unproven", "not_configured", "changed"] as const) assert.equal(code({ checks: checks(status) }), "checks_not_passed", status);
});
