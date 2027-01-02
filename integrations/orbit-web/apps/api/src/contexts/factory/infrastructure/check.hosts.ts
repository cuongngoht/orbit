// WHERE A DELIVERY'S CHECKS ARE READ (ADR 0067 F8): GitHub Actions and Azure Pipelines, asked with the sign-in the company's
// work uses (Settings → Connectors), which needs no more than to read. Nothing is ever started, stopped or written here.
//
// A look takes in the pull request, the runs its provider has for the very commit it was opened at, and what each of them
// tested (checks.ts). It is whole or it is nothing: what cannot be read is thrown, never passed over, so that an answer that
// is missing is not taken for a run that is not there -- and a list that is longer than can be followed is one that cannot be
// read. What was traced once is not asked again: a run started another time runs the same commit.
import { Inject, Injectable } from "@nestjs/common";
import { splitAzureId, type ProjectRequiredWorkflow, type RepositoryWorkflowView } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { AzureChecksApi, type AzureBuild } from "../../../infra/providers/azure-checks.api.js";
import { AzureDevOpsApi, type AzureRepository } from "../../../infra/providers/azure-devops.api.js";
import { GitHubChecksApi, type GitCommit, type GitHubRun } from "../../../infra/providers/github-checks.api.js";
import { GitHubApi, type GitHubPullRequest, type GitHubRepositoryName } from "../../../infra/providers/github.api.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { SourcesService } from "../../../modules/sources/sources.module.js";
import { endedInAzure, endedOnGitHub, speaks, startedAs, tracedInAzure, tracedOnGitHub, type CheckRun, type CommitFacts, type Delivered, type MergeOnGitHub, type Trace } from "../domain/checks.js";
import type { SeenPullRequest } from "../domain/pull-request.js";
import { CandidateGit } from "./candidate-git.js";
import type { RepositoryPlace } from "./pull-request.hosts.js";

// A pull request of the Factory's, and what is known of its checks already.
export interface LookedAt {
  readonly place: RepositoryPlace;
  // The repository's own id at its provider, as it was when the pull request was proposed.
  readonly providerRepository: string;
  readonly number: number;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly delivered: Delivered;
  // What has to pass in that repository.
  readonly required: readonly ProjectRequiredWorkflow[];
  readonly kept: readonly CheckRun[];
  // The commit that merged it as it was verified, once one was seen.
  readonly mergedAs: string | null;
}

export interface SeenDelivery {
  readonly state: SeenPullRequest["state"];
  readonly draft: boolean;
  // Where its branch stands, and the branch it goes onto now.
  readonly seenHead: string | null;
  readonly goesOnto: string;
  // The commit that merged it as it was verified (null: none did -- one onto a branch that has moved is another change).
  readonly mergedAs: string | null;
  // Every run of a required check for the commit it was opened at, each at its last try.
  readonly runs: readonly CheckRun[];
}

// What cannot be read, and will not be in a minute either.
export class NotToBeRead extends Error {}

type Call = { readonly signal: AbortSignal };

// How far a list is followed: nobody has a thousand runs for one commit, or as many workflows to choose from. One that is
// longer is not read at all: whichever of its entries matters may be on a page that was not seen.
const LIST_PAGES = 10;
// So many pipelines have the version of their file looked up when they are listed to choose from.
const VERSIONS = 40;

const isGone = (err: unknown): boolean => err instanceof ProviderError && err.problem === "not_found";
const orNothing = <T>(asked: Promise<T>): Promise<T | null> =>
  asked.catch((err: unknown) => {
    if (isGone(err)) return null;
    throw err;
  });

// Every page of a list, each asked with what the one before named as next (null: the first).
async function wholeList<T, N>(what: string, page: (next: N | null) => Promise<{ values: readonly T[]; next: N | null }>): Promise<T[]> {
  const found: T[] = [];
  let next: N | null = null;
  for (let n = 0; n < LIST_PAGES; n += 1) {
    const a: { values: readonly T[]; next: N | null } = await page(next);
    found.push(...a.values);
    next = a.next;
    if (next === null) return found;
  }
  throw new NotToBeRead(`there are more ${what} than can be read`);
}

