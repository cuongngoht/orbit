// WHAT GITHUB SAYS OF A COMMIT (version 2022-11-28): the workflows of a repository, the runs of GitHub Actions for one
// commit, and what a commit is made of. Every method reads, and any sign-in that may read the repository may ask it.
//
// A workflow is told apart by its number and a run by its own; a name or a file may be another one's tomorrow. A run that
// was started again keeps its number and counts its tries.
import { Inject, Injectable } from "@nestjs/common";
import { GhTransport } from "./gh.transport.js";
import { id, instant, isRecord, pageOf, repositoryPath, sha, text, unreadable, type GitHubCall, type GitHubPage, type GitHubRepositoryName } from "./github.api.js";
import { ProviderError } from "./transport.js";

export interface GitHubWorkflow {
  id: number;
  name: string;
  // Where it is written; one of GitHub's own has a path that names no file (dynamic/...).
  path: string;
  // active, or why it does not run (disabled_manually, disabled_inactivity, deleted, ...).
  state: string;
}

export interface GitHubRun {
  id: number;
  workflowId: number;
  // Which run of its workflow it is, and which try of that run.
  number: number;
  attempt: number;
  // The file of its workflow.
  path: string | null;
  event: string;
  status: string;
  // How it ended (null: it has not).
  conclusion: string | null;
  headSha: string;
  headBranch: string | null;
  repositoryId: number;
  headRepositoryId: number | null;
  createdAt: string;
  updatedAt: string;
}

// A commit as git keeps it: its tree, and what it was made on, in order.
export interface GitCommit {
  sha: string;
  tree: string;
  parents: string[];
}

export function parseGitHubWorkflow(v: unknown): GitHubWorkflow | null {
  if (!isRecord(v)) return null;
  const [key, name, path, state] = [id(v.id), text(v.name), text(v.path), text(v.state)];
  return key === null || name === null || path === null || state === null ? null : { id: key, name, path, state };
}

export function parseGitHubRun(v: unknown): GitHubRun | null {
  if (!isRecord(v) || !isRecord(v.repository)) return null;
  const [key, workflowId, number, repositoryId] = [id(v.id), id(v.workflow_id), id(v.run_number), id(v.repository.id)];
  const [event, status, headSha] = [text(v.event), text(v.status), sha(v.head_sha)];
  const [createdAt, updatedAt] = [instant(v.created_at), instant(v.updated_at)];
  if (key === null || workflowId === null || number === null || repositoryId === null || event === null || status === null || headSha === null || createdAt === null || updatedAt === null) return null;
  return {
    id: key,
    workflowId,
    number,
    // (A run that was never started again may not say which try it is.)
    attempt: id(v.run_attempt) ?? 1,
    // (Said with the ref it is of behind an @.)
    path: text(v.path)?.replace(/@.*$/, "") ?? null,
    event,
    status,
    conclusion: text(v.conclusion),
    headSha,
    headBranch: text(v.head_branch),
    repositoryId,
    headRepositoryId: isRecord(v.head_repository) ? id(v.head_repository.id) : null,
    createdAt,
    updatedAt,
  };
}

export function parseGitCommit(v: unknown): GitCommit | null {
  if (!isRecord(v) || !isRecord(v.tree) || !Array.isArray(v.parents)) return null;
  const parents = v.parents.map((p) => (isRecord(p) ? sha(p.sha) : null));
  const [key, tree] = [sha(v.sha), sha(v.tree.sha)];
  return key === null || tree === null || parents.some((p) => p === null) ? null : { sha: key, tree, parents: parents as string[] };
}

const fileOf = (v: unknown): { path: string; blob: string } | null => {
  if (!isRecord(v)) return null;
  const [path, blob] = [text(v.path), sha(v.sha)];
  return path === null || blob === null ? null : { path, blob };
};

const inPath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");
const isGone = (err: unknown): boolean => err instanceof ProviderError && err.problem === "not_found";

@Injectable()
export class GitHubChecksApi {
  constructor(@Inject(GhTransport) private readonly transport: GhTransport) {}

  // Every workflow the repository has, a hundred a page.
  async workflows(profile: string, r: GitHubRepositoryName, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubWorkflow>> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/actions/workflows?per_page=100&page=${page}`, ...o });
    return pageOf(a, `the workflows of ${r.owner}/${r.name}`, parseGitHubWorkflow, "workflows");
  }

  // What is in a folder on the default branch, by path, with the id of each one's content (none: there is no such folder).
  async folder(profile: string, r: GitHubRepositoryName, path: string, o: GitHubCall = {}): Promise<Map<string, string>> {
    try {
      const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/contents/${inPath(path)}`, ...o });
      return new Map(pageOf(a, `${path} of ${r.owner}/${r.name}`, fileOf).values.map((f) => [f.path, f.blob]));
    } catch (err) {
      if (isGone(err)) return new Map();
      throw err;
    }
  }

  // The id of a file's content at a commit (null: the file is not in it).
  async blobAt(profile: string, r: GitHubRepositoryName, path: string, commit: string, o: GitHubCall = {}): Promise<string | null> {
    try {
      const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/contents/${inPath(path)}?ref=${encodeURIComponent(commit)}`, ...o });
      const found = fileOf(a.body);
      if (found === null) throw unreadable(`${path} of ${r.owner}/${r.name}`);
      return found.blob;
    } catch (err) {
      if (isGone(err)) return null;
      throw err;
    }
  }

  // The runs GitHub Actions has for one commit, a hundred a page, the newest first; each at its last try.
  async runsOf(profile: string, r: GitHubRepositoryName, commit: string, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubRun>> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/actions/runs?head_sha=${encodeURIComponent(commit)}&per_page=100&page=${page}`, ...o });
    return pageOf(a, `the runs of ${r.owner}/${r.name}`, parseGitHubRun, "workflow_runs");
  }

  async commit(profile: string, r: GitHubRepositoryName, commit: string, o: GitHubCall = {}): Promise<GitCommit> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/git/commits/${encodeURIComponent(commit)}`, ...o });
    const found = parseGitCommit(a.body);
    if (found === null || found.sha !== commit) throw unreadable(`the commit ${commit.slice(0, 12)} of ${r.owner}/${r.name}`);
    return found;
  }
}
