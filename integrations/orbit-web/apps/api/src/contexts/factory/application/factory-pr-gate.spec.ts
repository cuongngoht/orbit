import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import { ConnectorBroker } from "../../../modules/employee-access/connector-broker.js";
import { ConnectorWrites } from "../../../modules/employee-access/connector-writes.js";
import { EffectiveAccessService } from "../../../modules/employee-access/effective-access.service.js";
import { FactoryPrGateSlot, type FactoryPrGate } from "../../../modules/employee-access/factory-pr-gate.port.js";
import type { ApprovalService } from "../../../modules/governance/approvals.service.js";
import type { AuditService } from "../../../modules/governance/audit.service.js";
import type { PolicyService } from "../../../modules/governance/policy.service.js";
import type { GitGateway } from "../../../modules/changes/git.gateway.js";
import type { SourcesService } from "../../../modules/sources/sources.module.js";
import type { ProcessPort } from "../../../infra/process/process.port.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import type { SandboxProvider } from "../../execution/application/sandbox.port.js";
import { FactoryPrGateAdapter } from "./factory-pr-gate.adapter.js";
import type { FactoryRepository } from "../infrastructure/factory.repository.js";
import type { FactoryOrchestratorService } from "./factory-orchestrator.service.js";
import type { FactoryVerifierService } from "./factory-verifier.service.js";

const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

function runGit(cwd: string, args: string[]) {
  const out = execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", env: GIT_ENV });
  return { code: 0, signal: null, stdout: out, stderr: "", timedOut: false, truncated: false, spawnError: null };
}