// What GitHub says happened when a pull request was put onto another branch, or that branch was forced elsewhere.
const isOfItsBase = (event: string): boolean => event.startsWith("base_ref_") || event === "automatic_base_change_succeeded";

@Injectable()
export class CheckHosts {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(GitHubApi) private readonly github: GitHubApi,
    @Inject(GitHubChecksApi) private readonly actions: GitHubChecksApi,
    @Inject(AzureDevOpsApi) private readonly azure: AzureDevOpsApi,
    @Inject(AzureChecksApi) private readonly pipelines: AzureChecksApi,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(CandidateGit) private readonly git: CandidateGit,
  ) {}

  look(at: LookedAt, o: Call): Promise<SeenDelivery> {
    return at.place.connector === "github" ? this.onGitHub(at, o) : this.inAzure(at, o);
  }

  // What a repository has to choose from, each with its version on the default branch.
  workflows(at: RepositoryPlace, o: Call): Promise<RepositoryWorkflowView[]> {
    return at.connector === "github" ? this.gitHubWorkflows(at, o) : this.azurePipelines(at, o);
  }

  // Where its two branches stand, asked of git itself: a provider may say it a moment later.
  private async tips(at: LookedAt, o: Call): Promise<ReadonlyMap<string, string>> {
    return (await this.git.tips(await this.sources.pushRemote(at.place.connector, at.place.externalId), [at.headBranch, at.baseBranch], o.signal)).at;
  }

  // ---- GitHub ------------------------------------------------------------------------------------------------------------------

  private async onGitHub(at: LookedAt, o: Call): Promise<SeenDelivery> {
    const profile = this.config.data.github;
    const r: GitHubRepositoryName = { owner: at.place.owner, name: at.place.repository };
    const p = await this.github.pullRequest(profile, r, at.number, o);
    theSame(at, String(p.base.repositoryId));
    const runs = await this.gitHubRuns(profile, r, p, at, o);
    const versions = await this.gitHubVersions(profile, r, runs, at, o);
    const traced = tracesOf(at.kept);
    const asks = runs.some((x) => x.event === "pull_request" && !traced.has(String(x.id)));
    // (After the runs, and where its branches stand last of all: each says something of what was read before it.)
    const merge = asks ? await this.gitHubMerge(profile, r, p, at, o) : { others: [], putThereAt: null, commit: null };
    const tips = await this.tips(at, o);
    const now: MergeOnGitHub = { ...merge, onto: p.base.ref === at.baseBranch ? null : p.base.ref, merged: p.merged, baseTip: tips.get(at.baseBranch) ?? null };
    return {
      state: p.open ? "open" : p.merged ? "merged" : "closed",
      draft: p.draft,
      seenHead: p.open ? (tips.get(at.headBranch) ?? p.head.sha) : p.head.sha,
      goesOnto: p.base.ref,
      mergedAs: p.merged ? await mergedAs(at, p.mergeCommit, async (sha) => (asks ? merge.commit : orNothing(this.actions.commit(profile, r, sha, o)))) : null,
      runs: runs.map((x) => gitHubRun(r, x, traced.get(String(x.id)) ?? tracedOnGitHub({ startedBy: x.event, startedAt: x.createdAt }, at.delivered, now), versions.get(x.workflowId) ?? null)),
    };
  }

  // Its runs for this commit, on this very branch of this very repository. (The same commit may stand on another branch, or
  // in a fork, where another version of the same workflow has the word.)
  private async gitHubRuns(profile: string, r: GitHubRepositoryName, p: GitHubPullRequest, at: LookedAt, o: Call): Promise<GitHubRun[]> {
    if (at.required.length === 0) return [];
    const [repositoryId, wanted] = [p.base.repositoryId, new Set(at.required.map((w) => w.workflowId))];
    const isOurs = (x: GitHubRun): boolean => x.headSha === at.delivered.head && x.headBranch === at.headBranch && x.repositoryId === repositoryId && x.headRepositoryId === repositoryId && wanted.has(String(x.workflowId));
    return (await wholeList("runs for its commit", (page: number | null) => this.actions.runsOf(profile, r, at.delivered.head, page ?? 1, o))).filter(isOurs);
  }

  private async gitHubMerge(profile: string, r: GitHubRepositoryName, p: GitHubPullRequest, at: LookedAt, o: Call): Promise<Pick<MergeOnGitHub, "others" | "putThereAt" | "commit">> {
    const others = (await this.github.pullRequestsFrom(profile, { ...r, id: p.base.repositoryId }, at.headBranch, o)).filter((x) => x.number !== at.number);
    const events = await wholeList("events of it", (page: number | null) => this.github.eventsOf(profile, r, at.number, page ?? 1, o));
    return {
      // (When one was closed is not said: at the latest when it was last touched.)
      others: others.map((x) => ({ from: x.createdAt, until: x.open ? null : x.updatedAt })),
      putThereAt: events.reduce<string | null>((last, e) => (isOfItsBase(e.event) && (last === null || e.at > last) ? e.at : last), null),
      commit: p.mergeCommit === null ? null : await orNothing(this.actions.commit(profile, r, p.mergeCommit, o)),
    };
  }

  // The version of each file the project trusts one version of, as the checked commit has it.
  private async gitHubVersions(profile: string, r: GitHubRepositoryName, runs: readonly GitHubRun[], at: LookedAt, o: Call): Promise<Map<number, string>> {
    const versions = new Map<number, string>();
    for (const x of runs) {
      if (versions.has(x.workflowId) || !isPinned(at, x.workflowId) || x.path === null) continue;
      const version = at.kept.find((k) => k.workflowId === String(x.workflowId) && k.revision !== null)?.revision ?? (await this.actions.blobAt(profile, r, x.path, at.delivered.head, o));
      if (version !== null) versions.set(x.workflowId, version);
    }
    return versions;
  }

  // (GitHub's own workflows are written in no file of the repository, and run on no change of it.)
  private async gitHubWorkflows(at: RepositoryPlace, o: Call): Promise<RepositoryWorkflowView[]> {
    const profile = this.config.data.github;
    const r: GitHubRepositoryName = { owner: at.owner, name: at.repository };
    const versions = await this.actions.folder(profile, r, ".github/workflows", o);
    const found = await wholeList("workflows in it", (page: number | null) => this.actions.workflows(profile, r, page ?? 1, o));
    return found
      .filter((w) => w.path.startsWith(".github/workflows/"))
      .map((w): RepositoryWorkflowView => ({ provider: "github_actions", workflowId: String(w.id), name: w.name, path: w.path, revision: versions.get(w.path) ?? null, enabled: w.state === "active" }))
      .sort(byName);
  }

  // ---- Azure DevOps ------------------------------------------------------------------------------------------------------------

  private async inAzure(at: LookedAt, o: Call): Promise<SeenDelivery> {
    const profile = this.config.data.azure;
    const { organization, repositoryId } = azureId(at.place);
    const r = await this.azure.repository(profile, organization, repositoryId, o);
    theSame(at, r.id);
    const p = (await this.azure.pullRequestsFrom(profile, organization, r, at.headBranch, o)).find((x) => x.id === at.number);
    if (p === undefined) throw new NotToBeRead(`pull request ${at.number} is not among those of the branch ${at.headBranch} in ${r.name}`);
    const runs = await this.azureRuns(profile, organization, r, at, o);
    const tips = await this.tips(at, o);
    return {
      state: p.status === "active" ? "open" : p.status === "completed" ? "merged" : "closed",
      draft: p.draft,
      seenHead: p.status === "active" ? (tips.get(at.headBranch) ?? p.head.sha) : p.head.sha,
      goesOnto: p.base.ref,
      mergedAs: p.status === "completed" ? await mergedAs(at, p.mergeCommit, (sha) => orNothing(this.pipelines.commit(profile, organization, r, sha, o))) : null,
      runs,
    };
  }

  // The runs of the branch, and those of the pull request; each says which commit it built. A pull request is tried anew
  // whenever the branch it goes onto moves, so however many there are, the one that counts may be the oldest.
  private async azureRuns(profile: string, organization: string, r: AzureRepository, at: LookedAt, o: Call): Promise<CheckRun[]> {
    if (at.required.length === 0) return [];
    const wanted = at.required.map((w) => w.workflowId);
    const refs = [`refs/heads/${at.headBranch}`, `refs/pull/${at.number}/merge`];
    const lists = await Promise.all(refs.map((ref) => wholeList("runs of it", (after: string | null) => this.pipelines.builds(profile, organization, r, wanted, ref, after, o))));
    const builds = lists.flatMap((list, i) => list.filter((b) => b.ref === refs[i])).sort((a, b) => b.id - a.id);
    const started = new Map<string, AzureBuild[]>();
    for (const b of builds) {
      const by = `${b.pipelineId} ${startedAs(b.reason)}`;
      started.set(by, [...(started.get(by) ?? []), b]);
    }
    const commits = new Map<string, Promise<GitCommit | null>>();
    const commitOf = (commit: string): Promise<GitCommit | null> => {
      const asked = commits.get(commit) ?? orNothing(this.pipelines.commit(profile, organization, r, commit, o));
      commits.set(commit, asked);
      return asked;
    };
    const walked = [...started.values()].map((list) => this.azureWalk(profile, organization, r, list, at, commitOf, o));
    return (await Promise.all(walked)).flat();
  }

  // Of the runs one thing started of one pipeline, those of this change, from the newest back to the one that speaks for it:
  // what is older says nothing beside that one.
  private async azureWalk(profile: string, organization: string, r: AzureRepository, builds: readonly AzureBuild[], at: LookedAt, commitOf: (commit: string) => Promise<GitCommit | null>, o: Call): Promise<CheckRun[]> {
    const traced = tracesOf(at.kept);
    const found: CheckRun[] = [];
    for (const b of builds) {
      const check = at.required.find((w) => w.workflowId === String(b.pipelineId));
      const trace = check === undefined ? null : (traced.get(String(b.id)) ?? (await azureTrace(b, at.delivered, commitOf)));
      if (check === undefined || trace === null) continue;
      const run = await this.azureRun(profile, organization, r, b, trace, at, o);
      found.push(run);
      if (speaks(check, run, found.length === 1)) break;
    }
    return found;
  }

  private async azureRun(profile: string, organization: string, r: AzureRepository, b: AzureBuild, trace: Trace, at: LookedAt, o: Call): Promise<CheckRun> {
    const runKey = String(b.id);
    const known = at.kept.filter((k) => k.runKey === runKey && k.changedAt === b.changedAt).map((k) => k.attempt);
    return {
      ...trace,
      ...endedInAzure(b.status, b.result),
      workflowId: String(b.pipelineId),
      runKey,
      // (A later run has the greater number.)
      runNumber: b.id,
      attempt: known.length > 0 ? Math.max(...known) : await this.pipelines.attemptOf(profile, organization, r, b.id, o),
      startedBy: b.reason,
      headCommit: at.delivered.head,
      revision: await this.azureVersion(profile, organization, r, b, at, o),
      url: `https://dev.azure.com/${[organization, r.project.name].map(encodeURIComponent).join("/")}/_build/results?buildId=${b.id}`,
      startedAt: b.queuedAt,
      changedAt: b.changedAt,
      failure: null,
    };
  }

  // Which version of a pipeline ran, where the project trusts one alone: that of its settings, and that of its file.
  private async azureVersion(profile: string, organization: string, r: AzureRepository, b: AzureBuild, at: LookedAt, o: Call): Promise<string | null> {
    if (!isPinned(at, b.pipelineId) || b.pipelineRevision === null) return null;
    const settings = String(b.pipelineRevision);
    const known = at.kept.find((k) => k.workflowId === String(b.pipelineId) && k.revision !== null && k.revision.split("@")[0] === settings);
    if (known !== undefined) return known.revision;
    const { file } = await this.pipelines.pipeline(profile, organization, r, b.pipelineId, b.pipelineRevision, o);
    return versionOf(settings, file, file === null ? null : await this.pipelines.blobAt(profile, organization, r, file, { commit: at.delivered.head }, o));
  }

  private async azurePipelines(at: RepositoryPlace, o: Call): Promise<RepositoryWorkflowView[]> {
    const profile = this.config.data.azure;
    const { organization, repositoryId } = azureId(at);
    const r = await this.azure.repository(profile, organization, repositoryId, o);
    const found = await wholeList("pipelines of it", (after: string | null) => this.pipelines.pipelines(profile, organization, r, after, o));
    const branch = r.defaultBranch;
    const views = found.map(async (p, i): Promise<RepositoryWorkflowView> => {
      const { file } = p;
      const blob = file === null || branch === null || i >= VERSIONS ? null : await this.pipelines.blobAt(profile, organization, r, file, { branch }, o);
      const folder = p.folder.replace(/^\\/, "").replaceAll("\\", " / ");
      return { provider: "azure_pipelines", workflowId: String(p.id), name: folder === "" ? p.name : `${folder} / ${p.name}`, path: file, revision: versionOf(String(p.revision), file, blob), enabled: p.enabled };
    });
    return (await Promise.all(views)).sort(byName);
  }
}

