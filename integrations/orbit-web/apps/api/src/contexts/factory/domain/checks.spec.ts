// WHICH CHECK PROVES A DELIVERY: what a run tested, which run speaks for a check, and what follows of all of them. Each case
// is one of the ways a green check may be of something else than the change that was verified.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectRequiredWorkflow } from "@orbit-web/contracts";
import { checksOf, endedInAzure, endedOnGitHub, FOLLOWED_MS, nextReading, standOf, tracedInAzure, tracedOnGitHub, wokenAt, type CheckRun, type ChecksOf, type CommitFacts, type FollowedPullRequest, type MergeOnGitHub, type ReadingOf, type Trace, type WakingOf } from "./checks.js";

const sha = (c: string): string => c.repeat(40);
const HEAD = sha("a");
const BASE = sha("b");
const TREE = sha("7");
const MOVED = sha("c");
const TRIED = sha("d");
const delivered = { head: HEAD, base: BASE, tree: TREE };
const merge = (over: Partial<CommitFacts> = {}): CommitFacts => ({ sha: TRIED, tree: TREE, parents: [BASE, HEAD], ...over });

const check = (over: Partial<ProjectRequiredWorkflow> = {}): ProjectRequiredWorkflow => ({ provider: "github_actions", repositoryId: "00000000-0000-4000-8000-000000000001", workflowId: "7", name: "ci", path: ".github/workflows/ci.yml", revision: null, ...over });

let next = 0;
const run = (over: Partial<CheckRun> = {}): CheckRun => {
  next += 1;
  return {
    workflowId: "7",
    runKey: `run-${next}`,
    runNumber: next,
    attempt: 1,
    startedBy: "push",
    said: "success",
    outcome: "succeeded",
    headCommit: HEAD,
    tested: "head",
    testedCommit: HEAD,
    baseCommit: null,
    why: null,
    revision: null,
    url: `https://github.com/acme/app/actions/runs/${next}`,
    startedAt: "2026-06-01T08:00:00.000Z",
    changedAt: "2026-06-01T08:05:00.000Z",
    failure: null,
    ...over,
  };
};
const failed = (over: Partial<CheckRun> = {}): CheckRun => run({ outcome: "failed", said: "failure", ...over });
const running = (over: Partial<CheckRun> = {}): CheckRun => run({ outcome: "running", said: "in_progress", ...over });
// What a pull request started: of the very two commits, of one onto a branch that moved, and of a merge nobody can tell of.
const ofTheTwo = { startedBy: "pull_request", tested: "merge" as const, testedCommit: TRIED, baseCommit: BASE };
const moved = { startedBy: "pull_request", tested: "other" as const, testedCommit: MOVED, why: "it built cccccccccccc" };
const unsaid = { startedBy: "pull_request", tested: "unproven" as const, testedCommit: null, why: "GitHub has not said yet" };
// A pull request that was opened at eight, as it was read six minutes later.
const READ = { head: HEAD, openedAt: "2026-06-01T08:00:00.000Z", checkedAt: "2026-06-01T08:06:00.000Z" };
const stands = (runs: CheckRun[], over: Partial<ProjectRequiredWorkflow> = {}): string => standOf(check(over), runs, READ).state;

