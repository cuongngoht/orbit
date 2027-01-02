// GOVERNED PR PROPOSALS THROUGH ConnectorWrites: dry-run patch validation against a real local git repository,
// protected/default/existing branch refusals, approval creation with diffstat + fingerprint, and post-approval push + PR creation
// -- and who is told of a write before it is made, because its provider tells of it again (outside-writes.port.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BranchList, Repository } from "@orbit-web/contracts";
import type { AppConfig } from "../../config/config.js";
import type { ApprovalRecord, RunBindingStore } from "../../infra/governance/stores.js";
import type { ProcessPort, RunResult } from "../../infra/process/process.port.js";
import type { GovernanceContext } from "../auth/principal.js";
import type { ApprovalAsk, ApprovalService } from "../governance/approvals.service.js";
import type { PolicyService } from "../governance/policy.service.js";
import type { GitGateway } from "../changes/git.gateway.js";
import type { SourcesService } from "../sources/sources.module.js";
import { ConnectorWrites, type ConnectorPullRequestWrite, type ConnectorWrite } from "./connector-writes.js";
import { OutsideWritesSlot, type OutsideWriting } from "./outside-writes.port.js";

function runRealGit(cwd: string, args: string[]): RunResult {
  try {
    const stdout = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, signal: null, stdout, stderr: "", timedOut: false, truncated: false, spawnError: null };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? 1, signal: null, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? ""), timedOut: false, truncated: false, spawnError: null };
  }
}

