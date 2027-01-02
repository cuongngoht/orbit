// THE WAY OF A DELIVERY: where each of its steps stands, whose move is next, and what keeps it from being what its target
// says -- one answer, whoever reads it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FactoryChecksReview, FactoryCheckView, FactoryPullRequestReview } from "@orbit-web/contracts";
import { checksInWords, nextOf, releaseOf, shortOf, stepsOf, type WayOf } from "./delivery-way.js";

const HEAD = "a".repeat(40);
const pull = (over: Partial<FactoryPullRequestReview> = {}): FactoryPullRequestReview => ({
  status: "opened",
  url: "https://github.com/acme/app/pull/42",
  number: 42,
  state: "open",
  draft: false,
  title: "Totals agree",
  target: "github:acme/app",
  headBranch: "feat/totals",
  baseBranch: "main",
  headCommit: HEAD,
  baseCommit: "b".repeat(40),
  tree: "7".repeat(40),
  branchOut: true,
  automatic: false,
  approvalId: "apr-1",
  proposalId: "p1",
  intentId: "i1",
  reason: null,
  nextAt: null,
  may: [],
  earlier: [],
  ...over,
});
const one = (over: Partial<FactoryCheckView> = {}): FactoryCheckView => ({ provider: "github_actions", workflowId: "7", name: "ci", path: ".github/workflows/ci.yml", state: "passed", said: "success", url: "https://github.com/acme/app/actions/runs/1", runNumber: 12, attempt: 1, startedBy: "push", tested: "head", testedCommit: HEAD, why: null, failed: null, at: null, ...over });
const AT = "2026-06-01T08:06:00.000Z";
const checks = (over: Partial<FactoryChecksReview> = {}): FactoryChecksReview => ({ status: "passed", commit: HEAD, required: [one()], why: null, readAt: AT, problem: null, nextAt: AT, ...over });
const way = (over: Partial<WayOf> = {}): WayOf => ({ deliveryTarget: "PR_VERIFIED", accepted: false, over: false, handedIn: false, verdict: "PASS", pullRequest: pull(), checks: checks(), spent: false, release: "not_needed", publication: null, ...over });
const states = (w: WayOf): string => stepsOf(w).map((s) => `${s.step}:${s.state}`).join(" ");
const next = (over: Partial<WayOf>): string => Object.values(nextOf(way(over))).join(" ");

const nothingOut = { url: null, number: null, state: null, headCommit: null, branchOut: false, intentId: null } as const;
const NOT_OPENED = pull({ ...nothingOut, status: "not_opened" });
const NO_CHECKS = checks({ status: "not_opened", commit: null, required: [] });

