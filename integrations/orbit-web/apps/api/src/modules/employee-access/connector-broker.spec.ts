// AN EMPLOYEE'S ASKS OF A CONNECTOR ARE HELD TO WHAT IT HOLDS OF THE COMPANY'S REGISTERED REPOSITORIES (0.8.2), THEN TO
// THE POLICY: a write passes every gate a read does first -- the access resolver's word on the repository (or the
// project), then the policy's word on the employee using that connector on that resource at all (`tool.connector`) --
// before anything is asked of the connector, even the read that checks a work item's project, and before a write is
// proposed. What was asked is told as used: the repository (`repository:<catalog entry>`), or the connector for a
// project's work items.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessMode, RepositoryCatalogEntry } from "@orbit-web/contracts";
import type { AppConfig } from "../../config/config.js";
import type { ProcessPort } from "../../infra/process/process.port.js";
import type { GovernanceContext } from "../auth/principal.js";
import type { ApprovalService } from "../governance/approvals.service.js";
import type { PolicyService } from "../governance/policy.service.js";
import { ConnectorBroker } from "./connector-broker.js";
import { ConnectorWrites } from "./connector-writes.js";
import type { RunFailures } from "../../contexts/automation/infrastructure/run-failures.js";
import { ProviderError } from "../../infra/providers/transport.js";
import type { AccessMap, EffectiveAccessService } from "./effective-access.service.js";

interface Held {
  id: string;
  source: "github" | "azure";
  owner: string;
  project?: string | null;
  name: string;
  mode: Exclude<AccessMode, "INHERIT">;
  branches?: string[];
  protectedBranches?: string[];
  defaultBranch?: string | null;
}

const entryOf = (h: Held): RepositoryCatalogEntry => ({
  id: h.id,
  source: h.source,
  externalId: `${h.owner}/${h.name}`,
  fullName: h.project ? `${h.owner}/${h.project}/${h.name}` : `${h.owner}/${h.name}`,
  owner: h.owner,
  project: h.project ?? null,
  name: h.name,
  defaultBranch: h.defaultBranch === undefined ? "main" : h.defaultBranch,
  registeredBy: "owner",
  registeredAt: "2026-12-01T00:00:00.000Z",
  archivedAt: null,
  version: 1,
});

// What the resolver says the employee holds: these repositories, nothing else.
function accessOf(held: readonly Held[]): EffectiveAccessService {
  const map: AccessMap = {
    repositories: held.map((h) => ({ entry: entryOf(h), access: { mode: h.mode, decidedBy: "department", branches: h.branches === undefined ? [] : [h.branches], protectedBranches: h.protectedBranches ?? [] } })),
    mcpServers: [],
    mailboxes: [],
    teams: [],
  };
  return { ofEmployee: async () => ({ holder: { id: "emp", name: "Lan", assistant: false, departmentId: "dep", engagedBy: null, active: true }, lead: null, map }) } as unknown as EffectiveAccessService;
}

const FIBER: Held = { id: "11111111-1111-4111-8111-111111111111", source: "azure", owner: "Fabrikam", project: "Fiber", name: "Web", mode: "READ_WRITE" };
const TOOLKIT: Held = { id: "22222222-2222-4222-8222-222222222222", source: "github", owner: "octo", name: "toolkit", mode: "READ_WRITE" };

// What ran is asked of nobody, unless a test says what there is.
const NOTHING_RAN = {} as unknown as RunFailures;

function brokerWith(deny: string, held: readonly Held[] = [FIBER], ran = NOTHING_RAN) {
  const runs: string[][] = [];
  const proposed: unknown[] = [];
  const decided: string[] = [];
  const config = { binaries: { az: "az", gh: "gh" }, controlHome: "/tmp/control", sourceEnv: {}, governance: { deployment: "single" }, data: { home: "/tmp/home", azure: "/tmp/azure" } } as unknown as AppConfig;
  const process = { run: async (_file: string, args: string[]) => (runs.push(args), { code: 0, signal: null, stdout: JSON.stringify({ fields: { "System.TeamProject": "Fiber" } }), stderr: "", timedOut: false, truncated: false, spawnError: null }) } as unknown as ProcessPort;
  const policy = { decide: async (_ctx: unknown, ask: { action: string }) => (decided.push(ask.action), { verdict: ask.action === deny ? "deny" : "allow", reasonCodes: ["RULE_MATCHED"], decisionId: "dec-1" }) } as unknown as PolicyService;
  const writes = { propose: async (_ctx: unknown, w: unknown) => (proposed.push(w), { text: "asked", isError: false }) } as unknown as ConnectorWrites;
  return { broker: new ConnectorBroker(config, process, accessOf(held), policy, writes, ran), runs, proposed, decided };
}

