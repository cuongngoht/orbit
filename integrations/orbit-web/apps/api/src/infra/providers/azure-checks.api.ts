// WHAT AZURE DEVOPS SAYS OF A COMMIT (api-version 7.1): the pipelines that build a repository, the runs of Azure Pipelines
// for one branch, and what a commit is made of. Every method reads, and any sign-in that may read the project may ask it.
//
// A pipeline is told apart by its number in the project, and a run by its own: the later run has the greater one. A run
// says which commit it built -- for a pull request's own run, the merge Azure Repos made to try it.
import { Inject, Injectable } from "@nestjs/common";
import { AzureDevOpsApi, guid, id, instant, isRecord, organizationUrl, sha, text, unreadable, valuesOf, type AzureCall, type AzureRepository } from "./azure-devops.api.js";
import { textOf, type GitCommit } from "./github-checks.api.js";
import { ProviderError } from "./transport.js";

export interface AzurePipeline {
  id: number;
  name: string;
  // The folder it is filed under in the project ("\\" is the root).
  folder: string;
  // Of the pipeline itself: changed with every change of its settings.
  revision: number;
  // The file it is written in (null: it is written in the project's settings alone).
  file: string | null;
  enabled: boolean;
}

export interface AzureBuild {
  id: number;
  pipelineId: number;
  pipelineName: string | null;
  pipelineRevision: number | null;
  repositoryId: string;
  // What started it (individualCI, batchedCI, pullRequest, manual, schedule, ...).
  reason: string;
  status: string;
  // How it ended (null: it has not).
  result: string | null;
  // The ref it was started for, and the commit it built (null: none was taken yet).
  ref: string | null;
  commit: string | null;
  queuedAt: string;
  changedAt: string;
}

// One part of a run: a stage, a job, or a task of a job, with what it said went wrong.
export interface AzurePart {
  id: string;
  // The part it belongs to (null: it is one of the first).
  within: string | null;
  type: string;
  name: string;
  // How it ended (null: it has not).
  result: string | null;
  attempt: number;
  errors: string[];
  // The number of what it wrote, among the run's logs (null: it wrote nothing).
  log: number | null;
}

export function parseAzurePart(v: unknown): AzurePart | null {
  if (!isRecord(v)) return null;
  const [key, type] = [text(v.id), text(v.type)];
  if (key === null || type === null) return null;
  const errors = (Array.isArray(v.issues) ? v.issues : []).flatMap((i) => (isRecord(i) && i.type === "error" && text(i.message) !== null ? [text(i.message) as string] : []));
  return { id: key, within: text(v.parentId), type, name: text(v.name) ?? type, result: text(v.result), attempt: id(v.attempt) ?? 1, errors, log: isRecord(v.log) ? id(v.log.id) : null };
}