describe("the steps of a delivery", () => {
  test("each stands for itself: a change verified here says nothing of its pull request, nor that of its checks", () => {
    assert.equal(states(way({ verdict: "PENDING", pullRequest: NOT_OPENED, checks: NO_CHECKS })), "verification:under_way approval:not_yet branch:not_yet pull_request:not_yet reconciliation:not_needed checks:not_yet release:not_needed acceptance:not_yet record:not_yet");
    assert.equal(states(way({ pullRequest: pull({ ...nothingOut, status: "pending_approval" }), checks: NO_CHECKS })), "verification:done approval:yours branch:not_yet pull_request:not_yet reconciliation:not_needed checks:not_yet release:not_needed acceptance:not_yet record:not_yet");
    assert.equal(states(way({ handedIn: true, checks: checks({ status: "waiting" }) })), "verification:done approval:done branch:done pull_request:done reconciliation:not_needed checks:under_way release:not_needed acceptance:not_yet record:not_yet");
    for (const theirs of [{ problem: { why: "Orbit Web is not signed in to GitHub", passes: false } }, { required: [one({ state: "held" })] }]) assert.equal(states(way({ handedIn: true, checks: checks({ status: "waiting", ...theirs }) })), "verification:done approval:done branch:done pull_request:done reconciliation:not_needed checks:yours release:not_needed acceptance:not_yet record:not_yet", "nobody but a person can go on with it");
    assert.equal(states(way({ handedIn: true })), "verification:done approval:done branch:done pull_request:done reconciliation:not_needed checks:done release:not_needed acceptance:yours record:not_yet");
    assert.equal(states(way({ handedIn: true, checks: checks({ status: "failed" }) })), "verification:done approval:done branch:done pull_request:done reconciliation:not_needed checks:failed release:not_needed acceptance:yours record:not_yet", "that it goes back is theirs to say, too");
    assert.equal(states(way({ accepted: true, publication: "published" })), "verification:done approval:done branch:done pull_request:done reconciliation:not_needed checks:done release:not_needed acceptance:done record:done");
  });

  test("a branch that is out there is told from its pull request, and one nobody knows of is read back", () => {
    const step = (over: Partial<FactoryPullRequestReview>, name: string): string | undefined => stepsOf(way({ pullRequest: pull({ ...nothingOut, ...over }), checks: NO_CHECKS })).find((s) => s.step === name)?.state;
    assert.deepEqual([step({ status: "opening" }, "branch"), step({ status: "opening", branchOut: true }, "branch"), step({ status: "opening", branchOut: true }, "pull_request")], ["under_way", "done", "under_way"]);
    assert.deepEqual([step({ status: "unknown", branchOut: true }, "reconciliation"), step({ status: "needs_you" }, "reconciliation")], ["under_way", "yours"]);
    assert.deepEqual([step({ status: "unknown" }, "branch"), step({ status: "needs_you" }, "branch"), step({ status: "needs_you", branchOut: true }, "branch"), step({ status: "needs_you", branchOut: true }, "pull_request")], ["under_way", "not_yet", "done", "not_yet"], "what waits for a word is not under way");
    assert.deepEqual([step({ status: "failed" }, "approval"), step({ status: "failed", intentId: "i1" }, "branch"), step({ status: "failed", intentId: "i1", branchOut: true }, "pull_request")], ["failed", "failed", "failed"]);
    assert.equal(step({ status: "opened", automatic: true }, "approval"), "not_needed", "nobody was asked where the policy and the project let it go");
  });

  test("work that stays here asks for nothing out there", () => {
    const local = way({ deliveryTarget: "LOCAL_VERIFIED", pullRequest: pull({ ...nothingOut, status: "not_applicable" }), checks: checks({ status: "not_applicable", commit: null, required: [] }) });
    assert.equal(states(local), "verification:done approval:not_needed branch:not_needed pull_request:not_needed reconciliation:not_needed checks:not_needed release:not_needed acceptance:not_yet record:not_yet");
  });

  test("what was called off waits for nobody", () => {
    const off = stepsOf(way({ over: true, pullRequest: NOT_OPENED, checks: NO_CHECKS }));
    assert.deepEqual(off.filter((s) => s.step === "acceptance" || s.step === "record").map((s) => s.state), ["not_needed", "not_needed"]);
  });
});

