// A WRITE THROUGH A CONNECTOR PASSES EVERY GATE A READ DOES, FIRST: the policy's word on the employee using that
// connector on that resource at all (`tool.connector`) comes before anything is asked of the connector -- even the read
// that checks a work item's project -- and before a write is proposed.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppConfig } from "../../config/config.js";
import type { ProcessPort } from "../../infra/process/process.port.js";
import type { GovernanceContext } from "../auth/principal.js";
import type { PolicyService } from "../governance/policy.service.js";
import type { ApprovalService } from "../governance/approvals.service.js";
import { ConnectorBroker } from "./connector-broker.js";
import { ConnectorWrites } from "./connector-writes.js";
import type { ConnectionGrantStore } from "./grants.store.js";

function brokerWith(deny: string) {
  const runs: string[][] = [];
  const proposed: unknown[] = [];
  const decided: string[] = [];
  const config = { binaries: { az: "az", gh: "gh" }, controlHome: "/tmp/control", sourceEnv: {}, governance: { deployment: "single" }, data: { home: "/tmp/home", azure: "/tmp/azure" } } as unknown as AppConfig;
  const process = { run: async (_file: string, args: string[]) => (runs.push(args), { code: 0, signal: null, stdout: JSON.stringify({ fields: { "System.TeamProject": "Fiber" } }), stderr: "", timedOut: false, truncated: false, spawnError: null }) } as unknown as ProcessPort;
  const grants = { live: async () => new Map([["azure", { repositories: null, write: true, grantedAt: "2026-11-22T00:00:00.000Z" }]]) } as unknown as ConnectionGrantStore;
  const policy = { decide: async (_ctx: unknown, ask: { action: string }) => (decided.push(ask.action), { verdict: ask.action === deny ? "deny" : "allow", reasonCodes: ["RULE_MATCHED"], decisionId: "dec-1" }) } as unknown as PolicyService;
  const writes = { propose: async (_ctx: unknown, w: unknown) => (proposed.push(w), { text: "asked", isError: false }) } as unknown as ConnectorWrites;
  return { broker: new ConnectorBroker(config, process, grants, policy, writes), runs, proposed, decided };
}

const COMMENT = { url: "https://dev.azure.com/Fabrikam/Fiber/_workitems/edit/42", text: "PDF export is in the summary." };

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
  assert.deepEqual(a.uses, ["connector:azure"], "the grant it was asked under is said to the tool door");
});

test("a read the policy lets is told as used under its grant, whatever the connector answered; one refused before it is not", async () => {
  const { broker } = brokerWith("none");
  const read = await broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_work_item", { url: COMMENT.url });
  assert.deepEqual(read.uses, ["connector:azure"], read.text);
  const outside = await broker.call({} as GovernanceContext, "acct", "emp", "github_issue", { repository: "octo/toolkit", number: 1 });
  assert.equal(outside.isError, true);
  assert.equal(outside.uses, undefined, "a connector it was not let use was not used");
});

test("a read refused for its arguments asked nothing, and its grant is not told as used", async () => {
  const { broker, runs } = brokerWith("none");
  const query = await broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_query", { organization: "Fabrikam", project: "Fiber", wiql: "" });
  const item = await broker.call({} as GovernanceContext, "acct", "emp", "azure_devops_work_item", { organization: "Fabrikam", project: "Fiber", id: "forty-two" });
  assert.deepEqual([query.isError, item.isError], [true, true], `${query.text} / ${item.text}`);
  assert.deepEqual(runs, [], "nothing was asked of Azure DevOps");
  assert.deepEqual([query.uses, item.uses], [undefined, undefined]);
});

// The real proposer behind the broker: a write the policy denies, or one a person is asked to approve first, or one
// refused for its text, asks nothing of the connector -- only a write made now does.
function writingBroker(write: "allow" | "deny" | "require_approval") {
  const runs: string[][] = [];
  const config = { binaries: { az: "az", gh: "gh" }, controlHome: "/tmp/control", sourceEnv: {}, governance: { deployment: "single" }, data: { home: "/tmp/home", azure: "/tmp/azure", control: "/tmp/control" } } as unknown as AppConfig;
  const process = { run: async (_file: string, args: string[]) => (runs.push(args), { code: 0, signal: null, stdout: "{}", stderr: "", timedOut: false, truncated: false, spawnError: null }) } as unknown as ProcessPort;
  const grants = { live: async () => new Map([["github", { repositories: null, write: true, grantedAt: "2026-11-22T00:00:00.000Z" }]]) } as unknown as ConnectionGrantStore;
  const policy = { decide: async (_ctx: unknown, ask: { action: string }) => ({ verdict: ask.action === "connector.write" ? write : "allow", reasonCodes: ["RULE_MATCHED"], decisionId: "dec-w", fingerprint: "fp-w" }) } as unknown as PolicyService;
  const approvals = { request: async () => ({ id: "apr-1" }) } as unknown as ApprovalService;
  return { broker: new ConnectorBroker(config, process, grants, policy, new ConnectorWrites(config, process, policy, approvals)), runs };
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
  assert.deepEqual(written.uses, ["connector:github"]);
  assert.equal(refused.uses, undefined, "the call refused beside it asked nothing");
});

test("github_create_pull_request checks grant scope and tool.connector policy before proposing a pull_request write", async () => {
  const proposed: unknown[] = [];
  const config = { binaries: { az: "az", gh: "gh" }, controlHome: "/tmp/control", sourceEnv: {}, governance: { deployment: "single" }, data: { home: "/tmp/home", azure: "/tmp/azure" } } as unknown as AppConfig;
  const process = { run: async () => ({ code: 0, signal: null, stdout: "{}", stderr: "", timedOut: false, truncated: false, spawnError: null }) } as unknown as ProcessPort;
  const grants = {
    live: async () => new Map([["github", { repositories: [{ owner: "octo", project: null, name: "toolkit" }], write: true, grantedAt: "2026-11-22T00:00:00.000Z" }]]),
  } as unknown as ConnectionGrantStore;
  const policy = { decide: async () => ({ verdict: "allow", reasonCodes: ["RULE_MATCHED"], decisionId: "dec-pr" }) } as unknown as PolicyService;
  const writes = { propose: async (_ctx: unknown, w: unknown) => (proposed.push(w), { text: "proposed pr", isError: false }) } as unknown as ConnectorWrites;
  const broker = new ConnectorBroker(config, process, grants, policy, writes);
  const tools = await broker.tools("acct", "emp");
  assert.ok(tools.some((t) => t.name === "github_create_pull_request"));
  const denied = await broker.call({} as GovernanceContext, "acct", "emp", "github_create_pull_request", {
    repository: "octo/other",
    headBranch: "orbit/feat",
    title: "Add feature",
    patch: "diff --git a/a.txt b/a.txt\n",
  });
  assert.equal(denied.isError, true);
  assert.match(denied.text, /not among the repositories/);
  const ok = await broker.call({} as GovernanceContext, "acct", "emp", "github_create_pull_request", {
    repository: "octo/toolkit",
    headBranch: "orbit/feat",
    baseBranch: "main",
    title: "Add feature",
    body: "Details",
    patch: "diff --git a/a.txt b/a.txt\n",
    draft: true,
  });
  assert.deepEqual([ok.isError, ok.text], [false, "proposed pr"]);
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
