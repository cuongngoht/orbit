// A SOFTWARE FACTORY AT WORK, for tests: Orbit Today's kit (today-kit.ts) with a company whose Factory has an engineer, and one
// repository its work goes to -- a real one, standing for one on GitHub or in Azure Repos. The engineer stays at the work it was
// given and does what a test tells it, one tool call after another, through Orbit Web's own tool door; the commands of its
// sandbox run for real, in its own work tree. Git goes to the real repository, the rest to the provider that stands for the
// real one, and a test loses what it likes of either on the way.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ActionKind } from "@orbit-web/governance-core";
import {
  FACTORY_CHECK_PROVIDER_OF,
  type ApprovalView,
  type DeliveryTarget,
  type FactoryChecksReview,
  type FactoryDeliveryReviewView,
  type FactoryEffectView,
  type FactoryIntentDecision,
  type FactoryOrderView,
  type FactoryPullRequestReview,
  type FactoryReadinessView,
  type FactoryRepairsView,
  type FactoryRequirementView,
  type FactoryTransferRequest,
  type FactoryTransferResult,
  type InboxItem,
  type MissionDetail,
  type ProjectBindingConfig,
  type ProjectBindingView,
  type ProjectRequiredWorkflow,
  type RepositoryCatalogEntry,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../contexts/execution/application/attempt-inputs.js";
import type { AttemptHandle, ExecRequest, ExecResult } from "../contexts/execution/application/sandbox.port.js";
import { SANDBOX_PROVIDER } from "../contexts/execution/application/sandbox.port.js";
import { DeliveryChecks } from "../contexts/factory/application/delivery-checks.service.js";
import { EXTERNAL_EFFECT_FAULT, type ExternalCrashPoint } from "../contexts/factory/application/effect-driver.port.js";
import { PullRequestWorker } from "../contexts/factory/application/pull-request-worker.js";
import { JobQueue } from "../contexts/shared/infrastructure/jobs.js";
import { AzureAuthService } from "../modules/azure-auth/azure-auth.service.js";
import type { AzureOrganization, AzureTeamProject } from "./fake-azure-devops.js";
import type { AzurePipelineThere, AzureRunThere } from "./fake-azure-pipelines.js";
import type { GitHubRepo } from "./fake-github.js";
import type { GitHubRunThere, GitHubWorkflowThere } from "./fake-github-actions.js";
import { program, type Call } from "./fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "./fake-sandbox.js";
import { GitRepository } from "./git-repository.js";
import { AZURE, AZURE_REPOSITORY, azureSignedIn, eventually, type Browser, type Harness, type HarnessOptions, type Reply } from "./harness.js";
import { ifMatch, ok, TodayKit } from "./today-kit.js";

const FAST = {
  ORBIT_WEB_SANDBOX_HOST: "127.0.0.1",
  ORBIT_WEB_WORKER_TICK_MS: "100",
  ORBIT_WEB_RUN_HEARTBEAT_MS: "300",
  ORBIT_WEB_RECOVERY_SWEEP_MS: "500",
  ORBIT_WEB_RUN_LEASE_MS: "5000",
  ORBIT_WEB_STOP_GRACE_MS: "300",
};

// What a small project is: something that adds, the test of it, and what its provider runs on a change of it.
const PROJECT = {
  ".github/workflows/ci.yml": "name: ci\non: [push, pull_request]\njobs: { test: { runs-on: ubuntu-latest, steps: [{ run: npm test }] } }\n",
  "azure-pipelines.yml": "trigger: ['*']\nsteps: [{ script: npm test }]\n",
  "package.json": `${JSON.stringify({ name: "tools", type: "module", scripts: { test: "node --test" } }, null, 2)}\n`,
  "sum.mjs": "export const sum = (a, b) => a + b;\n",
  "sum.test.mjs": 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { sum } from "./sum.mjs";\n\ntest("adds", () => assert.equal(sum(2, 3), 5));\n',
  "README.md": "# Tools\n",
};
export const CHECKS = [
  { name: "types", kind: "typecheck", command: "node --check sum.mjs" },
  { name: "unit", kind: "unit_test", command: "node --test --test-reporter=spec" },
];

const CONFIG: ProjectBindingConfig = {
  allowedRepositoryIds: [],
  baseBranches: [],
  branchPrefix: null,
  automaticPullRequests: false,
  allowSensitiveChanges: false,
  environments: [],
  databaseConnectionIds: [],
  protectedPaths: [],
  requiredWorkflows: [],
  dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false },
  maxSpendUsd: null,
};

// A project of the company's, and as a transfer names the one its work is of.
export const makeProject = async (b: Browser, name: string, config: Partial<ProjectBindingConfig> = {}): Promise<ProjectBindingView> => ok(await b.send("POST", "/api/factory/bindings", { name, config: { ...CONFIG, ...config } }), 201);
export const ofProject = (p: ProjectBindingView | null): Pick<FactoryTransferRequest, "projectBindingId" | "bindingRevision" | "bindingDigest"> => ({ projectBindingId: p?.id ?? null, bindingRevision: p?.revision ?? null, bindingDigest: p?.digest ?? null });

// A pull request as its provider has it.
export interface PullThere {
  readonly number: number;
  readonly title: string;
  readonly text: string | null;
  readonly open: boolean;
  readonly draft: boolean;
  readonly head: string;
  readonly headCommit: string;
  readonly base: string;
}

// Something that runs on the repository's changes there, as its provider names it.
export interface CheckThere {
  readonly workflowId: string;
  readonly name: string;
  readonly path: string;
}
// What a run of it was started for: a pull request, or the commit a branch stands at.
export type RunFor = { readonly number: number } | { readonly branch: string };
export type RunEnd = "passed" | "failed" | "cancelled" | "timed_out";

