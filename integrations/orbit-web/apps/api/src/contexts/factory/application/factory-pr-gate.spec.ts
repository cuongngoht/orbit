// WHOSE A PULL REQUEST IS, at the tool that asks for one: a Software Factory work order's is the Factory's, whole, and the
// connector writes nothing of it; anybody else's goes on through the connector as it did in 0.8.2.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import type { ProcessPort } from "../../../infra/process/process.port.js";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import type { GitGateway } from "../../../modules/changes/git.gateway.js";
import { ConnectorBroker } from "../../../modules/employee-access/connector-broker.js";
import { ConnectorWrites } from "../../../modules/employee-access/connector-writes.js";
import type { EffectiveAccessService } from "../../../modules/employee-access/effective-access.service.js";
import { FactoryPrGateSlot, type FactoryPrGate, type PullRequestAsk, type WorkspacePatchAsk } from "../../../modules/employee-access/factory-pr-gate.port.js";
import type { ApprovalService } from "../../../modules/governance/approvals.service.js";
import type { PolicyService } from "../../../modules/governance/policy.service.js";
import type { SourcesService } from "../../../modules/sources/sources.module.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import type { SandboxProvider } from "../../execution/application/sandbox.port.js";
import type { ToolAnswer } from "../../execution/application/tools.service.js";
import { WorkspacePatches } from "./workspace-patch.js";

const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const ANSWERED = { code: 0, signal: null, stdout: "", stderr: "", timedOut: false, truncated: false, spawnError: null };