const byName = (a: RepositoryWorkflowView, b: RepositoryWorkflowView): number => a.name.localeCompare(b.name) || a.workflowId.localeCompare(b.workflowId);

const isPinned = (at: LookedAt, workflowId: number): boolean => at.required.some((w) => w.workflowId === String(workflowId) && w.revision !== null);

// A pipeline's version: its settings', with its file's where it is written in one (null: that is not known).
const versionOf = (settings: string, file: string | null, blob: string | null): string | null => (file === null ? settings : blob === null ? null : `${settings}@${blob}`);

// The commit that merged it, where its files are the very ones that were verified.
async function mergedAs(at: LookedAt, commit: string | null, read: (sha: string) => Promise<CommitFacts | null>): Promise<string | null> {
  if (commit === null || commit === at.mergedAs) return commit;
  return (await read(commit))?.tree === at.delivered.tree ? commit : null;
}

// What is settled of what each run tested, by the run.
const tracesOf = (kept: readonly CheckRun[]): Map<string, Trace> =>
  new Map(kept.filter((k) => k.tested !== "unproven").map((k) => [k.runKey, { tested: k.tested, testedCommit: k.testedCommit, baseCommit: k.baseCommit, why: k.why }]));

// What a run built. Null: it was started for another commit of the branch, so it is no run of this one. (A run of the
// branch builds the commit it names; one of the pull request a merge, which has that commit in it.)
async function azureTrace(b: AzureBuild, d: Delivered, commitOf: (commit: string) => Promise<GitCommit | null>): Promise<Trace | null> {
  if (b.commit === null || b.commit === d.head) return tracedInAzure(b.commit, d, null);
  if (b.ref?.startsWith("refs/heads/") === true) return null;
  const commit = await commitOf(b.commit);
  return commit !== null && !commit.parents.includes(d.head) ? null : tracedInAzure(b.commit, d, commit);
}

function gitHubRun(r: GitHubRepositoryName, x: GitHubRun, trace: Trace, revision: string | null): CheckRun {
  return {
    ...trace,
    ...endedOnGitHub(x.status, x.conclusion),
    workflowId: String(x.workflowId),
    runKey: String(x.id),
    runNumber: x.number,
    attempt: x.attempt,
    startedBy: x.event,
    headCommit: x.headSha,
    revision,
    url: `https://github.com/${r.owner}/${r.name}/actions/runs/${x.id}${x.attempt > 1 ? `/attempts/${x.attempt}` : ""}`,
    startedAt: x.createdAt,
    changedAt: x.updatedAt,
    failure: null,
  };
}

function theSame(at: LookedAt, id: string): void {
  if (id !== at.providerRepository) throw new NotToBeRead(`${[at.place.owner, at.place.project, at.place.repository].filter((x) => x !== null).join("/")} is another repository now than the one its pull request was opened in`);
}

function azureId(at: RepositoryPlace): { organization: string; repositoryId: string } {
  const named = splitAzureId(at.externalId);
  if (named === null) throw new NotToBeRead(`${at.externalId} names no Azure DevOps repository`);
  return named;
}