describe("what a run of GitHub Actions tested", () => {
  const STARTED = "2026-06-01T08:00:00.000Z";
  const minutes = (n: number): string => new Date(Date.parse(STARTED) + n * 60_000).toISOString();
  const now = (over: Partial<MergeOnGitHub> = {}): MergeOnGitHub => ({ others: [], onto: null, putThereAt: null, merged: false, commit: merge(), baseTip: BASE, ...over });
  const traced = (over: Partial<MergeOnGitHub> = {}, startedBy = "pull_request"): Trace => tracedOnGitHub({ startedBy, startedAt: STARTED }, delivered, now(over));
  const why = (tested: Trace["tested"], over: Partial<MergeOnGitHub>): string => {
    const t = traced(over);
    assert.deepEqual([t.tested, t.testedCommit, t.baseCommit], [tested, null, null], t.why ?? "");
    return t.why ?? "";
  };

  test("one that a push or a person started ran the commit itself, whatever became of the branch it goes onto", () => {
    for (const by of ["push", "workflow_dispatch"]) assert.deepEqual(traced({ baseTip: MOVED, commit: null, onto: "develop" }, by), { tested: "head", testedCommit: HEAD, baseCommit: null, why: null });
  });

  test("one of a pull request ran a merge of exactly the two while the branch it goes onto stands where it was verified", () => {
    assert.deepEqual(traced(), { tested: "merge", testedCommit: TRIED, baseCommit: BASE, why: null });
    assert.equal(traced({ commit: merge({ parents: [HEAD, BASE] }) }).tested, "merge", "in whichever order");
  });

  test("while GitHub names no merge, or one that is not of exactly the two, it is not known yet", () => {
    assert.match(why("unproven", { commit: null }), /has not said yet/);
    assert.match(why("unproven", { commit: merge({ parents: [BASE, MOVED] }) }), /is not of exactly/, "of what was pushed there for a moment");
    assert.match(why("unproven", { commit: merge({ parents: [BASE, HEAD, MOVED] }) }), /is not of exactly/);
    assert.match(why("unproven", { commit: merge({ tree: sha("9") }) }), /is not of exactly/);
  });

  test("once what it goes onto stood elsewhere, or was another branch, nobody can tell any more: that is settled, wherever it stands later", () => {
    assert.match(why("other", { baseTip: MOVED }), /moved from bbbbbbbbbbbb to cccccccccccc/);
    assert.match(why("other", { baseTip: null }), /moved from bbbbbbbbbbbb before/);
    assert.match(why("other", { commit: merge({ parents: [MOVED, HEAD] }) }), /moved from bbbbbbbbbbbb to cccccccccccc/, "it was tried with that one, and it stands where it stood again");
    assert.match(why("other", { onto: "develop" }), /goes onto develop now/);
    assert.match(why("other", { putThereAt: minutes(5) }), /was put onto another branch after it was started, or just before/);
    assert.match(why("other", { putThereAt: minutes(-0.5) }), /was put onto another branch after it was started, or just before/, "a run is there some seconds after what started it");
    assert.match(why("other", { putThereAt: minutes(5), merged: true, commit: merge({ parents: [BASE] }) }), /was put onto another branch/);
  });

  test("what changed before it was started says nothing against it, and nothing does that came after another pull request was over", () => {
    assert.equal(traced({ putThereAt: minutes(-2) }).tested, "merge");
    assert.equal(traced({ others: [{ from: minutes(-60), until: minutes(-2) }] }).tested, "merge", "it was closed before");
    assert.equal(traced({ others: [{ from: minutes(2), until: null }] }).tested, "merge", "it was opened later");
    for (const o of [{ from: minutes(-60), until: null }, { from: minutes(-60), until: minutes(60) }, { from: minutes(-60), until: minutes(-0.5) }, { from: minutes(0.5), until: null }]) assert.match(why("other", { others: [o] }), /another pull request of the same branch was open then/);
  });

  test("merged meanwhile, the commit that merged it says where that branch stood until then", () => {
    const merged = (over: Partial<CommitFacts>): Partial<MergeOnGitHub> => ({ merged: true, baseTip: sha("e"), commit: merge(over) });
    assert.deepEqual(traced(merged({ parents: [BASE] })), { tested: "merge", testedCommit: null, baseCommit: BASE, why: null }, "squashed");
    assert.equal(traced(merged({ parents: [BASE, HEAD] })).tested, "merge");
    assert.match(why("other", merged({ parents: [MOVED, HEAD] })), /moved from bbbbbbbbbbbb to cccccccccccc/);
    assert.match(why("other", merged({ tree: sha("9") })), /not the tree that was verified/);
    assert.match(why("unproven", { merged: true, commit: null }), /could not be read/);
  });

  test("and what anything else started never ran this change", () => {
    for (const by of ["pull_request_target", "workflow_run", "schedule", "repository_dispatch", "merge_group", "dynamic"]) {
      const t = traced({}, by);
      assert.equal(t.tested, "other", by);
      assert.ok(t.why?.includes(by));
    }
  });
});

describe("what a run of Azure Pipelines tested is the commit it built", () => {
  test("the pull request's own, or a merge of exactly the two", () => {
    assert.deepEqual(tracedInAzure(HEAD, delivered, null), { tested: "head", testedCommit: HEAD, baseCommit: null, why: null });
    assert.deepEqual(tracedInAzure(TRIED, delivered, merge()), { tested: "merge", testedCommit: TRIED, baseCommit: BASE, why: null });
  });

  test("a merge with where the branch moved to is of something else, and one that cannot be read proves nothing", () => {
    const moved = tracedInAzure(TRIED, delivered, merge({ parents: [MOVED, HEAD] }));
    assert.deepEqual([moved.tested, moved.testedCommit], ["other", TRIED]);
    assert.match(moved.why ?? "", /not a merge of exactly/);
    assert.deepEqual([tracedInAzure(TRIED, delivered, null).tested, tracedInAzure(null, delivered, null).tested], ["unproven", "unproven"]);
  });
});