// What becomes of a call of git's to the repository: it never gets there, or its answer never comes back.
type Loss = "drop" | "lose";
interface Held {
  readonly reached: Promise<void>;
  release(): void;
}

// What a place stands on: the door git's calls go through, and the providers that stand for the real ones.
type Stands = Pick<TodayKit, "fake" | "github" | "azure">;

// Where the Factory's work goes: the real repository, and the provider that stands before it.
export abstract class Place {
  abstract readonly tool: "github_create_pull_request" | "azure_devops_create_pull_request";
  // The repository as the company registers it, as the tool names it, and as its address goes.
  abstract readonly registered: { source: "github" | "azure"; id: string };
  abstract readonly named: Readonly<Record<string, string>>;
  abstract readonly url: string;
  // What people call it, and the folder its clone is in.
  abstract readonly words: string;
  abstract readonly leaf: string;
  // The branch work starts from.
  abstract readonly base: string;
  // What opens a pull request there, and what lists them.
  abstract readonly opens: RegExp;
  abstract readonly lists: RegExp;

  private readonly losses: { op: string; what: Loss | (() => Promise<void> | void) }[] = [];
  // Each push that was asked for, by its arguments.
  readonly pushes: string[][] = [];

  constructor(
    protected readonly kit: Stands,
    readonly git: GitRepository,
  ) {}

  // The installation's own sign-in there, and what it may do with the repository.
  abstract signIn(h: Pick<Harness, "config">): void;
  abstract mayWrite(yes: boolean): void;
  // The repository is gone, and there is another one under its name. Returns what puts the first one back.
  abstract replaced(): () => void;
  abstract pulls(): PullThere[];
  // A pull request somebody opens there by hand, of a branch that is there.
  abstract openByHand(branch: string, base: string, title: string): number;
  abstract close(number: number): void;
  // Somebody merges it there, and somebody has it go onto another branch.
  abstract merges(number: number): string;
  abstract retargets(number: number, branch: string): void;

  // Something that runs on every change there, and one like it that is none of the project's.
  abstract check(name: string, path?: string): CheckThere;
  // Its provider starts a run of it; somebody has the same run tried again; it ends. (A run goes by its own id there.)
  abstract starts(c: CheckThere, of: RunFor): string;
  abstract again(run: string): void;
  abstract ends(run: string, how: RunEnd): void;
  // It fails in its tests, which say this.
  abstract fails(run: string, ...says: string[]): void;
  // Its provider does not let it go on before somebody there says so.
  abstract waits(run: string): void;
  // What its provider tells of a run in a webhook, saying it ended so.
  abstract tells(run: string, how: RunEnd): { event: string; body: Record<string, unknown> };
  // The commit a branch stands at is green everywhere but where it counts: on another branch, in another repository, and in
  // something of the same name that is not it.
  abstract greenElsewhere(c: CheckThere, branch: string): void;
  // How often that provider was asked anything, and how often where that pull request stands.
  abstract asked(): number;
  abstract looks(number: number): number;
  abstract fault(on: RegExp, what: Loss | { status: number; headers?: Record<string, string>; body?: unknown }, times?: number): void;
  // Whatever was to go wrong there does not any more.
  abstract answers(): void;
  // The next request like this waits there until it is let go on.
  abstract hold(on: (method: string, path: string) => boolean): Held;
  abstract writes(): string[];

  install(): void {
    this.kit.fake.on((file, args) => program("git")(file, args) && args.includes(this.url), { run: (call) => this.sent(call) });
  }

  // The next call of git's like this (push, ls-remote, fetch) is lost so, or waits for this first.
  loses(op: string, what: Loss | (() => Promise<void> | void)): void {
    this.losses.push({ op, what });
  }