export function parseAzurePipeline(v: unknown): AzurePipeline | null {
  if (!isRecord(v)) return null;
  const [key, name, revision] = [id(v.id), text(v.name), id(v.revision)];
  if (key === null || name === null || revision === null) return null;
  const file = isRecord(v.process) ? text(v.process.yamlFilename) : null;
  return { id: key, name, folder: text(v.path) ?? "\\", revision, file: file?.replace(/^\//, "") ?? null, enabled: (v.queueStatus ?? "enabled") === "enabled" };
}

export function parseAzureBuild(v: unknown): AzureBuild | null {
  if (!isRecord(v) || !isRecord(v.definition) || !isRecord(v.repository)) return null;
  const [key, pipelineId, repositoryId, reason, status, queuedAt] = [id(v.id), id(v.definition.id), guid(v.repository.id), text(v.reason), text(v.status), instant(v.queueTime)];
  if (key === null || pipelineId === null || repositoryId === null || reason === null || status === null || queuedAt === null) return null;
  const result = text(v.result);
  return {
    id: key,
    pipelineId,
    pipelineName: text(v.definition.name),
    pipelineRevision: id(v.definition.revision),
    repositoryId,
    reason,
    status,
    result: result === "none" ? null : result,
    ref: text(v.sourceBranch),
    commit: sha(v.sourceVersion),
    queuedAt,
    changedAt: instant(v.lastChangedDate) ?? instant(v.finishTime) ?? instant(v.startTime) ?? queuedAt,
  };
}

export function parseAzureCommit(v: unknown): GitCommit | null {
  if (!isRecord(v) || !Array.isArray(v.parents)) return null;
  const parents = v.parents.map(sha);
  const [key, tree] = [sha(v.commitId), sha(v.treeId)];
  return key === null || tree === null || parents.some((p) => p === null) ? null : { sha: key, tree, parents: parents as string[] };
}

export const AZURE_PIPELINES_A_PAGE = 200;
export const AZURE_BUILDS_A_PAGE = 100;

@Injectable()
export class AzureChecksApi {
  constructor(@Inject(AzureDevOpsApi) private readonly api: AzureDevOpsApi) {}

  // The pipelines of its project that build the repository: a page of them, and what the next one is asked with (null: none).
  async pipelines(profile: string, organization: string, r: AzureRepository, after: string | null, o: AzureCall = {}): Promise<{ values: AzurePipeline[]; next: string | null }> {
    const query = { repositoryId: r.id, repositoryType: "TfsGit", includeAllProperties: "true", queryOrder: "definitionNameAscending", $top: String(AZURE_PIPELINES_A_PAGE), ...(after === null ? {} : { continuationToken: after }) };
    const a = await this.api.versioned(profile, "definitions", organization, `${r.project.id}/_apis/build/definitions`, query, o);
    return { values: valuesOf(a, `the pipelines of ${r.name}`, parseAzurePipeline), next: a.headers.get("x-ms-continuationtoken") ?? null };
  }

  // One of them, as it was at a revision.
  async pipeline(profile: string, organization: string, r: AzureRepository, pipelineId: number, revision: number, o: AzureCall = {}): Promise<AzurePipeline> {
    const a = await this.api.versioned(profile, "definitions", organization, `${r.project.id}/_apis/build/definitions/${pipelineId}`, { revision: String(revision) }, o);
    const found = parseAzurePipeline(a.body);
    if (found === null || found.id !== pipelineId || found.revision !== revision) throw unreadable(`the pipeline ${pipelineId} of ${r.project.name}`);
    return found;
  }

  // The runs of these pipelines for one ref of the repository, the newest first: a page of them, and what the next one is
  // asked with (null: none).
  async builds(profile: string, organization: string, r: AzureRepository, pipelines: readonly string[], ref: string, after: string | null, o: AzureCall = {}): Promise<{ values: AzureBuild[]; next: string | null }> {
    const query = { definitions: pipelines.join(","), repositoryId: r.id, repositoryType: "TfsGit", branchName: ref, queryOrder: "queueTimeDescending", $top: String(AZURE_BUILDS_A_PAGE), ...(after === null ? {} : { continuationToken: after }) };
    const a = await this.api.versioned(profile, "builds", organization, `${r.project.id}/_apis/build/builds`, query, o);
    return { values: valuesOf(a, `the runs of ${r.name}`, parseAzureBuild).filter((b) => b.repositoryId === r.id), next: a.headers.get("x-ms-continuationtoken") ?? null };
  }

  // How often a run was tried: its parts are started again one by one, and each says which try it is at.
  async attemptOf(profile: string, organization: string, r: AzureRepository, buildId: number, o: AzureCall = {}): Promise<number> {
    return Math.max(1, ...(await this.partsOf(profile, organization, r.project.id, buildId, o)).map((p) => p.attempt));
  }

  // Every part of a run, each at its last try. (A run nothing of which was started yet has none.) `project`: by its id or its
  // name.
  async partsOf(profile: string, organization: string, project: string, buildId: number, o: AzureCall = {}): Promise<AzurePart[]> {
    const a = await this.api.versioned(profile, "timeline", organization, `${encodeURIComponent(project)}/_apis/build/builds/${buildId}/timeline`, {}, o);
    const records = isRecord(a.body) ? a.body.records : null;
    return (Array.isArray(records) ? records : []).flatMap((x) => parseAzurePart(x) ?? []);
  }

  // The newest run of each pipeline that builds a repository, for one ref of it. `repository`: by its id.
  async newestOf(profile: string, organization: string, project: string, repository: string, ref: string, o: AzureCall = {}): Promise<AzureBuild[]> {
    const query = { repositoryId: repository, repositoryType: "TfsGit", branchName: ref, maxBuildsPerDefinition: "1", queryOrder: "queueTimeDescending", $top: String(AZURE_BUILDS_A_PAGE) };
    return valuesOf(await this.api.versioned(profile, "builds", organization, `${encodeURIComponent(project)}/_apis/build/builds`, query, o), `the runs of ${ref}`, parseAzureBuild);
  }

  // Everything one part of a run wrote. (Azure DevOps answers it as text, or as a list of its lines.)
  async logOf(profile: string, organization: string, project: string, buildId: number, log: number, o: AzureCall = {}): Promise<string> {
    const { body } = await this.api.versioned(profile, "logs", organization, `${encodeURIComponent(project)}/_apis/build/builds/${buildId}/logs/${log}`, {}, { ...o, text: true });
    return isRecord(body) && Array.isArray(body.value) ? body.value.filter((x) => typeof x === "string").join("\n") : textOf(body);
  }

  // One run, by its number.
  async build(profile: string, organization: string, project: string, buildId: number, o: AzureCall = {}): Promise<AzureBuild> {
    const a = await this.api.versioned(profile, "builds", organization, `${encodeURIComponent(project)}/_apis/build/builds/${buildId}`, {}, o);
    const found = parseAzureBuild(a.body);
    if (found === null || found.id !== buildId) throw unreadable(`the run ${buildId}`);
    return found;
  }

  async commit(profile: string, organization: string, r: { id: string; name: string; project: { id: string } }, commit: string, o: AzureCall = {}): Promise<GitCommit> {
    const a = await this.api.transport.send(profile, { target: organizationUrl(organization, `${r.project.id}/_apis/git/repositories/${r.id}/commits/${encodeURIComponent(commit)}`), ...o });
    const found = parseAzureCommit(a.body);
    if (found === null || found.sha !== commit) throw unreadable(`the commit ${commit.slice(0, 12)} of ${r.name}`);
    return found;
  }

  // The id of a file's content at a commit, or on a branch (null: the file is not there).
  async blobAt(profile: string, organization: string, r: AzureRepository, path: string, at: { commit: string } | { branch: string }, o: AzureCall = {}): Promise<string | null> {
    const [version, versionType] = "commit" in at ? [at.commit, "commit"] : [at.branch, "branch"];
    const query = { path: `/${path.replace(/^\//, "")}`, "versionDescriptor.version": version, "versionDescriptor.versionType": versionType, $format: "json" };
    try {
      const a = await this.api.transport.send(profile, { target: organizationUrl(organization, `${r.project.id}/_apis/git/repositories/${r.id}/items`, query), ...o });
      const blob = isRecord(a.body) ? sha(a.body.objectId) : null;
      if (blob === null) throw unreadable(`${path} of ${r.name}`);
      return blob;
    } catch (err) {
      if (err instanceof ProviderError && err.problem === "not_found") return null;
      throw err;
    }
  }
}