describe("whose move is next", () => {
  test("its engineer's, until it is handed in; then whatever is short of it is its owner's to have mended", () => {
    const short: [Partial<WayOf>, string][] = [
      [{ verdict: "FAIL" }, "verify"],
      [{ pullRequest: NOT_OPENED, checks: NO_CHECKS }, "propose"],
      [{ pullRequest: pull({ status: "outdated" }), checks: NO_CHECKS }, "propose"],
      [{ checks: checks({ status: "failed" }) }, "mend"],
      // (It is not mended any further by itself: what there is to do is to say so.)
      [{ checks: checks({ status: "failed" }), spent: true }, "hand_in"],
      [{ pullRequest: NOT_OPENED, checks: NO_CHECKS, spent: true }, "hand_in"],
      [{ checks: checks({ status: "failed", problem: { why: "Orbit Web is not signed in to GitHub", passes: false } }) }, "mend"],
    ];
    for (const [over, move] of short) assert.deepEqual([next(over), next({ ...over, handedIn: true })], [`engineer ${move}`, "you revise"], move);
    assert.deepEqual([next({}), next({ handedIn: true })], ["engineer hand_in", "you accept"]);
  });

  test("whoever has the word, handed in or not", () => {
    const [PASSES, LASTS] = [{ why: "GitHub does not answer", passes: true }, { why: "Orbit Web is not signed in to GitHub", passes: false }];
    const of = (status: FactoryPullRequestReview["status"]): Partial<WayOf> => ({ pullRequest: pull({ ...nothingOut, status }), checks: NO_CHECKS });
    const rows: [Partial<WayOf>, string][] = [
      [of("pending_approval"), "you approve"],
      [of("opening"), "orbit open"],
      [of("unknown"), "orbit look"],
      [of("needs_you"), "you settle"],
      [{ checks: checks({ status: "waiting" }) }, "provider checks"],
      [{ checks: checks({ status: "waiting", required: [one({ state: "running" }), one({ workflowId: "9", name: "lint", state: "held" })] }) }, "you start"],
      [{ checks: checks({ status: "waiting", required: [one({ state: "held" }), one({ workflowId: "9", name: "lint", state: "unread" })] }) }, "orbit read"],
      // What cannot be seen of them is no move of their provider's.
      [{ checks: checks({ status: "waiting", readAt: null, required: [one({ state: "unread", said: null, runNumber: null, attempt: null })] }) }, "orbit read"],
      [{ checks: checks({ status: "waiting", required: [one(), one({ workflowId: "9", name: "lint", state: "unread", said: null, runNumber: null, attempt: null })] }) }, "orbit read"],
      [{ checks: checks({ status: "waiting", problem: PASSES }) }, "orbit read"],
      [{ checks: checks({ status: "waiting", problem: LASTS }) }, "you access"],
      [{ checks: checks({ status: "waiting", nextAt: null }) }, "you read_now"],
      [{ checks: checks({ problem: LASTS }) }, "you access"],
      [{ checks: checks({ status: "unproven", problem: LASTS }) }, "you access"],
      [{ checks: checks({ status: "not_configured", required: [] }) }, "you configure"],
      [{ checks: checks({ status: "unproven" }) }, "you trace"],
      [{ checks: checks({ status: "changed" }) }, "you restore"],
      [{ checks: checks({ status: "closed" }) }, "you restore"],
      [{ deliveryTarget: "STAGING_VERIFIED", release: "missing" }, "you release"],
      [{ deliveryTarget: "STAGING_VERIFIED", release: "failed" }, "you release"],
      [{ deliveryTarget: "STAGING_VERIFIED", release: "replaced" }, "you release"],
      [{ deliveryTarget: "STAGING_VERIFIED", release: "missing", checks: checks({ status: "waiting" }) }, "provider checks"],
    ];
    for (const [over, move] of rows) assert.deepEqual([next(over), next({ ...over, handedIn: true })], [move, move]);
    assert.deepEqual([next({ accepted: true }), next({ over: true })], ["nobody over", "nobody over"]);
  });
});