  branches(): string[] {
    return this.git.git("for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean);
  }

  tip = (branch: string): string | null => this.git.tipOf(branch);

  // A check that runs for a pull request or a branch, and ends so. Answers with its run.
  ran(c: CheckThere, of: RunFor, how: RunEnd = "passed"): string {
    const run = this.starts(c, of);
    this.ends(run, how);
    return run;
  }

  // What is out there of one branch: how often it was pushed, where it stands, and the pull requests of it.
  out(branch: string): { pushes: number; tip: string | null; pulls: PullThere[] } {
    return { pushes: this.pushes.filter((args) => args.some((a) => a.endsWith(`:refs/heads/${branch}`))).length, tip: this.tip(branch), pulls: this.pulls().filter((p) => p.head === branch) };
  }

  private async sent(call: Call): Promise<{ code: number | null; signal?: NodeJS.Signals; stdout: string; stderr: string }> {
    const at = this.losses.findIndex((x) => call.args.includes(x.op));
    const loss = at < 0 ? null : (this.losses.splice(at, 1)[0]?.what ?? null);
    if (call.args.includes("push")) this.pushes.push(call.args);
    if (typeof loss === "function") await loss();
    const stopped = { code: null, signal: "SIGTERM" as const, stdout: "", stderr: "" };
    if (loss === "drop") return stopped;
    const args = ["-c", "protocol.file.allow=always", ...call.args.map((a) => (a === this.url ? this.git.url : a))];
    const r = spawnSync("git", args, { cwd: call.cwd, input: call.input, encoding: "utf8", env: { ...call.env, PATH: call.env.PATH ?? process.env.PATH ?? "/usr/bin:/bin" }, maxBuffer: 64 * 1024 * 1024 });
    return loss === "lose" ? stopped : { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }
}

export class OnGitHub extends Place {
  readonly tool = "github_create_pull_request";
  readonly registered = { source: "github" as const, id: "acme/tools" };
  readonly named = { repository: "acme/tools" };
  readonly words = "acme/tools";
  readonly leaf = "tools";
  readonly base = "trunk";
  readonly opens = /^POST api\.github\.com\/repos\/acme\/tools\/pulls$/;
  readonly lists = /^GET api\.github\.com\/repos\/acme\/tools\/pulls\?/;
  private readonly robot;
  // What GitHub has of it.
  readonly there: GitHubRepo;

  constructor(kit: Stands, git = new GitRepository("acme/tools")) {
    super(kit, git);
    this.robot = kit.github.person("orbit-robot", { name: "Orbit Robot" });
    this.there = kit.github.repository("acme/tools", { readers: [this.robot], writers: [this.robot], defaultBranch: this.base });
    kit.github.git = (r) => (r === this.there ? this.git : null);
  }

  get url(): string {
    return this.git.url;
  }

  signIn(h: Pick<Harness, "config">): void {
    this.kit.github.signedIn(h.config.data.github, this.robot);
  }

  mayWrite(yes: boolean): void {
    if (yes) this.there.writers.add(this.robot.id);
    else this.there.writers.delete(this.robot.id);
  }

  replaced(): () => void {
    const { id } = this.there;
    this.there.id = this.kit.github.next();
    return () => void (this.there.id = id);
  }

  pulls(): PullThere[] {
    return this.kit.github.work.pullsOf(this.there).map((t) => ({ number: t.number, title: t.title, text: t.text, open: t.open, draft: t.pull.draft, head: t.pull.head.ref, headCommit: t.pull.head.sha, base: t.pull.base.ref }));
  }

  openByHand(branch: string, base: string, title: string): number {
    const t = this.kit.github.work.pullRequest(this.there, title, { base, head: this.tip(branch) as string });
    t.pull.head.ref = branch;
    return t.number;
  }

  thread = (number: number) => this.kit.github.work.pullsOf(this.there).find((x) => x.number === number) ?? assert.fail(`no pull request ${number}`);

  close(number: number): void {
    this.kit.github.work.close(this.thread(number));
  }

  merges(number: number): string {
    const t = this.thread(number);
    const commit = this.git.merge(t.pull.base.ref, t.pull.head.ref);
    this.kit.github.work.close(t, true, commit);
    return commit;
  }

  retargets(number: number, branch: string): void {
    this.kit.github.work.retarget(this.thread(number), branch);
  }

  check(name: string, path = ".github/workflows/ci.yml"): CheckThere {
    const w = this.kit.github.actions.workflow(this.there, name, path);
    return { workflowId: String(w.id), name, path };
  }

  private workflow = (c: CheckThere): GitHubWorkflowThere => this.kit.github.actions.workflows.find((x) => String(x.id) === c.workflowId) ?? assert.fail(`no workflow ${c.workflowId}`);

  // GitHub starts it for the commit alone: which merge it tries is not said.
  starts(c: CheckThere, of: RunFor): string {
    const branch = "branch" in of ? of.branch : this.thread(of.number).pull.head.ref;
    return String(this.kit.github.actions.starts(this.workflow(c), "branch" in of ? "push" : "pull_request", { sha: this.tip(branch) ?? assert.fail(`no branch ${branch}`), branch }).id);
  }

  // (And in a fork, whose branch is called the same.)
  greenElsewhere(c: CheckThere, branch: string): void {
    const { actions } = this.kit.github;
    const sha = this.tip(branch) ?? assert.fail(`no branch ${branch}`);
    const [beside, fork] = ["acme/tools-mirror", "octo/tools"].map((name) => this.kit.github.repository(name, { readers: [this.robot], defaultBranch: this.base })) as [GitHubRepo, GitHubRepo];
    const green = (w: GitHubWorkflowThere, head: { branch: string; repository?: GitHubRepo }): void => actions.ends(actions.starts(w, "push", { sha, ...head }), "success");
    green(this.workflow(c), { branch: "elsewhere" });
    green(this.workflow(c), { branch, repository: fork });
    green(actions.workflow(this.there, c.name, ".github/workflows/other.yml"), { branch });
    green(actions.workflow(beside, c.name, c.path), { branch });
  }

  asked = (): number => this.kit.github.exchanges.length;
  looks = (number: number): number => this.kit.github.asked(new RegExp(`^GET api\\.github\\.com/repos/acme/tools/pulls/${number}$`)).length;
  answers = (): void => this.kit.github.clearFaults();

  private run = (id: string): GitHubRunThere => this.kit.github.actions.runs.find((x) => String(x.id) === id) ?? assert.fail(`no run ${id}`);

  again(run: string): void {
    this.kit.github.actions.again(this.run(run));
  }

  ends(run: string, how: RunEnd): void {
    this.kit.github.actions.ends(this.run(run), { passed: "success", failed: "failure", cancelled: "cancelled", timed_out: "timed_out" }[how]);
  }

  fails(run: string, ...says: string[]): void {
    this.kit.github.actions.fails(this.run(run), "test", "Run npm test", ...says);
  }

  // (GitHub says that such a run has ended.)
  waits(run: string): void {
    this.kit.github.actions.ends(this.run(run), "action_required");
  }

  tells(run: string, how: RunEnd): { event: string; body: Record<string, unknown> } {
    const x = this.run(run);
    const conclusion = how === "passed" ? "success" : "failure";
    return { event: "workflow_run", body: { action: "completed", workflow_run: { id: x.id, run_attempt: x.attempt, head_sha: x.head.sha, status: "completed", conclusion }, repository: { id: this.there.id, full_name: "acme/tools" }, sender: { login: "octo" } } };
  }

  fault(on: RegExp, what: Loss | { status: number; headers?: Record<string, string>; body?: unknown }, times = 1): void {
    this.kit.github.fault(on, what, times);
  }

  hold(on: (method: string, path: string) => boolean): Held {
    return this.kit.github.hold((a) => on(a.method, a.url.pathname));
  }

  writes = (): string[] => this.kit.github.writes().map((x) => `${x.method} ${x.url.pathname}`);
}

export class InAzureRepos extends Place {
  readonly tool = "azure_devops_create_pull_request";
  readonly registered = { source: "azure" as const, id: AZURE_REPOSITORY };
  readonly named = { organization: AZURE.organization, project: AZURE.project, repository: AZURE.name };
  readonly url = `https://dev.azure.com/${AZURE.organization}/${AZURE.project}/_git/${AZURE.name}`;
  readonly words = `${AZURE.organization}/${AZURE.project}/${AZURE.name}`;
  readonly leaf = AZURE.name;
  readonly base = "main";
  readonly opens = /^POST dev\.azure\.com\/Fabrikam\/.*\/pullrequests\?/;
  readonly lists = /^GET dev\.azure\.com\/Fabrikam\/.*\/pullrequests\?/;
  private readonly robot;
  // Whose it is, and the project it is in.
  readonly organization: AzureOrganization;
  readonly project: AzureTeamProject;
  private readonly there;

  constructor(kit: Stands, git = new GitRepository("fabrikam/web")) {
    super(kit, git);
    azureSignedIn(kit.fake);
    this.robot = kit.azure.person(AZURE.user, "Octo");
    this.organization = kit.azure.organization(AZURE.organization, { tenant: this.robot.tenant, members: [this.robot] });
    this.project = kit.azure.project(this.organization, AZURE.project, { readers: [this.robot], repositories: [AZURE.name] });
    this.there = this.project.repositories.find((r) => r.name === AZURE.name) ?? assert.fail("no repository");
    this.there.id = AZURE.repositoryId;
    kit.azure.git = (r) => (r === this.there ? this.git : null);
  }

  signIn(h: Pick<Harness, "config">): void {
    this.kit.azure.signedIn(h.config.data.azure, this.robot);
  }

  mayWrite(yes: boolean): void {
    this.there.disabled = !yes;
  }

  replaced(): () => void {
    const { id } = this.there;
    this.there.id = randomUUID();
    return () => void (this.there.id = id);
  }

  pulls(): PullThere[] {
    return this.kit.azure.work.pullsOf(this.there).map((p) => ({ number: p.id, title: p.title, text: p.description, open: p.status === "active", draft: p.draft, head: p.head.ref, headCommit: p.head.sha, base: p.base.ref }));
  }

  openByHand(branch: string, base: string, title: string): number {
    const p = this.kit.azure.work.pullRequest(this.organization, this.project, AZURE.name, title, { base });
    Object.assign(p, { head: { ref: branch, sha: this.tip(branch) }, base: { ref: base, sha: this.tip(base) } });
    return p.id;
  }

  thread = (number: number) => this.kit.azure.work.pullsOf(this.there).find((x) => x.id === number) ?? assert.fail(`no pull request ${number}`);

  close(number: number): void {
    this.thread(number).status = "abandoned";
  }

  merges(number: number): string {
    const p = this.thread(number);
    const commit = this.git.merge(p.base.ref, p.head.ref);
    Object.assign(p, { status: "completed", mergedAs: commit });
    return commit;
  }

  retargets(number: number, branch: string): void {
    this.thread(number).base = { ref: branch, sha: this.tip(branch) ?? assert.fail(`no branch ${branch}`) };
  }

  check(name: string, path = "azure-pipelines.yml"): CheckThere {
    const p = this.kit.azure.pipelines.pipeline(AZURE.organization, this.project, this.there, name, `/${path}`);
    return { workflowId: String(p.id), name, path };
  }

  private pipeline = (c: CheckThere): AzurePipelineThere => this.kit.azure.pipelines.pipelines.find((x) => String(x.id) === c.workflowId) ?? assert.fail(`no pipeline ${c.workflowId}`);

  // A pull request's own run builds the merge Azure Repos made of it, and says so.
  starts(c: CheckThere, of: RunFor): string {
    const { pipelines, work } = this.kit.azure;
    if ("branch" in of) return String(pipelines.starts(this.pipeline(c), "individualCI", `refs/heads/${of.branch}`, this.tip(of.branch) ?? assert.fail(`no branch ${of.branch}`)).id);
    return String(pipelines.starts(this.pipeline(c), "pullRequest", `refs/pull/${of.number}/merge`, work.mergeOf(this.thread(of.number))).id);
  }

  greenElsewhere(c: CheckThere, branch: string): void {
    const { pipelines } = this.kit.azure;
    const sha = this.tip(branch) ?? assert.fail(`no branch ${branch}`);
    const beside = { ...this.there, id: randomUUID(), name: `${this.there.name}-mirror` };
    const green = (p: AzurePipelineThere, of: string): void => pipelines.ends(pipelines.starts(p, "individualCI", `refs/heads/${of}`, sha), "succeeded");
    green(this.pipeline(c), "elsewhere");
    green(pipelines.pipeline(AZURE.organization, this.project, this.there, c.name, "/other.yml"), branch);
    green(pipelines.pipeline(AZURE.organization, this.project, beside, c.name, `/${c.path}`), branch);
    // (A pipeline may be pointed at another repository, and keeps its number.)
    green({ ...this.pipeline(c), repository: beside }, branch);
  }

  asked = (): number => this.kit.azure.exchanges.length;
  // (Azure DevOps is asked for those of its branch.)
  looks = (number: number): number => this.kit.azure.asked(new RegExp(`^GET dev\\.azure\\.com/Fabrikam/.*/pullrequests\\?.*${encodeURIComponent(`refs/heads/${this.thread(number).head.ref}`)}`)).length;
  answers = (): void => this.kit.azure.clearFaults();

  private run = (id: string): AzureRunThere => this.kit.azure.pipelines.runs.find((x) => String(x.id) === id) ?? assert.fail(`no run ${id}`);

  again(run: string): void {
    this.kit.azure.pipelines.again(this.run(run));
  }

  ends(run: string, how: RunEnd): void {
    this.kit.azure.pipelines.ends(this.run(run), { passed: "succeeded", failed: "failed", cancelled: "canceled", timed_out: "failed" }[how]);
  }

  fails(run: string, ...says: string[]): void {
    this.kit.azure.pipelines.fails(this.run(run), "test", "npm test", ...says);
  }

  waits(run: string): void {
    this.run(run).status = "postponed";
  }

  tells(run: string, how: RunEnd): { event: string; body: Record<string, unknown> } {
    const x = this.run(run);
    return { event: "build.complete", body: { eventType: "build.complete", publisherId: "tfs", resource: { id: x.id, status: "completed", result: how === "passed" ? "succeeded" : "failed", definition: { id: x.pipeline.id } }, resourceContainers: { project: { id: this.project.id } } } };
  }

  fault(on: RegExp, what: Loss | { status: number; headers?: Record<string, string>; body?: unknown }, times = 1): void {
    this.kit.azure.fault(on, what, times);
  }

  hold(on: (method: string, path: string) => boolean): Held {
    return this.kit.azure.hold((a) => on(a.method, a.url.pathname));
  }

  writes = (): string[] => this.kit.azure.writes().map((x) => `${x.method} ${x.url.pathname}`);
}

// ---- the engineer ---------------------------------------------------------------------------------------------------------------

type Answer = Awaited<ReturnType<ToolCaller["call"]>>;

interface OrderStatus {
  stage: string;
  readyForPullRequest: boolean;
  pullRequest: Pick<FactoryPullRequestReview, "status" | "target" | "headBranch" | "baseBranch" | "number" | "url" | "state" | "reason">;
  requiredChecks: { named: { name: string; file: string | null }[]; status: string; said: string; runs: { name: string; state: string; said: string | null; url: string | null; why: string | null; failed: string | null }[] };
  repairs: FactoryRepairsView | null;
  latestCheckpoint: { candidateTree: string | null; baseCommit: string | null; waitingReason: string | null } | null;
}

// The engineer at one work order: it does what it is told, and stays until it leaves.
export class Engineer {
  // The branch of its clone the change is on.
  branch = "";

  constructor(
    private readonly office: FactoryOffice,
    readonly orderId: string,
    readonly assignmentId: string,
    private readonly tools: ToolCaller,
    private readonly goes: () => void,
  ) {}

  use(name: string, args: Record<string, unknown> = {}): Promise<Answer> {
    return this.tools.call(name, args);
  }

  async did(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const r = await this.use(name, args);
    assert.equal(r.isError, false, `${name}: ${r.text}`);
    return r.text;
  }

  // What it is told about its order.
  async order(): Promise<OrderStatus> {
    return JSON.parse(await this.did("factory_order_status"));
  }

  // Git in its clone, as in its own shell.
  git(...args: string[]): string {
    const r = spawnSync("git", args, { cwd: this.clone, encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/nonexistent", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  }

  get clone(): string {
    return this.office.sandbox.clonePath(this.assignmentId, this.office.place.leaf);
  }

  // The files of a change, committed on its branch.
  commit(files: Record<string, string>, message = "A change"): string {
    return this.office.sandbox.commitInClone(this.assignmentId, this.office.place.leaf, files, message);
  }

  // Everything that stands before a pull request: what it found, what it plans, a branch of its own with the change on it,
  // and that verified.
  async verified(branch: string, files: Record<string, string>): Promise<{ commit: string; tree: string; base: string }> {
    if ((await this.order()).stage === "INTAKE") {
      await this.did("factory_record_evidence", { classification: "OBSERVED", sourceKind: "repo.architecture", summary: "One module, and the tests of it.", revision: this.git("rev-parse", "HEAD") });
      await this.did("factory_advance_stage", { stage: "DISCOVERY", completedStep: "Read the module and its tests" });
      await this.did("factory_advance_stage", { stage: "DESIGN", completedStep: "AC-1: in the module, proved by its test" });
    }
    await this.did("factory_advance_stage", { stage: "IMPLEMENTATION", completedStep: "Begun" });
    this.git("checkout", "--quiet", "-b", branch);
    this.branch = branch;
    return this.verifiedAgain(files);
  }

  // Another change on the same branch, verified.
  async verifiedAgain(files: Record<string, string> | null, message?: string): Promise<{ commit: string; tree: string; base: string }> {
    if (files !== null) this.commit(files, message);
    const seen = JSON.parse(await this.did("factory_verify_candidate", { repositoryLeaf: this.office.place.leaf, headBranch: this.branch, checks: CHECKS })) as { candidateCommit: string; candidateTree: string; sourceCommit: string };
    return { commit: seen.candidateCommit, tree: seen.candidateTree, base: seen.sourceCommit };
  }

  propose(o: Record<string, unknown> = {}): Promise<Answer> {
    return this.use(this.office.place.tool, { ...this.office.place.named, repositoryLeaf: this.office.place.leaf, headBranch: this.branch, title: "Totals agree", body: "What it does, and why.", commitMessage: "Totals agree", ...o });
  }

  // Hands its report in, and leaves.
  async handsIn(o: Record<string, unknown> = {}): Promise<Answer> {
    await this.did("write_file", { path: "/output/report.md", content: "# What was done\n" });
    const r = await this.use("submit_handoff", { summary: "The totals agree now.", claims: [{ text: "Its test passes." }], ...o });
    if (!r.isError) this.goes();
    return r;
  }

  leaves(): void {
    this.goes();
  }
}

// ---- the company ----------------------------------------------------------------------------------------------------------------

type CrashHere = (point: ExternalCrashPoint, ctx: Record<string, unknown>) => Promise<void> | void;

export class FactoryOffice extends TodayKit {
  readonly sandbox = new FakeSandboxProvider();
  place!: Place;
  b!: Browser;
  repositoryId = "";
  // What happens where a server may stop (null: nothing).
  crash: CrashHere | null = null;
  private readonly atWork = new Map<string, { tools: ToolCaller; goes: () => void }>();
  // The work of its orders, whose commands run for real.
  private readonly assignments = new Set<string>();
  private keys = 0;
  // What every server of it is started with.
  private started: HarnessOptions = {};

  async open(place: (kit: Stands) => Place, o: HarnessOptions = {}): Promise<Harness> {
    this.started = o;
    this.place = place(this);
    this.place.git.commit(this.place.base, PROJECT, "The project");
    this.sandbox.exec_ = (req, handle) => this.shell(req, handle);
    this.sandbox.cli.on(program("claude"), { spawn: scriptedEmployee((t) => this.works(t)) });
    const h = await this.serve();
    this.b = h.owner as Browser;
    await h.connect(this.b);
    ok(await this.b.send("POST", "/api/office/setup", { name: "Acme" }));
    await this.hires();
    return h;
  }

  // In a company somebody else set up, on a server they started (the browser tests' own): what is theirs is this office's from
  // here on, its Factory gets an engineer, and it the place's repository. Whoever routes the CLIs there gives it its orders
  // (`works`); what else runs commands there goes on as it did.
  async joins(there: Pick<FactoryOffice, "h" | "b" | "sandbox" | "fake" | "github" | "azure">, place: (kit: Stands) => Place): Promise<void> {
    Object.assign(this, there);
    this.place = place(this);
    this.place.git.commit(this.place.base, PROJECT, "The project");
    const others = this.sandbox.exec_;
    this.sandbox.exec_ = (req, handle) => (this.assignments.has(this.sandbox.attempts.get(handle.dispatchKey)?.spec.assignmentId ?? "") ? this.shell(req, handle) : others(req, handle));
    this.place.install();
    this.place.signIn(this.h);
    // This server has been running: what the Azure CLI said last of its sign-in it would go by for ten seconds more.
    await this.h.app.get(AzureAuthService).connection(true);
    await this.hires();
  }

  // The Factory's one engineer, and the repository its work goes to.
  private async hires(): Promise<void> {
    const runtime = ok<{ connections: RuntimeConnection[] }>(await this.b.get("/api/connections")).connections.find((c) => c.runtime === "claude") as RuntimeConnection;
    const model = runtime.catalog.models[0];
    ok(await this.b.send("POST", "/api/factory/engineer", { name: "Fae", connectionId: runtime.id, runtime: "claude", model: model?.id, effort: model?.efforts[0] ?? null, webSearch: false, resourceStrategy: "MAX_AUTHORIZED", consentGranted: true, skipProbation: true }), 201);
    await eventually(() => this.readiness(), (r) => r.status === "READY", 30_000);
    this.repositoryId = ok<RepositoryCatalogEntry>(await this.b.send("POST", "/api/company/repositories", this.place.registered), 201).id;
  }

  // The server this kit started, or -- of what one kept -- another start of it.
  private async serve(): Promise<Harness> {
    const h = await this.start(this.own());
    this.sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    this.place.install();
    this.place.signIn(h);
    return h;
  }

  private own(more: HarnessOptions = {}): HarnessOptions {
    const o = { ...this.started, ...more };
    const fault: CrashHere = (point, ctx) => this.crash?.(point, ctx);
    return { ...o, overrides: [[SANDBOX_PROVIDER, this.sandbox], [EXTERNAL_EFFECT_FAULT, fault], ...(o.overrides ?? [])], env: { ...FAST, ORBIT_WEB_GITHUB_URL: `file://${this.place.git.root}`, ORBIT_WEB_FACTORY_AUTO_PR: "true", ...o.env } };
  }

  // Another server of the same installation, beside this one.
  beside(): Promise<Harness> {
    return this.another(this.own({ dataDir: this.h.dataDir, database: this.h.database, signIn: false }));
  }

  // Started again on what it kept (`env`: what of the installation's own settings is another now).
  async again(env: Record<string, string> = {}): Promise<Harness> {
    const h = await this.restart(this.own({ env: { ...this.started.env, ...env } }));
    this.sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    this.b = h.owner as Browser;
    return h;
  }

  async shut(): Promise<void> {
    await this.h?.close();
    this.place?.git.gone();
    this.sandbox.disposeRepositories();
  }

  // Whether the installation lets pull requests go without a person's approval.
  lets(automatic: boolean): void {
    (this.h.config.factory as { automaticPullRequests: boolean }).automaticPullRequests = automatic;
  }

  key = (): Record<string, string> => ({ "idempotency-key": `factory-office-${(this.keys += 1)}` });
  readiness = async (): Promise<FactoryReadinessView> => ok(await this.b.get("/api/factory/readiness"));

  // ---- its sandbox, for real ----------------------------------------------------------------------------------------------------

  // A command as the attempt's tool plane would run it: in its own work tree, which the command calls /work.
  private shell(req: ExecRequest, handle: AttemptHandle): ExecResult {
    const of = this.sandbox.attempts.get(handle.dispatchKey)?.spec.assignmentId ?? assert.fail("no such attempt");
    const work = this.sandbox.workTree(of);
    mkdirSync(work, { recursive: true });
    const [file, ...args] = req.argv.map((a) => a.replace(/(^|[^\w./-])\/work\//g, `$1${work}/`));
    const r = spawnSync(file as string, args, { cwd: join(work, req.cwd ?? "."), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: work, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...req.env }, timeout: req.timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    const said = (s: string): string => s.replaceAll(`${work}/`, "/work/");
    return { code: r.status, signal: r.signal, stdout: said(r.stdout), stderr: said(r.stderr), timedOut: false, truncated: false };
  }

  // What the engineer does with a work order it is given: it stays at it, and does what it is told (`engineerOf`).
  works(t: ToolCaller): Promise<void> {
    const orderId = /Software Work Order ([0-9a-f-]{36})/.exec(t.prompt)?.[1];
    if (orderId === undefined) return Promise.resolve();
    return new Promise((goes) => this.atWork.set(orderId, { tools: t, goes }));
  }

  // ---- its work -----------------------------------------------------------------------------------------------------------------

  binding = (config: Partial<ProjectBindingConfig> = {}, name = `Tools ${(this.keys += 1)}`): Promise<ProjectBindingView> => makeProject(this.b, name, { allowedRepositoryIds: [this.repositoryId], ...config });

  // A check of the place's, as a project requires it (`revision`: the one version of it the project trusts).
  requires = (c: CheckThere, revision: string | null = null): ProjectRequiredWorkflow => ({ provider: FACTORY_CHECK_PROVIDER_OF[this.place.registered.source], repositoryId: this.repositoryId, workflowId: c.workflowId, name: c.name, path: c.path, revision });

  // A project's word, changed.
  async says(p: ProjectBindingView, config: Partial<ProjectBindingConfig>): Promise<ProjectBindingView> {
    const now = ok<ProjectBindingView[]>(await this.b.get("/api/factory/bindings")).find((x) => x.id === p.id) as ProjectBindingView;
    return ok(await this.b.send("PATCH", `/api/factory/bindings/${p.id}`, { config: { ...now.config, ...config } }, ifMatch(now.version)));
  }

  // A requirement that was accepted and given to the Factory.
  async transfer(target: DeliveryTarget, project: ProjectBindingView | null, objective = `Totals must agree (${(this.keys += 1)})`): Promise<FactoryOrderView> {
    const of = `/api/factory/requirements`;
    const draft = ok<FactoryRequirementView>(await this.b.send("POST", of, { sourceKind: "direct", objective, functionalRequirements: ["Totals agree"], nonFunctionalRequirements: [], acceptanceCriteria: [{ id: "AC-1", description: "A test proves it" }], constraints: [], exclusions: [], risks: [], deliverables: [{ name: "report.md", required: true }] }), 201);
    const taken = ok<FactoryRequirementView>(await this.b.send("POST", `${of}/${draft.id}/accept`, { revisionId: draft.revisionId, digest: draft.digest }, ifMatch(draft.version)));
    const ready = await this.readiness();
    const body = {
      revisionId: taken.revisionId,
      requirementDigest: taken.digest,
      ...ofProject(project),
      deliveryTarget: target,
      expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision },
    };
    const r = await this.b.send("POST", `${of}/${taken.id}/transfer`, body, { ...this.key(), ...ifMatch(taken.version) });
    assert.ok(r.status === 201 || r.status === 202, JSON.stringify(r.body));
    const { order } = r.body as FactoryTransferResult;
    this.assignments.add(order.rootAssignmentId);
    return order;
  }

  // The engineer, at an order of its own: what it was at before is called off.
  async engineer(o: { target?: DeliveryTarget; project?: ProjectBindingView | Partial<ProjectBindingConfig> | null; objective?: string } = {}): Promise<Engineer> {
    const goesOn = (x: FactoryOrderView): boolean => x.missionState === "open" && x.assignmentState !== "CANCELLING" && x.assignmentState !== "CANCELLED";
    for (const x of ok<FactoryOrderView[]>(await this.b.get("/api/factory/orders"))) if (goesOn(x)) await this.callsOff(x.id);
    const project = o.project === null ? null : o.project !== undefined && "revision" in o.project ? o.project : await this.binding(o.project);
    const order = await this.transfer(o.target ?? "PR_VERIFIED", project, o.objective);
    return this.engineerOf(order);
  }

  // The engineer at an order somebody gave the Factory as a page does it.
  takes(order: Pick<FactoryOrderView, "id" | "rootAssignmentId">): Promise<Engineer> {
    this.assignments.add(order.rootAssignmentId);
    return this.engineerOf(order);
  }

  async engineerOf(order: Pick<FactoryOrderView, "id" | "rootAssignmentId">): Promise<Engineer> {
    const at = await eventually(() => this.atWork.get(order.id), (x) => x !== undefined, 20_000);
    this.atWork.delete(order.id);
    return new Engineer(this, order.id, order.rootAssignmentId, at?.tools as ToolCaller, () => at?.goes());
  }

  order = async (id: string): Promise<FactoryOrderView> => ok(await this.b.get(`/api/factory/orders/${id}`));
  delivery = async (id: string): Promise<FactoryDeliveryReviewView> => (await this.order(id)).deliveryReview;
  pull = async (id: string): Promise<FactoryPullRequestReview> => (await this.delivery(id)).pullRequest;
  checks = async (id: string): Promise<FactoryChecksReview> => (await this.delivery(id)).checks;
  checksWhen = (id: string, is: (c: FactoryChecksReview) => boolean): Promise<FactoryChecksReview> => eventually(() => this.checks(id), is, 20_000);
  pullWhen = (id: string, is: (p: FactoryPullRequestReview) => boolean): Promise<FactoryPullRequestReview> => eventually(() => this.pull(id), is, 20_000);

  // The work is called off: the engineer is free for the next.
  async callsOff(orderId: string): Promise<void> {
    const { rootAssignmentId } = await this.order(orderId);
    const version = Number((await this.h.sql("SELECT version FROM workforce.assignments WHERE id = $1", [rootAssignmentId]))[0]?.version);
    ok(await this.b.send("POST", `/api/assignments/${rootAssignmentId}/cancel`, { reason: "The test is over." }, ifMatch(version)));
  }

  // ---- what a person decides ------------------------------------------------------------------------------------------------------

  // The owner takes what was handed in as the delivery it says it is; or has more made of it.
  accept = (orderId: string): Promise<Reply> => this.saysOfHandIn(orderId, "accept");
  revise = (orderId: string, criteria: string): Promise<Reply> => this.saysOfHandIn(orderId, "request-revision", { criteria });

  private async saysOfHandIn(orderId: string, what: "accept" | "request-revision", more: Record<string, unknown> = {}): Promise<Reply> {
    const { missionId, rootAssignmentId } = await this.order(orderId);
    const { handoffs, assignments } = ok<MissionDetail>(await this.b.get(`/api/missions/${missionId}`));
    const version = assignments.find((a) => a.id === rootAssignmentId)?.version ?? assert.fail("no such work");
    return this.b.send("POST", `/api/assignments/${rootAssignmentId}/${what}`, { handoffDigest: handoffs[0]?.digest, ...more }, ifMatch(version));
  }

  approval = async (id: string | null): Promise<ApprovalView> => ok(await this.b.get(`/api/governance/approvals/${id ?? "none"}`));

  async approve(id: string | null): Promise<Reply> {
    const { fingerprint } = await this.approval(id);
    return this.b.send("POST", `/api/governance/approvals/${id}/grant`, { fingerprint });
  }

  async reject(id: string | null): Promise<void> {
    const { fingerprint } = await this.approval(id);
    ok(await this.b.send("POST", `/api/governance/approvals/${id}/reject`, { fingerprint }));
  }

  private act = (path: string, body: unknown = {}): Promise<Reply> => this.b.send("POST", `/api/factory/${path}`, body);
  cancel = (proposalId: string | null, reason = "Not now."): Promise<Reply> => this.act(`proposals/${proposalId}/cancel`, { reason });
  proposeAgain = (proposalId: string | null): Promise<Reply> => this.act(`proposals/${proposalId}/again`);
  look = (intentId: string | null): Promise<Reply> => this.act(`intents/${intentId}/reconcile`);
  decide = (intentId: string | null, decision: FactoryIntentDecision): Promise<Reply> => this.act(`intents/${intentId}/decision`, { decision });
  suspend = async (): Promise<void> => void ok(await this.act("suspend", { reason: "Everybody stops." }));
  resume = async (): Promise<void> => void ok(await this.act("resume", { reason: "On we go." }));
  proposals = async (orderId: string): Promise<FactoryEffectView[]> => ok(await this.b.get(`/api/factory/orders/${orderId}/proposals`));

  // What waits for them in Needs me of one order's work.
  async asked(orderId: string): Promise<InboxItem[]> {
    const { missionId } = await this.order(orderId);
    return ok<{ items: InboxItem[] }>(await this.b.get("/api/inbox?open=true")).items.filter((i) => i.missionId === missionId);
  }

  // What the company lets everybody do with the repository.
  async access(mode: "NO_ACCESS" | "READ_ONLY" | "READ_WRITE"): Promise<void> {
    ok(await this.b.send("PUT", "/api/company/access", { rules: [{ kind: "repository", resourceId: this.repositoryId, mode, ceiling: mode }] }));
  }

  // The account's policy with this effect for an action. Returns what puts it back.
  rule = (action: ActionKind, effect: "allow" | "deny" | "require_approval"): Promise<() => Promise<void>> => this.policy(this.b, action, effect);

  // ---- where a server stops -------------------------------------------------------------------------------------------------------

  // The next time a server is at this point (of this step), this happens; and then, unless it goes on, the server stops there.
  stopsAt(point: ExternalCrashPoint, step: "branch" | "pull_request" | null = null, first: () => Promise<void> | void = () => undefined, goesOn = false): void {
    this.crash = async (at, ctx) => {
      if (at !== point || (step !== null && ctx.step !== step)) return;
      this.crash = null;
      await first();
      if (!goesOn) throw new Error("the server stopped");
    };
  }

  // As a test found it: what one that failed left behind is no trouble of the next one's.
  async calms(): Promise<void> {
    this.crash = null;
    this.lets(true);
    this.place.mayWrite(true);
    if ((await this.readiness()).suspended) await this.resume();
    await this.access("READ_WRITE");
  }

  // ---- the time -------------------------------------------------------------------------------------------------------------------

  // What is due of the pull requests and of their checks by the clock is asked for.
  tick = (...servers: Harness[]): Promise<unknown> => Promise.all((servers.length === 0 ? [this.h] : servers).flatMap((h) => [h.app.get(PullRequestWorker).tick(), h.app.get(DeliveryChecks).tick()]));

  // What is under way of them, and then what is due, done to its end.
  async turn(...servers: Harness[]): Promise<void> {
    const drained = (): Promise<unknown> => Promise.all((servers.length === 0 ? [this.h] : servers).map((h) => h.app.get(JobQueue).drained(30_000)));
    await drained();
    for (let i = 0; i < 2; i += 1) {
      await this.tick(...servers);
      await drained();
    }
  }
}