const COMMENT = { url: "https://dev.azure.com/Fabrikam/Fiber/_workitems/edit/42", text: "PDF export is in the summary." };

test("a connector's tools are offered while the employee may read one of its repositories; its write tools while it may write to one", async () => {
  const names = async (held: Held[]) => (await brokerWith("none", held).broker.tools("acct", "emp")).map((t) => t.name);
  assert.deepEqual(await names([]), [], "nothing held: no connector tool");
  const reading = await names([{ ...TOOLKIT, mode: "READ_ONLY" }, { ...FIBER, mode: "NO_ACCESS" }]);
  assert.ok(reading.includes("github_file") && !reading.includes("github_comment") && !reading.some((n) => n.startsWith("azure_")), reading.join(","));
  const writing = await names([TOOLKIT]);
  assert.ok(writing.includes("github_comment") && writing.includes("github_create_pull_request"), writing.join(","));
});

test("a resource the policy keeps the employee from is neither read nor written, whatever the write's own rule says", async () => {
  const { broker, runs, proposed, decided } = brokerWith("tool.connector");
  const a = await broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_comment", COMMENT);
  assert.equal(a.isError, true);
  assert.match(a.text, /policy in effect does not let you use azure-devops:Fabrikam\/Fiber/);
  assert.deepEqual(decided, ["tool.connector"]);
  assert.deepEqual(runs, [], "nothing is asked of Azure DevOps");
  assert.deepEqual(proposed, [], "nothing is proposed");
  assert.equal(a.uses, undefined, "a connector nothing was asked of was not used");
});

test("a resource the policy lets the employee use: the work item's project is checked, then the write is proposed", async () => {
  const { broker, runs, proposed, decided } = brokerWith("none");
  const a = await broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_comment", COMMENT);
  assert.deepEqual([a.isError, a.text], [false, "asked"]);
  assert.deepEqual(decided, ["tool.connector"]);
  assert.equal(runs.length, 1);
  assert.deepEqual(proposed, [{ connector: "azure", operation: "comment", owner: "Fabrikam", container: "Fiber", item: 42, value: COMMENT.text }]);
  assert.deepEqual(a.uses, ["connector:azure"], "a project's work item was asked through the connector");
});

test("a project's work items are read only where one of its repositories is readable; written only where one is writable", async () => {
  const reading = brokerWith("none", [{ ...FIBER, mode: "READ_ONLY" }]);
  const read = await reading.broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_work_item", { url: COMMENT.url });
  assert.deepEqual(read.uses, ["connector:azure"], read.text);
  const write = await reading.broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_comment", COMMENT);
  assert.equal(write.isError, true);
  assert.match(write.text, /no repository of the company you may write to/);
  assert.deepEqual(reading.proposed, []);
  const other = await reading.broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_work_item", { url: "https://dev.azure.com/Fabrikam/Other/_workitems/edit/1" });
  assert.equal(other.isError, true);
  assert.match(other.text, /holds no repository of the company you may read/);
  assert.equal(other.uses, undefined);
});

test("a repository nobody registered is never reached, whatever the connector's sign-in could reach; a registered one is told as used", async () => {
  const { broker, runs } = brokerWith("none", [{ ...TOOLKIT, mode: "READ_ONLY" }]);
  const outside = await broker.call({} as GovernanceContext, "acct", "emp", "github_issue", { repository: "octo/secret", number: 1 });
  assert.equal(outside.isError, true);
  assert.match(outside.text, /not a repository the company registered/);
  assert.equal(outside.uses, undefined, "nothing was asked");
  assert.deepEqual(runs, []);
  const inside = await broker.call({} as GovernanceContext, "acct", "emp", "github_issue", { repository: "Octo/Toolkit", number: 1 });
  assert.deepEqual(inside.uses, [`repository:${TOOLKIT.id}`], inside.text);
});

