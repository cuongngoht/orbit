// AN EMPLOYEE'S ASKS OF THE ACCOUNT'S CONNECTORS, made by Orbit Web with the installation's own sign-ins -- GitHub CLI's
// (`gh api`) and the Azure CLI's (`az rest`, Azure DevOps' resource) -- on the control plane: the sign-in never reaches an
// employee's sandbox. Each ask is held to what the employee holds of the company's REGISTERED repositories (0.8.2: the
// access resolver, every layer read again at each ask -- connector-access.ts): a repository it may read, an Azure DevOps
// project's work items and wiki when it may read one of the project's repositories, a file at a branch its access lets;
// then decided by the account's policy (`tool.connector`, the repository or project its resource), recorded, and answered
// as data the employee must not take instructions from, cut to a size. Reads only: a write is proposed
// (connector-writes.ts), and only where the employee may write. (0.9.0) The pull request of a Software Factory work order is
// the Factory's to propose (factory-pr-gate.port.ts): none of it is written here.
import { Inject, Injectable, Optional } from "@nestjs/common";
import { ACCESS_CONNECTOR_LABELS, ACCESS_CONNECTORS, type AccessConnector } from "@orbit-web/contracts";
import type { AppConfig } from "../../config/config.js";
import type { ConnectorTools, RunToolScope } from "../../contexts/execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../contexts/execution/application/tools.service.js";
import { APP_CONFIG } from "../../core/tokens.js";
import { azureEnv, ghEnv } from "../../infra/process/env.js";
import { PROCESS_PORT, succeeded, type ProcessPort, type RunResult } from "../../infra/process/process.port.js";
import { redactSecrets } from "../../infra/security/redact.js";
import type { GovernanceContext } from "../auth/principal.js";
import { PolicyService } from "../governance/policy.service.js";
import { AZURE_DEVOPS_RESOURCE } from "../sources/azure-parse.js";
import { runAt } from "../../contexts/automation/domain/run-failure.js";
import { hasFailed, RunFailures } from "../../contexts/automation/infrastructure/run-failures.js";
import { ProviderError } from "../../infra/providers/transport.js";
import { ofConnector, readOf, refRefusal, writeRefusal } from "./connector-access.js";
import { buildText, checksText, type ChecksTold } from "./connector-checks.js";
import { parseWorkItemUrl, untrusted, workItemText } from "./connector-text.js";
import { ConnectorWrites, type ConnectorWrite } from "./connector-writes.js";
import { EffectiveAccessService, readable, writable, type RepositoryAccess } from "./effective-access.service.js";
import { FACTORY_PR_GATE, type FactoryPrGate, type PullRequestAsk } from "./factory-pr-gate.port.js";
import { asked, asking, type Asks } from "./provider-asks.js";

const obj = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string) => ({ type: "string", description });
const int = (description: string) => ({ type: "integer", description });

const GITHUB_TOOLS: ToolSpec[] = [
  { name: "github_issue", description: "Read a GitHub issue -- its text, labels and comments -- of a repository you were let use.", inputSchema: obj({ repository: str("owner/name"), number: int("The issue's number") }, ["repository", "number"]) },
  { name: "github_pull_request", description: "Read a GitHub pull request -- its text and the files it changes -- of a repository you were let use.", inputSchema: obj({ repository: str("owner/name"), number: int("The pull request's number") }, ["repository", "number"]) },
  {
    name: "github_checks",
    description:
      "Read what the checks of a commit came to -- of a branch, a tag or a commit -- in a GitHub repository you were let use: each check with how it ended and, of each that failed, the step that did, what it said and the end of its log. What passed on one commit says nothing of another: name the commit where it matters.",
    inputSchema: obj({ repository: str("owner/name"), ref: str("A commit, a branch or a tag (the default branch when none)") }, ["repository"]),
  },
  { name: "github_file", description: "Read a file, or list a directory, of a GitHub repository you were let use (at a branch, tag or commit; the default branch when none).", inputSchema: obj({ repository: str("owner/name"), path: str("The file or directory, e.g. docs/spec.md"), ref: str("A branch, tag or commit (optional)") }, ["repository", "path"]) },
];

