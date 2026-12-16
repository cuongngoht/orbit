import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import type { PolicyService } from "../../../modules/governance/policy.service.js";
import type { GitGateway } from "../../../modules/changes/git.gateway.js";
import type { SourcesService } from "../../../modules/sources/sources.module.js";
import type { ProcessPort } from "../../../infra/process/process.port.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";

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
});