test("a file is read only at a branch the employee's access names (its default branch when none is asked)", async () => {
  const { broker, runs } = brokerWith("none", [{ ...TOOLKIT, mode: "READ_ONLY", branches: ["release/*"], defaultBranch: "main" }]);
  const onDefault = await broker.call({} as GovernanceContext, "acct", "emp", "github_file", { repository: "octo/toolkit", path: "README.md" });
  assert.equal(onDefault.isError, true);
  assert.match(onDefault.text, /You may not read main of octo\/toolkit/);
  const onTag = await broker.call({} as GovernanceContext, "acct", "emp", "github_file", { repository: "octo/toolkit", path: "README.md", ref: "v1.0" });
  assert.equal(onTag.isError, true, onTag.text);
  assert.deepEqual(runs, [], "nothing was asked of GitHub");
  const onRelease = await broker.call({} as GovernanceContext, "acct", "emp", "github_file", { repository: "octo/toolkit", path: "README.md", ref: "release/1.2" });
  assert.equal(runs.length, 1, onRelease.text);
});

test("a read refused for its arguments asked nothing, and nothing is told as used", async () => {
  const { broker, runs } = brokerWith("none");
  const query = await broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_query", { organization: "Fabrikam", project: "Fiber", wiql: "" });
  const item = await broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_work_item", { organization: "Fabrikam", project: "Fiber", id: "forty-two" });
  assert.deepEqual([query.isError, item.isError], [true, true], `${query.text} / ${item.text}`);
  assert.deepEqual(runs, [], "nothing was asked of Azure DevOps");
  assert.deepEqual([query.uses, item.uses], [undefined, undefined]);
});

// ---- what ran (0.9.1) ----------------------------------------------------------------------------------------------------------

const FAILED = [{ job: "test", step: "Run npm test", says: ["✖ rounds to cents"], end: ["line 1", "##[error]Process completed with exit code 1."] }];
const call = (broker: ConnectorBroker, name: string, args: Record<string, unknown>) => broker.call({} as GovernanceContext, "acct", "emp", name, args);

test("the checks of a commit are told as they came to: what passed, and of what failed the step, its words and the end of its log", async () => {
  const at: unknown[] = [];
  const ran = {
    checksAt: async (r: unknown, ref: string) => (at.push([r, ref]), [{ id: 1, name: "lint", status: "completed", conclusion: "success", by: "github-actions", url: null, says: null }, { id: 2, name: "test", status: "completed", conclusion: "failure", by: "github-actions", url: "https://github.com/octo/toolkit/actions/runs/8/job/2", says: null }]),
    ofCheck: async (_r: unknown, c: { id: number }) => (at.push(c.id), FAILED),
  } as unknown as RunFailures;
  const { broker, decided } = brokerWith("none", [{ ...TOOLKIT, mode: "READ_ONLY" }], ran);
  const a = await call(broker, "github_checks", { repository: "octo/toolkit", ref: "a".repeat(40) });
  assert.deepEqual([a.isError, a.uses, decided], [false, [`repository:${TOOLKIT.id}`], ["tool.connector"]], a.text);
  assert.match(a.text, /lint: success\ntest: failure \(https:\/\/github\.com\/octo\/toolkit\/actions\/runs\/8\/job\/2\)\n {2}test › Run npm test\n {4}! ✖ rounds to cents\n {4}the end of its log:\n {6}line 1\n/);
  assert.deepEqual(at, [[{ owner: "octo", name: "toolkit" }, "a".repeat(40)], 2], "only what failed is asked why");
  await call(broker, "github_checks", { repository: "octo/toolkit" });
  assert.deepEqual(at[2], [{ owner: "octo", name: "toolkit" }, "main"], "the default branch, when none is named");
});

test("nothing is said of what ran at a branch its employee may not read, nor in a repository nobody registered", async () => {
  const { broker } = brokerWith("none", [{ ...TOOLKIT, mode: "READ_ONLY", branches: ["release/*"] }]);
  for (const ref of [undefined, "main", "b".repeat(40)]) {
    const a = await call(broker, "github_checks", { repository: "octo/toolkit", ...(ref === undefined ? {} : { ref }) });
    assert.deepEqual([a.isError, a.uses], [true, undefined], a.text);
    assert.match(a.text, /You may not read/);
  }
  assert.match((await call(broker, "github_checks", { repository: "octo/secret" })).text, /not a repository the company registered/);
});