describe("what keeps a delivery from being what its target says", () => {
  const short = (over: Partial<WayOf>): string => shortOf(way(over)).join(" | ");

  test("nothing, once its checks passed on the commit its pull request is at; and never of work that stays here", () => {
    assert.deepEqual([short({}), short({ deliveryTarget: "LOCAL_VERIFIED", pullRequest: NOT_OPENED, checks: NO_CHECKS })], ["", ""]);
  });

  test("each check that did not come to it is named, with its run", () => {
    const required = [one({ state: "failed", said: "failure" }), one({ workflowId: "9", name: "lint", state: "running", said: "in_progress", runNumber: 13, attempt: 2 }), one({ workflowId: "10", name: "e2e", state: "missing", said: null, runNumber: null, attempt: null })];
    assert.equal(short({ checks: checks({ status: "failed", required }) }), "ci (run 12: failure) did not pass");
    assert.equal(short({ checks: checks({ status: "failed", required: [one({ state: "failed", said: "failure", why: "it built cccccccccccc" })] }) }), "ci (run 12: failure) did not pass (ci: it built cccccccccccc)", "whoever mends it is told what it ran on");
    assert.equal(short({ checks: checks({ status: "waiting", required }) }), "waiting for lint (run 13, try 2: in_progress), e2e (no run yet)");
    assert.equal(short({ checks: checks({ status: "waiting", required: [one({ state: "unread", said: null, runNumber: null, attempt: null })] }) }), "waiting for ci (not read yet)");
    const held = [one({ state: "held", said: "action_required", why: "GitHub runs it only once somebody there has approved it" }), one({ workflowId: "9", name: "lint", state: "held", said: null, runNumber: null, attempt: null, why: "nothing has started it" })];
    assert.equal(short({ checks: checks({ status: "waiting", required: held }) }), "waiting for ci (run 12: action_required), lint (no run yet) (ci: GitHub runs it only once somebody there has approved it; lint: nothing has started it)");
    assert.equal(short({ checks: checks({ status: "unproven", required: [one({ state: "unproven", why: "GitHub has not said yet which merge it is tried with" })] }) }), "ci does not count: GitHub has not said yet which merge it is tried with");
    assert.equal(short({ checks: checks({ status: "not_configured", required: [] }) }), "the project names no check that has to pass in this repository");
    assert.equal(short({ checks: checks({ status: "changed", why: "its branch is at cccccccccccc now" }) }), "the pull request is not what was verified any more: its branch is at cccccccccccc now");
    assert.equal(checksInWords(checks()), "ci passed on aaaaaaaaaaaa");
  });

  test("a pull request that is not open, with why", () => {
    assert.equal(short({ pullRequest: pull({ status: "pending_approval" }) }), "its pull request is not open");
    assert.equal(short({ pullRequest: pull({ status: "failed", reason: "nobody approved it" }) }), "its pull request is not open (nobody approved it)");
  });

  test("a release it asks for has to be of this very commit, in each environment", () => {
    const merged = "d".repeat(40);
    const to = (environment: "staging" | "production", state: string | null, revision: string | null = HEAD, replaced = false) => ({ environment, state, revision, replaced });
    assert.equal(releaseOf("PR_VERIFIED", [to("staging", "failed")], [HEAD]), "not_needed");
    assert.equal(releaseOf("STAGING_VERIFIED", [], [HEAD, null]), "missing");
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", "verified", "e".repeat(40))], [HEAD, merged]), "missing", "another commit's");
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", "verified", merged)], [HEAD, merged]), "verified", "of what merged it");
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", "failed"), to("staging", "verified")], [HEAD]), "failed", "the last one speaks");
    const other = "e".repeat(40);
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", "verified", other), to("staging", "verified")], [HEAD]), "replaced", "what something else took the place of runs there no more");
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", "proposed", other), to("staging", "verified")], [HEAD]), "replaced", "whether or not anybody looked since");
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", null, null), to("staging", "verified")], [HEAD]), "replaced", "nor does it matter that nobody can tell what it was");
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", "verified", other), to("staging", "failed")], [HEAD]), "missing", "one that never was verified is none that anything replaced");
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", "proposed")], [HEAD, null]), "missing", "sent, and nobody looked at it yet");
    assert.equal(releaseOf("PRODUCTION_VERIFIED", [to("staging", "verified")], [HEAD]), "missing");
    assert.equal(releaseOf("PRODUCTION_VERIFIED", [to("production", "verified"), to("staging", "verified")], [HEAD]), "verified");
    // Other work follows it into staging once it went on to production; what follows it where it was to come to replaces it.
    assert.equal(releaseOf("STAGING_VERIFIED", [to("staging", "verified", HEAD, true)], [HEAD]), "replaced");
    assert.equal(releaseOf("PRODUCTION_VERIFIED", [to("production", "verified"), to("staging", "verified", HEAD, true)], [HEAD]), "verified");
    assert.equal(releaseOf("PRODUCTION_VERIFIED", [to("production", "verified", HEAD, true), to("staging", "verified")], [HEAD]), "replaced");
    assert.equal(releaseOf("PRODUCTION_VERIFIED", [to("production", "verified"), to("staging", "verified", other), to("staging", "verified")], [HEAD]), "replaced", "the work's own next change took it back from there");
    assert.equal(short({ deliveryTarget: "PRODUCTION_VERIFIED", release: "missing" }), "no release of aaaaaaaaaaaa to staging and production was verified");
    assert.equal(short({ deliveryTarget: "STAGING_VERIFIED", release: "failed" }), "no release of aaaaaaaaaaaa to staging was verified: the last one was not");
    assert.equal(short({ deliveryTarget: "STAGING_VERIFIED", release: "replaced" }), "what was released of aaaaaaaaaaaa does not run there any more: something else was sent there since");
    assert.equal(short({ deliveryTarget: "STAGING_VERIFIED", release: "missing", pullRequest: pull({ state: "merged" }) }), "no release of aaaaaaaaaaaa to staging was verified (the commit that merged it counts too, as long as it changed nothing of it)");
  });
});
