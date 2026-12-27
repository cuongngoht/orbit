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
import type {
  ApprovalView,
  DeliveryTarget,
  FactoryEffectView,
  FactoryIntentDecision,
  FactoryOrderView,
  FactoryPullRequestReview,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  InboxItem,
  ProjectBindingConfig,
  ProjectBindingView,
  RepositoryCatalogEntry,
  RuntimeConnection,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../contexts/execution/application/attempt-inputs.js";
import type { AttemptHandle, ExecRequest, ExecResult } from "../contexts/execution/application/sandbox.port.js";
import { SANDBOX_PROVIDER } from "../contexts/execution/application/sandbox.port.js";
import { EXTERNAL_EFFECT_FAULT, type ExternalCrashPoint } from "../contexts/factory/application/effect-driver.port.js";
import { PullRequestWorker } from "../contexts/factory/application/pull-request-worker.js";
import { JobQueue } from "../contexts/shared/infrastructure/jobs.js";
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

// What a small project is: something that adds, and the test of it.
const PROJECT = {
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
  gateDefinitions: [],
  dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false },
  maxSpendUsd: null,
};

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
  abstract signIn(h: Harness): void;
  abstract mayWrite(yes: boolean): void;
  // The repository is gone, and there is another one under its name. Returns what puts the first one back.
  abstract replaced(): () => void;
  abstract pulls(): PullThere[];
  // A pull request somebody opens there by hand, of a branch that is there.
  abstract openByHand(branch: string, base: string, title: string): number;
  abstract close(number: number): void;
  abstract fault(on: RegExp, what: Loss | { status: number; headers?: Record<string, string>; body?: unknown }, times?: number): void;
  // The next request like this waits there until it is let go on.
  abstract hold(on: (method: string, path: string) => boolean): Held;
  abstract writes(): string[];

  install(): void {
    this.kit.fake.on((file, args) => program("git")(file, args) && args.includes(this.url), { run: (call) => this.ran(call) });
  }

  // The next call of git's like this (push, ls-remote, fetch) is lost so, or waits for this first.
  loses(op: string, what: Loss | (() => Promise<void> | void)): void {
    this.losses.push({ op, what });
  }

  branches(): string[] {
    return this.git.git("for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean);
  }

  tip = (branch: string): string | null => (this.branches().includes(branch) ? this.git.tip(branch) : null);

  // What is out there of one branch: how often it was pushed, where it stands, and the pull requests of it.
  out(branch: string): { pushes: number; tip: string | null; pulls: PullThere[] } {
    return { pushes: this.pushes.filter((args) => args.some((a) => a.endsWith(`:refs/heads/${branch}`))).length, tip: this.tip(branch), pulls: this.pulls().filter((p) => p.head === branch) };
  }

  private async ran(call: Call): Promise<{ code: number | null; signal?: NodeJS.Signals; stdout: string; stderr: string }> {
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
  private readonly there;

  constructor(kit: Stands, git = new GitRepository("acme/tools")) {
    super(kit, git);
    this.robot = kit.github.person("orbit-robot", { name: "Orbit Robot" });
    this.there = kit.github.repository("acme/tools", { readers: [this.robot], writers: [this.robot], defaultBranch: this.base });
    kit.github.work.tipOf = (r, branch) => (r === this.there ? this.tip(branch) : null);
  }

  get url(): string {
    return this.git.url;
  }

  signIn(h: Harness): void {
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

  close(number: number): void {
    const t = this.kit.github.work.pullsOf(this.there).find((x) => x.number === number);
    assert.ok(t !== undefined);
    this.kit.github.work.close(t);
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
  private readonly organization;
  private readonly project;
  private readonly there;

  constructor(kit: Stands, git = new GitRepository("fabrikam/web")) {
    super(kit, git);
    azureSignedIn(kit.fake);
    this.robot = kit.azure.person(AZURE.user, "Octo");
    this.organization = kit.azure.organization(AZURE.organization, { tenant: this.robot.tenant, members: [this.robot] });
    this.project = kit.azure.project(this.organization, AZURE.project, { readers: [this.robot], repositories: [AZURE.name] });
    this.there = this.project.repositories.find((r) => r.name === AZURE.name) ?? assert.fail("no repository");
    this.there.id = AZURE.repositoryId;
    kit.azure.work.tipOf = (r, branch) => (r === this.there ? this.tip(branch) : null);
  }

  signIn(h: Harness): void {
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

  close(number: number): void {
    const p = this.kit.azure.work.pullsOf(this.there).find((x) => x.id === number);
    assert.ok(p !== undefined);
    p.status = "abandoned";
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

// The engineer at one work order: it does what it is told, and stays until it leaves.
export class Engineer {
  // The branch of its clone the change is on, and the one it was made from, where nobody gave it the clone.
  branch = "";
  private base: string | undefined;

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
  async order(): Promise<{ stage: string; readyForPullRequest: boolean; pullRequest: Pick<FactoryPullRequestReview, "status" | "target" | "headBranch" | "baseBranch" | "number" | "url" | "state" | "reason">; latestCheckpoint: { candidateTree: string | null; baseCommit: string | null; waitingReason: string | null } | null }> {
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

  // Work that names no project is given no clone: it brings one itself.
  brings(): void {
    mkdirSync(join(this.clone, ".."), { recursive: true });
    const r = spawnSync("git", ["-c", "protocol.file.allow=always", "clone", "--quiet", "--branch", this.office.place.base, this.office.place.git.url, this.clone], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    this.git("config", "user.name", "Fae");
    this.git("config", "user.email", "fae@example.com");
    this.base = this.office.place.base;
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
    const seen = JSON.parse(await this.did("factory_verify_candidate", { repositoryLeaf: this.office.place.leaf, headBranch: this.branch, baseBranch: this.base, checks: CHECKS })) as { candidateCommit: string; candidateTree: string; sourceCommit: string };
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

  async open(place: (kit: Stands) => Place, o: HarnessOptions = {}): Promise<Harness> {
    this.place = place(this);
    this.place.git.commit(this.place.base, PROJECT, "The project");
    this.sandbox.exec_ = (req, handle) => this.shell(req, handle);
    this.sandbox.cli.on(program("claude"), { spawn: scriptedEmployee((t) => this.works(t)) });
    const h = await this.serve(o);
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
  private async serve(o: HarnessOptions): Promise<Harness> {
    const h = await this.start(this.own(o));
    this.sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    this.place.install();
    this.place.signIn(h);
    return h;
  }

  private own(o: HarnessOptions): HarnessOptions {
    const fault: CrashHere = (point, ctx) => this.crash?.(point, ctx);
    return { ...o, overrides: [[SANDBOX_PROVIDER, this.sandbox], [EXTERNAL_EFFECT_FAULT, fault], ...(o.overrides ?? [])], env: { ...FAST, ORBIT_WEB_GITHUB_URL: `file://${this.place.git.root}`, ORBIT_WEB_FACTORY_AUTO_PR: "true", ...o.env } };
  }

  // Another server of the same installation, beside this one.
  beside(): Promise<Harness> {
    return this.another(this.own({ dataDir: this.h.dataDir, database: this.h.database, signIn: false }));
  }

  async again(): Promise<Harness> {
    const h = await this.restart(this.own({}));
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

  async binding(config: Partial<ProjectBindingConfig> = {}, name = `Tools ${(this.keys += 1)}`): Promise<ProjectBindingView> {
    return ok(await this.b.send("POST", "/api/factory/bindings", { name, config: { ...CONFIG, allowedRepositoryIds: [this.repositoryId], ...config } }), 201);
  }

  // A project's word, changed.
  async says(p: ProjectBindingView, config: Partial<ProjectBindingConfig>): Promise<void> {
    const now = ok<ProjectBindingView[]>(await this.b.get("/api/factory/bindings")).find((x) => x.id === p.id) as ProjectBindingView;
    ok(await this.b.send("PATCH", `/api/factory/bindings/${p.id}`, { config: { ...now.config, ...config } }, ifMatch(now.version)));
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
      projectBindingId: project?.id ?? null,
      bindingRevision: project?.revision ?? null,
      bindingDigest: project?.digest ?? null,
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
    for (const x of ok<FactoryOrderView[]>(await this.b.get("/api/factory/orders"))) if (x.missionState === "open") await this.callsOff(x.id);
    const project = o.project === null ? null : o.project !== undefined && "revision" in o.project ? o.project : await this.binding(o.project);
    const order = await this.transfer(o.target ?? "PR_VERIFIED", project, o.objective);
    return this.engineerOf(order);
  }

  async engineerOf(order: Pick<FactoryOrderView, "id" | "rootAssignmentId">): Promise<Engineer> {
    const at = await eventually(() => this.atWork.get(order.id), (x) => x !== undefined, 20_000);
    this.atWork.delete(order.id);
    return new Engineer(this, order.id, order.rootAssignmentId, at?.tools as ToolCaller, () => at?.goes());
  }

  order = async (id: string): Promise<FactoryOrderView> => ok(await this.b.get(`/api/factory/orders/${id}`));
  pull = async (id: string): Promise<FactoryPullRequestReview> => (await this.order(id)).deliveryReview.pullRequest;
  pullWhen = (id: string, is: (p: FactoryPullRequestReview) => boolean): Promise<FactoryPullRequestReview> => eventually(() => this.pull(id), is, 20_000);

  // The work is called off: the engineer is free for the next.
  async callsOff(orderId: string): Promise<void> {
    const { rootAssignmentId } = await this.order(orderId);
    const version = Number((await this.h.sql("SELECT version FROM workforce.assignments WHERE id = $1", [rootAssignmentId]))[0]?.version);
    ok(await this.b.send("POST", `/api/assignments/${rootAssignmentId}/cancel`, { reason: "The test is over." }, ifMatch(version)));
  }

  // ---- what a person decides ------------------------------------------------------------------------------------------------------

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

  // What is due of the pull requests by the clock is asked for.
  tick = (...servers: Harness[]): Promise<unknown> => Promise.all((servers.length === 0 ? [this.h] : servers).map((h) => h.app.get(PullRequestWorker).tick()));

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