test("a run of Azure Pipelines is told only of a repository its employee may read, whatever else its project holds", async () => {
  const [web, secret] = ["278d5cd2-584d-4b63-824a-2ba458937249", "378d5cd2-584d-4b63-824a-2ba458937249"];
  const build = (repositoryId: string, ref = "refs/heads/main") => ({ id: 501, pipelineId: 11, pipelineName: "Web", repositoryId, reason: "individualCI", status: "completed", result: "failed", ref, commit: "c".repeat(40) });
  const of = (b: unknown, held: Partial<Held> = {}) => brokerWith("none", [{ ...FIBER, mode: "READ_ONLY", ...held }], { build: async () => b, ofBuild: async () => FAILED, newestOn: async (at: { repositoryId: string; branch: string }) => [build(at.repositoryId, `refs/heads/${at.branch}`)] } as unknown as RunFailures).broker;
  const url = "https://dev.azure.com/Fabrikam/Fiber/_build/results?buildId=501";
  const access = { name: web };
  const told = await call(of(build(web), access), "azure_devops_checks", { url });
  assert.deepEqual([told.isError, told.uses], [false, [`repository:${FIBER.id}`]], told.text);
  assert.match(told.text, /Web: failed \(run 501, refs\/heads\/main at c{40}, started by individualCI\)\n {2}test › Run npm test/);
  for (const [b, why] of [[build(secret), /not one of a repository of Fabrikam\/Fiber you may read/], [null, /not one of a repository/]] as const) {
    const a = await call(of(b, access), "azure_devops_checks", { url });
    assert.deepEqual([a.isError, why.test(a.text), a.text.includes("npm test")], [true, true, false], a.text);
  }
  const elsewhere = await call(of(build(web, "refs/pull/7/merge"), { ...access, branches: ["main"] }), "azure_devops_checks", { url });
  assert.match(elsewhere.text, /You may not read refs\/pull\/7\/merge/);
  const newest = await call(of(null, access), "azure_devops_checks", { organization: "Fabrikam", project: "Fiber", repository: web, branch: "feat/x" });
  assert.match(newest.text, /Web: failed \(run 501, refs\/heads\/feat\/x/);
  assert.match((await call(of(null), "azure_devops_checks", { url: "https://dev.azure.com/Fabrikam/Fiber/_workitems/edit/1" })).text, /must be that of a run/);
});

test("what its provider refuses is an answer, without a word of its sign-in", async () => {
  const ran = { checksAt: () => Promise.reject(new ProviderError("github", "GitHub asks to wait before the next request", { problem: "rate_limited" })) } as unknown as RunFailures;
  const a = await call(brokerWith("none", [TOOLKIT], ran).broker, "github_checks", { repository: "octo/toolkit" });
  assert.deepEqual([a.isError, a.text, a.uses], [true, "GitHub asks to wait before the next request", [`repository:${TOOLKIT.id}`]]);
});

// The real proposer behind the broker: a write the policy denies, or one a person is asked to approve first, or one
// refused for its text, asks nothing of the connector -- only a write made now does.
function writingBroker(write: "allow" | "deny" | "require_approval") {
  const runs: string[][] = [];
  const config = { binaries: { az: "az", gh: "gh" }, controlHome: "/tmp/control", sourceEnv: {}, governance: { deployment: "single" }, data: { home: "/tmp/home", azure: "/tmp/azure", control: "/tmp/control" } } as unknown as AppConfig;
  const process = { run: async (_file: string, args: string[]) => (runs.push(args), { code: 0, signal: null, stdout: "{}", stderr: "", timedOut: false, truncated: false, spawnError: null }) } as unknown as ProcessPort;
  const policy = { decide: async (_ctx: unknown, ask: { action: string }) => ({ verdict: ask.action === "connector.write" ? write : "allow", reasonCodes: ["RULE_MATCHED"], decisionId: "dec-w", fingerprint: "fp-w" }) } as unknown as PolicyService;
  const approvals = { request: async () => ({ id: "apr-1" }) } as unknown as ApprovalService;
  return { broker: new ConnectorBroker(config, process, accessOf([TOOLKIT]), policy, new ConnectorWrites(config, process, policy, approvals), NOTHING_RAN), runs };
}

const ctxOf = { principal: { kind: "person" } } as unknown as GovernanceContext;
const COMMENT_ON = { repository: "octo/toolkit", number: 7, text: "Checked: the export works." };

test("a write the policy denies, or asks a person to approve first, or refuses for its text, asked nothing and used nothing", async () => {
  for (const verdict of ["deny", "require_approval"] as const) {
    const { broker, runs } = writingBroker(verdict);
    const a = await broker.call(ctxOf, "acct", "emp", "github_comment", COMMENT_ON);
    assert.deepEqual(runs, [], `${verdict}: nothing was asked of GitHub (${a.text})`);
    assert.equal(a.uses, undefined, `${verdict}: ${a.text}`);
  }
  const { broker, runs } = writingBroker("allow");
  const empty = await broker.call(ctxOf, "acct", "emp", "github_comment", { ...COMMENT_ON, text: "" });
  assert.equal(empty.isError, true, empty.text);
  assert.deepEqual(runs, []);
  assert.equal(empty.uses, undefined, empty.text);
});

test("a write made now asks the connector and is told as used; two calls at once keep their own marks", async () => {
  const { broker, runs } = writingBroker("allow");
  const [written, refused] = await Promise.all([broker.call(ctxOf, "acct", "emp", "github_comment", COMMENT_ON), broker.call(ctxOf, "acct", "emp", "github_comment", { ...COMMENT_ON, text: "" })]);
  assert.equal(written.isError, false, written.text);
  assert.equal(runs.length, 1, "one comment was written");
  assert.deepEqual(written.uses, [`repository:${TOOLKIT.id}`]);
  assert.equal(refused.uses, undefined, "the call refused beside it asked nothing");
});

test("read-only access never writes: a comment is refused before the policy is asked", async () => {
  const { broker, proposed, decided } = brokerWith("none", [{ ...TOOLKIT, mode: "READ_ONLY" }]);
  const a = await broker.call({} as GovernanceContext, "acct", "emp", "github_comment", COMMENT_ON);
  assert.equal(a.isError, true);
  assert.match(a.text, /You may read octo\/toolkit, not write to it/);
  assert.deepEqual(proposed, []);
  assert.deepEqual(decided, ["tool.connector"], "the read gate's word was asked; the write never reached its own");
});

test("a pull request: only from a branch the employee may write, never a protected one, onto a branch it may read", async () => {
  const held: Held = { ...TOOLKIT, branches: ["orbit/*", "main"], protectedBranches: ["main"] };
  const { broker, proposed } = brokerWith("none", [held]);
  const tools = await broker.tools("acct", "emp");
  assert.ok(tools.some((t) => t.name === "github_create_pull_request"));
  const pr = (headBranch: string, baseBranch?: string) =>
    broker.call({} as GovernanceContext, "acct", "emp", "github_create_pull_request", { repository: "octo/toolkit", headBranch, ...(baseBranch === undefined ? {} : { baseBranch }), title: "Add feature", body: "Details", patch: "diff --git a/a.txt b/a.txt\n", draft: true });
  const protectedHead = await pr("main");
  assert.equal(protectedHead.isError, true);
  assert.match(protectedHead.text, /main of octo\/toolkit is protected/);
  const outsideHead = await pr("feature/x");
  assert.equal(outsideHead.isError, true);
  assert.match(outsideHead.text, /You may not write to feature\/x/);
  const outsideBase = await pr("orbit/feat", "develop");
  assert.equal(outsideBase.isError, true);
  assert.match(outsideBase.text, /You may not use develop/);
  const notRegistered = await broker.call({} as GovernanceContext, "acct", "emp", "github_create_pull_request", { repository: "octo/other", headBranch: "orbit/feat", title: "Add feature", patch: "diff --git a/a.txt b/a.txt\n" });
  assert.equal(notRegistered.isError, true);
  assert.match(notRegistered.text, /not a repository the company registered/);
  assert.deepEqual(proposed, [], "nothing refused was proposed");
  const ok = await pr("orbit/feat", "main");
  assert.deepEqual([ok.isError, ok.text], [false, "asked"]);
  assert.deepEqual(proposed, [
    {
      connector: "github",
      operation: "pull_request",
      owner: "octo",
      container: "toolkit",
      repository: "toolkit",
      baseBranch: "main",
      headBranch: "orbit/feat",
      title: "Add feature",
      body: "Details",
      commitMessage: "Add feature",
      patch: "diff --git a/a.txt b/a.txt\n",
      draft: true,
    },
  ]);
});