const runGit = (cwd: string, args: string[]) => ({ ...ANSWERED, stdout: execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", env: GIT_ENV }) });

const scope: RunToolScope = { runId: "run-1", assignmentId: "asgn-1", missionId: "msn-1", fence: 1, employeeId: "emp-1", departmentId: "dept-1", runtime: "agy", handle: null, sandboxShell: true };
const ctx = { accountId: "acct-1", principal: { kind: "agent", binding: { agentId: "emp-1", runId: "run-1" } } } as unknown as GovernanceContext;

const access = {
  ofEmployee: async () => ({
    holder: { active: true },
    map: {
      repositories: [
        {
          entry: { id: "repo-coffee", source: "github", externalId: "octo/Coffee", owner: "octo", project: null, name: "Coffee", fullName: "octo/Coffee", defaultBranch: "main" },
          access: { mode: "READ_WRITE", branches: [], protectedBranches: ["main"] },
        },
      ],
    },
  }),
} as unknown as EffectiveAccessService;

// A repository with one commit, the change somebody made of it, and the connector's tool over both.
class Connector {
  readonly tmp = mkdtempSync(join(tmpdir(), "orbit-pr-gate-"));
  readonly origin = join(this.tmp, "origin.git");
  readonly patch: string;
  readonly slot = new FactoryPrGateSlot();
  readonly approvals: { params: Record<string, unknown>; summary: string }[] = [];
  readonly pushes: string[][] = [];
  readonly extracted: WorkspacePatchAsk[] = [];
  readonly broker: ConnectorBroker;
  verdict: "allow" | "require_approval" | "deny" = "require_approval";
  refusesPush: string | null = null;

  constructor() {
    const seed = join(this.tmp, "seed");
    execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", this.origin], { env: GIT_ENV });
    execFileSync("git", ["clone", "--quiet", this.origin, seed], { env: GIT_ENV, stdio: "ignore" });
    writeFileSync(join(seed, "README.md"), "# Coffee\n");
    runGit(seed, ["add", "-A"]);
    runGit(seed, ["commit", "--quiet", "-m", "initial"]);
    execFileSync("git", ["push", "--quiet", "origin", "HEAD:main"], { cwd: seed, env: GIT_ENV });
    writeFileSync(join(seed, "pricing.ts"), "export const rate = 42;\n");
    runGit(seed, ["add", "-N", "pricing.ts"]);
    this.patch = runGit(seed, ["diff"]).stdout;

    const config = {
      data: { control: join(this.tmp, "control"), home: this.tmp, github: join(this.tmp, "gh"), azure: join(this.tmp, "az") },
      binaries: { gh: "gh", az: "az", git: "git" },
      controlHome: this.tmp,
      sourceEnv: {},
      governance: { deployment: "single" },
      limits: { commandTimeoutMs: 30_000, cloneTimeoutMs: 30_000 },
    } as unknown as AppConfig;
    const policy = { decide: async (_ctx: unknown, ask: { action: string }) => ({ verdict: ask.action === "connector.write" ? this.verdict : "allow", reasonCodes: ["RULE_MATCHED"], decisionId: "dec-1", fingerprint: "fp-1" }) } as unknown as PolicyService;
    const approvals = {
      registerExecutor: () => undefined,
      request: async (_ctx: unknown, req: { params: Record<string, unknown>; summary: string }) => {
        this.approvals.push(req);
        return { id: "apr-1" };
      },
    } as unknown as ApprovalService;
    const repository = { id: "octo/Coffee", fullName: "octo/Coffee", defaultBranch: "main" };
    const sources = {
      find: async () => repository,
      authorized: async () => repository,
      branches: async () => ({ branches: [{ name: "main", protected: true }] }),
      clone: async (_origin: unknown, dest: string, cwd: string) => runGit(cwd, ["clone", "--quiet", "--branch", "main", this.origin, dest]),
      pushRemote: async () => ({ helper: [], url: this.origin, env: GIT_ENV }),
    } as unknown as SourcesService;
    const git = {
      controlGit: async (cwd: string, args: string[]) => {
        if (args.includes("push")) this.pushes.push(args);
        return args.includes("push") && this.refusesPush !== null ? { ...ANSWERED, code: 1, stderr: this.refusesPush } : runGit(cwd, args);
      },
    } as unknown as GitGateway;
    const provider = { run: async () => ({ ...ANSWERED, stdout: JSON.stringify({ number: 12, html_url: "https://github.com/octo/Coffee/pull/12" }) }) } as unknown as ProcessPort;
    this.broker = new ConnectorBroker(config, provider, access, policy, new ConnectorWrites(config, provider, policy, approvals, sources, git, null, access), {} as never, this.slot);
  }

  // `theirs`: what the Factory answers for a pull request of its own (null: it is none of its).
  fill(theirs: ToolAnswer | null): PullRequestAsk[] {
    const asked: PullRequestAsk[] = [];
    const gate: FactoryPrGate = {
      propose: async (_ctx, _orbitId, _employeeId, _scope, ask) => {
        asked.push(ask);
        return theirs;
      },
      extractWorkspacePatch: async (_scope, ask) => {
        this.extracted.push(ask);
        return { ok: true, patch: this.patch };
      },
    };
    this.slot.fill(gate);
    return asked;
  }

  open(args: Record<string, unknown>, at: RunToolScope | undefined = scope): Promise<ToolAnswer> {
    return this.broker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", { repository: "octo/Coffee", headBranch: "feat/pricing", title: "Add pricing", ...args }, at);
  }

  gone(): void {
    rmSync(this.tmp, { recursive: true, force: true });
  }
}

async function withConnector(work: (c: Connector) => Promise<void>): Promise<void> {
  const c = new Connector();
  try {
    await work(c);
  } finally {
    c.gone();
  }
}

describe("whose a pull request is, at the tool that asks for one", () => {
  test("a work order's is handed over whole: the Factory's answer is the tool's, and the connector asks and writes nothing", () =>
    withConnector(async (c) => {
      c.verdict = "allow";
      const asked = c.fill({ text: "Proposed (approval apr-9).", isError: false });
      assert.deepEqual(await c.open({ repositoryLeaf: "Coffee", body: "Why it is.", draft: true, orbitTaskId: "tsk-0123456789ab" }), { text: "Proposed (approval apr-9).", isError: false });
      assert.deepEqual(asked, [
        { connector: "github", owner: "octo", project: null, repository: "Coffee", baseBranch: null, headBranch: "feat/pricing", title: "Add pricing", body: "Why it is.", commitMessage: "Add pricing", draft: true, repositoryLeaf: "Coffee", orbitTaskId: "tsk-0123456789ab", patch: null },
      ]);
      assert.deepEqual([c.approvals, c.pushes, c.extracted], [[], [], []], "the connector's own way was not taken");
    }));

  test("what is refused before anybody is asked is refused for a work order's too", () =>
    withConnector(async (c) => {
      const asked = c.fill({ text: "never", isError: false });
      assert.match((await c.open({ title: "" })).text, /title is required/);
      assert.match((await c.open({ patch: "x".repeat(512 * 1024 + 1) })).text, /512 KiB/);
      assert.equal(asked.length, 0);
    }));

  test("anybody else's waits for the owner, its change read from the clone it names", () =>
    withConnector(async (c) => {
      c.fill(null);
      const waits = await c.open({ repositoryLeaf: "Coffee" });
      assert.equal(waits.isError, false, waits.text);
      assert.match(waits.text, /approval apr-1/);
      assert.deepEqual(c.extracted, [{ repositoryLeaf: "Coffee", baseBranch: null, orbitTaskId: null }]);
      assert.equal(c.approvals.length, 1);
      assert.equal(c.approvals[0]?.params.patch, c.patch);
      assert.equal(c.pushes.length, 0);
      assert.match((await c.open({})).text, /Provide either `repositoryLeaf`/);
      const outside = await c.broker.call(ctx, "acct-1", "emp-1", "github_create_pull_request", { repository: "octo/Coffee", headBranch: "feat/pricing", title: "Add pricing", repositoryLeaf: "Coffee" });
      assert.match(outside.text, /requires an active sandbox run scope/);
    }));

  test("the policy's word on the connector is anybody else's: denied is refused, allowed is written at once", () =>
    withConnector(async (c) => {
      c.fill(null);
      c.verdict = "deny";
      const denied = await c.open({ patch: c.patch });
      assert.equal(denied.isError, true);
      assert.match(denied.text, /does not let you open a pull request/);
      assert.equal(c.pushes.length, 0);
      c.verdict = "allow";
      const done = await c.open({ patch: c.patch });
      assert.equal(done.isError, false, done.text);
      assert.match(done.text, /https:\/\/github\.com\/octo\/Coffee\/pull\/12/);
      assert.match(runGit(c.origin, ["log", "-1", "--format=%s", "feat/pricing"]).stdout, /Add pricing/);
    }));

  test("a push GitHub refuses for its sign-in's scope says what to do, and is no pull request", () =>
    withConnector(async (c) => {
      c.fill(null);
      c.verdict = "allow";
      c.refusesPush = "To https://github.com/octo/Coffee.git\n ! [remote rejected] HEAD -> feat/pricing (refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)\nerror: failed to push some refs to 'https://github.com/octo/Coffee.git'";
      const refused = await c.open({ patch: c.patch });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /workflow.*scope/i);
      assert.match(refused.text, /Reconnect GitHub/);
    }));
});

describe("the change of an attempt's work tree", () => {
  // The commands an attempt's sandbox would run, run in a folder of the test's.
  const sandboxIn = (work: string): SandboxProvider =>
    ({
      exec: async (_handle: unknown, req: { argv: string[] }) => {
        const argv = req.argv.map((a) => a.replaceAll("/work/repos/", `${work}/repos/`));
        const r = spawnSync(argv[0] as string, argv.slice(1), { cwd: work, encoding: "utf8", env: GIT_ENV });
        return { code: r.status ?? 1, signal: null, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: false, truncated: false };
      },
    }) as unknown as SandboxProvider;
  const at: RunToolScope = { ...scope, handle: { id: "h-1", provider: "docker" } as unknown as RunToolScope["handle"] };

  test("is read as a patch that makes the very tree that was committed, whatever the clone's own configuration says of diffs", async () => {
    const work = mkdtempSync(join(tmpdir(), "orbit-extract-patch-"));
    try {
      const repo = join(work, "repos", "Coffee");
      mkdirSync(join(work, "repos"));
      execFileSync("git", ["init", "--quiet", "-b", "main", repo], { env: GIT_ENV });
      writeFileSync(join(repo, "README.md"), "# Coffee\n");
      writeFileSync(join(repo, "cũ.txt"), "một\nhai\nba\n");
      runGit(repo, ["add", "-A"]);
      runGit(repo, ["commit", "--quiet", "-m", "initial"]);
      const clean = join(work, "clean");
      execFileSync("git", ["clone", "--quiet", repo, clean], { env: GIT_ENV });
      runGit(repo, ["checkout", "--quiet", "-b", "feat/coffee-pricing"]);
      // A clone's own words about diffs that would make another patch of the same change.
      for (const [k, v] of [["diff.noprefix", "true"], ["diff.renames", "copies"], ["color.diff", "always"], ["diff.external", "/bin/false"]]) runGit(repo, ["config", k as string, v as string]);
      writeFileSync(join(repo, "pricing.ts"), "export const rate = 123;\n");
      runGit(repo, ["mv", "cũ.txt", "mới.txt"]);
      runGit(repo, ["add", "-A"]);
      const patches = new WorkspacePatches(sandboxIn(work));
      const early = await patches.extract(at, { repositoryLeaf: "Coffee", baseBranch: "main" });
      assert.ok(!early.ok && /uncommitted changes/.test(early.message), "work that is not committed is not proposed");
      runGit(repo, ["commit", "--quiet", "-m", "add pricing"]);

      const found = await patches.extract(at, { repositoryLeaf: "Coffee", baseBranch: "main" });
      assert.ok(found.ok, found.ok ? "" : found.message);
      assert.match(found.patch, /diff --git a\/pricing\.ts b\/pricing\.ts/);
      writeFileSync(join(work, "out.diff"), found.patch);
      runGit(clean, ["apply", "--index", "--whitespace=nowarn", join(work, "out.diff")]);
      assert.equal(runGit(clean, ["write-tree"]).stdout, runGit(repo, ["rev-parse", "HEAD^{tree}"]).stdout);

      const none = await patches.extract(at, { repositoryLeaf: "Coffee", baseBranch: "feat/coffee-pricing" });
      assert.ok(!none.ok && /No diff found/.test(none.message));
      const absent = await patches.extract(at, { repositoryLeaf: "Tea", baseBranch: "main" });
      assert.ok(!absent.ok && /not found/.test(absent.message));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("is asked for by names alone, in a sandbox that has a shell", async () => {
    const patches = new WorkspacePatches(sandboxIn("/nonexistent"));
    for (const [ask, why] of [
      [{ repositoryLeaf: "../secrets", baseBranch: "main" }, /repositoryLeaf must name/],
      [{ repositoryLeaf: "Coffee", baseBranch: "main; rm -rf /" }, /valid git branch name/],
      [{ repositoryLeaf: "Coffee", baseBranch: "main", orbitTaskId: "tsk-$(id)" }, /valid Orbit Engine task id/],
    ] as const) {
      const r = await patches.extract(at, ask);
      assert.ok(!r.ok && why.test(r.message));
    }
    const r = await patches.extract({ ...at, sandboxShell: false }, { repositoryLeaf: "Coffee", baseBranch: "main" });
    assert.ok(!r.ok && /shell access/.test(r.message));
  });
});