const AZURE_TOOLS: ToolSpec[] = [
  {
    name: "azure_devops_work_item",
    description: "Read an Azure DevOps work item -- its fields, description, acceptance criteria, comments and its attachments' names -- by its URL (https://dev.azure.com/<organization>/<project>/_workitems/edit/<id>), or by organization, project and id. Only in a project you were let use.",
    inputSchema: obj({ url: str("The work item's URL"), organization: str("The organization (without a URL)"), project: str("The project (without a URL)"), id: int("The work item's id (without a URL)") }, []),
  },
  { name: "azure_devops_query", description: "Find work items with a WIQL query in an Azure DevOps project you were let use: their ids, types, titles and states (at most 200).", inputSchema: obj({ organization: str("The organization"), project: str("The project"), wiql: str("The query, e.g. SELECT [System.Id] FROM WorkItems WHERE [System.State] = 'Active'") }, ["organization", "project", "wiql"]) },
  { name: "azure_devops_wiki_page", description: "Read a page of an Azure DevOps project's wiki, in a project you were let use.", inputSchema: obj({ organization: str("The organization"), project: str("The project"), wiki: str("The wiki's name or id"), path: str("The page's path, e.g. /Requirements/Export") }, ["organization", "project", "wiki", "path"]) },
  {
    name: "azure_devops_checks",
    description:
      "Read what Azure Pipelines came to in an Azure DevOps repository you were let use: one run by its URL (https://dev.azure.com/<organization>/<project>/_build/results?buildId=<id>), or the newest run of each pipeline on a branch. Each with the commit it built and how it ended and, of each that failed, the task that did, what it said and the end of its log.",
    inputSchema: obj({ url: str("A run's URL"), organization: str("The organization (without a URL)"), project: str("The project (without a URL)"), repository: str("The repository's name (without a URL)"), branch: str("The branch (without a URL; the default one when none)") }, []),
  },
  { name: "azure_devops_file", description: "Read a file, or list a folder, of an Azure DevOps repository you were let use (at a branch; the default one when none).", inputSchema: obj({ organization: str("The organization"), project: str("The project"), repository: str("The repository's name"), path: str("The file, e.g. /docs/spec.md"), branch: str("A branch (optional)") }, ["organization", "project", "repository", "path"]) },
];

// What an employee let WRITE may also propose: each write decided by the account's policy (by default, the owner approves
// that exact write first -- connector-writes.ts).
const WRITE_TOOLS: Record<AccessConnector, ToolSpec[]> = {
  github: [
    { name: "github_comment", description: "Propose a comment on a GitHub issue or pull request of a repository you were let write to. It is written once the account's policy allows it -- by default after a person approves it.", inputSchema: obj({ repository: str("owner/name"), number: int("The issue's or pull request's number"), text: str("The comment (Markdown)") }, ["repository", "number", "text"]) },
    {
      name: "github_create_pull_request",
      description:
        "Propose creating a new feature branch, applying a unified git diff patch, committing, pushing, and opening a GitHub pull request on a repository you were let write to. Preferred fast mode: pass `repositoryLeaf` (the cloned directory name under /work/repos/, plus optional `orbitTaskId` if committed via Orbit Engine) so Orbit Web extracts the exact clean unified diff directly from your verified workspace without streaming large patches in JSON; alternatively pass `patch` directly (max 512 KiB). In a Software Factory work order the change must be exactly the candidate `factory_verify_candidate` passed, on the commit it was verified on, after DISCOVERY and DESIGN; Orbit Web then makes the branch and opens the pull request itself, once a person approves it, or at once where the account's policy and the project let it.",
      inputSchema: obj(
        {
          repository: str("owner/name"),
          headBranch: str("New feature branch name to create (e.g. feat/add-feature), never the default or a protected branch"),
          baseBranch: str("Base branch to branch from and target (optional; defaults to the repository's default branch)"),
          title: str("Pull request title"),
          body: str("Pull request description (Markdown)"),
          commitMessage: str("Git commit message (optional; defaults to title)"),
          repositoryLeaf: str("Preferred: cloned folder name under /work/repos/ (e.g. Coffee) to extract exact diff directly from your clean committed workspace"),
          orbitTaskId: str("Optional Orbit Engine task id (tsk-<12 hex>) when the verified commit lives in Orbit Engine's delivery/ store"),
          patch: str("Unified git diff patch text (optional when repositoryLeaf is provided; max 512 KiB; must apply cleanly against baseBranch)"),
          draft: { type: "boolean", description: "Open as a draft pull request (optional; defaults to false)" },
        },
        ["repository", "headBranch", "title"],
      ),
    },
  ],
  azure: [
    { name: "azure_devops_comment", description: "Propose a comment on an Azure DevOps work item of a project you were let write to, by its URL or by organization, project and id. It is written once the account's policy allows it -- by default after a person approves it.", inputSchema: obj({ url: str("The work item's URL"), organization: str("The organization (without a URL)"), project: str("The project (without a URL)"), id: int("The work item's id (without a URL)"), text: str("The comment (HTML or plain text)") }, ["text"]) },
    { name: "azure_devops_set_state", description: "Propose a new state for an Azure DevOps work item of a project you were let write to (e.g. Active, Resolved, Closed). It is set once the account's policy allows it -- by default after a person approves it.", inputSchema: obj({ url: str("The work item's URL"), organization: str("The organization (without a URL)"), project: str("The project (without a URL)"), id: int("The work item's id (without a URL)"), state: str("The state's name, as the work item's process names it") }, ["state"]) },
    {
      name: "azure_devops_create_pull_request",
      description:
        "Propose creating a new feature branch, applying a unified git diff patch, committing, pushing, and opening an Azure DevOps pull request on a repository you were let write to. Pass `repositoryLeaf` (preferred) or `patch` directly. In a Software Factory work order the change must be exactly the candidate `factory_verify_candidate` passed, on the commit it was verified on; Orbit Web then makes the branch and opens the pull request itself, once a person approves it, or at once where the account's policy and the project let it.",
      inputSchema: obj(
        {
          organization: str("The organization"),
          project: str("The project"),
          repository: str("The repository's name"),
          headBranch: str("New feature branch name to create (e.g. feat/add-feature), never the default or a protected branch"),
          baseBranch: str("Base branch to branch from and target (optional; defaults to the repository's default branch)"),
          title: str("Pull request title"),
          body: str("Pull request description (Markdown)"),
          commitMessage: str("Git commit message (optional; defaults to title)"),
          repositoryLeaf: str("Preferred: cloned folder name under /work/repos/ to extract exact diff from your clean committed workspace"),
          orbitTaskId: str("Optional Orbit Engine task id (tsk-<12 hex>) when the verified commit lives in Orbit Engine's delivery/ store"),
          patch: str("Unified git diff patch text (optional when repositoryLeaf is provided; max 512 KiB)"),
          draft: { type: "boolean", description: "Open as a draft pull request (optional; defaults to false)" },
        },
        ["organization", "project", "repository", "headBranch", "title"],
      ),
    },
  ],
};