// (`verdict`: what the policy says of every write; `whom`: who is told before one is made; `missionId`: whose it is.)
function setupFixture(o: { verdict?: "allow" | "require_approval"; whom?: OutsideWritesSlot; missionId?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "orbit-pr-test-"));
  const originBare = join(root, "origin.git");
  const seed = join(root, "seed");
  const control = join(root, "control");
  mkdirSync(control, { recursive: true });
  execFileSync("git", ["init", "--bare", "--initial-branch=main", originBare]);
  execFileSync("git", ["clone", originBare, seed]);
  writeFileSync(join(seed, "README.md"), "# Toolkit\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: seed });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "initial"], { cwd: seed });
  execFileSync("git", ["push", "origin", "main"], { cwd: seed });

  const ghCalls: string[][] = [];
  const asked: ApprovalAsk[] = [];
  const config = {
    binaries: { git: "git", gh: "gh", az: "az", azureGitHelper: "az-helper" },
    controlHome: control,
    githubUrl: "https://github.com",
    sourceEnv: {},
    governance: { deployment: "single" },
    limits: { commandTimeoutMs: 30_000, cloneTimeoutMs: 30_000 },
    data: { control, home: control, github: control, azure: control },
  } as unknown as AppConfig;

  const processPort = {
    run: async (_file: string, args: string[]): Promise<RunResult> => {
      ghCalls.push(args);
      return { code: 0, signal: null, stdout: JSON.stringify({ number: 7, html_url: "https://github.com/octo/toolkit/pull/7" }), stderr: "", timedOut: false, truncated: false, spawnError: null };
    },
  } as unknown as ProcessPort;

  const git = {
    controlGit: async (cwd: string, args: string[]) => runRealGit(cwd, args),
  } as unknown as GitGateway;

  const repo: Repository = { source: "github", id: "octo/toolkit", fullName: "octo/toolkit", owner: "octo", project: null, name: "toolkit", private: false, defaultBranch: "main", updatedAt: null, archived: false, fork: false };
  let remoteBranches: BranchList["branches"] = [{ name: "main", protected: true, commit: "abc", isDefault: true }];
  const sources = {
    find: async () => repo,
    authorized: async () => repo,
    branches: async (): Promise<BranchList> => ({ source: "github", repository: repo.id, branches: remoteBranches }),
    clone: async (origin: { branch: string }, destination: string, cwd: string) => runRealGit(cwd, ["clone", "--branch", origin.branch, "--single-branch", originBare, destination]),
    pushRemote: async () => ({ url: originBare, env: {}, helper: [] }),
  } as unknown as SourcesService;

  const policy = {
    decide: async () => ({ verdict: o.verdict ?? "require_approval", reasonCodes: ["REQUIRE_APPROVAL"], decisionId: "dec-1", fingerprint: "fp-pr-1" }),
  } as unknown as PolicyService;

  const approvals = {
    registerExecutor: () => undefined,
    request: async (_ctx: unknown, ask: ApprovalAsk) => {
      asked.push(ask);
      return { id: "apr-pr-1", ...ask };
    },
  } as unknown as ApprovalService;

  const binding = { accountId: "acct-1", agentId: "emp-1", runId: "run-1", missionId: o.missionId ?? null };
  const bindings = { get: async (accountId: string, runId: string) => (accountId === binding.accountId && runId === binding.runId ? binding : null) } as unknown as RunBindingStore;
  const writes = new ConnectorWrites(config, processPort, policy, approvals, sources, git, bindings, null, o.whom ?? null);
  const ctx = { principal: { kind: "agent", binding } } as unknown as GovernanceContext;

  return {
    writes,
    ctx,
    // The same, in work its employee began by themselves.
    own: { principal: { kind: "agent", binding: { ...binding, authorizationId: "yes-1" } } } as unknown as GovernanceContext,
    asked,
    ghCalls,
    originBare,
    branches: () => execFileSync("git", ["--git-dir", originBare, "branch", "--list", "--format=%(refname:short)"], { encoding: "utf8" }).split("\n").filter(Boolean),
    tip: (branch: string) => execFileSync("git", ["--git-dir", originBare, "rev-parse", branch], { encoding: "utf8" }).trim(),
    setBranches: (b: BranchList["branches"]) => {
      remoteBranches = b;
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const VALID_PATCH = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # Toolkit
+Added status section.
`;

const PR_BASE: ConnectorPullRequestWrite = {
  connector: "github",
  operation: "pull_request",
  owner: "octo",
  container: "toolkit",
  repository: "toolkit",
  baseBranch: null,
  headBranch: "orbit/add-status",
  title: "Add status section",
  body: "Adds a status section to README.",
  commitMessage: "docs: add status section",
  patch: VALID_PATCH,
  draft: true,
};

test("proposePullRequest refuses default/protected/existing branches and bad patches before requesting approval", async () => {
  const f = setupFixture();
  try {
    const onMain = await f.writes.propose(f.ctx, { ...PR_BASE, headBranch: "main" });
    assert.equal(onMain.isError, true);
    assert.match(onMain.text, /default branch/);

    f.setBranches([
      { name: "main", protected: true, commit: "abc", isDefault: true },
      { name: "orbit/add-status", protected: false, commit: "def", isDefault: false },
    ]);
    const existing = await f.writes.propose(f.ctx, PR_BASE);
    assert.equal(existing.isError, true);
    assert.match(existing.text, /already exists/);

    f.setBranches([{ name: "main", protected: true, commit: "abc", isDefault: true }]);
    const badPatch = await f.writes.propose(f.ctx, { ...PR_BASE, patch: "diff --git a/NOPE.md b/NOPE.md\n--- a/NOPE.md\n+++ b/NOPE.md\n@@ -1 +1 @@\n-missing\n+new\n" });
    assert.equal(badPatch.isError, true);
    assert.match(badPatch.text, /does not apply cleanly/);
    assert.equal(f.asked.length, 0);
  } finally {
    f.cleanup();
  }
});

test("proposePullRequest validates patch, captures diffstat on approval, and pushes branch + opens PR when run", async () => {
  const f = setupFixture();
  try {
    const res = await f.writes.propose(f.ctx, PR_BASE);
    assert.equal(res.isError, false, res.text);
    assert.match(res.text, /approval apr-pr-1/);
    assert.equal(f.asked.length, 1);
    const ask = f.asked[0]!;
    assert.equal(ask.action, "connector.write");
    assert.deepEqual(ask.change && { files: ask.change.files, insertions: ask.change.insertions, deletions: ask.change.deletions, commits: ask.change.commits }, { files: 1, insertions: 1, deletions: 0, commits: 1 });
    assert.equal(ask.params.baseBranch, "main");

    // Fingerprint re-check is deterministic.
    const approval = { id: "apr-pr-1", params: ask.params, environment: ask.environment } as ApprovalRecord;
    const fp1 = await f.writes.fingerprintNow(approval);
    const fp2 = await f.writes.fingerprintNow(approval);
    assert.equal(fp1, fp2);

    // Running the approved action pushes the branch to originBare and calls gh api pulls.
    const done = await f.writes.run(f.ctx, approval);
    assert.equal(done.ok, true, done.outcome);
    assert.match(done.outcome, /https:\/\/github\.com\/octo\/toolkit\/pull\/7/);
    const refs = execFileSync("git", ["--git-dir", f.originBare, "branch", "--list"], { encoding: "utf8" });
    assert.match(refs, /orbit\/add-status/);
    assert.equal(f.ghCalls.length, 1);
    assert.ok(f.ghCalls[0]!.includes("repos/octo/toolkit/pulls"));
  } finally {
    f.cleanup();
  }
});

// A state of a work item, and words on one and on an issue.
const STATE: ConnectorWrite = { connector: "azure", operation: "state", owner: "fabrikam", container: "fiber", item: 42, value: "Resolved" };
const WORDS: ConnectorWrite[] = [{ ...STATE, operation: "comment", value: "It is done." }, { connector: "github", operation: "comment", owner: "octo", container: "toolkit", item: 7, value: "It is done." }];

test("work an employee began by themselves closes no ticket with the words of its pull request; what somebody gave them says what it is to", async () => {
  const f = setupFixture();
  try {
    for (const over of [{ title: "Fix #12: round freight" }, { body: "Rounds to whole cents.\n\nFixes #12" }, { commitMessage: "fix: round freight\n\nCloses octo/toolkit#12" }]) {
      const refused = await f.writes.propose(f.own, { ...PR_BASE, ...over });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /would close or move that ticket once the pull request is merged.*Refs #12/);
    }
    assert.deepEqual([f.asked.length, f.branches()], [0, ["main"]]);
    const named = await f.writes.propose(f.own, { ...PR_BASE, body: "Rounds to whole cents.\n\nRefs #12" });
    assert.equal(named.isError, false, named.text);
    const given = await f.writes.propose(f.ctx, { ...PR_BASE, body: "Rounds to whole cents.\n\nFixes #12" });
    assert.equal(given.isError, false, given.text);
    assert.equal(f.asked.length, 2);
  } finally {
    f.cleanup();
  }
});

test("what its provider tells of again is told before it is written, and its number after: for the mission it is written in, by its run or once it was approved", async () => {
  const told: unknown[] = [];
  const whom = new OutsideWritesSlot();
  const f = setupFixture({ verdict: "allow", whom, missionId: "m-1" });
  const asking = setupFixture({ whom, missionId: "m-2" });
  whom.fill({
    before: async (orbitId, missionId, w: OutsideWriting) => {
      const of = missionId === "m-1" ? f : asking;
      told.push([orbitId, missionId, w, { there: of.branches(), asked: of.ghCalls.length }]);
      return async (number) => void told.push(number);
    },
  });
  try {
    // (And exactly which change it is: the one commit, and the files it touches.)
    const pull = (of: ReturnType<typeof setupFixture>): unknown => ({ what: "pull_request", connector: "github", repository: "octo/toolkit", branch: "orbit/add-status", change: { commit: of.tip("orbit/add-status"), files: ["README.md"] } });
    const opened = await f.writes.propose(f.ctx, PR_BASE);
    assert.equal(opened.isError, false, opened.text);
    assert.deepEqual([told.splice(0), f.branches()], [[["acct-1", "m-1", pull(f), { there: ["main"], asked: 0 }], 7], ["main", "orbit/add-status"]]);
    const resolved = await f.writes.propose(f.ctx, STATE);
    assert.equal(resolved.isError, false, resolved.text);
    assert.deepEqual(told.splice(0), [["acct-1", "m-1", { what: "state", connector: "azure", organization: "fabrikam", item: 42, state: "Resolved" }, { there: ["main", "orbit/add-status"], asked: 1 }]]);
    // Nobody watches what somebody says under a thing.
    for (const words of WORDS) assert.equal((await f.writes.propose(f.ctx, words)).isError, false);
    assert.deepEqual([told, f.ghCalls.length], [[], 4]);
    // What waits for an approval is not written, and nobody is told before it is.
    await asking.writes.propose(asking.ctx, PR_BASE);
    assert.deepEqual([asking.asked.length, told], [1, []]);
    const [ask] = asking.asked;
    const done = await asking.writes.run(asking.ctx, { id: "apr-pr-1", accountId: "acct-1", runId: ask?.runId, params: ask?.params, environment: ask?.environment } as ApprovalRecord);
    assert.equal(done.ok, true, done.outcome);
    assert.deepEqual(told.splice(0), [["acct-1", "m-2", pull(asking), { there: ["main"], asked: 0 }], 7]);
  } finally {
    f.cleanup();
    asking.cleanup();
  }
});

test("where it cannot be kept that something is about to be written, nothing is", async () => {
  const whom = new OutsideWritesSlot();
  whom.fill({ before: () => Promise.reject(new Error("the database is away")) });
  const f = setupFixture({ verdict: "allow", whom, missionId: "m-1" });
  try {
    const refused = await f.writes.propose(f.ctx, PR_BASE);
    assert.equal(refused.isError, true);
    assert.match(refused.text, /was not created: .*the database is away/);
    await assert.rejects(f.writes.propose(f.ctx, STATE), /the database is away/);
    assert.deepEqual([f.branches(), f.ghCalls], [["main"], []], "nothing was pushed, and nobody was asked to write anything");
  } finally {
    f.cleanup();
  }
});
