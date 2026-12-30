// WHERE THE FACTORY'S PULL REQUESTS ARE OPENED: GitHub and Azure Repos, asked with the sign-in the company's work uses
// (Settings → Connectors) -- never with a person's own connection, which finds their work and carries out nobody's.
//
// A repository is told apart by the id its provider gave it for good: under its name there may be another one tomorrow. A
// pull request's address is made here of what its provider says it is called and numbered; none is read out of a text.
import { Inject, Injectable } from "@nestjs/common";
import { splitAzureId } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { AzureDevOpsApi, type AzurePullRequest, type AzureRepository } from "../../../infra/providers/azure-devops.api.js";
import { GitHubApi, type GitHubPullRequest, type GitHubRepository } from "../../../infra/providers/github.api.js";
import type { PullRequestPins, SeenPullRequest } from "../domain/pull-request.js";

export type RepositoryPlace = Pick<PullRequestPins, "connector" | "owner" | "project" | "repository" | "externalId">;
export type NewPullRequest = Pick<PullRequestPins, "title" | "headBranch" | "baseBranch" | "draft"> & { readonly description: string };

// A repository as its provider has it now, and what is asked of it.
export interface HostedRepository {
  readonly id: string;
  readonly name: string;
  readonly defaultBranch: string | null;
  // Why nothing is written there now (null: nothing says so).
  readonly closed: string | null;
  // Every pull request of one of its branches, whatever became of it.
  pulls(branch: string): Promise<SeenPullRequest[]>;
  open(p: NewPullRequest): Promise<SeenPullRequest>;
}

const AZURE_STATE: Record<string, SeenPullRequest["state"]> = { active: "open", completed: "merged" };

// How long opening one may take, its wait for a turn among the requests of this server included. What waited longer is given
// up unsent: whoever has it opened has it for five minutes, and after four nobody expects it to be under way (SETTLED_MS).
export const OPEN_MS = 2 * 60_000;

@Injectable()
export class PullRequestHosts {
  // (A test waits a shorter while.)
  openMs = OPEN_MS;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(GitHubApi) private readonly github: GitHubApi,
    @Inject(AzureDevOpsApi) private readonly azure: AzureDevOpsApi,
  ) {}

  repository(at: RepositoryPlace): Promise<HostedRepository> {
    return at.connector === "github" ? this.onGitHub(at) : this.onAzure(at);
  }

  private async onGitHub(at: RepositoryPlace): Promise<HostedRepository> {
    const profile = this.config.data.github;
    const r = await this.github.repository(profile, at.owner, at.repository);
    return {
      id: String(r.id),
      name: `${r.owner}/${r.name}`,
      defaultBranch: r.defaultBranch,
      closed: r.archived ? "it is archived" : r.canPush === false ? "the sign-in the company's work uses may not write to it" : null,
      pulls: async (branch) => (await this.github.pullRequestsFrom(profile, r, branch)).map((p) => gitHubSeen(r, p)),
      open: async (p) => gitHubSeen(r, await this.github.openPullRequest(profile, r, { title: p.title, body: p.description, head: p.headBranch, base: p.baseBranch, draft: p.draft }, this.inTime())),
    };
  }

  private async onAzure(at: RepositoryPlace): Promise<HostedRepository> {
    const named = splitAzureId(at.externalId);
    if (named === null) throw new Error(`${at.externalId} names no Azure DevOps repository`);
    const { organization, repositoryId } = named;
    const profile = this.config.data.azure;
    const r = await this.azure.repository(profile, organization, repositoryId);
    return {
      id: r.id,
      name: `${organization}/${r.project.name}/${r.name}`,
      defaultBranch: r.defaultBranch,
      closed: r.disabled ? "it is disabled" : null,
      pulls: async (branch) => (await this.azure.pullRequestsFrom(profile, organization, r, branch)).map((p) => azureSeen(organization, r, p)),
      open: async (p) => azureSeen(organization, r, await this.azure.openPullRequest(profile, organization, r, { title: p.title, description: p.description, source: p.headBranch, target: p.baseBranch, draft: p.draft }, this.inTime())),
    };
  }

  private inTime(): { signal: AbortSignal } {
    return { signal: AbortSignal.timeout(this.openMs) };
  }
}

const gitHubSeen = (r: GitHubRepository, p: GitHubPullRequest): SeenPullRequest => ({
  number: p.number,
  url: `https://github.com/${r.owner}/${r.name}/pull/${p.number}`,
  state: p.open ? "open" : p.merged ? "merged" : "closed",
  headBranch: p.head.ref,
  headCommit: p.head.sha,
  baseBranch: p.base.ref,
  draft: p.draft,
});

const azureSeen = (organization: string, r: AzureRepository, p: AzurePullRequest): SeenPullRequest => ({
  number: p.id,
  url: `https://dev.azure.com/${[organization, r.project.name, "_git", r.name].map(encodeURIComponent).join("/")}/pullrequest/${p.id}`,
  state: AZURE_STATE[p.status] ?? "closed",
  headBranch: p.head.ref,
  // The commit of its last merge attempt; right after it was opened there may have been none.
  headCommit: p.head.sha,
  baseBranch: p.base.ref,
  draft: p.draft,
});