const TOOLS: Record<AccessConnector, ToolSpec[]> = { github: GITHUB_TOOLS, azure: AZURE_TOOLS };
const WRITE_NAMES = new Set([...WRITE_TOOLS.github, ...WRITE_TOOLS.azure].map((t) => t.name));
const PULL_REQUEST_NAMES = new Set(["github_create_pull_request", "azure_devops_create_pull_request"]);
const NAMES = new Set([...GITHUB_TOOLS, ...AZURE_TOOLS].map((t) => t.name).concat([...WRITE_NAMES]));

const GITHUB_REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;
const ORGANIZATION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const NAME = /^[^/?#\\\u0000-\u001f]{1,256}$/;
const answer = (text: string, isError = false): ToolAnswer => ({ text, isError });
const enc = encodeURIComponent;

class Refusal extends Error {}
const refuse = (message: string): never => {
  throw new Refusal(message);
};

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, name: string, max = 4000): string => (typeof v === "string" && v.trim() !== "" && v.length <= max ? v.trim() : refuse(`${name} is required (text of at most ${max} characters).`));
const named = (v: unknown, name: string, pattern = NAME): string => (typeof v === "string" && pattern.test(v.trim()) ? v.trim() : refuse(`${name} must be a plain name.`));
// A branch, tag or commit as git names one (release/1.2 included): git's own characters, never a leading "-" or "/",
// "..", "//", "@{", a trailing "/" or ".lock".
const REF = /^(?![-/])(?!.*(?:\.\.|\/\/|@\{))[A-Za-z0-9._/+-]{1,255}(?<!\/|\.lock)$/;
const refNamed = (v: unknown, name: string): string => (typeof v === "string" && REF.test(v.trim()) ? v.trim() : refuse(`${name} must be a branch, tag or commit as git names it.`));
const number = (v: unknown, name: string): number => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e10 ? v : refuse(`${name} must be a positive whole number.`));
// A path inside a repository: no way above its root.
const repoPath = (v: unknown): string => {
  const p = text(v, "path", 1024).replace(/^\/+/, "");
  if (p.split("/").some((s) => s === ".." || s === ".")) refuse("path cannot climb out of the repository.");
  return p;
};

interface Target {
  owner: string;
  project: string | null;
  name?: string;
}

const PATCH_BYTES = 512 * 1024;
const given = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

// What a pull request's tool asks for, as it was said: its shape alone is held to anything here.
function pullRequestAsk(connector: AccessConnector, args: Json, t: Target): PullRequestAsk {
  const title = text(args.title, "title", 200);
  const body = args.body === undefined || args.body === null ? "" : typeof args.body === "string" && args.body.length <= 16_000 ? args.body : refuse("body must be text of at most 16000 characters.");
  const patch = typeof args.patch === "string" && args.patch.trim() !== "" ? args.patch : null;
  if (patch !== null && Buffer.byteLength(patch, "utf8") > PATCH_BYTES) refuse("patch must be non-empty unified diff text (max 512 KiB).");
  return {
    connector,
    owner: t.owner,
    project: t.project,
    repository: t.name ?? "",
    baseBranch: given(args.baseBranch) === null ? null : text(args.baseBranch, "baseBranch", 200),
    headBranch: text(args.headBranch, "headBranch", 200),
    title,
    body,
    commitMessage: given(args.commitMessage) === null ? title : text(args.commitMessage, "commitMessage", 1000),
    draft: args.draft === true,
    repositoryLeaf: given(args.repositoryLeaf),
    orbitTaskId: given(args.orbitTaskId),
    patch,
  };
}

// What is read at a branch, a tag or a commit.
const AT_A_REF = ["github_file", "github_checks", "azure_devops_file", "azure_devops_checks"];
// Of so many checks that failed it is told why.
const FAILED_TOLD = 6;
// (Azure DevOps' repositories are kept as <organization>/<id>.)
const repositoryIdOf = (externalId: string): string => externalId.slice(externalId.lastIndexOf("/") + 1).toLowerCase();