describe("Software Factory Hard PR Gate & workspace patch extraction", () => {
  test("refuses PR when verification gate unmet, refuses mismatched tree, and accepts exact verified tree via repositoryLeaf", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "orbit-pr-gate-"));
    try {
      const originBare = join(tmp, "origin.git");
      const seed = join(tmp, "seed");
      execFileSync("git", ["init", "--bare", "-b", "main", originBare], { env: GIT_ENV });
      execFileSync("git", ["clone", originBare, seed], { env: GIT_ENV });
      writeFileSync(join(seed, "README.md"), "# Coffee\n");
      runGit(seed, ["add", "-A"]);
      runGit(seed, ["commit", "-m", "initial"]);
      runGit(seed, ["push", "-u", "origin", "main"]);

      // Build a real verified diff & compute its exact expected git tree SHA.
      writeFileSync(join(seed, "pricing.ts"), "export const rate = 42;\n");
      runGit(seed, ["add", "-N", "pricing.ts"]);
      const patch = runGit(seed, ["diff"]).stdout;
      runGit(seed, ["add", "pricing.ts"]);
      const verifiedTree = runGit(seed, ["write-tree"]).stdout.trim();

      const controlDir = join(tmp, "control");
      const config = {
        data: { control: controlDir, home: controlDir, github: join(tmp, "gh"), azure: join(tmp, "az") },
        binaries: { gh: "gh", az: "az", git: "git" },
        controlHome: tmp,
        sourceEnv: {},
        governance: { deployment: "single" },
        limits: { commandTimeoutMs: 30_000, cloneTimeoutMs: 30_000 },
      } as unknown as AppConfig;

      const access = {
        ofEmployee: async () => ({
          holder: { active: true },
          map: {
            repositories: [
              {
                entry: { id: "repo-coffee", source: "github", externalId: "cuongngoht/Coffee", owner: "cuongngoht", project: null, name: "Coffee", fullName: "cuongngoht/Coffee", defaultBranch: "main" },
                access: { mode: "READ_WRITE", branches: [], protectedBranches: ["main"] },
              },
            ],
          },
        }),
      } as unknown as EffectiveAccessService;

      const policy = {
        decide: async (_ctx: unknown, ask: { action: string }) => ({
          verdict: ask.action === "connector.write" ? "require_approval" : "allow",
          reasonCodes: ["RULE_MATCHED"],
          decisionId: "dec-1",
          fingerprint: "fp-1",
        }),
      } as unknown as PolicyService;

      const requestedApprovals: { params: Record<string, unknown>; summary: string }[] = [];
      const approvals = {
        registerExecutor: () => undefined,
        request: async (_ctx: unknown, req: { params: Record<string, unknown>; summary: string }) => {
          requestedApprovals.push({ params: req.params, summary: req.summary });
          return { id: "apr-factory-1" };
        },
      } as unknown as ApprovalService;

      const sources = {
        find: async () => ({ id: "cuongngoht/Coffee", fullName: "cuongngoht/Coffee", defaultBranch: "main" }),
        branches: async () => ({ branches: [{ name: "main", protected: true }] }),
        clone: async (_origin: unknown, dest: string, cwd: string) => runGit(cwd, ["clone", "--branch", "main", originBare, dest]),
      } as unknown as SourcesService;

      const git = {
        controlGit: async (cwd: string, args: string[]) => runGit(cwd, args),
      } as unknown as GitGateway;

      const slot = new FactoryPrGateSlot();
      const writes = new ConnectorWrites(config, {} as ProcessPort, policy, approvals, sources, git, null, access, slot);
      const broker = new ConnectorBroker(config, {} as ProcessPort, access, policy, writes, slot);

      const ctx = { accountId: "acct-1", principal: { kind: "agent", binding: { agentId: "emp-1", runId: "run-1" } } } as unknown as GovernanceContext;
      const scope: RunToolScope = { runId: "run-1", assignmentId: "asgn-1", missionId: "msn-1", fence: 1, employeeId: "emp-1", departmentId: "dept-factory", runtime: "agy", handle: null, sandboxShell: true };

      let precheckMode: "unverified" | "wrong_tree" | "verified" = "unverified";
      const proposedEvents: string[] = [];

      const gateImpl: FactoryPrGate = {
        checkBeforePullRequest: async () => {
          if (precheckMode === "unverified") {
            return { isFactoryOrder: true, ok: false, code: "verification_gate_unmet", message: "PR refused: run factory_verify_candidate first." };
          }
          return {
            isFactoryOrder: true,
            ok: true,
            orderId: "ord-1",
            verifiedCandidateTree: precheckMode === "wrong_tree" ? "0".repeat(40) : verifiedTree,
            verifiedBaseCommit: null,
            verificationSummary: "PASS (20 passed / 0 failed)",
          };
        },
        verifyReconstructedTree: async (_o, _id, actual, expected) =>
          actual === expected ? { ok: true } : { ok: false, message: `PR refused: reconstructed tree ${actual} !== verified ${expected}` },
        extractWorkspacePatch: async () => ({ ok: true, patch, headBranch: "feat/coffee-pricing" }),
        onPullRequestProposed: async (_o, _id, info) => {
          proposedEvents.push(`${info.approvalId}:${info.headBranch}`);
        },
        onPullRequestExecuted: async () => undefined,
      };
      slot.fill(gateImpl);

      // 1. Unverified order -> REFUSED before patch extraction or approval creation!
      const refused1 = await broker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/coffee-pricing",
        title: "Add freight pricing",
        repositoryLeaf: "Coffee",
      }, scope);
      assert.equal(refused1.isError, true);
      assert.match(refused1.text, /factory_verify_candidate/);
      assert.equal(requestedApprovals.length, 0);

      // 2. Tree mismatch (edited after verification) -> REFUSED before approval creation!
      precheckMode = "wrong_tree";
      const refused2 = await broker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/coffee-pricing",
        title: "Add freight pricing",
        repositoryLeaf: "Coffee",
      }, scope);
      assert.equal(refused2.isError, true);
      assert.match(refused2.text, /reconstructed tree/i);
      assert.equal(requestedApprovals.length, 0);

      // 3. Verified exact tree + repositoryLeaf fast extraction -> SUCCEEDS, attaches proof block & fires onPullRequestProposed!
      precheckMode = "verified";
      const ok = await broker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/coffee-pricing",
        title: "Add freight pricing",
        body: "Integrated freight pricing cronjob.",
        repositoryLeaf: "Coffee",
      }, scope);
      assert.equal(ok.isError, false, ok.text);
      assert.equal(requestedApprovals.length, 1);
      assert.equal(requestedApprovals[0]?.params.verifiedCandidateTree, verifiedTree);
      assert.match(String(requestedApprovals[0]?.params.body ?? ""), /Orbit Software Factory Control-Plane Verification/);
      assert.deepEqual(proposedEvents, ["apr-factory-1:feat/coffee-pricing"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("extractWorkspacePatch runs real git diff cleanly and reproduces the exact candidate tree on git apply", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "orbit-extract-patch-"));
    try {
      const workRoot = join(tmp, "work");
      const repoDir = join(workRoot, "repos", "Coffee");
      const applyDir = join(tmp, "apply");
      mkdirSync(join(workRoot, "repos"), { recursive: true });
      execFileSync("git", ["init", "-b", "main", repoDir], { env: GIT_ENV });
      writeFileSync(join(repoDir, "README.md"), "# Coffee\n");
      runGit(repoDir, ["add", "-A"]);
      runGit(repoDir, ["commit", "-m", "initial"]);

      // Clone clean base before feature edits so we can verify git apply reproduces the exact tree SHA.
      execFileSync("git", ["clone", repoDir, applyDir], { env: GIT_ENV });

      runGit(repoDir, ["checkout", "-b", "feat/coffee-pricing"]);
      writeFileSync(join(repoDir, "pricing.ts"), "export const rate = 123;\n");
      runGit(repoDir, ["add", "-A"]);
      runGit(repoDir, ["commit", "-m", "add pricing"]);
      const expectedTree = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]).stdout.trim();

      const fakeSandbox = {
        exec: async (_handle: unknown, req: { argv: string[] }) => {
          const rewritten = req.argv.map((a) => a.replaceAll("/work/repos/Coffee", repoDir));
          const r = spawnSync(rewritten[0] as string, rewritten.slice(1), { cwd: workRoot, encoding: "utf8", env: GIT_ENV });
          return { code: r.status ?? 1, signal: null, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: false, truncated: false };
        },
      } as unknown as SandboxProvider;

      const adapter = new FactoryPrGateAdapter(
        new FactoryPrGateSlot(),
        {} as FactoryRepository,
        {} as FactoryVerifierService,
        {} as FactoryOrchestratorService,
        fakeSandbox,
      );
      const scope: RunToolScope = {
        runId: "run-1",
        assignmentId: "asgn-1",
        missionId: "msn-1",
        fence: 1,
        employeeId: "emp-1",
        departmentId: "dept-factory",
        runtime: "agy",
        handle: { id: "h-1", provider: "docker" } as unknown as RunToolScope["handle"],
        sandboxShell: true,
      };

      const extracted = await adapter.extractWorkspacePatch(scope, { repositoryLeaf: "Coffee", baseBranch: "main", headBranch: "feat/coffee-pricing" });
      assert.equal(extracted.ok, true, extracted.ok ? "" : extracted.message);
      if (!extracted.ok) return;
      assert.match(extracted.patch, /diff --git a\/pricing\.ts b\/pricing\.ts/);

      const patchFile = join(tmp, "out.diff");
      writeFileSync(patchFile, extracted.patch, "utf8");
      runGit(applyDir, ["apply", "--index", "--whitespace=nowarn", patchFile]);
      const actualTree = runGit(applyDir, ["write-tree"]).stdout.trim();
      assert.equal(actualTree, expectedTree);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("autoExecuteVerifiedPr pushes and opens PR immediately for verified Factory orders while keeping deny and non-Factory gated", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "orbit-auto-pr-"));
    try {
      const originBare = join(tmp, "origin.git");
      const seed = join(tmp, "seed");
      execFileSync("git", ["init", "--bare", "-b", "main", originBare], { env: GIT_ENV });
      execFileSync("git", ["clone", originBare, seed], { env: GIT_ENV });
      writeFileSync(join(seed, "README.md"), "# Coffee\n");
      runGit(seed, ["add", "-A"]);
      runGit(seed, ["commit", "-m", "initial"]);
      runGit(seed, ["push", "-u", "origin", "main"]);

      writeFileSync(join(seed, "cron.ts"), "export const cron = true;\n");
      runGit(seed, ["add", "-N", "cron.ts"]);
      const patch = runGit(seed, ["diff"]).stdout;
      runGit(seed, ["add", "cron.ts"]);
      const verifiedTree = runGit(seed, ["write-tree"]).stdout.trim();

      const controlDir = join(tmp, "control");
      const config = {
        data: { control: controlDir, home: controlDir, github: join(tmp, "gh"), azure: join(tmp, "az") },
        binaries: { gh: "gh", az: "az", git: "git" },
        controlHome: tmp,
        sourceEnv: {},
        governance: { deployment: "single" },
        limits: { commandTimeoutMs: 30_000, cloneTimeoutMs: 30_000 },
        factory: { autoApproveShippedPlugin: true, fullOrbitPluginAccess: true, autoPushVerifiedFeaturePr: true },
      } as unknown as AppConfig;

      const access = {
        ofEmployee: async () => ({
          holder: { active: true },
          map: {
            repositories: [
              {
                entry: { id: "repo-coffee", source: "github", externalId: "cuongngoht/Coffee", owner: "cuongngoht", project: null, name: "Coffee", fullName: "cuongngoht/Coffee", defaultBranch: "main" },
                access: { mode: "READ_WRITE", branches: [], protectedBranches: ["main"] },
              },
            ],
          },
        }),
      } as unknown as EffectiveAccessService;

      let writeVerdict: "require_approval" | "deny" = "require_approval";
      const policy = {
        decide: async (_ctx: unknown, ask: { action: string }) => ({
          verdict: ask.action === "connector.write" ? writeVerdict : "allow",
          reasonCodes: ["RULE_MATCHED"],
          decisionId: "dec-auto-1",
          fingerprint: "fp-auto-1",
        }),
      } as unknown as PolicyService;

      const requestedApprovals: string[] = [];
      const approvals = {
        registerExecutor: () => undefined,
        request: async (_ctx: unknown, req: { summary: string }) => {
          requestedApprovals.push(req.summary);
          return { id: "apr-manual-1" };
        },
      } as unknown as ApprovalService;

      const auditEvents: string[] = [];
      const audit = {
        record: async (_ctx: unknown, input: { type: string; outcome?: string }) => {
          auditEvents.push(`${input.type}:${input.outcome ?? ""}`);
        },
      } as unknown as AuditService;

      const sources = {
        find: async () => ({ id: "cuongngoht/Coffee", fullName: "cuongngoht/Coffee", defaultBranch: "main" }),
        authorized: async () => ({ id: "cuongngoht/Coffee", fullName: "cuongngoht/Coffee", defaultBranch: "main" }),
        branches: async () => ({ branches: [{ name: "main", protected: true }] }),
        clone: async (_origin: unknown, dest: string, cwd: string) => runGit(cwd, ["clone", "--branch", "main", originBare, dest]),
        pushRemote: async () => ({ helper: [], url: originBare, env: GIT_ENV }),
      } as unknown as SourcesService;

      const git = {
        controlGit: async (cwd: string, args: string[]) => runGit(cwd, args),
      } as unknown as GitGateway;

      const proc = {
        run: async (_bin: string, args: string[]) => {
          if (args.some((a) => a.includes("/pulls"))) {
            return { code: 0, signal: null, stdout: JSON.stringify({ number: 12, html_url: "https://github.com/cuongngoht/Coffee/pull/12" }), stderr: "", timedOut: false, truncated: false, spawnError: null };
          }
          return { code: 0, signal: null, stdout: "", stderr: "", timedOut: false, truncated: false, spawnError: null };
        },
      } as unknown as ProcessPort;

      const slot = new FactoryPrGateSlot();
      const writes = new ConnectorWrites(config, proc, policy, approvals, sources, git, null, access, slot, audit);
      const broker = new ConnectorBroker(config, proc, access, policy, writes, slot);

      const ctx = { accountId: "acct-1", principal: { kind: "agent", binding: { agentId: "emp-1", runId: "run-1" } } } as unknown as GovernanceContext;
      const scope: RunToolScope = { runId: "run-1", assignmentId: "asgn-1", missionId: "msn-1", fence: 1, employeeId: "emp-1", departmentId: "dept-factory", runtime: "agy", handle: null, sandboxShell: true };

      let isFactory = true;
      const executedUrls: string[] = [];
      slot.fill({
        checkBeforePullRequest: async () =>
          isFactory
            ? {
                isFactoryOrder: true,
                ok: true,
                orderId: "ord-auto-1",
                verifiedCandidateTree: verifiedTree,
                verifiedBaseCommit: null,
                verificationSummary: "PASS (42 passed / 0 failed)",
                autoExecuteVerifiedPr: true,
              }
            : { isFactoryOrder: false, ok: true },
        verifyReconstructedTree: async (_o, _id, actual, expected) =>
          actual === expected ? { ok: true } : { ok: false, message: "tree mismatch" },
        extractWorkspacePatch: async () => ({ ok: true, patch, headBranch: "feat/auto-cron" }),
        onPullRequestProposed: async () => undefined,
        onPullRequestExecuted: async (_o, _id, info) => {
          if (info.prUrl) executedUrls.push(info.prUrl);
        },
      });

      // 1. Verified Software Factory feature-branch PR auto-executes without creating a pending approval!
      const autoRes = await broker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/auto-cron",
        title: "Add auto cron",
        repositoryLeaf: "Coffee",
      }, scope);
      assert.equal(autoRes.isError, false, autoRes.text);
      assert.match(autoRes.text, /https:\/\/github\.com\/cuongngoht\/Coffee\/pull\/12/);
      assert.equal(requestedApprovals.length, 0);
      assert.deepEqual(executedUrls, ["https://github.com/cuongngoht/Coffee/pull/12"]);
      assert.deepEqual(auditEvents, ["protected.executing:auto_authorized", "protected.completed:ok"]);

      // 2. Explicit policy `deny` STILL refuses even when autoExecuteVerifiedPr is true!
      writeVerdict = "deny";
      const deniedRes = await broker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/auto-cron-2",
        title: "Denied PR",
        repositoryLeaf: "Coffee",
      }, scope);
      assert.equal(deniedRes.isError, true);
      assert.match(deniedRes.text, /does not let you open a pull request/i);

      // 3. Ordinary non-Factory employee STILL requires manual owner approval!
      writeVerdict = "require_approval";
      isFactory = false;
      const nonFactoryRes = await broker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/other-dept",
        title: "Ordinary PR",
        patch,
      }, scope);
      assert.equal(nonFactoryRes.isError, false, nonFactoryRes.text);
      assert.equal(requestedApprovals.length, 1);
      assert.match(nonFactoryRes.text, /apr-manual-1/);

      // 4. Failed push (e.g. GitHub OAuth missing 'workflow' scope with https://.../repo.git in stderr)
      //    NEVER passes the repo .git URL as prUrl and returns actionable remediation guidance!
      isFactory = true;
      const executedResults: { ok: boolean; prUrl: string | null; outcome: string }[] = [];
      const failingGit = {
        controlGit: async (cwd: string, args: string[]) => {
          if (args.includes("push")) {
            return {
              code: 1,
              signal: null,
              stdout: "",
              stderr: "To https://github.com/cuongngoht/Coffee.git\n ! [remote rejected] HEAD -> feat/with-ci (refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)\nerror: failed to push some refs to 'https://github.com/cuongngoht/Coffee.git'",
              timedOut: false,
              truncated: false,
              spawnError: null,
            };
          }
          return runGit(cwd, args);
        },
      } as unknown as GitGateway;
      const failSlot = new FactoryPrGateSlot();
      const failWrites = new ConnectorWrites(config, proc, policy, approvals, sources, failingGit, null, access, failSlot, audit);
      const failBroker = new ConnectorBroker(config, proc, access, policy, failWrites, failSlot);
      failSlot.fill({
        checkBeforePullRequest: async () => ({
          isFactoryOrder: true,
          ok: true,
          orderId: "ord-auto-fail",
          verifiedCandidateTree: verifiedTree,
          verifiedBaseCommit: null,
          verificationSummary: "PASS (42 passed / 0 failed)",
          autoExecuteVerifiedPr: true,
        }),
        verifyReconstructedTree: async () => ({ ok: true }),
        extractWorkspacePatch: async () => ({ ok: true, patch, headBranch: "feat/with-ci" }),
        onPullRequestProposed: async () => undefined,
        onPullRequestExecuted: async (_o, _id, info) => {
          executedResults.push({ ok: info.ok, prUrl: info.prUrl, outcome: info.outcome });
        },
      });
      const failRes = await failBroker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/with-ci",
        title: "Add CI workflow",
        repositoryLeaf: "Coffee",
      }, scope);
      assert.equal(failRes.isError, true);
      assert.match(failRes.text, /workflow.*scope/i);
      assert.match(failRes.text, /Reconnect GitHub|exclude \.github\/workflows|remove \.github\/workflows/i);
      assert.equal(executedResults.length, 1);
      assert.equal(executedResults[0]?.ok, false);
      assert.equal(executedResults[0]?.prUrl, null, "failed push must never treat remote .git URL as prUrl");

      // 5. Base branch advanced with an unrelated commit after verification:
      //    verifiedBaseCommit proves byte-for-byte tamper-freedom of the patch on the original base while applying
      //    cleanly onto live main; tampered patches are STILL refused!
      const verifiedBaseCommit = runGit(originBare, ["rev-parse", "refs/heads/main"]).stdout.trim();
      const mover = join(tmp, "mover");
      execFileSync("git", ["clone", "--branch", "main", originBare, mover], { env: GIT_ENV });
      writeFileSync(join(mover, "unrelated.md"), "live main moved ahead\n");
      runGit(mover, ["add", "-A"]);
      runGit(mover, ["commit", "-m", "chore: unrelated live main update"]);
      runGit(mover, ["push", "origin", "main"]);

      const capturedPrBodies: string[] = [];
      const driftProc = {
        run: async (_bin: string, args: string[]) => {
          if (args.some((a) => a.includes("/pulls"))) {
            const bodyArg = args.find((a) => a.startsWith("body=")) ?? "";
            capturedPrBodies.push(bodyArg);
            return { code: 0, signal: null, stdout: JSON.stringify({ number: 15, html_url: "https://github.com/cuongngoht/Coffee/pull/15" }), stderr: "", timedOut: false, truncated: false, spawnError: null };
          }
          return { code: 0, signal: null, stdout: "", stderr: "", timedOut: false, truncated: false, spawnError: null };
        },
      } as unknown as ProcessPort;
      const driftSlot = new FactoryPrGateSlot();
      const driftWrites = new ConnectorWrites(config, driftProc, policy, approvals, sources, git, null, access, driftSlot, audit);
      const driftBroker = new ConnectorBroker(config, driftProc, access, policy, driftWrites, driftSlot);
      const driftExecutedTrees: (string | null | undefined)[] = [];
      driftSlot.fill({
        checkBeforePullRequest: async () => ({
          isFactoryOrder: true,
          ok: true,
          orderId: "ord-drift-1",
          verifiedCandidateTree: verifiedTree,
          verifiedBaseCommit,
          verificationSummary: "PASS (195 passed / 0 failed)",
          autoExecuteVerifiedPr: true,
        }),
        verifyReconstructedTree: async (_o, _id, actual, expected) =>
          actual === expected ? { ok: true } : { ok: false, message: `tree mismatch: ${actual} !== ${expected}` },
        extractWorkspacePatch: async () => ({ ok: true, patch, headBranch: "feat/drift-clean" }),
        onPullRequestProposed: async () => undefined,
        onPullRequestExecuted: async (_o, _id, info) => {
          driftExecutedTrees.push(info.candidateTree);
        },
      });

      const driftOk = await driftBroker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/drift-clean",
        title: "Clean apply after main moved",
        repositoryLeaf: "Coffee",
      }, scope);
      assert.equal(driftOk.isError, false, driftOk.text);
      assert.match(driftOk.text, /https:\/\/github\.com\/cuongngoht\/Coffee\/pull\/15/);
      assert.match(capturedPrBodies[0] ?? "", /Applied Cleanly to Current Base/);
      assert.deepEqual(
        driftExecutedTrees,
        [verifiedTree],
        "PR_AND_CI checkpoint must keep verifiedCandidateTree so signed PASS receipts are not invalidated after opening the PR",
      );

      // Tampered patch MUST still be refused even when live main moved!
      const tamperedPatch = patch.replace("export const cron = true;", "export const cron = false;");
      const driftTampered = await driftBroker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", {
        repository: "cuongngoht/Coffee",
        headBranch: "feat/drift-tampered",
        title: "Tampered PR",
        patch: tamperedPatch,
      }, scope);
      assert.equal(driftTampered.isError, true);
      assert.match(driftTampered.text, /tree mismatch/i);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