describe("how a run ended", () => {
  test("only success is one; whatever is not over is running", () => {
    for (const c of ["failure", "neutral", "cancelled", "skipped", "timed_out", "stale", "startup_failure", null]) assert.equal(endedOnGitHub("completed", c).outcome, "failed", String(c));
    for (const s of ["queued", "in_progress", "waiting", "requested", "pending"]) assert.deepEqual(endedOnGitHub(s, null), { outcome: "running", said: s });
    assert.deepEqual(endedOnGitHub("completed", "success"), { outcome: "succeeded", said: "success" });
    assert.deepEqual(endedOnGitHub("completed", "action_required"), { outcome: "running", said: "action_required" }, "somebody has to let it run");
    for (const r of ["partiallySucceeded", "failed", "canceled", null]) assert.equal(endedInAzure("completed", r).outcome, "failed", String(r));
    for (const s of ["inProgress", "notStarted", "cancelling", "postponed"]) assert.equal(endedInAzure(s, null).outcome, "running");
    assert.equal(endedInAzure("completed", "succeeded").outcome, "succeeded");
  });
});

describe("which run speaks for a check", () => {
  test("none, and it is missing: one of another commit or of another workflow of the same name is none", () => {
    assert.deepEqual([stands([]), stands([run({ headCommit: MOVED })]), stands([run({ workflowId: "8" })])], ["missing", "missing", "missing"]);
    assert.deepEqual(standOf(check(), [], READ), { provider: "github_actions", workflowId: "7", name: "ci", path: ".github/workflows/ci.yml", state: "missing", said: null, url: null, runNumber: null, attempt: null, startedBy: null, tested: null, testedCommit: null, why: null, failed: null, at: null });
  });

  test("a run that was started again speaks with its last try: a failure takes the success before it back", () => {
    const first = run({ runKey: "r", runNumber: 5 });
    assert.equal(stands([first]), "passed");
    assert.equal(stands([first, running({ runKey: "r", runNumber: 5, attempt: 2 })]), "running");
    assert.equal(stands([failed({ runKey: "r", runNumber: 5, attempt: 2 }), first]), "failed");
    assert.equal(stands([first, failed({ runKey: "r", runNumber: 5, attempt: 2 }), run({ runKey: "r", runNumber: 5, attempt: 3 })]), "passed");
  });

  test("a later run speaks, however few its tries: the number of a try is compared within its run alone", () => {
    const old = [run({ runKey: "old", runNumber: 5, attempt: 3 })];
    assert.equal(stands([...old, failed({ runKey: "new", runNumber: 6, attempt: 1 })]), "failed");
    assert.equal(stands([failed({ runKey: "old", runNumber: 5, attempt: 3 }), run({ runKey: "new", runNumber: 6, attempt: 1 })]), "passed");
  });

  test("what a push started and what the pull request started both have to pass", () => {
    const merged = { startedBy: "pull_request", tested: "merge" as const, testedCommit: TRIED, baseCommit: BASE };
    assert.equal(stands([run(), failed({ ...merged })]), "failed");
    assert.equal(stands([failed({ ...merged }), run()]), "failed", "whichever came later");
    assert.equal(stands([run(), running({ ...merged })]), "running");
    assert.equal(stands([run(), run({ ...merged })]), "passed");
    const batched = [failed({ startedBy: "individualCI" }), run({ startedBy: "batchedCI" })];
    assert.equal(stands(batched), "passed", "one by one or several at once, it is the same thing that started them");
  });

  test("a success that proves nothing is said to, and is passed over for an older one that does", () => {
    for (const of of [moved, unsaid]) {
      const alone = standOf(check(), [run(of)], READ);
      assert.deepEqual([alone.state, alone.tested, alone.why], ["unproven", null, of.why]);
      assert.equal(stands([run(ofTheTwo), run(of)]), "passed");
      assert.equal(stands([failed(ofTheTwo), run(of)]), "failed", "and what is known of this very change is that it failed");
    }
  });

  test("while the newest failed or still runs, nothing older takes its place, whatever it ran on; a later one ends that", () => {
    for (const of of [moved, unsaid]) {
      const red = standOf(check(), [run(ofTheTwo), failed(of)], READ);
      assert.deepEqual([red.state, red.why], ["failed", of.why], "that it may not be this change's doing is said");
      assert.equal(stands([run(ofTheTwo), running(of)]), "running");
      assert.equal(stands([run(ofTheTwo), failed(of), run(of)]), "passed");
    }
    assert.equal(standOf(check(), [failed(ofTheTwo)], READ).why, null);
  });

  test("where the project trusts one version of it, a success of any other does not count, nor one nobody knows the version of", () => {
    const trusted = { revision: sha("1") };
    assert.equal(stands([run({ revision: sha("1") })], trusted), "passed");
    const another = standOf(check(trusted), [run({ revision: sha("2") })], READ);
    assert.equal(another.state, "other_version");
    assert.match(another.why ?? "", /version 222222222222 of it ran, and the project trusts 111111111111 alone/);
    assert.match(standOf(check(trusted), [run()], READ).why ?? "", /which version of it ran is not known/);
    assert.equal(stands([failed({ revision: sha("2") })], trusted), "failed");
  });

  test("what does not get going by itself waits for somebody, and it is said for what -- at once where its provider says so, else once half an hour has passed", () => {
    const at = (minutes: number): typeof READ => ({ ...READ, checkedAt: new Date(Date.parse(READ.openedAt) + minutes * 60_000).toISOString() });
    const held = (runs: CheckRun[], minutes: number): unknown[] => {
      const { state, said, why } = standOf(check(), runs, at(minutes));
      return [state, said, why];
    };
    const never = "nothing has started it for this commit since the pull request was opened";
    assert.deepEqual([held([], 29), held([], 30)], [["missing", null, null], ["held", null, never]]);
    const asks = (said: string): CheckRun[] => [running({ said, changedAt: READ.openedAt })];
    assert.deepEqual(held(asks("action_required"), 0), ["held", "action_required", "GitHub runs it only once somebody there has approved it"]);
    for (const [said, why] of [["waiting", /^it waits at GitHub for what its environment asks for: somebody's approval, or a time that has to pass$/], ["postponed", /^its pipeline is paused in Azure DevOps$/]] as const) {
      assert.deepEqual(held(asks(said), 29), ["running", said, null], "it may be a time that passes by itself");
      const [state, , words] = held(asks(said), 30);
      assert.deepEqual([state, why.test(String(words))], ["held", true], said);
    }
    for (const said of ["queued", "in_progress", "notStarted", "inProgress"]) assert.equal(held(asks(said), 600)[0], "running", `${said}: its provider is at it`);
    // Beside one that runs it is still held; what failed is said before.
    assert.equal(held([...asks("action_required"), running({ startedBy: "pull_request" })], 1)[0], "held");
    assert.equal(held([...asks("action_required"), failed({ startedBy: "pull_request" })], 1)[0], "failed");
    // (Nobody has read it yet: nothing is known of it at all.)
    assert.equal(standOf(check(), asks("waiting"), { ...READ, checkedAt: null }).state, "running");
  });
});

describe("what the checks come to together", () => {
  const pull = (over: Partial<FollowedPullRequest> = {}): FollowedPullRequest => ({ state: "open", baseBranch: "main", seenHead: HEAD, goesOnto: "main", ...READ, askedFor: ["7", "9"], dueAt: null, problem: null, ...over });
  const other = check({ workflowId: "9", name: "lint" });
  const all = (over: Partial<ChecksOf> = {}): ReturnType<typeof checksOf> => checksOf({ deliveryTarget: "PR_VERIFIED", pull: pull(), required: [check(), other], runs: [run(), run({ workflowId: "9" })], ...over });

  test("all of them passed, and nothing less, is passed", () => {
    assert.equal(all().status, "passed");
    assert.equal(all({ runs: [run()] }).status, "waiting", "one has not run");
    assert.equal(all({ runs: [run(), running({ workflowId: "9" })] }).status, "waiting");
    assert.equal(all({ runs: [run(), running({ workflowId: "9", said: "action_required" })] }).status, "waiting", "one waits for somebody");
    assert.equal(all({ runs: [run(), run({ ...unsaid, workflowId: "9" })] }).status, "unproven");
    assert.equal(all({ runs: [failed()] }).status, "failed", "a failure is said before what has not run");
    assert.equal(all({ runs: [run(unsaid)] }).status, "waiting");
    assert.deepEqual([all().commit, all().required.map((r) => r.state)], [HEAD, ["passed", "passed"]]);
  });

  test("where a check stands is known of those the last reading asked for, and of no other", () => {
    const states = (over: Partial<FollowedPullRequest>, runs: CheckRun[] = []): unknown[] => {
      const c = all({ pull: pull(over), runs });
      return [c.status, ...c.required.map((r) => r.state)];
    };
    assert.deepEqual(states({}), ["waiting", "missing", "missing"]);
    assert.deepEqual(states({ checkedAt: null, askedFor: [] }), ["waiting", "unread", "unread"], "nobody read it yet");
    assert.deepEqual(states({ askedFor: ["7"] }, [run()]), ["waiting", "passed", "unread"], "the project named it since");
    for (const before of [run({ workflowId: "9" }), failed({ workflowId: "9" })]) assert.deepEqual(states({ askedFor: ["7"] }, [run(), before]), ["waiting", "passed", "unread"], "it was taken off the list and put back, and may have run again since");
  });

  test("a project that names none has nothing that passed", () => {
    assert.equal(all({ required: [] }).status, "not_configured");
  });

  test("of a pull request that is at another commit now, goes onto another branch, or was closed, nothing passed", () => {
    const moved = all({ pull: pull({ seenHead: MOVED }) });
    assert.deepEqual([moved.status, moved.why], ["changed", "its branch is at cccccccccccc now, and aaaaaaaaaaaa is what was verified"]);
    assert.match(all({ pull: pull({ goesOnto: "release" }) }).why ?? "", /goes onto release now, and it was verified for main/);
    assert.equal(all({ pull: pull({ state: "closed" }) }).status, "closed");
    assert.equal(all({ pull: pull({ state: "merged" }) }).status, "passed", "merged as it was, it is what was verified");
    assert.equal(all({ pull: pull({ seenHead: null, goesOnto: null, checkedAt: null }) }).status, "passed", "what its provider has not said yet changes nothing");
  });

  test("without a pull request there is nothing to check, and work that stays here asks for none", () => {
    assert.deepEqual([all({ pull: null }).status, all({ deliveryTarget: "LOCAL_VERIFIED" }).status], ["not_opened", "not_applicable"]);
  });
});

describe("when they are read again", () => {
  const at = Date.parse("2026-06-01T08:00:00.000Z");
  const MINUTE = 60_000;
  // In how many minutes, when nothing has moved for `quiet` of them.
  const minutes = (status: ReadingOf["status"], quiet: number, o: Partial<ReadingOf> = {}): number | null => {
    const due = nextReading({ now: at, openedAt: at, newsAt: at - quiet * MINUTE, dueAt: null, status, ...o });
    return due === null ? null : (due - at) / MINUTE;
  };

  test("often while something is to come, less and less while nothing moves, and hourly once nothing is under way", () => {
    assert.deepEqual([0, 1, 2, 4, 8, 16, 600].map((quiet) => minutes("waiting", quiet)), [1, 1, 2, 4, 8, 15, 15]);
    assert.deepEqual([0, 20, 30].map((quiet) => minutes("unproven", quiet)), [1, 15, 60]);
    for (const s of ["passed", "failed", "changed", "closed", "not_configured"] as const) assert.equal(minutes(s, 0), 60, s);
  });

  test("no later because somebody looked before it was due, and sooner when there is reason to", () => {
    assert.equal(minutes("waiting", 9, { dueAt: at + 3 * MINUTE }), 3);
    assert.equal(minutes("waiting", 0, { dueAt: at + 50 * MINUTE }), 1);
    assert.equal(minutes("waiting", 9, { dueAt: at }), 9, "it was due: this was that reading");
  });

  test("and not by itself any more two weeks after it was opened", () => {
    assert.equal(minutes("waiting", 0, { openedAt: at - FOLLOWED_MS }), 1);
    assert.equal(minutes("waiting", 0, { openedAt: at - FOLLOWED_MS - 1, dueAt: at + MINUTE }), null);
  });

  test("a webhook has it read at once, or once it rested since somebody last tried: as long as nothing had moved for, half a minute to two", () => {
    const seconds = (o: Partial<WakingOf>): number => (wokenAt({ now: at, triedAt: null, newsAt: at - 600 * MINUTE, dueAt: at + 60 * MINUTE, ...o }) - at) / 1000;
    assert.equal(seconds({}), 0, "nobody tried yet");
    assert.equal(seconds({ triedAt: at - 3 * MINUTE }), 0, "it rested");
    // Tried just now, when nothing had moved for so many seconds (or something new was seen by it).
    assert.deepEqual([-5, 0, 40, 90, 120, 3600].map((quiet) => seconds({ triedAt: at, newsAt: at - quiet * 1000 })), [30, 30, 40, 90, 120, 120]);
    assert.equal(seconds({ triedAt: at - MINUTE }), 60, "it has rested for a part of it");
    assert.equal(seconds({ triedAt: at, dueAt: at + 10_000 }), 10, "and never later than it would have been");
  });
});