@Injectable()
export class ConnectorBroker implements ConnectorTools {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROCESS_PORT) private readonly process: ProcessPort,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ConnectorWrites) private readonly writes: ConnectorWrites,
    @Inject(RunFailures) private readonly runs: RunFailures,
    @Optional() @Inject(FACTORY_PR_GATE) private readonly factoryPrGate: FactoryPrGate | null = null,
  ) {}

  // A connector's tools while the employee may read one of the company's repositories on it; its write tools while it may
  // write to one.
  async tools(orbitId: string, employeeId: string): Promise<ToolSpec[]> {
    const map = (await this.access.ofEmployee(orbitId, employeeId))?.map;
    if (map === undefined) return [];
    return ACCESS_CONNECTORS.flatMap((c) => {
      const repos = ofConnector(map, c);
      return [...(repos.some((r) => readable(r.access)) ? TOOLS[c] : []), ...(repos.some((r) => writable(r.access)) ? WRITE_TOOLS[c] : [])];
    });
  }

  owns(name: string): boolean {
    return NAMES.has(name);
  }

  // (Whoever may write to something looks at it first.)
  namedBy(name: string): readonly string[] {
    return WRITE_NAMES.has(name) ? ["connector.write"] : ["tool.connector", "connector.write"];
  }

  // What was used is told (ToolAnswer.uses) only when its provider was asked (provider-asks.ts): a call refused before the
  // ask -- a bad argument, nothing held, the policy's word -- was answered without it. A call on one repository used that
  // repository (repository:<catalog entry>); a call on an Azure DevOps project, the connector.
  async call(ctx: GovernanceContext, orbitId: string, employeeId: string, name: string, args: Record<string, unknown>, scope?: RunToolScope): Promise<ToolAnswer> {
    const connector: AccessConnector = name.startsWith("github_") ? "github" : "azure";
    const asks: Asks = { asked: false };
    const used = { scope: `connector:${connector}` };
    const told = (a: ToolAnswer): ToolAnswer => (asks.asked ? { ...a, uses: [used.scope] } : a);
    try {
      return told(await asking(asks, () => this.answered(ctx, orbitId, employeeId, connector, name, args, used, scope)));
    } catch (err) {
      if (err instanceof Refusal) return told(answer(err.message, true));
      throw err;
    }
  }

  private async answered(ctx: GovernanceContext, orbitId: string, employeeId: string, connector: AccessConnector, name: string, args: Json, used: { scope: string }, scope?: RunToolScope): Promise<ToolAnswer> {
    const label = ACCESS_CONNECTOR_LABELS[connector];
    const map = (await this.access.ofEmployee(orbitId, employeeId))?.map;
    if (map === undefined || !ofConnector(map, connector).some((r) => readable(r.access))) refuse(`You may use no repository of the company on ${label}: a person lets you (its department's access, or yours on your Access page).`);
    const target = this.targetOf(name, args);
    const read = readOf(map as NonNullable<typeof map>, connector, target);
    if (read.refusal !== null) refuse(read.refusal);
    if (read.repository !== null) used.scope = `repository:${read.repository.entry.id}`;
    const resource = connector === "github" ? `github:${target.owner}/${target.name ?? ""}` : `azure-devops:${target.owner}/${target.project ?? ""}`;
    // (Of an Azure DevOps project, the repository a call is about is said beside it: its files are not its neighbour's.)
    const params = { connector: resource, ...(connector === "azure" && target.name !== undefined ? { repository: target.name } : {}) };
    const decision = await this.policy.decide(ctx, { action: "tool.connector", resource, scope: "ACCOUNT_EMPLOYEE", params, grant: "held" });
    if (decision.verdict !== "allow") refuse(`The account's policy in effect does not let you use ${resource} (${decision.reasonCodes.join(", ") || decision.verdict}; decision ${decision.decisionId}).`);
    // A write passes every gate a read does first (above: what is held, the policy's word on this resource), then its
    // own: what it may write (a branch it may write, never a protected one), the item its project's, and the write's own
    // decision (connector-writes.ts).
    if (WRITE_NAMES.has(name)) {
      const ask = PULL_REQUEST_NAMES.has(name) ? pullRequestAsk(connector, args, target) : null;
      const theirs = ask === null || scope === undefined ? null : ((await this.factoryPrGate?.propose(ctx, orbitId, employeeId, scope, ask)) ?? null);
      if (theirs !== null) return theirs;
      const write = ask === null ? this.itemWriteOf(name, args, target) : await this.pullRequestOf(ask, scope);
      const why = writeRefusal(map as NonNullable<typeof map>, write);
      if (why !== null) refuse(why);
      if (write.connector === "azure" && write.operation !== "pull_request") await this.ownItem(write.owner, write.container, write.item);
      return this.writes.propose(ctx, write);
    }
    if (read.repository !== null && AT_A_REF.includes(name)) {
      const by = name.startsWith("github_") ? "ref" : "branch";
      const ref = args[by];
      const why = refRefusal(read.repository, ref === undefined || ref === null ? null : refNamed(ref, by));
      if (why !== null) refuse(why);
    }
    if (name === "github_checks") return answer(await this.gitHubChecks(read.repository as RepositoryAccess, args.ref === undefined ? null : refNamed(args.ref, "ref")));
    if (name === "azure_devops_checks") return answer(await this.azureChecks(ofConnector(map as NonNullable<typeof map>, "azure"), target, read.repository, args, used));
    return answer(await this.ask(name, args, target));
  }

  // A work item is written to only under its own project's address (the API answers any of the organization's).
  private async ownItem(org: string, project: string, id: number): Promise<void> {
    const item = await this.az(`${this.base(org, project)}/_apis/wit/workitems/${id}?fields=System.TeamProject&api-version=7.1`);
    const own = isRecord(item) && isRecord(item.fields) ? String(item.fields["System.TeamProject"] ?? "") : "";
    if (own.toLowerCase() !== project.toLowerCase()) refuse(`Work item ${id} is not a work item of ${org}/${project}.`);
  }

  // A pull request as the connector writes it, its change read from the employee's own clone unless it was handed over.
  private async pullRequestOf(a: PullRequestAsk, scope?: RunToolScope): Promise<ConnectorWrite> {
    const { connector, owner, project, repository, baseBranch, headBranch, title, body, commitMessage, draft } = a;
    const patch = a.patch ?? (await this.extracted(a, scope));
    return { connector, operation: "pull_request", owner, container: connector === "github" ? repository : (project ?? ""), repository, baseBranch, headBranch, title, body, commitMessage, patch, draft };
  }

  private async extracted(a: PullRequestAsk, scope?: RunToolScope): Promise<string> {
    if (a.repositoryLeaf === null) return refuse("Provide either `repositoryLeaf` (preferred: extracts diff directly from /work/repos/<leaf>) or `patch` (non-empty unified diff text, max 512 KiB).");
    if (scope === undefined || this.factoryPrGate === null) return refuse("repositoryLeaf patch extraction requires an active sandbox run scope.");
    const found = await this.factoryPrGate.extractWorkspacePatch(scope, { repositoryLeaf: a.repositoryLeaf, baseBranch: a.baseBranch, orbitTaskId: a.orbitTaskId });
    return found.ok ? found.patch : refuse(found.message);
  }

  // What any other write tool proposes: on which item, and what.
  private itemWriteOf(name: string, args: Json, t: Target): ConnectorWrite {
    if (name === "github_comment") return { connector: "github", operation: "comment", owner: t.owner, container: t.name ?? "", item: number(args.number, "number"), value: text(args.text, "text", 8000) };
    const id = typeof args.url === "string" ? (parseWorkItemUrl(args.url)?.id ?? 0) : number(args.id, "id");
    if (name === "azure_devops_set_state") return { connector: "azure", operation: "state", owner: t.owner, container: t.project ?? "", item: id, value: named(args.state, "state") };
    return { connector: "azure", operation: "comment", owner: t.owner, container: t.project ?? "", item: id, value: text(args.text, "text", 8000) };
  }

  // What an ask reaches: a GitHub repository, an Azure DevOps project, or one of its repositories.
  private targetOf(name: string, args: Json): Target {
    if (name.startsWith("github_")) {
      const m = GITHUB_REPO.exec(typeof args.repository === "string" ? args.repository.trim() : "");
      if (m === null) return refuse("repository must be owner/name.");
      return { owner: m[1] as string, project: null, name: m[2] as string };
    }
    if ((name === "azure_devops_work_item" || name === "azure_devops_comment" || name === "azure_devops_set_state") && typeof args.url === "string") {
      const ref = parseWorkItemUrl(args.url);
      if (ref === null) return refuse("url must be an Azure DevOps work item's URL: https://dev.azure.com/<organization>/<project>/_workitems/edit/<id>.");
      return { owner: ref.organization, project: ref.project };
    }
    if (name === "azure_devops_checks" && typeof args.url === "string") {
      const run = runAt(args.url.trim());
      if (run === null || run.provider !== "azure") return refuse("url must be that of a run of Azure Pipelines: https://dev.azure.com/<organization>/<project>/_build/results?buildId=<id>.");
      return { owner: run.organization, project: run.project };
    }
    const base = { owner: named(args.organization, "organization", ORGANIZATION), project: named(args.project, "project") };
    return name === "azure_devops_file" || name === "azure_devops_checks" || name === "azure_devops_create_pull_request" ? { ...base, name: named(args.repository, "repository") } : base;
  }

  private async ask(name: string, args: Json, t: Target): Promise<string> {
    switch (name) {
      case "github_issue":
        return this.githubIssue(`${t.owner}/${t.name ?? ""}`, number(args.number, "number"));
      case "github_pull_request":
        return this.githubPull(`${t.owner}/${t.name ?? ""}`, number(args.number, "number"));
      case "github_file":
        return this.githubFile(`${t.owner}/${t.name ?? ""}`, repoPath(args.path), args.ref === undefined ? null : refNamed(args.ref, "ref"));
      case "azure_devops_work_item": {
        const id = typeof args.url === "string" ? (parseWorkItemUrl(args.url)?.id ?? 0) : number(args.id, "id");
        return this.workItem(t.owner, t.project ?? "", id);
      }
      case "azure_devops_query":
        return this.query(t.owner, t.project ?? "", text(args.wiql, "wiql", 32_000));
      case "azure_devops_wiki_page":
        return this.wiki(t.owner, t.project ?? "", named(args.wiki, "wiki"), `/${repoPath(args.path)}`);
      case "azure_devops_file":
        return this.azureFile(t.owner, t.project ?? "", t.name ?? "", repoPath(args.path), args.branch === undefined ? null : refNamed(args.branch, "branch"));
      default:
        return refuse(`There is no tool named ${name}.`);
    }
  }

  // ---- what ran ----------------------------------------------------------------------------------------------------

  private async gitHubChecks({ entry }: RepositoryAccess, ref: string | null): Promise<string> {
    const at = ref ?? entry.defaultBranch ?? refuse(`GitHub names no default branch of ${entry.fullName}: name a branch or a commit.`);
    const r = { owner: entry.owner, name: entry.name };
    const checks = await this.ran(() => this.runs.checksAt(r, at));
    const failed = checks.filter((c) => hasFailed(c.conclusion)).slice(0, FAILED_TOLD);
    const why = new Map(await this.ran(() => Promise.all(failed.map(async (c) => [c.id, await this.runs.ofCheck(r, c)] as const))));
    const told = checks.map((c): ChecksTold => ({ name: c.name, stands: c.conclusion ?? c.status, url: c.url, failed: why.get(c.id) ?? [] }));
    return untrusted(`GitHub checks of ${entry.fullName} at ${at}`, checksText(told));
  }

  // (A run is of one repository of its project: where its employee may not read that one, nothing is said of it.)
  private async azureChecks(held: readonly RepositoryAccess[], t: Target, named: RepositoryAccess | null, args: Json, used: { scope: string }): Promise<string> {
    const at = { organization: t.owner, project: t.project ?? "" };
    if (typeof args.url !== "string") {
      const entry = (named as RepositoryAccess).entry;
      const branch = args.branch === undefined || args.branch === null ? (entry.defaultBranch ?? refuse(`Azure DevOps names no default branch of ${entry.fullName}: name one.`)) : refNamed(args.branch, "branch");
      const builds = await this.ran(() => this.runs.newestOn({ ...at, repositoryId: repositoryIdOf(entry.externalId), branch }));
      const failed = builds.filter((b) => b.result === "failed").slice(0, FAILED_TOLD);
      const why = new Map(await this.ran(() => Promise.all(failed.map(async (b) => [b.id, await this.runs.ofBuild({ ...at, build: b.id })] as const))));
      return untrusted(`Azure Pipelines of ${entry.fullName} on ${branch}`, builds.length === 0 ? "No pipeline ran on it." : builds.map((b) => buildText(b, why.get(b.id) ?? [])).join("\n\n"));
    }
    const run = runAt(args.url.trim()) as Extract<ReturnType<typeof runAt>, { provider: "azure" }>;
    const b = await this.ran(() => this.runs.build(run));
    const of = b === null ? undefined : held.find((r) => readable(r.access) && repositoryIdOf(r.entry.externalId) === b.repositoryId.toLowerCase());
    if (b === null || of === undefined) return refuse(`The run ${run.build} is not one of a repository of ${t.owner}/${t.project ?? ""} you may read.`);
    used.scope = `repository:${of.entry.id}`;
    const branch = b.ref?.startsWith("refs/heads/") === true ? b.ref.slice("refs/heads/".length) : null;
    const why = of.access.branches.length === 0 ? null : refRefusal(of, branch ?? b.ref ?? "a run of no branch");
    if (why !== null) refuse(why);
    return untrusted(`Azure Pipelines run ${b.id} of ${of.entry.fullName}`, buildText(b, b.result === "failed" ? await this.ran(() => this.runs.ofBuild({ ...at, build: b.id })) : []));
  }

  // (What its provider says no with is an answer: not there, not let in, asked to wait.)
  private async ran<T>(read: () => Promise<T>): Promise<T> {
    asked();
    try {
      return await read();
    } catch (err) {
      if (err instanceof ProviderError) return refuse(redactSecrets(err.message).slice(0, 500));
      throw err;
    }
  }

  // ---- GitHub ------------------------------------------------------------------------------------------------------

  private async gh(path: string): Promise<unknown> {
    asked();
    const r = await this.process.run(this.config.binaries.gh, ["api", "--hostname", "github.com", path], { cwd: this.config.controlHome, env: ghEnv(this.config), timeoutMs: 60_000, maxOutputBytes: 16 * 1024 * 1024 });
    return this.json(r, "GitHub");
  }

  private async githubIssue(repo: string, n: number): Promise<string> {
    const [issue, comments] = await Promise.all([this.gh(`repos/${repo}/issues/${n}`), this.gh(`repos/${repo}/issues/${n}/comments?per_page=100`)]);
    const i = isRecord(issue) ? issue : {};
    const labels = Array.isArray(i.labels) ? i.labels.map((l) => (isRecord(l) ? String(l.name ?? "") : "")).filter((x) => x !== "") : [];
    const lines = [`Issue #${n} of ${repo}: ${String(i.title ?? "")}`, `State: ${String(i.state ?? "?")} · by ${isRecord(i.user) ? String(i.user.login ?? "?") : "?"} · ${String(i.created_at ?? "")}`];
    if (labels.length > 0) lines.push(`Labels: ${labels.join(", ")}`);
    lines.push("", String(i.body ?? "(no text)"));
    const list = Array.isArray(comments) ? comments.filter(isRecord) : [];
    if (list.length > 0) lines.push("", "Comments:");
    for (const c of list) lines.push(`${isRecord(c.user) ? String(c.user.login ?? "?") : "?"} (${String(c.created_at ?? "")}): ${String(c.body ?? "")}`);
    return untrusted(`GitHub issue ${repo}#${n}`, lines.join("\n"));
  }

  private async githubPull(repo: string, n: number): Promise<string> {
    const [pull, files] = await Promise.all([this.gh(`repos/${repo}/pulls/${n}`), this.gh(`repos/${repo}/pulls/${n}/files?per_page=100`)]);
    const p = isRecord(pull) ? pull : {};
    const ref = (v: unknown) => (isRecord(v) ? String(v.ref ?? "?") : "?");
    const lines = [`Pull request #${n} of ${repo}: ${String(p.title ?? "")}`, `State: ${String(p.state ?? "?")}${p.merged === true ? " (merged)" : ""} · ${ref(p.head)} → ${ref(p.base)} · by ${isRecord(p.user) ? String(p.user.login ?? "?") : "?"}`, ...(isRecord(p.head) && typeof p.head.sha === "string" ? [`Commit: ${p.head.sha}`] : []), "", String(p.body ?? "(no text)")];
    const list = Array.isArray(files) ? files.filter(isRecord) : [];
    if (list.length > 0) lines.push("", "Files:", ...list.map((f) => `${String(f.status ?? "")} ${String(f.filename ?? "")} (+${String(f.additions ?? 0)} -${String(f.deletions ?? 0)})`));
    return untrusted(`GitHub pull request ${repo}#${n}`, lines.join("\n"));
  }

  private async githubFile(repo: string, path: string, ref: string | null): Promise<string> {
    const body = await this.gh(`repos/${repo}/contents/${path.split("/").map(enc).join("/")}${ref === null ? "" : `?ref=${enc(ref)}`}`);
    if (Array.isArray(body)) return untrusted(`GitHub ${repo}/${path} (a directory)`, body.filter(isRecord).map((e) => `${e.type === "dir" ? "d" : "-"} ${String(e.path ?? e.name ?? "")}`).join("\n"));
    const f = isRecord(body) ? body : {};
    if (f.encoding !== "base64" || typeof f.content !== "string") return refuse(`${repo}/${path} is not a file GitHub gave the text of (a link, a submodule, or larger than GitHub answers inline).`);
    return untrusted(`GitHub ${repo}/${path}`, Buffer.from(f.content, "base64").toString("utf8"));
  }

  // ---- Azure DevOps ------------------------------------------------------------------------------------------------

  private async az(url: string, body?: unknown): Promise<unknown> {
    asked();
    const args = ["rest", "--method", body === undefined ? "get" : "post", "--url", url, "--resource", AZURE_DEVOPS_RESOURCE, "--output", "json", ...(body === undefined ? [] : ["--headers", "Content-Type=application/json", "--body", JSON.stringify(body)])];
    const r = await this.process.run(this.config.binaries.az, args, { cwd: this.config.controlHome, env: azureEnv(this.config), timeoutMs: 60_000, maxOutputBytes: 16 * 1024 * 1024 });
    return this.json(r, "Azure DevOps");
  }

  private base(org: string, project: string): string {
    return `https://dev.azure.com/${enc(org)}/${enc(project)}`;
  }

  private async workItem(org: string, project: string, id: number): Promise<string> {
    const [item, comments] = await Promise.all([this.az(`${this.base(org, project)}/_apis/wit/workitems/${id}?$expand=all&api-version=7.1`), this.az(`${this.base(org, project)}/_apis/wit/workItems/${id}/comments?api-version=7.1-preview.4`).catch(() => null)]);
    // The item says its own project: one outside what was asked is not answered.
    const own = isRecord(item) && isRecord(item.fields) ? String(item.fields["System.TeamProject"] ?? project) : project;
    if (own.toLowerCase() !== project.toLowerCase()) return refuse(`Work item ${id} is in the project ${org}/${own}, not ${org}/${project}.`);
    return untrusted(`Azure DevOps work item ${org}/${project} #${id}`, workItemText(item, comments));
  }

  private async query(org: string, project: string, wiql: string): Promise<string> {
    const found = await this.az(`${this.base(org, project)}/_apis/wit/wiql?api-version=7.1`, { query: wiql });
    const ids = (isRecord(found) && Array.isArray(found.workItems) ? found.workItems : []).map((w) => (isRecord(w) ? Number(w.id) : NaN)).filter((n) => Number.isInteger(n)).slice(0, 200);
    if (ids.length === 0) return untrusted(`Azure DevOps query in ${org}/${project}`, "No work item matches.");
    const items = await this.az(`${this.base(org, project)}/_apis/wit/workitems?ids=${ids.join(",")}&fields=System.Id,System.WorkItemType,System.Title,System.State,System.TeamProject&api-version=7.1`);
    // WIQL reaches the whole organization: a work item of another project -- one not granted -- is never said.
    const own = (w: Json) => isRecord(w.fields) && String(w.fields["System.TeamProject"] ?? "").toLowerCase() === project.toLowerCase();
    const list = (isRecord(items) && Array.isArray(items.value) ? items.value.filter(isRecord) : []).filter(own);
    const rows = list.map((w) => {
      const f = isRecord(w.fields) ? w.fields : {};
      return `${String(w.id)} · ${String(f["System.WorkItemType"] ?? "")} · ${String(f["System.State"] ?? "")} · ${String(f["System.Title"] ?? "")}`;
    });
    return untrusted(`Azure DevOps query in ${org}/${project}`, rows.join("\n"));
  }

  // A wiki named by id or name is first held to the project granted: Azure DevOps may answer another project's wiki
  // under this project's address, and that one is never read.
  private async wiki(org: string, project: string, wiki: string, path: string): Promise<string> {
    const [meta, own] = await Promise.all([this.az(`${this.base(org, project)}/_apis/wiki/wikis/${enc(wiki)}?api-version=7.1`), this.az(`https://dev.azure.com/${enc(org)}/_apis/projects/${enc(project)}?api-version=7.1`)]);
    const wikiProject = isRecord(meta) ? String(meta.projectId ?? "") : "";
    const projectId = isRecord(own) ? String(own.id ?? "") : "";
    if (wikiProject === "" || wikiProject.toLowerCase() !== projectId.toLowerCase()) return refuse(`The wiki ${wiki} is not a wiki of ${org}/${project}.`);
    const page = await this.az(`${this.base(org, project)}/_apis/wiki/wikis/${enc(wiki)}/pages?path=${enc(path)}&includeContent=true&api-version=7.1`);
    const content = isRecord(page) && typeof page.content === "string" ? page.content : "";
    return untrusted(`Azure DevOps wiki ${org}/${project} ${wiki}${path}`, content || "(the page is empty)");
  }

  // A folder is listed (one level); a file is read.
  private async azureFile(org: string, project: string, repo: string, path: string, branch: string | null): Promise<string> {
    const version = branch === null ? "" : `&versionDescriptor.version=${enc(branch)}&versionDescriptor.versionType=branch`;
    const items = `${this.base(org, project)}/_apis/git/repositories/${enc(repo)}/items?path=${enc(`/${path}`)}`;
    const level = await this.az(`${items}&recursionLevel=OneLevel${version}&$format=json&api-version=7.1`);
    const entries = isRecord(level) && Array.isArray(level.value) ? level.value.filter(isRecord) : [];
    const self = entries.find((e) => String(e.path ?? "").replace(/\/+$/, "") === `/${path}`.replace(/\/+$/, ""));
    if (self?.isFolder === true) {
      const inside = entries.filter((e) => e !== self).map((e) => `${e.isFolder === true ? "d" : "-"} ${String(e.path ?? "")}`);
      return untrusted(`Azure DevOps ${org}/${project}/${repo}/${path} (a folder)`, inside.join("\n") || "(empty)");
    }
    const item = await this.az(`${items}&includeContent=true${version}&$format=json&api-version=7.1`);
    const content = isRecord(item) && typeof item.content === "string" ? item.content : null;
    if (content === null) return refuse(`${org}/${project}/${repo}/${path} is not a file Azure DevOps gave the text of.`);
    return untrusted(`Azure DevOps ${org}/${project}/${repo}/${path}`, content);
  }

  // A service's JSON answer, or a refusal that says what it answered (masked, short).
  private json(r: RunResult, service: string): unknown {
    if (!succeeded(r)) return refuse(`${service} did not answer this (${redactSecrets(`${r.stderr || r.stdout}`.trim()).slice(0, 400) || `exit ${r.code ?? r.spawnError}`}). If it is a sign-in, a person checks Settings → Connectors.`);
    try {
      return JSON.parse(r.stdout) as unknown;
    } catch {
      return refuse(`${service}'s answer was not JSON.`);
    }
  }
}
